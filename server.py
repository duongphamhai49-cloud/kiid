import base64
from collections import deque
import csv
import ctypes
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import shutil
import smtplib
import socket
import struct
import threading
import time
import unicodedata
import uuid
from urllib.parse import parse_qs, urlparse

import requests

PORT = 5066
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
HISTORY_DIR = os.path.join(BASE_DIR, "history")
DONE_DIR = os.path.join(HISTORY_DIR, "Done")
DOM_DUMP_PATH = os.path.join(BASE_DIR, "dom_dump_kiid.txt")
KCT_REF_DIR = os.path.join(BASE_DIR, "skill", "kiid-classifier", "references")
os.makedirs(HISTORY_DIR, exist_ok=True)
os.makedirs(DONE_DIR, exist_ok=True)


def _load_local_config():
    candidates = [
        os.path.join(BASE_DIR, "config.local.json"),
        os.path.join(os.path.dirname(BASE_DIR), "MathEditPlus", "config.local.json"),
    ]
    for cfg_path in candidates:
        if os.path.exists(cfg_path):
            try:
                with open(cfg_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
    return {}


_LOCAL_CFG = _load_local_config()
DISCORD_WEBHOOK_URL = os.environ.get("KIID_DISCORD_WEBHOOK_URL") or str(
    _LOCAL_CFG.get("discord_webhook_url", "")
).strip()
GMAIL_USER = os.environ.get("KIID_GMAIL_USER") or str(
    _LOCAL_CFG.get("gmail_user", "")
).strip()
GMAIL_APP_PASSWORD = os.environ.get("KIID_GMAIL_APP_PASSWORD") or str(
    _LOCAL_CFG.get("gmail_app_password", "")
).strip()

STOP_FLAG = False


def prevent_sleep():
    """Ngăn Windows tự động chuyển sang Sleep khi batch đang chạy."""
    try:
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)
    except Exception:
        pass


def allow_sleep():
    """Cho phép Windows ngủ lại bình thường sau khi chạy xong."""
    try:
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
    except Exception:
        pass


def is_internet_connected():
    try:
        socket.create_connection(("8.8.8.8", 53), timeout=2)
        return True
    except OSError:
        return False


def _strip_accents(text):
    if not text:
        return ""
    s = str(text).replace("đ", "d").replace("Đ", "D")
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return s.lower().strip()


# ==========================================
# REALTIME LOG BUFFER
# ==========================================
_log_buffer = []
_log_id_counter = 0
_log_lock = threading.Lock()
MAX_LOGS = 600


def log(msg, level="INFO"):
    global _log_id_counter
    ts = time.strftime("%H:%M:%S")
    print(f"[{ts}] [{level}] {msg}")
    with _log_lock:
        _log_id_counter += 1
        _log_buffer.append(
            {"id": _log_id_counter, "time": ts, "level": level, "message": str(msg)}
        )
        if len(_log_buffer) > MAX_LOGS:
            _log_buffer.pop(0)


# ==========================================
# DISCORD & GMAIL NOTIFICATIONS
# ==========================================
def send_discord(content):
    if not DISCORD_WEBHOOK_URL or not content:
        return
    if len(content) > 1950:
        content = content[:1900] + "\n...[BI CAT BOT]..."
    try:
        requests.post(DISCORD_WEBHOOK_URL, json={"content": content}, timeout=5)
    except Exception:
        pass


def send_gmail_notification(subject, body):
    if not GMAIL_USER or not GMAIL_APP_PASSWORD:
        return False
    try:
        msg = MIMEMultipart()
        msg["From"] = GMAIL_USER
        msg["To"] = GMAIL_USER
        msg["Subject"] = subject
        msg.attach(MIMEText(body, "plain", "utf-8"))

        server = smtplib.SMTP("smtp.gmail.com", 587, timeout=15)
        server.starttls()
        server.login(GMAIL_USER, GMAIL_APP_PASSWORD)
        server.send_message(msg)
        server.quit()
        log(f"Đã gửi email thông báo tới {GMAIL_USER}", "OK")
        return True
    except Exception as e:
        log(f"Lỗi gửi email: {e}", "ERROR")
        return False


# ==========================================
# KCT DATABASE LOADER & SEARCH (LỚP 7, 8, 9)
# ==========================================
_kct_lock = threading.Lock()
_kct_db = {}


def load_kct_db():
    db = {}
    for grade in (7, 8, 9):
        tsv_path = os.path.join(KCT_REF_DIR, f"kct-toan-{grade}.tsv")
        rows = []
        if os.path.exists(tsv_path):
            try:
                with open(tsv_path, "r", encoding="utf-8") as f:
                    reader = csv.DictReader(f, delimiter="\t")
                    for row in reader:
                        iid = str(row.get("topic_lv6_iid") or "").strip()
                        name = str(row.get("Noi_dung_KCT") or "").strip()
                        chuong = str(row.get("Chuong") or "").strip()
                        bai = str(row.get("Bai") or "").strip()
                        if not iid:
                            continue
                        rows.append(
                            {
                                "grade": grade,
                                "chuong": chuong,
                                "bai": bai,
                                "iid": iid,
                                "name": name,
                                "is_deprecated": False,
                                "is_extended": iid.startswith("4"),
                                "_norm": _strip_accents(f"{iid} {chuong} {bai} {name}"),
                            }
                        )
            except Exception as e:
                log(f"Lỗi nạp KCT lớp {grade}: {e}", "WARN")
        db[grade] = rows
    with _kct_lock:
        _kct_db.clear()
        _kct_db.update(db)
    total = sum(len(v) for v in db.values())
    log(f"Đã nạp {total} mã KCT (Lớp 7: {len(db.get(7, []))}, Lớp 8: {len(db.get(8, []))}, Lớp 9: {len(db.get(9, []))})", "OK")


def search_kct(grade=None, query="", limit=30):
    q_norm = _strip_accents(query)
    tokens = [t for t in q_norm.split() if t]
    with _kct_lock:
        if grade in (7, 8, 9):
            pool = _kct_db.get(grade, [])
        else:
            pool = _kct_db.get(7, []) + _kct_db.get(8, []) + _kct_db.get(9, [])

        results = []
        for row in pool:
            if not tokens:
                score = 1
            else:
                if row["iid"] == query.strip():
                    score = 100
                elif all(tok in row["_norm"] for tok in tokens):
                    score = 50
                else:
                    matched = sum(1 for tok in tokens if tok in row["_norm"])
                    if matched == 0 or (len(tokens) > 2 and matched < len(tokens) - 1):
                        continue
                    score = matched
            results.append((score, 0 if row["is_extended"] else 1, row))

    results.sort(key=lambda x: (-x[0], x[1], x[2]["iid"]))
    out = []
    for _, _, r in results[: max(1, min(int(limit or 30), 200))]:
        out.append(
            {
                "grade": r["grade"],
                "chuong": r["chuong"],
                "bai": r["bai"],
                "iid": r["iid"],
                "name": r["name"],
                "is_deprecated": False,
                "is_extended": r["is_extended"],
            }
        )
    return out


