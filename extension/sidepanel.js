'use strict';

(() => {
    const API_BASE = 'http://127.0.0.1:5066';
    const STORAGE_GRADE = 'kiid_grade_v1';
    const STORAGE_PROMPT = 'kiid_prompt_v1';
    const STORAGE_GEM_TABS = 'kiid_gem_tabs_v1';
    const STORAGE_THEME = 'kiid_theme_v1';
    const STORAGE_MODE = 'kiid_run_mode_v1';
    const STORAGE_FLOW_HL = 'kiid_flow_highlight_v1';
    const STORAGE_AUTO_RETRY = 'kiid_auto_retry_v1';

    let currentGrade = parseInt(localStorage.getItem(STORAGE_GRADE) || '8', 10);
    if (![7, 8, 9].includes(currentGrade)) currentGrade = 8;

    let geminiTabCount = parseInt(localStorage.getItem(STORAGE_GEM_TABS) || '1', 10);
    if (![1, 2, 3].includes(geminiTabCount)) geminiTabCount = 1;

    let batchRunning = false;
    let stopRequested = false;
    let lastExtLogId = 0;

    const el = (id) => document.getElementById(id);

    function buildDefaultPrompt(grade) {
        return `Lớp ${grade} - @kiid-classifier Hãy giải ngầm câu hỏi Toán lớp ${grade} để xác định đúng kiến thức sử dụng, đối chiếu phạm vi Tên kho câu hỏi (nếu có) và chọn DUY NHẤT 1 KCT phù hợp nhất (ưu tiên KCT học sau cùng nhất nếu có nhiều KCT trong phạm vi).\nTrả về duy nhất 1 khối \`\`\`text ... \`\`\` đúng định dạng quy định.`;
    }

    function sendExtMessage(msg) {
        return new Promise((resolve, reject) => {
            chrome.runtime.sendMessage(msg, (res) => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                resolve(res);
            });
        });
    }

    function appendLog(text, tone = '') {
        const box = el('logBox');
        if (!box) return;
        const line = document.createElement('div');
        if (tone) line.className = tone;
        line.textContent = `[${new Date().toLocaleTimeString('vi-VN')}] ${text}`;
        box.appendChild(line);
        while (box.children.length > 250) box.removeChild(box.firstChild);
        box.scrollTop = box.scrollHeight;
    }

    function applyTheme(theme) {
        const t = theme === 'dark' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', t);
        el('themeBtn').textContent = t === 'dark' ? '☾' : '☀';
        try { localStorage.setItem(STORAGE_THEME, t); } catch (_) {}
    }

    function updateGradeUI(grade) {
        el('gradeBadge').textContent = `Lớp ${grade}`;
        document.querySelectorAll('#gradeBar .seg-btn').forEach((b) => {
            b.classList.toggle('active', parseInt(b.dataset.grade, 10) === grade);
        });
    }

    function updateGemTabUI(cnt) {
        document.querySelectorAll('#gemTabBar .seg-btn').forEach((b) => {
            b.classList.toggle('active', parseInt(b.dataset.tabs, 10) === cnt);
        });
    }

    function parseIdsFromTextarea() {
        const raw = el('idListInput').value || '';
        const tokens = raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
        const seen = new Set();
        const out = [];
        for (const t of tokens) {
            if (!seen.has(t)) {
                seen.add(t);
                out.push(t);
            }
        }
        el('idCountBadge').textContent = String(out.length);
        return out;
    }

    function updateStatsUI(summary, errCountOverride = null) {
        if (!summary) return;
        el('stTotal').textContent = String(summary.processed || 0);
        el('stNotRejected').textContent = String(summary.khong_bi_loai || 0);
        el('stRejected').textContent = String(summary.loai || 0);
        el('stMoiKt').textContent = String(summary.moi_khoi_tao || 0);
        el('stDaBt').textContent = String(summary.da_bien_tap || 0);
        if (errCountOverride !== null) el('stErr').textContent = String(errCountOverride);
        else el('stErr').textContent = String(summary.failed || 0);
        el('progressLbl').textContent = `${summary.processed || 0}/${summary.total_planned || 0}`;
    }

    async function refreshStatus() {
        try {
            const res = await sendExtMessage({ type: 'get_status', afterLogId: lastExtLogId });
            if (!res) return;
            const badge = el('wsBadge');
            badge.className = 'ws-badge';
            if (res.wsState === 'connected') {
                badge.classList.add('ok');
                badge.textContent = '● :5066';
            } else if (res.wsState === 'connecting') {
                badge.classList.add('wait');
                badge.textContent = '● Đang nối';
            } else {
                badge.textContent = '● Offline';
            }

            const list = el('workersList');
            list.innerHTML = '';
            const lms = res.lms || [];
            const gem = res.gemini || [];
            if (lms.length === 0 && gem.length === 0) {
                const d = document.createElement('div');
                d.className = 'worker-item';
                d.textContent = 'Chưa thấy tab LMS hoặc Gemini nào mở.';
                list.appendChild(d);
            } else {
                lms.forEach((t, idx) => {
                    const d = document.createElement('div');
                    d.className = 'worker-item';
                    d.innerHTML = `<strong>LMS #${idx + 1}</strong><span>${t.status_text || 'Sẵn sàng'}</span>`;
                    list.appendChild(d);
                });
                gem.forEach((t, idx) => {
                    const d = document.createElement('div');
                    d.className = 'worker-item';
                    d.innerHTML = `<strong>Gemini #${idx + 1}</strong><span>${t.status_text || 'Sẵn sàng'}</span>`;
                    list.appendChild(d);
                });
            }

            for (const lg of (res.logs || [])) {
                if (lg.id > lastExtLogId) lastExtLogId = lg.id;
                const cls = lg.level === 'ERROR' ? 'log-err' : (lg.level === 'OK' ? 'log-ok' : (lg.level === 'WARN' ? 'log-warn' : ''));
                appendLog(lg.message, cls);
            }
        } catch (_) {}
    }

    async function apiPost(path, body) {
        const resp = await fetch(`${API_BASE}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        });
        return await resp.json();
    }

    function formatDurationMs(ms) {
        const totalSecs = Math.max(0, Math.round(Number(ms || 0) / 1000));
        const mins = Math.floor(totalSecs / 60);
        const secs = totalSecs % 60;
        if (mins > 0) return `${mins} phút ${secs} giây`;
        return `${secs} giây`;
    }

    async function sendDiscordFromExt(content) {
        try {
            const res = await sendExtMessage({ type: 'send_discord', content });
            return !!(res && res.ok);
        } catch (_) {
            return false;
        }
    }

    async function runBatchClassification() {
        const ids = parseIdsFromTextarea();
        if (ids.length === 0) {
            appendLog('Chưa có ID nào! Hãy bấm "Lấy toàn bộ ID kho" hoặc dán ID vào.', 'log-warn');
            return;
        }
        const statusSnap = await sendExtMessage({ type: 'get_status' });
        const lmsTabs = statusSnap.lms || [];
        const gemTabs = statusSnap.gemini || [];
        if (lmsTabs.length === 0) {
            appendLog('Chưa mở tab LotusLMS!', 'log-err');
            return;
        }
        if (gemTabs.length === 0) {
            appendLog('Chưa mở tab Gemini nào!', 'log-err');
            return;
        }

        const workerTabs = gemTabs.slice(0, Math.min(geminiTabCount, gemTabs.length));
        const mode = el('runModeSelect').value || 'dry_run';
        const autoRetry = !!(el('autoRetryChk') && el('autoRetryChk').checked);
        const basePrompt = el('promptInput').value.trim() || buildDefaultPrompt(currentGrade);
        const customFilename = (el('historyNameInput').value || '').trim();
        const promptTemplate = (customFilename && !/tên kho câu hỏi/i.test(basePrompt))
            ? `Tên kho câu hỏi (phạm vi KCT): ${customFilename}\n${basePrompt}`
            : basePrompt;

        batchRunning = true;
        stopRequested = false;
        el('startBtn').disabled = true;
        el('stopBtn').disabled = false;
        el('collectIdsBtn').disabled = true;
        if (el('autoRetryChk')) el('autoRetryChk').disabled = true;
        sendExtMessage({ type: 'set_keep_awake', active: true }).catch(() => {});

        const completedOkIds = new Set();
        const failedIds = new Set();
        const round2Queue = [];
        const pendingFailures = new Map();
        let round2Retried = 0;
        let round2Rescued = 0;
        let networkLossTriggered = false;
        let emergencyAlertSent = false;

        const triggerEmergencyNetworkLoss = () => {
            if (networkLossTriggered) return;
            networkLossTriggered = true;
            stopRequested = true;
            appendLog('🚨 Phát hiện MẤT KẾT NỐI INTERNET! Đang dừng an toàn & gửi cảnh báo...', 'log-err');
            apiPost('/stop', {}).catch(() => {});
            sendExtMessage({ type: 'abort_all' }).catch(() => {});
            if (!emergencyAlertSent) {
                emergencyAlertSent = true;
                const processedCount = completedOkIds.size;
                const remainingCount = ids.filter((id) => !completedOkIds.has(id) || failedIds.has(id)).length;
                const nowStr = new Date().toLocaleString('vi-VN');
                (async () => {
                    const skipDiscord = await sendDiscordFromExt(
                        `**🚨 == CẢNH BÁO MẤT KẾT NỐI INTERNET == 🚨**\n` +
                        `\`\`\`\nTrang thai : TAM DUNG AN TOAN\nDa xong    : ${processedCount} cau\nCon lai    : ${remainingCount} cau\nThoi gian  : ${nowStr}\n\`\`\``
                    );
                    await apiPost('/api/send_emergency_alert', {
                        processed_count: processedCount,
                        remaining_count: remainingCount,
                        skip_discord: skipDiscord
                    }).catch(() => {});
                })();
            }
        };

        const onNetworkOffline = () => triggerEmergencyNetworkLoss();
        window.addEventListener('offline', onNetworkOffline);

        updateStatsUI({ processed: 0, total_planned: ids.length, khong_bi_loai: 0, loai: 0, moi_khoi_tao: 0, da_bien_tap: 0, failed: 0 }, 0);

        try {
            const initRes = await apiPost('/api/history/init', {
                total_ids: ids.length,
                custom_filename: customFilename,
                grade: currentGrade,
                mode,
                gemini_tabs: workerTabs.length
            });
            if (!initRes || !initRes.ok) {
                throw new Error((initRes && initRes.error) || 'Không kết nối được KiID Server (:5066)');
            }
            appendLog(`Bắt đầu phiên: ${ids.length} câu | ${workerTabs.length} tab Gemini | Chế độ: ${mode}`, 'log-ok');

            // Producer-consumer: 1 LMS capture queue -> N Gemini workers -> LMS apply lock
            let captureIdx = 0;
            const capturedQueue = [];
            let captureDone = false;
            const lmsApplyLock = { busy: false };

            const withApplyLock = async (fn) => {
                while (lmsApplyLock.busy) await new Promise((r) => setTimeout(r, 80));
                lmsApplyLock.busy = true;
                try { return await fn(); }
                finally { lmsApplyLock.busy = false; }
            };

            const captureProducer = (async () => {
                while (captureIdx < ids.length && !stopRequested) {
                    if (!navigator.onLine) {
                        triggerEmergencyNetworkLoss();
                        break;
                    }
                    const idx = captureIdx++;
                    const qid = ids[idx];
                    const stt = idx + 1;
                    // Throttle buffer ahead to max 4 screenshots
                    while (capturedQueue.length >= 4 && !stopRequested) {
                        await new Promise((r) => setTimeout(r, 150));
                    }
                    if (stopRequested) break;
                    const capStartMs = Date.now();
                    const capStartStr = new Date(capStartMs).toLocaleTimeString('vi-VN');
                    try {
                        const cap = await withApplyLock(() => sendExtMessage({
                            type: 'exec_job',
                            action: 'lms_capture',
                            id: qid,
                            chromeTabId: lmsTabs[0].chrome_tab_id
                        }));
                        if (!cap || !cap.ok || !cap.image) throw new Error((cap && cap.error) || 'Chụp thất bại');
                        await apiPost('/api/history/save_capture', { id: qid, stt, image: cap.image }).catch(() => {});
                        capturedQueue.push({ stt, id: qid, image: cap.image });
                        appendLog(`[${stt}/${ids.length}] Đã chụp ${qid}`, '');
                    } catch (err) {
                        if (!navigator.onLine) triggerEmergencyNetworkLoss();
                        failedIds.add(qid);
                        const capEndStr = new Date().toLocaleTimeString('vi-VN');
                        const errMsg = `Lỗi chụp LMS: ${err.message}`;
                        if (autoRetry && !stopRequested && !networkLossTriggered) {
                            round2Queue.push({ stt, id: qid, image: null });
                            pendingFailures.set(qid, {
                                stt,
                                id: qid,
                                apply_message: errMsg,
                                start_time: capStartStr,
                                end_time: capEndStr,
                                duration: '0 giây',
                                slot_label: 'LMS'
                            });
                            el('stErr').textContent = String(failedIds.size);
                            appendLog(`[${stt}/${ids.length}] ⚠️ Lỗi chụp ${qid} (Đợt 1): ${err.message} → Đưa vào Đợt 2.`, 'log-warn');
                        } else {
                            const sm = await apiPost('/api/history/append', {
                                stt,
                                id: qid,
                                parsed: { status: 'Lỗi', statusCode: '' },
                                apply_ok: false,
                                apply_message: errMsg,
                                start_time: capStartStr,
                                end_time: capEndStr,
                                duration: '0 giây',
                                slot_label: 'LMS'
                            }).catch(() => null);
                            if (sm && sm.summary) updateStatsUI(sm.summary, failedIds.size);
                            appendLog(`[${stt}/${ids.length}] Lỗi chụp ${qid}: ${err.message}`, 'log-err');
                        }
                    }
                }
                captureDone = true;
            })();

            const runGeminiWorker = async (gemTab, slotIdx) => {
                const slotLabel = `G${slotIdx}`;
                while (!stopRequested) {
                    if (!navigator.onLine) {
                        triggerEmergencyNetworkLoss();
                        break;
                    }
                    const item = capturedQueue.shift();
                    if (!item) {
                        if (captureDone) break;
                        await new Promise((r) => setTimeout(r, 150));
                        continue;
                    }

                    const { stt, id: qid, image } = item;
                    const itemStartMs = Date.now();
                    const startTimeStr = new Date(itemStartMs).toLocaleTimeString('vi-VN');
                    apiPost('/api/batch_item_start', {
                        stt,
                        id: qid,
                        total: ids.length,
                        slot_label: slotLabel
                    }).catch(() => {});

                    try {
                        const gRes = await sendExtMessage({
                            type: 'exec_job',
                            action: 'gemini_process',
                            id: qid,
                            image,
                            prompt: promptTemplate,
                            chromeTabId: gemTab.chrome_tab_id
                        });
                        if (!gRes || !gRes.ok || !gRes.output) throw new Error((gRes && gRes.error) || 'Gemini trả về rỗng');

                        const parsed = window.__KIID_PARSER__.parseKiIDOutput(gRes.output);
                        if (!parsed.valid) throw new Error('Không parse được TRANG_THAI từ phản hồi Gemini!');

                        let applyOk = null;
                        let applyMsg = 'Dry-Run (chưa áp dụng lên LMS)';
                        if (mode === 'auto_apply') {
                            const ap = await withApplyLock(() => sendExtMessage({
                                type: 'exec_job',
                                action: 'apply_classification',
                                id: qid,
                                parsed,
                                show_flow: !!el('flowHighlightChk').checked,
                                chromeTabId: lmsTabs[0].chrome_tab_id
                            }));
                            if (!ap || !ap.ok) throw new Error((ap && ap.error) || 'Áp dụng LMS thất bại');
                            applyOk = true;
                            applyMsg = ap.message || 'Đã áp dụng lên LMS';
                        }

                        completedOkIds.add(qid);
                        const endTimeStr = new Date().toLocaleTimeString('vi-VN');
                        const durationStr = formatDurationMs(Date.now() - itemStartMs);
                        const appRes = await apiPost('/api/history/append', {
                            stt,
                            id: qid,
                            parsed,
                            apply_ok: applyOk,
                            apply_message: applyMsg,
                            raw_output: gRes.output,
                            start_time: startTimeStr,
                            end_time: endTimeStr,
                            duration: durationStr,
                            slot_label: slotLabel
                        });
                        if (appRes && appRes.summary) updateStatsUI(appRes.summary, failedIds.size);

                        appendLog(
                            `[G#${slotIdx}][${stt}/${ids.length}] ${qid} -> ${parsed.status} | KCT: ${parsed.effectiveIid || 'NONE'}${parsed.ctvNote !== 'KHÔNG' ? ' | ' + parsed.ctvNote : ''}`,
                            'log-ok'
                        );
                    } catch (err) {
                        if (!navigator.onLine) triggerEmergencyNetworkLoss();
                        failedIds.add(qid);
                        const endTimeStr = new Date().toLocaleTimeString('vi-VN');
                        const durationStr = formatDurationMs(Date.now() - itemStartMs);
                        const errMsg = (err && err.message) ? err.message : String(err);
                        if (autoRetry && !stopRequested && !networkLossTriggered) {
                            round2Queue.push({ stt, id: qid, image });
                            pendingFailures.set(qid, {
                                stt,
                                id: qid,
                                apply_message: errMsg,
                                start_time: startTimeStr,
                                end_time: endTimeStr,
                                duration: durationStr,
                                slot_label: slotLabel
                            });
                            el('stErr').textContent = String(failedIds.size);
                            appendLog(`[G#${slotIdx}][${stt}/${ids.length}] ⚠️ Lỗi ${qid} (Đợt 1): ${errMsg} → Đưa vào Đợt 2.`, 'log-warn');
                        } else {
                            const appRes = await apiPost('/api/history/append', {
                                stt,
                                id: qid,
                                parsed: { status: 'Lỗi', statusCode: '' },
                                apply_ok: false,
                                apply_message: errMsg,
                                start_time: startTimeStr,
                                end_time: endTimeStr,
                                duration: durationStr,
                                slot_label: slotLabel
                            }).catch(() => null);
                            if (appRes && appRes.summary) updateStatsUI(appRes.summary, failedIds.size);
                            appendLog(`[G#${slotIdx}][${stt}/${ids.length}] Lỗi ${qid}: ${errMsg}`, 'log-err');
                        }
                    }
                }
            };

            await Promise.all([
                captureProducer,
                ...workerTabs.map((t, i) => runGeminiWorker(t, i + 1))
            ]);

            if (autoRetry && round2Queue.length > 0 && !stopRequested && !networkLossTriggered) {
                round2Retried = round2Queue.length;
                const r2Tasks = round2Queue.splice(0, round2Queue.length);
                appendLog(`🔄 Bắt đầu Đợt 2 (ReEdit): ${round2Retried} câu bị lỗi...`, 'log-warn');
                apiPost('/api/batch_round2_start', {
                    count: round2Retried,
                    ids: r2Tasks.map((t) => t.id)
                }).catch(() => {});

                const runRound2Worker = async (gemTab, slotIdx) => {
                    const slotLabel = `G${slotIdx}-Đ2`;
                    while (!stopRequested) {
                        if (!navigator.onLine) {
                            triggerEmergencyNetworkLoss();
                            break;
                        }
                        const task = r2Tasks.shift();
                        if (!task) break;

                        const { stt, id: qid } = task;
                        let img = task.image;
                        const itemStartMs = Date.now();
                        const startTimeStr = new Date(itemStartMs).toLocaleTimeString('vi-VN');
                        apiPost('/api/batch_item_start', {
                            stt,
                            id: qid,
                            total: ids.length,
                            slot_label: slotLabel
                        }).catch(() => {});

                        try {
                            if (!img) {
                                const cap = await withApplyLock(() => sendExtMessage({
                                    type: 'exec_job',
                                    action: 'lms_capture',
                                    id: qid,
                                    chromeTabId: lmsTabs[0].chrome_tab_id
                                }));
                                if (!cap || !cap.ok || !cap.image) throw new Error((cap && cap.error) || 'Chụp thất bại');
                                img = cap.image;
                                await apiPost('/api/history/save_capture', { id: qid, stt, image: img }).catch(() => {});
                            }

                            const gRes = await sendExtMessage({
                                type: 'exec_job',
                                action: 'gemini_process',
                                id: qid,
                                image: img,
                                prompt: promptTemplate,
                                chromeTabId: gemTab.chrome_tab_id
                            });
                            if (!gRes || !gRes.ok || !gRes.output) throw new Error((gRes && gRes.error) || 'Gemini trả về rỗng');

                            const parsed = window.__KIID_PARSER__.parseKiIDOutput(gRes.output);
                            if (!parsed.valid) throw new Error('Không parse được TRANG_THAI từ phản hồi Gemini!');

                            let applyOk = null;
                            let applyMsg = 'Dry-Run (chưa áp dụng lên LMS)';
                            if (mode === 'auto_apply') {
                                const ap = await withApplyLock(() => sendExtMessage({
                                    type: 'exec_job',
                                    action: 'apply_classification',
                                    id: qid,
                                    parsed,
                                    show_flow: !!el('flowHighlightChk').checked,
                                    chromeTabId: lmsTabs[0].chrome_tab_id
                                }));
                                if (!ap || !ap.ok) throw new Error((ap && ap.error) || 'Áp dụng LMS thất bại');
                                applyOk = true;
                                applyMsg = ap.message || 'Đã áp dụng lên LMS';
                            }

                            round2Rescued++;
                            completedOkIds.add(qid);
                            failedIds.delete(qid);
                            pendingFailures.delete(qid);

                            const endTimeStr = new Date().toLocaleTimeString('vi-VN');
                            const durationStr = formatDurationMs(Date.now() - itemStartMs);
                            const appRes = await apiPost('/api/history/append', {
                                stt,
                                id: qid,
                                parsed,
                                apply_ok: applyOk,
                                apply_message: applyMsg,
                                raw_output: gRes.output,
                                start_time: startTimeStr,
                                end_time: endTimeStr,
                                duration: durationStr,
                                slot_label: slotLabel
                            });
                            if (appRes && appRes.summary) updateStatsUI(appRes.summary, failedIds.size);

                            appendLog(
                                `[Đợt 2][G#${slotIdx}][${stt}/${ids.length}] ✅ Cứu thành công ${qid} -> ${parsed.status} | KCT: ${parsed.effectiveIid || 'NONE'}`,
                                'log-ok'
                            );
                        } catch (err) {
                            if (!navigator.onLine) triggerEmergencyNetworkLoss();
                            failedIds.add(qid);
                            pendingFailures.delete(qid);
                            const endTimeStr = new Date().toLocaleTimeString('vi-VN');
                            const durationStr = formatDurationMs(Date.now() - itemStartMs);
                            const errMsg = (err && err.message) ? err.message : String(err);
                            const appRes = await apiPost('/api/history/append', {
                                stt,
                                id: qid,
                                parsed: { status: 'Lỗi', statusCode: '' },
                                apply_ok: false,
                                apply_message: `[Đợt 2] ${errMsg}`,
                                start_time: startTimeStr,
                                end_time: endTimeStr,
                                duration: durationStr,
                                slot_label: slotLabel
                            }).catch(() => null);
                            if (appRes && appRes.summary) updateStatsUI(appRes.summary, failedIds.size);
                            appendLog(`[Đợt 2][G#${slotIdx}][${stt}/${ids.length}] ❌ Vẫn lỗi ${qid}: ${errMsg}`, 'log-err');
                        }
                    }
                };

                await Promise.all(workerTabs.map((t, i) => runRound2Worker(t, i + 1)));
            }

            for (const pf of pendingFailures.values()) {
                const flushRes = await apiPost('/api/history/append', {
                    stt: pf.stt,
                    id: pf.id,
                    parsed: { status: 'Lỗi', statusCode: '' },
                    apply_ok: false,
                    apply_message: pf.apply_message,
                    start_time: pf.start_time,
                    end_time: pf.end_time,
                    duration: pf.duration,
                    slot_label: pf.slot_label,
                    skip_discord: true
                }).catch(() => null);
                if (flushRes && flushRes.summary) updateStatsUI(flushRes.summary, failedIds.size);
            }

            const finalUnfinished = ids.filter((id) => !completedOkIds.has(id) || failedIds.has(id));
            const reason = networkLossTriggered ? 'network_loss' : (stopRequested ? 'stopped' : 'completed');
            const fin = await apiPost('/api/history/finalize', {
                reason,
                unfinished_ids: finalUnfinished,
                round2_retried: round2Retried,
                round2_rescued: round2Rescued
            });
            const sm = (fin && fin.session && fin.session.summary) || {};
            const r2Suffix = round2Retried > 0 ? ` | Đợt 2 cứu: ${round2Rescued}/${round2Retried}` : '';
            appendLog(
                `HOÀN TẤT (${reason}): Tổng ${sm.processed || 0} | BỊ LOẠI: ${sm.loai || 0} | KHÔNG BỊ LOẠI: ${sm.khong_bi_loai || 0}${r2Suffix}`,
                'log-ok'
            );
            if (fin && fin.email_sent) {
                appendLog('📧 Đã gửi email thông báo!', 'log-ok');
            }
        } catch (err) {
            appendLog(`Lỗi phiên chạy: ${err.message}`, 'log-err');
        } finally {
            window.removeEventListener('offline', onNetworkOffline);
            batchRunning = false;
            el('startBtn').disabled = false;
            el('stopBtn').disabled = true;
            el('collectIdsBtn').disabled = false;
            if (el('autoRetryChk')) el('autoRetryChk').disabled = false;
            sendExtMessage({ type: 'set_keep_awake', active: false }).catch(() => {});
        }
    }

    // Bind events
    applyTheme(localStorage.getItem(STORAGE_THEME) || 'light');
    updateGradeUI(currentGrade);
    updateGemTabUI(geminiTabCount);
    el('promptInput').value = localStorage.getItem(STORAGE_PROMPT) || buildDefaultPrompt(currentGrade);
    el('runModeSelect').value = localStorage.getItem(STORAGE_MODE) || 'dry_run';
    el('flowHighlightChk').checked = localStorage.getItem(STORAGE_FLOW_HL) !== 'false';
    if (el('autoRetryChk')) {
        el('autoRetryChk').checked = localStorage.getItem(STORAGE_AUTO_RETRY) !== 'false';
    }

    el('themeBtn').addEventListener('click', () => {
        const cur = document.documentElement.getAttribute('data-theme');
        applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    el('openDpBtn').addEventListener('click', () => {
        chrome.tabs.create({ url: `${API_BASE}/data_processor.html` });
    });

    el('reconnectBtn').addEventListener('click', () => {
        sendExtMessage({ type: 'reconnect' }).catch(() => {});
        setTimeout(refreshStatus, 400);
    });

    el('openScannerBtn').addEventListener('click', async () => {
        try {
            const res = await sendExtMessage({ type: 'exec_job', action: 'open_dom_scanner' });
            if (res && res.ok) appendLog('Đã bật KiID DOM Scanner trên tab LotusLMS!', 'log-ok');
            else appendLog('Lỗi bật DOM Scanner: ' + ((res && res.error) || 'unknown'), 'log-err');
        } catch (e) {
            appendLog('Lỗi bật DOM Scanner: ' + e.message, 'log-err');
        }
    });

    document.querySelectorAll('#gradeBar .seg-btn').forEach((b) => {
        b.addEventListener('click', () => {
            const g = parseInt(b.dataset.grade, 10);
            currentGrade = g;
            localStorage.setItem(STORAGE_GRADE, String(g));
            updateGradeUI(g);
            const curPrompt = el('promptInput').value;
            const nextPrompt = curPrompt.replace(/Lớp\s*[789]/gi, `Lớp ${g}`).replace(/lớp\s*[789]/g, `lớp ${g}`);
            el('promptInput').value = nextPrompt;
            localStorage.setItem(STORAGE_PROMPT, nextPrompt);
        });
    });

    document.querySelectorAll('#gemTabBar .seg-btn').forEach((b) => {
        b.addEventListener('click', () => {
            const cnt = parseInt(b.dataset.tabs, 10);
            geminiTabCount = cnt;
            localStorage.setItem(STORAGE_GEM_TABS, String(cnt));
            updateGemTabUI(cnt);
        });
    });

    el('promptInput').addEventListener('input', () => {
        localStorage.setItem(STORAGE_PROMPT, el('promptInput').value);
    });

    el('resetPromptLink').addEventListener('click', (ev) => {
        ev.preventDefault();
        const def = buildDefaultPrompt(currentGrade);
        el('promptInput').value = def;
        localStorage.setItem(STORAGE_PROMPT, def);
    });

    el('idListInput').addEventListener('input', parseIdsFromTextarea);
    el('runModeSelect').addEventListener('change', () => {
        localStorage.setItem(STORAGE_MODE, el('runModeSelect').value);
    });
    el('flowHighlightChk').addEventListener('change', () => {
        localStorage.setItem(STORAGE_FLOW_HL, String(el('flowHighlightChk').checked));
    });
    if (el('autoRetryChk')) {
        el('autoRetryChk').addEventListener('change', () => {
            localStorage.setItem(STORAGE_AUTO_RETRY, String(el('autoRetryChk').checked));
        });
    }

    el('collectIdsBtn').addEventListener('click', async () => {
        el('collectIdsBtn').disabled = true;
        appendLog('Đang quét toàn bộ ID câu hỏi trong kho LMS (tự lật trang)...', '');
        try {
            const res = await sendExtMessage({ type: 'exec_job', action: 'collect_folder_ids' });
            if (res && res.ok && Array.isArray(res.ids)) {
                el('idListInput').value = res.ids.join('\n');
                parseIdsFromTextarea();
                appendLog(`Đã lấy ${res.total} ID qua ${res.pagesVisited} trang!`, 'log-ok');
            } else {
                appendLog('Không lấy được ID kho: ' + ((res && res.error) || 'unknown'), 'log-err');
            }
        } catch (err) {
            appendLog('Lỗi lấy ID kho: ' + err.message, 'log-err');
        } finally {
            el('collectIdsBtn').disabled = false;
        }
    });

    el('startBtn').addEventListener('click', () => {
        if (!batchRunning) runBatchClassification();
    });

    el('stopBtn').addEventListener('click', () => {
        stopRequested = true;
        apiPost('/stop', {}).catch(() => {});
        sendExtMessage({ type: 'abort_all' }).catch(() => {});
        appendLog('Đã gửi lệnh dừng khẩn cấp!', 'log-warn');
    });

    el('clearLogBtn').addEventListener('click', () => {
        el('logBox').innerHTML = '';
    });

    refreshStatus();
    setInterval(refreshStatus, 1800);
})();