def get_kct_by_iid(iid, grade=None):
    iid = str(iid or "").strip()
    if not iid:
        return None
    with _kct_lock:
        grades = [grade] if grade in (7, 8, 9) else [7, 8, 9]
        for g in grades:
            for r in _kct_db.get(g, []):
                if r["iid"] == iid:
                    return {
                        "grade": r["grade"],
                        "chuong": r["chuong"],
                        "bai": r["bai"],
                        "iid": r["iid"],
                        "name": r["name"],
                        "is_deprecated": False,
                        "is_extended": r["is_extended"],
                    }
    return None


# ==========================================
# HISTORY & IMAGE BACKUP MANAGEMENT
# ==========================================
_history_lock = threading.Lock()
current_history_txt = None
current_history_json = None
current_backup_dir = None
current_batch_start_time = 0.0
current_session_data = None


def format_duration(seconds):
    hours = int(seconds // 3600)
    minutes = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    parts = []
    if hours > 0:
        parts.append(f"{hours} giờ")
    if minutes > 0 or hours > 0:
        parts.append(f"{minutes} phút")
    parts.append(f"{secs} giây")
    return " ".join(parts)


def compute_summary(items, total_planned=0):
    moi_khoi_tao = 0
    da_bien_tap = 0
    loai = 0
    co_ghi_chu_ctv = 0
    applied_ok = 0
    failed = 0

    for it in items:
        st_code = str(it.get("status_code") or "").strip()
        st_label = str(it.get("status") or "").strip().lower()
        apply_ok = it.get("apply_ok")

        if st_code == "completed_editing" or "đã biên tập" in st_label:
            da_bien_tap += 1
        elif st_code == "rejected" or st_label == "loại":
            loai += 1
        elif st_code == "editing" or "mới khởi tạo" in st_label:
            moi_khoi_tao += 1

        ctv_note = str(it.get("ctv_note") or "").strip()
        if ctv_note and ctv_note.upper() not in ("KHÔNG", "KHONG", "NONE", "N/A"):
            co_ghi_chu_ctv += 1

        if apply_ok is True:
            applied_ok += 1
        elif apply_ok is False:
            failed += 1

    processed = len(items)
    khong_bi_loai = moi_khoi_tao + da_bien_tap
    return {
        "total_planned": int(total_planned or processed),
        "processed": processed,
        "moi_khoi_tao": moi_khoi_tao,
        "da_bien_tap": da_bien_tap,
        "loai": loai,
        "khong_bi_loai": khong_bi_loai,
        "co_ghi_chu_ctv": co_ghi_chu_ctv,
        "applied_ok": applied_ok,
        "failed": failed,
    }


def _save_session_json_locked():
    if not current_history_json or current_session_data is None:
        return
    with open(current_history_json, "w", encoding="utf-8") as f:
        json.dump(current_session_data, f, ensure_ascii=False, indent=2)


def create_history_file(total_ids, custom_filename=None, grade="", mode="dry_run"):
    global current_history_txt, current_history_json, current_backup_dir
    global current_batch_start_time, current_session_data

    with _history_lock:
        current_batch_start_time = time.time()
        if custom_filename and custom_filename.strip():
            base = os.path.basename(custom_filename.strip())
            base = re.sub(r"\.(txt|json)$", "", base, flags=re.IGNORECASE)
            base = re.sub(r'[<>:"/\\|?*]+', "_", base).strip() or f"KiID_{time.strftime('%d-%m-%Y_%Hh%Mm%Ss')}"
        else:
            base = f"KiID_{time.strftime('%d-%m-%Y_%Hh%Mm%Ss')}"

        txt_path = os.path.join(HISTORY_DIR, f"{base}.txt")
        json_path = os.path.join(HISTORY_DIR, f"{base}.json")
        backup_dir = os.path.join(HISTORY_DIR, f"{base}_backups")
        os.makedirs(backup_dir, exist_ok=True)

        current_history_txt = txt_path
        current_history_json = json_path
        current_backup_dir = backup_dir

        started_at = time.strftime("%d/%m/%Y %H:%M:%S")
        current_session_data = {
            "version": 1,
            "filename": f"{base}.json",
            "txt_filename": f"{base}.txt",
            "backup_folder": os.path.basename(backup_dir),
            "grade": str(grade or ""),
            "mode": str(mode or "dry_run"),
            "started_at": started_at,
            "finished_at": "",
            "duration_str": "",
            "finalized": False,
            "reason": "",
            "unfinished_ids": [],
            "summary": compute_summary([], total_ids),
            "items": [],
        }
        _save_session_json_locked()

        with open(txt_path, "w", encoding="utf-8") as f:
            f.write("=" * 48 + "\n")
            f.write(f"PHIẾU PHÂN LOẠI KIID - {started_at}\n")
            f.write(f"Khối lớp: {grade or 'Tự chọn'} | Chế độ: {mode} | Tổng: {total_ids} ID\n")
            f.write("=" * 48 + "\n\n")

        log(f"Đã tạo history KiID: {txt_path}", "INFO")
        return {
            "txt_file": txt_path,
            "json_file": json_path,
            "filename": f"{base}.json",
            "backup_folder": os.path.basename(backup_dir),
        }


def save_backup_image(stt, question_id, img_data_url, backup_dir=None):
    target_dir = backup_dir or current_backup_dir
    if not question_id or not img_data_url or not target_dir:
        return None
    try:
        os.makedirs(target_dir, exist_ok=True)
        b64_part = img_data_url.split(",", 1)[1] if "," in img_data_url else img_data_url
        img_bytes = base64.b64decode(b64_part)
        prefix = f"{int(stt):03d}_" if stt else ""
        safe_id = re.sub(r"[^a-zA-Z0-9_-]", "_", str(question_id))
        img_path = os.path.join(target_dir, f"{prefix}{safe_id}.png")
        with open(img_path, "wb") as f:
            f.write(img_bytes)
        return os.path.basename(img_path)
    except Exception as e:
        log(f"Lỗi lưu ảnh backup ID {question_id}: {e}", "WARN")
        return None


def append_history_entry(entry_data):
    global current_session_data
    with _history_lock:
        if current_session_data is None:
            create_history_file(1)

        stt = int(entry_data.get("stt") or (len(current_session_data["items"]) + 1))
        qid = str(entry_data.get("id") or "").strip()
        parsed = entry_data.get("parsed") or {}
        apply_ok = entry_data.get("apply_ok", None)
        apply_message = str(entry_data.get("apply_message") or "").strip()
        raw_output = str(entry_data.get("raw_output") or "")
        image_b64 = str(entry_data.get("image") or "")

        img_file = ""
        if image_b64:
            saved = save_backup_image(stt, qid, image_b64)
            if saved:
                img_file = saved

        item = {
            "stt": stt,
            "id": qid,
            "status": str(parsed.get("status") or entry_data.get("status") or "Không rõ"),
            "status_code": str(parsed.get("statusCode") or parsed.get("status_code") or ""),
            "difficulty": str(parsed.get("difficulty") or ""),
            "current_type": str(parsed.get("currentType") or parsed.get("current_type") or ""),
            "kct_iid": str(parsed.get("kctIid") or parsed.get("kct_iid") or ""),
            "kct_iid_backup": str(parsed.get("kctIidBackup") or parsed.get("kct_iid_backup") or ""),
            "kct_name": str(parsed.get("kctName") or parsed.get("kct_name") or ""),
            "convert_type": str(parsed.get("convertType") or parsed.get("convert_type") or ""),
            "ctv_note": str(parsed.get("ctvNote") or parsed.get("ctv_note") or ""),
            "reject_reason": str(parsed.get("rejectReason") or parsed.get("reject_reason") or ""),
            "summary_note": str(parsed.get("summary") or ""),
            "apply_ok": apply_ok,
            "apply_message": apply_message,
            "image_file": img_file,
            "raw_output": raw_output,
            "timestamp": time.strftime("%H:%M:%S"),
        }

        existing_idx = next((i for i, x in enumerate(current_session_data["items"]) if x.get("id") == qid and qid), -1)
        if existing_idx >= 0:
            if not item["image_file"] and current_session_data["items"][existing_idx].get("image_file"):
                item["image_file"] = current_session_data["items"][existing_idx]["image_file"]
            current_session_data["items"][existing_idx] = item
        else:
            current_session_data["items"].append(item)

        current_session_data["summary"] = compute_summary(
            current_session_data["items"],
            current_session_data["summary"].get("total_planned", 0),
        )
        _save_session_json_locked()

        if current_history_txt:
            apply_str = "Dry-Run (chưa đẩy LMS)" if apply_ok is None else ("ĐÃ ÁP DỤNG LMS" if apply_ok else f"LỖI LMS: {apply_message}")
            with open(current_history_txt, "a", encoding="utf-8") as f:
                f.write(f"--- Câu #{stt} | ID: {qid} | {item['status']} | {apply_str} ---\n")
                f.write(f"Độ khó: {item['difficulty'] or 'N/A'} | Dạng hiện tại: {item['current_type'] or 'N/A'}\n")
                f.write(f"KCT IID: {item['kct_iid'] or 'NONE'}")
                if item["kct_iid_backup"] and item["kct_iid_backup"] != "NONE":
                    f.write(f" (Backup đầu 3: {item['kct_iid_backup']})")
                f.write(f" | {item['kct_name'] or 'NONE'}\n")
                if item["ctv_note"] and item["ctv_note"] != "KHÔNG":
                    f.write(f"Ghi chú CTV: {item['ctv_note']}\n")
                if item["reject_reason"] and item["reject_reason"] != "NONE":
                    f.write(f"Lý do loại: {item['reject_reason']}\n")
                if item["summary_note"]:
                    f.write(f"Giải thích: {item['summary_note']}\n")
                if apply_message and apply_ok is False:
                    f.write(f"Chi tiết lỗi: {apply_message}\n")
                f.write("\n")

        return current_session_data["summary"]


def finalize_history(reason="completed", unfinished_ids=None):
    with _history_lock:
        if current_session_data is None:
            return None
        total_secs = time.time() - current_batch_start_time if current_batch_start_time > 0 else 0
        duration_str = format_duration(total_secs)
        finished_at = time.strftime("%d/%m/%Y %H:%M:%S")
        summary = compute_summary(
            current_session_data["items"],
            current_session_data["summary"].get("total_planned", 0),
        )
        clean_unfinished = [str(x).strip() for x in (unfinished_ids or []) if str(x).strip()]

        current_session_data["finalized"] = True
        current_session_data["reason"] = str(reason or "completed")
        current_session_data["finished_at"] = finished_at
        current_session_data["duration_str"] = duration_str
        current_session_data["unfinished_ids"] = clean_unfinished
        current_session_data["summary"] = summary
        _save_session_json_locked()

        if current_history_txt:
            with open(current_history_txt, "a", encoding="utf-8") as f:
                f.write("\n" + "=" * 48 + "\n")
                f.write(f"TỔNG KẾT PHÂN LOẠI KIID ({reason.upper()}) - {finished_at}\n")
                f.write(f"Tổng số câu đã phân loại : {summary['processed']} / {summary['total_planned']}\n")
                f.write(f"Số câu BỊ LOẠI (Loại)    : {summary['loai']}\n")
                f.write(f"Số câu KHÔNG BỊ LOẠI     : {summary['khong_bi_loai']} (Mới khởi tạo: {summary['moi_khoi_tao']} | Đã biên tập: {summary['da_bien_tap']})\n")
                f.write(f"Số câu có ghi chú CTV    : {summary['co_ghi_chu_ctv']}\n")
                f.write(f"Số câu lỗi / chưa xong   : {len(clean_unfinished)}\n")
                f.write(f"Tổng thời gian thực hiện : {duration_str}\n")
                if clean_unfinished:
                    f.write("-" * 48 + "\n")
                    f.write("DANH SÁCH ID CHƯA HOÀN THÀNH / LỖI:\n")
                    for uid in clean_unfinished:
                        f.write(f"  - {uid}\n")
                f.write("=" * 48 + "\n")

        log(
            f"Tổng kết KiID: Phân loại {summary['processed']} | Bị loại: {summary['loai']} | Không bị loại: {summary['khong_bi_loai']}",
            "OK",
        )
        return current_session_data


def _resolve_history_json_path(file_param):
    raw = str(file_param or "").strip().replace("\\", "/")
    if not raw or ".." in raw.split("/"):
        return None, False
    if raw.startswith("Done/"):
        base = os.path.basename(raw[5:])
        if not base.endswith(".json"):
            return None, True
        return os.path.join(DONE_DIR, base), True
    base = os.path.basename(raw)
    if not base.endswith(".json"):
        return None, False
    return os.path.join(HISTORY_DIR, base), False


def _resolve_backup_folder(backup_folder):
    if not backup_folder or not str(backup_folder).strip():
        return None
    name = os.path.basename(str(backup_folder).strip())
    for cand in (
        os.path.join(HISTORY_DIR, name),
        os.path.join(HISTORY_DIR, f"{name}_backups"),
        os.path.join(DONE_DIR, name),
        os.path.join(DONE_DIR, f"{name}_backups"),
    ):
        if os.path.isdir(cand):
            return cand
    return None


def find_backup_image_bytes(backup_folder, question_id):
    folder_path = _resolve_backup_folder(backup_folder)
    if not folder_path or not question_id:
        return None
    qid_str = str(question_id).strip()
    try:
        for fname in os.listdir(folder_path):
            if fname.lower().endswith(".png") and qid_str in fname:
                with open(os.path.join(folder_path, fname), "rb") as f:
                    return f.read()
    except Exception:
        pass
    return None


# ==========================================
# WORKER HUB (CHROME EXTENSION WEBSOCKET)
# ==========================================
class WorkerHub:
    STALE_SECONDS = 25.0

    def __init__(self):
        self._lock = threading.Lock()
        self._workers = {}
        self._jobs = {}
        self._lms_exec_lock = threading.Lock()
        self._ext_conn = None

    def set_ext_connection(self, conn_id, send_fn):
        with self._lock:
            self._ext_conn = {"id": conn_id, "send": send_fn, "last_seen": time.time()}
        log(f"Chrome Extension KiID Bridge đã kết nối WebSocket (:{PORT}/ws)", "OK")

    def clear_ext_connection(self, conn_id):
        with self._lock:
            if self._ext_conn and self._ext_conn.get("id") == conn_id:
                self._ext_conn = None
                self._workers.clear()
                log("Chrome Extension KiID Bridge đã ngắt kết nối WebSocket", "WARN")

    def touch_ext_connection(self, conn_id):
        with self._lock:
            if self._ext_conn and self._ext_conn.get("id") == conn_id:
                now = time.time()
                self._ext_conn["last_seen"] = now
                for w in self._workers.values():
                    w["last_seen"] = now

    def sync_ext_tabs(self, conn_id, lms_tabs, gemini_tabs):
        now = time.time()
        with self._lock:
            if not self._ext_conn or self._ext_conn.get("id") != conn_id:
                return
            self._ext_conn["last_seen"] = now
            desired = {}
            for idx, t in enumerate(lms_tabs or [], 1):
                cid = int(t.get("chrome_tab_id"))
                tid = f"ext_lms_{cid}"
                desired[tid] = ("lms", idx, cid, t.get("url", ""), t.get("title", ""))
            for idx, t in enumerate(gemini_tabs or [], 1):
                cid = int(t.get("chrome_tab_id"))
                tid = f"ext_gem_{cid}"
                desired[tid] = ("gemini", idx, cid, t.get("url", ""), t.get("title", ""))

            for tid in [k for k in list(self._workers.keys()) if k not in desired]:
                self._workers.pop(tid, None)

            for tid, (role, slot_idx, cid, url, title) in desired.items():
                w = self._workers.get(tid)
                if not w:
                    self._workers[tid] = {
                        "tab_id": tid,
                        "role": role,
                        "slot": slot_idx,
                        "chrome_tab_id": cid,
                        "is_ext": True,
                        "state": "idle",
                        "status_text": "Extension sẵn sàng",
                        "current_id": "",
                        "url": url,
                        "title": title,
                        "last_seen": now,
                    }
                    log(f"Phát hiện tab {role.upper()} #{slot_idx} (tab {cid})", "OK")
                else:
                    w["slot"] = slot_idx
                    w["url"] = url
                    w["title"] = title
                    w["last_seen"] = now

    def heartbeat(self, tab_id, state=None, status_text=None, current_id=None):
        with self._lock:
            w = self._workers.get(tab_id)
            if not w:
                return False
            w["last_seen"] = time.time()
            if state is not None:
                w["state"] = state
            if status_text is not None:
                w["status_text"] = status_text
            if current_id is not None:
                w["current_id"] = current_id
            return True

    def complete_job(self, tab_id, session_id, ok=True, data=None, error=None):
        with self._lock:
            w = self._workers.get(tab_id)
            if w:
                w["last_seen"] = time.time()
                w["state"] = "idle"
                w["current_id"] = ""
                w["status_text"] = "Sẵn sàng" if ok else f"Lỗi: {error or 'unknown'}"
            job = self._jobs.get(session_id)
            if job:
                job["result"] = {"ok": bool(ok), "data": data or {}, "error": error or ""}
                job["event"].set()
                return True
            return False

    def abort_all(self):
        ext_send = None
        with self._lock:
            if self._ext_conn:
                ext_send = self._ext_conn.get("send")
            for job in self._jobs.values():
                job["result"] = {"ok": False, "data": {}, "error": "Đã bị dừng khẩn cấp bởi người dùng!"}
                job["event"].set()
        if ext_send:
            try:
                ext_send({"type": "abort"})
            except Exception:
                pass

    def get_status_snapshot(self):
        with self._lock:
            now = time.time()
            lms_list = []
            gemini_list = []
            for w in sorted(self._workers.values(), key=lambda x: (x["slot"], -x["last_seen"])):
                item = {
                    "tab_id": w["tab_id"],
                    "chrome_tab_id": w["chrome_tab_id"],
                    "role": w["role"],
                    "slot": w["slot"],
                    "state": w["state"],
                    "status_text": w["status_text"],
                    "current_id": w["current_id"],
                    "age_sec": round(now - w["last_seen"], 1),
                    "url": w["url"],
                    "title": w.get("title", ""),
                }
                if w["role"] == "lms":
                    lms_list.append(item)
                elif w["role"] == "gemini":
                    gemini_list.append(item)
            ext_alive = bool(self._ext_conn and (now - self._ext_conn.get("last_seen", 0) < 35.0))
            return {
                "port": PORT,
                "lms": lms_list,
                "gemini": gemini_list,
                "ext_connected": ext_alive,
                "stop_flag": STOP_FLAG,
            }

    def run_command(self, role, action, payload=None, target_tab_id=None, timeout=180.0, use_lms_mutex=False):
        if use_lms_mutex and role == "lms":
            with self._lms_exec_lock:
                return self._run_command_inner(role, action, payload, target_tab_id, timeout)
        return self._run_command_inner(role, action, payload, target_tab_id, timeout)

    def _run_command_inner(self, role, action, payload, target_tab_id, timeout):
        session_id = uuid.uuid4().hex
        evt = threading.Event()
        with self._lock:
            if not self._ext_conn:
                raise RuntimeError(f"Chưa kết nối Chrome Extension KiID Bridge (cổng {PORT})!")
            target = None
            if target_tab_id:
                cand = self._workers.get(target_tab_id)
                if cand and cand["role"] == role:
                    target = cand
            else:
                candidates = [w for w in self._workers.values() if w["role"] == role]
                idle_cands = [w for w in candidates if w["state"] == "idle"]
                pool = idle_cands if idle_cands else candidates
                if pool:
                    pool.sort(key=lambda x: (x["slot"], -x["last_seen"]))
                    target = pool[0]

            if not target:
                raise RuntimeError(f"Chưa thấy tab {role.upper()} nào mở trên trình duyệt!")

            chosen_tab_id = target["tab_id"]
            self._jobs[session_id] = {"event": evt, "result": None, "tab_id": chosen_tab_id}
            target["state"] = "busy"
            target["status_text"] = f"Đang chạy: {action}"
            send_fn = self._ext_conn["send"]
            msg_obj = {
                "type": "command",
                "session": session_id,
                "tab_id": chosen_tab_id,
                "chrome_tab_id": target.get("chrome_tab_id"),
                "role": role,
                "action": action,
                "payload": payload or {},
            }

        try:
            send_fn(msg_obj)
        except Exception as ex:
            with self._lock:
                self._jobs.pop(session_id, None)
                w = self._workers.get(chosen_tab_id)
                if w:
                    w["state"] = "idle"
            raise RuntimeError(f"Lỗi gửi lệnh tới Chrome Extension: {ex}")

        deadline = time.time() + float(timeout)
        try:
            while not evt.is_set():
                if STOP_FLAG:
                    raise RuntimeError("Đã bị dừng bởi người dùng!")
                if time.time() >= deadline:
                    raise TimeoutError(f"Timeout {int(timeout)}s khi chờ {role.upper()} xử lý '{action}'")
                evt.wait(0.25)

            with self._lock:
                res = self._jobs.get(session_id, {}).get("result")

            if not res or not res.get("ok"):
                err = (res or {}).get("error") or f"Worker {role.upper()} trả về lỗi không xác định"
                raise RuntimeError(err)
            return res.get("data", {})
        finally:
            with self._lock:
                self._jobs.pop(session_id, None)
                w = self._workers.get(chosen_tab_id)
                if w and w["state"] == "busy":
                    w["state"] = "idle"
                    w["current_id"] = ""


HUB = WorkerHub()


# ==========================================
# PURE PYTHON WEBSOCKET HELPERS
# ==========================================
def _ws_recv_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            return None
        buf.extend(chunk)
    return bytes(buf)


def _ws_read_frame(sock):
    hdr = _ws_recv_exact(sock, 2)
    if not hdr:
        return None
    b1, b2 = hdr[0], hdr[1]
    fin = (b1 & 0x80) != 0
    opcode = b1 & 0x0F
    masked = (b2 & 0x80) != 0
    length = b2 & 0x7F
    if length == 126:
        ext = _ws_recv_exact(sock, 2)
        if not ext:
            return None
        length = struct.unpack("!H", ext)[0]
    elif length == 127:
        ext = _ws_recv_exact(sock, 8)
        if not ext:
            return None
        length = struct.unpack("!Q", ext)[0]
    mask_key = _ws_recv_exact(sock, 4) if masked else None
    if masked and not mask_key:
        return None
    payload = _ws_recv_exact(sock, length) if length > 0 else b""
    if payload is None:
        return None
    if masked and length > 0:
        payload = bytes(payload[i] ^ mask_key[i & 3] for i in range(length))
    return fin, opcode, payload


def _ws_send_frame(sock, send_lock, opcode, data_bytes):
    n = len(data_bytes)
    header = bytearray([0x80 | (opcode & 0x0F)])
    if n < 126:
        header.append(n)
    elif n <= 0xFFFF:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    frame = bytes(header) + data_bytes
    with send_lock:
        sock.sendall(frame)


# ==========================================
# HTTP + WEBSOCKET SERVER HANDLER
# ==========================================
class KiIDHandler(BaseHTTPRequestHandler):
    def _send_cors_headers(self, content_type="application/json; charset=utf-8", status_code=200):
        self.send_response(status_code)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Requested-With")
        self.send_header("Cache-Control", "no-store")
        if content_type:
            self.send_header("Content-Type", content_type)
        self.end_headers()

    def _read_json(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _write_json(self, obj, status_code=200):
        self._send_cors_headers("application/json; charset=utf-8", status_code=status_code)
        self.wfile.write(json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _serve_file(self, filepath, content_type):
        if not os.path.exists(filepath):
            self.send_response(404)
            self.end_headers()
            return
        with open(filepath, "rb") as f:
            data = f.read()
        self._send_cors_headers(content_type)
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send_cors_headers(None)

    def _handle_websocket(self):
        key = (self.headers.get("Sec-WebSocket-Key") or "").strip()
        if not key:
            self.send_response(400)
            self.end_headers()
            return
        accept = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        resp = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        ).encode("ascii")
        self.wfile.write(resp)
        self.wfile.flush()
        self.close_connection = True

        sock = self.connection
        sock.settimeout(15.0)
        send_lock = threading.Lock()
        conn_id = uuid.uuid4().hex

        def send_json(obj):
            _ws_send_frame(sock, send_lock, 0x1, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

        HUB.set_ext_connection(conn_id, send_json)
        frag_buf = bytearray()
        frag_opcode = 0x1
        last_rx = time.time()
        try:
            while True:
                try:
                    frame = _ws_read_frame(sock)
                except socket.timeout:
                    if time.time() - last_rx > 35.0:
                        _ws_send_frame(sock, send_lock, 0x9, b"hb")
                    if time.time() - last_rx > 55.0:
                        break
                    continue
                if frame is None:
                    break
                last_rx = time.time()
                fin, opcode, payload = frame
                if opcode == 0x8:
                    try:
                        _ws_send_frame(sock, send_lock, 0x8, b"")
                    except Exception:
                        pass
                    break
                if opcode == 0x9:
                    _ws_send_frame(sock, send_lock, 0xA, payload)
                    continue
                if opcode == 0xA:
                    HUB.touch_ext_connection(conn_id)
                    continue
                if opcode in (0x1, 0x2):
                    frag_opcode = opcode
                    frag_buf.clear()
                    frag_buf.extend(payload)
                elif opcode == 0x0:
                    frag_buf.extend(payload)
                else:
                    continue

                if not fin:
                    continue
                if frag_opcode != 0x1:
                    frag_buf.clear()
                    continue

                raw_txt = bytes(frag_buf).decode("utf-8", errors="replace")
                frag_buf.clear()
                try:
                    msg = json.loads(raw_txt)
                except Exception:
                    continue

                mtype = msg.get("type")
                if mtype == "ping":
                    HUB.touch_ext_connection(conn_id)
                    send_json({
                        "type": "pong",
                        "stop_flag": STOP_FLAG,
                        "discord_webhook_url": DISCORD_WEBHOOK_URL,
                    })
                elif mtype == "tabs_sync":
                    HUB.sync_ext_tabs(conn_id, msg.get("lms", []), msg.get("gemini", []))
                elif mtype == "heartbeat":
                    HUB.heartbeat(
                        msg.get("tab_id", ""),
                        state=msg.get("state"),
                        status_text=msg.get("status_text"),
                        current_id=msg.get("current_id"),
                    )
                elif mtype == "log":
                    role = str(msg.get("role") or "EXT").upper()
                    text = str(msg.get("message") or "").strip()
                    lvl = str(msg.get("level") or "INFO").upper()
                    if text:
                        log(f"[{role}] {text}", lvl)
                elif mtype == "done":
                    HUB.complete_job(
                        tab_id=msg.get("tab_id", ""),
                        session_id=msg.get("session", ""),
                        ok=msg.get("ok", False),
                        data=msg.get("data", {}),
                        error=msg.get("error", ""),
                    )
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            HUB.clear_ext_connection(conn_id)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        params = parse_qs(parsed.query)

        if path == "/ws" and "websocket" in (self.headers.get("Upgrade") or "").lower():
            self._handle_websocket()
            return

        if path in ("/", "/dashboard.html", "/index.html"):
            self._serve_file(os.path.join(BASE_DIR, "dashboard.html"), "text/html; charset=utf-8")
            return

        if path in ("/data_processor", "/data_processor.html"):
            self._serve_file(os.path.join(BASE_DIR, "data_processor.html"), "text/html; charset=utf-8")
            return

        if path in ("/api/status", "/workers/status"):
            self._write_json(HUB.get_status_snapshot())
            return

        if path in ("/api/logs", "/logs"):
            try:
                after_id = int(params.get("after", [0])[0])
            except Exception:
                after_id = 0
            with _log_lock:
                new_logs = [entry for entry in _log_buffer if entry["id"] > after_id]
            self._write_json({"logs": new_logs})
            return

        if path == "/api/kct/search":
            grade_raw = params.get("grade", [""])[0]
            try:
                grade = int(grade_raw) if grade_raw else None
            except Exception:
                grade = None
            q = params.get("q", [""])[0]
            try:
                limit = int(params.get("limit", [30])[0])
            except Exception:
                limit = 30
            self._write_json({"ok": True, "items": search_kct(grade=grade, query=q, limit=limit)})
            return

        if path == "/api/kct/get":
            iid = params.get("iid", [""])[0]
            grade_raw = params.get("grade", [""])[0]
            try:
                grade = int(grade_raw) if grade_raw else None
            except Exception:
                grade = None
            item = get_kct_by_iid(iid, grade=grade)
            self._write_json({"ok": bool(item), "item": item})
            return

        if path == "/api/dom_dump":
            if not os.path.exists(DOM_DUMP_PATH):
                self._write_json({"ok": True, "exists": False, "path": DOM_DUMP_PATH, "content": ""})
                return
            with open(DOM_DUMP_PATH, "r", encoding="utf-8") as f:
                content = f.read()
            self._write_json({"ok": True, "exists": True, "path": DOM_DUMP_PATH, "content": content})
            return

        if path == "/api/history/list":
            scope = str(params.get("scope", ["active"])[0] or "active").lower()
            entries = []
            try:
                dirs_to_scan = []
                if scope in ("active", "all"):
                    dirs_to_scan.append((HISTORY_DIR, "", False))
                if scope in ("done", "all"):
                    dirs_to_scan.append((DONE_DIR, "Done/", True))

                raw_files = []
                for dpath, prefix, in_done in dirs_to_scan:
                    if not os.path.isdir(dpath):
                        continue
                    for fn in os.listdir(dpath):
                        if fn.endswith(".json"):
                            fp = os.path.join(dpath, fn)
                            raw_files.append((os.path.getmtime(fp), fp, prefix + fn, in_done))

                raw_files.sort(key=lambda x: x[0], reverse=True)
                for _, fp, rel_fn, in_done in raw_files:
                    try:
                        with open(fp, "r", encoding="utf-8") as f:
                            data = json.load(f)
                        entries.append(
                            {
                                "filename": rel_fn,
                                "in_done": in_done,
                                "txt_filename": data.get("txt_filename", ""),
                                "backup_folder": data.get("backup_folder", ""),
                                "grade": data.get("grade", ""),
                                "mode": data.get("mode", ""),
                                "started_at": data.get("started_at", ""),
                                "finished_at": data.get("finished_at", ""),
                                "duration_str": data.get("duration_str", ""),
                                "finalized": bool(data.get("finalized", False)),
                                "summary": data.get("summary", {}),
                            }
                        )
                    except Exception:
                        pass
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)})
                return
            self._write_json({"ok": True, "files": entries})
            return

        if path == "/api/history/read":
            raw_file = params.get("file", [""])[0].strip()
            fp, in_done = _resolve_history_json_path(raw_file)
            if not fp or not os.path.exists(fp):
                self._write_json({"ok": False, "error": "Không tìm thấy file"}, status_code=404 if fp else 400)
                return
            try:
                with open(fp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                data["filename"] = ("Done/" if in_done else "") + os.path.basename(fp)
                data["in_done"] = in_done
                base_dir = os.path.dirname(fp)
                txt_fn = data.get("txt_filename") or re.sub(r"\.json$", ".txt", os.path.basename(fp), flags=re.IGNORECASE)
                txt_fp = os.path.join(base_dir, os.path.basename(txt_fn))
                txt_content = ""
                if os.path.exists(txt_fp):
                    with open(txt_fp, "r", encoding="utf-8") as tf:
                        txt_content = tf.read()
                self._write_json({"ok": True, "session": data, "txt_content": txt_content})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/history/image":
            folder = params.get("folder", [""])[0]
            qid = params.get("id", [""])[0]
            img_bytes = find_backup_image_bytes(folder, qid)
            if not img_bytes:
                self.send_response(404)
                self.end_headers()
                return
            self._send_cors_headers("image/png")
            self.wfile.write(img_bytes)
            return

        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        global STOP_FLAG
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/stop":
            STOP_FLAG = True
            HUB.abort_all()
            log("Đã nhận lệnh DỪNG KHẨN CẤP!", "WARN")
            self._write_json({"ok": True, "status": "success", "message": "Đã dừng tất cả tiến trình."})
            return

        if path == "/api/dom_dump":
            try:
                data = self._read_json()
                section = str(data.get("section") or "SCAN").strip()
                url = str(data.get("url") or "").strip()
                content = str(data.get("content") or "")
                mode = str(data.get("mode") or "append").lower()
                header = (
                    f"\n{'=' * 60}\n"
                    f"=== KIID DOM DUMP [{section}] - {time.strftime('%H:%M:%S %d/%m/%Y')} ===\n"
                    f"URL: {url}\n"
                    f"{'=' * 60}\n"
                )
                file_mode = "w" if mode == "overwrite" else "a"
                with open(DOM_DUMP_PATH, file_mode, encoding="utf-8") as f:
                    f.write(header + content.rstrip() + "\n")
                log(f"Đã lưu DOM dump [{section}] -> {DOM_DUMP_PATH}", "OK")
                self._write_json({"ok": True, "path": DOM_DUMP_PATH, "size": os.path.getsize(DOM_DUMP_PATH)})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/history/init":
            STOP_FLAG = False
            try:
                data = self._read_json()
                total_ids = int(data.get("total_ids", 0))
                custom_filename = str(data.get("custom_filename") or "").strip()
                grade = data.get("grade", "")
                mode = data.get("mode", "dry_run")
                gemini_tabs = int(data.get("gemini_tabs", 1) or 1)
                skip_discord = bool(data.get("skip_discord", False))
                info = create_history_file(total_ids, custom_filename, grade=grade, mode=mode)
                if not skip_discord:
                    discord_msg = (
                        "**== BAT DAU PHIEN KIID ==**\n"
                        "```\n"
                        f"Thoi gian : {time.strftime('%d/%m/%Y %H:%M:%S')}\n"
                        f"So luong  : {total_ids} ID\n"
                        f"Khoi lop  : {grade or 'Tu chon'}\n"
                        f"Che do    : {mode}\n"
                        f"Kho/File  : {custom_filename or info['filename']}\n"
                        f"Gemini tab: {gemini_tabs}\n"
                        "```"
                    )
                    send_discord(discord_msg)
                self._write_json({"ok": True, **info})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/batch_item_start":
            try:
                data = self._read_json()
                stt = int(data.get("stt", 0) or 0)
                qid = str(data.get("id") or "").strip()
                total = int(data.get("total", 0) or 0)
                slot_label = str(data.get("slot_label") or "").strip()
                skip_discord = bool(data.get("skip_discord", False))
                if not skip_discord:
                    prefix = f" ({slot_label})" if slot_label else ""
                    send_discord(
                        f"**[{stt}/{total}]{prefix} Dang xu li cau {stt} - {qid}** ({time.strftime('%H:%M:%S')})"
                    )
                self._write_json({"ok": True})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/history/save_capture":
            try:
                data = self._read_json()
                qid = str(data.get("id") or "").strip()
                stt = int(data.get("stt") or 0)
                img_b64 = str(data.get("image") or "")
                saved = save_backup_image(stt, qid, img_b64)
                self._write_json({"ok": True, "image_file": saved or ""})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/history/append":
            try:
                data = self._read_json()
                summary = append_history_entry(data)
                skip_discord = bool(data.get("skip_discord", False))
                if not skip_discord:
                    stt = int(data.get("stt") or summary.get("processed", 0))
                    qid = str(data.get("id") or "").strip()
                    parsed = data.get("parsed") or {}
                    status = str(parsed.get("status") or data.get("status") or "Không rõ")
                    difficulty = str(parsed.get("difficulty") or "")
                    current_type = str(parsed.get("currentType") or parsed.get("current_type") or "")
                    kct_iid = str(parsed.get("kctIid") or parsed.get("kct_iid") or "")
                    ctv_note = str(parsed.get("ctvNote") or parsed.get("ctv_note") or "").strip()
                    reject_reason = str(parsed.get("rejectReason") or parsed.get("reject_reason") or "").strip()
                    apply_ok = data.get("apply_ok", None)
                    apply_message = str(data.get("apply_message") or "").strip()
                    start_time = str(data.get("start_time") or "").strip()
                    end_time = str(data.get("end_time") or "").strip()
                    duration = str(data.get("duration") or "").strip()
                    slot_label = str(data.get("slot_label") or "").strip()

                    apply_str = "Dry-Run" if apply_ok is None else ("Thanh cong" if apply_ok else "THAT BAI")
                    lines = [
                        f"Phan loai  : {status}",
                        f"Do kho/Dang: {difficulty or 'N/A'} | {current_type or 'N/A'}",
                        f"KCT IID    : {kct_iid or 'NONE'}",
                    ]
                    if ctv_note and ctv_note.upper() not in ("KHÔNG", "KHONG", "NONE", "N/A"):
                        lines.append(f"Ghi chu CTV: {ctv_note}")
                    if reject_reason and reject_reason.upper() != "NONE":
                        lines.append(f"Ly do loai : {reject_reason}")
                    lines.append(f"Ap dung LMS: {apply_str}")
                    if apply_ok is False and apply_message:
                        lines.append(f"Loi        : {apply_message}")
                    if start_time:
                        lines.append(f"Bat dau    : {start_time}")
                    if end_time:
                        lines.append(f"Ket thuc   : {end_time}")
                    if duration:
                        lines.append(f"Thoi gian  : {duration}")

                    header_slot = f" ({slot_label})" if slot_label else ""
                    discord_msg = f"**Cau {stt} - {qid}**{header_slot}\n```\n" + "\n".join(lines) + "\n```"
                    send_discord(discord_msg)

                self._write_json({"ok": True, "summary": summary})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/batch_round2_start":
            try:
                data = self._read_json()
                count = int(data.get("count", 0) or 0)
                skip_discord = bool(data.get("skip_discord", False))
                log(f"🔄 Bắt đầu Đợt 2 (ReEdit): {count} câu lỗi...", "WARN")
                if not skip_discord:
                    discord_msg = (
                        "**== 🔄 BAT DAU DOT 2 (REEDIT) KIID ==**\n"
                        "```\n"
                        f"So luong  : {count} cau loi\n"
                        f"Thoi gian : {time.strftime('%d/%m/%Y %H:%M:%S')}\n"
                        "```"
                    )
                    send_discord(discord_msg)
                self._write_json({"ok": True})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/history/finalize":
            try:
                data = self._read_json()
                reason = str(data.get("reason") or "completed")
                unfinished_ids = data.get("unfinished_ids") or []
                skip_discord = bool(data.get("skip_discord", False))
                round2_retried = int(data.get("round2_retried", 0) or 0)
                round2_rescued = int(data.get("round2_rescued", 0) or 0)
                sess = finalize_history(reason=reason, unfinished_ids=unfinished_ids)
                email_sent = False
                if sess:
                    sm = sess.get("summary") or {}
                    processed = sm.get("processed", 0)
                    total_planned = sm.get("total_planned", 0)
                    loai = sm.get("loai", 0)
                    khong_bi_loai = sm.get("khong_bi_loai", 0)
                    moi_kt = sm.get("moi_khoi_tao", 0)
                    da_bt = sm.get("da_bien_tap", 0)
                    ctv_cnt = sm.get("co_ghi_chu_ctv", 0)
                    dur_str = sess.get("duration_str", "")
                    fin_unfinished = sess.get("unfinished_ids") or []
                    file_label = sess.get("filename", "")
                    now_hm = time.strftime("%d/%m/%Y %H:%M")
                    now_hms = time.strftime("%d/%m/%Y %H:%M:%S")

                    if reason == "network_loss":
                        status_text = "🚨 MAT KET NOI INTERNET"
                        subject = f"[KiID] 🚨 MẤT MẠNG - {processed}/{total_planned} ID - {now_hm}"
                        body_head = "Quy trình phân loại KiID đã bị HỦY do MẤT MẠNG INTERNET!\n\n"
                    elif reason == "stopped":
                        status_text = "⛔ DA DUNG GIUA CHUNG"
                        subject = f"[KiID] ⛔ ĐÃ DỪNG - {processed}/{total_planned} ID - {now_hm}"
                        body_head = "Quy trình phân loại KiID đã bị DỪNG giữa chừng!\n\n"
                    else:
                        status_text = "🎉 HOAN TAT PHAN LOAI KIID"
                        subject = f"[KiID] 🎉 HOÀN THÀNH - {processed}/{total_planned} ID - {now_hm}"
                        body_head = "Quy trình phân loại tự động KiID đã HOÀN THÀNH!\n\n"

                    failed_list_str = "\n".join(fin_unfinished) if fin_unfinished else "Khong co cau nao chua thanh cong."
                    if not skip_discord:
                        r2_discord_line = (
                            f"Dot 2 (ReEdit): Cuu {round2_rescued}/{round2_retried} cau\n"
                            if round2_retried > 0
                            else ""
                        )
                        discord_msg = (
                            f"**== {status_text} ==**\n"
                            "```\n"
                            f"Kho/File      : {file_label}\n"
                            f"Da phan loai  : {processed}/{total_planned}\n"
                            f"BI LOAI       : {loai}\n"
                            f"KHONG BI LOAI : {khong_bi_loai} (Moi KT: {moi_kt}, Da BT: {da_bt})\n"
                            f"Ghi chu CTV   : {ctv_cnt}\n"
                            f"Chua thanh cong: {len(fin_unfinished)}\n"
                            f"{r2_discord_line}"
                            f"Thoi gian     : {dur_str}\n"
                            f"Hoan thanh    : {now_hms}\n"
                            "```\n"
                            "**Danh sach ID chua thanh cong / loi:**\n"
                            f"```\n{failed_list_str}\n```"
                        )
                        send_discord(discord_msg)

                    r2_mail_line = (
                        f"🔄 Đợt 2 (ReEdit): Cứu thành công {round2_rescued}/{round2_retried} câu\n"
                        if round2_retried > 0
                        else ""
                    )
                    body = (
                        body_head
                        + f"📁 Kho/File: {file_label}\n"
                        + f"📊 Đã phân loại: {processed}/{total_planned}\n"
                        + f"🚫 BỊ LOẠI: {loai}\n"
                        + f"✅ KHÔNG BỊ LOẠI: {khong_bi_loai} (Mới khởi tạo: {moi_kt} | Đã biên tập: {da_bt})\n"
                        + f"📝 Có ghi chú CTV: {ctv_cnt}\n"
                        + f"⚠️ Chưa thành công / Lỗi: {len(fin_unfinished)}\n"
                        + r2_mail_line
                        + f"⏱️ Tổng thời gian: {dur_str}\n"
                        + f"⏰ Thời điểm: {now_hms}\n"
                        + f"\n📄 File history: {current_history_txt}\n"
                    )
                    if fin_unfinished:
                        body += "\n⚠️ DANH SÁCH ID CHƯA THÀNH CÔNG / LỖI:\n" + "\n".join(f"  - {uid}" for uid in fin_unfinished)
                    email_sent = send_gmail_notification(subject, body)

                self._write_json(
                    {
                        "ok": True,
                        "session": sess,
                        "email_sent": email_sent,
                        "failed_ids": sess.get("unfinished_ids", []) if sess else [],
                    }
                )
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/send_emergency_alert":
            try:
                data = self._read_json()
                processed_count = int(data.get("processed_count", 0) or 0)
                remaining_count = int(data.get("remaining_count", 0) or 0)
                skip_discord = bool(data.get("skip_discord", False))
                log("🚨 XỬ LÝ CẢNH BÁO MẤT KẾT NỐI INTERNET...", "WARN")
                now_hms = time.strftime("%d/%m/%Y %H:%M:%S")
                if not skip_discord:
                    discord_msg = (
                        "**🚨 == CẢNH BÁO MẤT KẾT NỐI INTERNET == 🚨**\n"
                        "```\n"
                        "Trang thai : TAM DUNG AN TOAN\n"
                        f"Da xong    : {processed_count} cau\n"
                        f"Con lai    : {remaining_count} cau\n"
                        f"Thoi gian  : {now_hms}\n"
                        "```"
                    )
                    send_discord(discord_msg)
                send_gmail_notification(
                    f"[KiID] 🚨 CẢNH BÁO MẤT MẠNG - {processed_count} xong, {remaining_count} còn lại",
                    f"Phát hiện mất kết nối Internet lúc {now_hms}.\n"
                    f"Đã xong: {processed_count}\nCòn lại: {remaining_count}",
                )
                self._write_json({"ok": True})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/history/update_item":
            try:
                data = self._read_json()
                raw_fn = str(data.get("filename") or "").strip()
                qid = str(data.get("id") or "").strip()
                updates = data.get("updates") or {}
                fp, _ = _resolve_history_json_path(raw_fn)
                if not fp or not os.path.exists(fp):
                    self._write_json({"ok": False, "error": "Không tìm thấy file history"}, status_code=404)
                    return
                with _history_lock:
                    with open(fp, "r", encoding="utf-8") as f:
                        sess = json.load(f)
                    matched = None
                    for item in sess.get("items", []):
                        if str(item.get("id")) == qid:
                            for k in (
                                "status",
                                "status_code",
                                "difficulty",
                                "current_type",
                                "kct_iid",
                                "kct_iid_backup",
                                "kct_name",
                                "convert_type",
                                "ctv_note",
                                "reject_reason",
                                "apply_ok",
                                "apply_message",
                            ):
                                if k in updates:
                                    item[k] = updates[k]
                            matched = item
                            break
                    if not matched:
                        self._write_json({"ok": False, "error": f"Không thấy ID {qid} trong file"}, status_code=404)
                        return
                    sess["summary"] = compute_summary(sess["items"], sess.get("summary", {}).get("total_planned", 0))
                    with open(fp, "w", encoding="utf-8") as f:
                        json.dump(sess, f, ensure_ascii=False, indent=2)
                self._write_json({"ok": True, "item": matched, "summary": sess["summary"]})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/history/move_done":
            try:
                data = self._read_json()
                raw_fn = str(data.get("filename") or "").strip()
                to_done = bool(data.get("to_done", True))
                fp, currently_in_done = _resolve_history_json_path(raw_fn)
                if not fp or not os.path.exists(fp):
                    self._write_json({"ok": False, "error": "Không tìm thấy file history để di chuyển"}, status_code=404)
                    return

                src_dir = os.path.dirname(fp)
                dst_dir = DONE_DIR if to_done else HISTORY_DIR
                base_json = os.path.basename(fp)
                base_name = os.path.splitext(base_json)[0]
                moved = []

                with _history_lock:
                    with open(fp, "r", encoding="utf-8") as f:
                        sess = json.load(f)
                    txt_name = os.path.basename(sess.get("txt_filename") or f"{base_name}.txt")
                    backup_name = os.path.basename(sess.get("backup_folder") or f"{base_name}_backups")

                    if os.path.abspath(src_dir) != os.path.abspath(dst_dir):
                        dst_json = os.path.join(dst_dir, base_json)
                        shutil.move(fp, dst_json)
                        moved.append(base_json)

                        src_txt = os.path.join(src_dir, txt_name)
                        if os.path.exists(src_txt):
                            shutil.move(src_txt, os.path.join(dst_dir, txt_name))
                            moved.append(txt_name)

                        src_bak = os.path.join(src_dir, backup_name)
                        if os.path.isdir(src_bak):
                            dst_bak = os.path.join(dst_dir, backup_name)
                            if os.path.exists(dst_bak):
                                shutil.rmtree(dst_bak)
                            shutil.move(src_bak, dst_bak)
                            moved.append(backup_name)

                new_fn = ("Done/" if to_done else "") + base_json
                log(f"Đã chuyển {base_json} -> {'Done/' if to_done else 'history/'}", "OK")
                self._write_json({"ok": True, "new_filename": new_fn, "moved": moved})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)}, status_code=500)
            return

        if path == "/api/ext/command":
            STOP_FLAG = False
            try:
                data = self._read_json()
                role = str(data.get("role") or "lms").lower()
                action = str(data.get("action") or "").strip()
                payload = data.get("payload") or {}
                target_tab_id = data.get("target_tab_id") or None
                timeout = float(data.get("timeout", 90.0))
                if not action:
                    self._write_json({"ok": False, "error": "Thiếu action"}, status_code=400)
                    return
                res = HUB.run_command(
                    role=role,
                    action=action,
                    payload=payload,
                    target_tab_id=target_tab_id,
                    timeout=timeout,
                    use_lms_mutex=(role == "lms"),
                )
                self._write_json({"ok": True, "data": res})
            except Exception as e:
                self._write_json({"ok": False, "error": str(e)})
            return

        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    prevent_sleep()
    load_kct_db()
    discord_state = "Bật" if DISCORD_WEBHOOK_URL else "Tắt"
    gmail_state = "Bật" if (GMAIL_USER and GMAIL_APP_PASSWORD) else "Tắt"
    log(f"Thông báo: Discord={discord_state} | Gmail={gmail_state}", "INFO")
    server = ThreadingHTTPServer(("127.0.0.1", PORT), KiIDHandler)
    server.daemon_threads = True
    log(f"KiID Server chạy tại http://127.0.0.1:{PORT}/", "OK")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        allow_sleep()
        server.server_close()
