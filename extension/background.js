'use strict';

const DEFAULT_WS_URL = 'ws://127.0.0.1:5066/ws';
const KEEPALIVE_ALARM = 'kiid_ws_keepalive';
const EXPECTED_BRIDGE_VERSION = '20261206_v13';
const EXPECTED_LMS_BRIDGE_VERSION = '20261218_kiid_v10';

let wsUrl = DEFAULT_WS_URL;
let discordWebhookUrl = '';
let geminiWorkMode = true;
let ws = null;
let wsState = 'disconnected';
let reconnectTimer = null;
let pingTimer = null;
let syncDebounceTimer = null;
let reconnectDelayMs = 1500;
let lastPongTime = 0;

let syncedSnapshot = { lms: [], gemini: [] };
const activeGeminiTabs = new Set();
let lastCaptureVisibleTabAt = 0;
let extLogSeq = 0;
const extLogBuffer = [];
const tabRuntimeState = new Map();
const windowUiLocks = new Map();

async function runWithWindowUiLock(chromeTabId, taskFn) {
    let lockKey = 'default';
    try {
        const tab = await chrome.tabs.get(chromeTabId);
        if (tab && typeof tab.windowId === 'number') lockKey = String(tab.windowId);
    } catch (_) {}
    const prev = windowUiLocks.get(lockKey) || Promise.resolve();
    const run = prev.then(taskFn, taskFn);
    windowUiLocks.set(lockKey, run.catch(() => {}));
    return run;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeCaptureVisibleTab(winId) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const elapsed = Date.now() - lastCaptureVisibleTabAt;
        if (elapsed < 600) await sleep(600 - elapsed);
        try {
            lastCaptureVisibleTabAt = Date.now();
            return await chrome.tabs.captureVisibleTab(winId, { format: 'png' });
        } catch (err) {
            if (/MAX_CAPTURE_VISIBLE_TAB/i.test(String(err && err.message || err)) && attempt < 2) {
                await sleep(750);
                continue;
            }
            throw err;
        }
    }
    throw new Error('captureVisibleTab thất bại sau 3 lần thử.');
}

function classifyTab(tab) {
    if (!tab || !tab.url || typeof tab.id !== 'number') return null;
    try {
        const u = new URL(tab.url);
        const host = u.hostname.toLowerCase();
        const path = u.pathname.toLowerCase();
        if (
            host === 'lotuslms.com' ||
            host.endsWith('.lotuslms.com') ||
            host === 'daymai.vn' ||
            host.endsWith('.daymai.vn')
        ) {
            let prio = 0;
            if (path.includes('/admin/content-manager')) prio += 100;
            if (tab.active) prio += 10;
            return {
                role: 'lms',
                prio,
                info: { chrome_tab_id: tab.id, window_id: tab.windowId, url: tab.url, title: tab.title || '' }
            };
        }
        if (host === 'gemini.google.com') {
            let prio = 0;
            if (path.startsWith('/app')) prio += 100;
            return {
                role: 'gemini',
                prio,
                info: { chrome_tab_id: tab.id, window_id: tab.windowId, url: tab.url, title: tab.title || '' }
            };
        }
    } catch (_) {}
    return null;
}

async function discoverMatchingTabs() {
    const allTabs = await chrome.tabs.query({});
    const lmsMatches = [];
    const gemMatches = [];
    for (const tab of allTabs) {
        const cls = classifyTab(tab);
        if (!cls) continue;
        if (cls.role === 'lms') lmsMatches.push(cls);
        else if (cls.role === 'gemini') gemMatches.push(cls);
    }
    lmsMatches.sort((a, b) => (b.prio - a.prio) || (a.info.chrome_tab_id - b.info.chrome_tab_id));
    gemMatches.sort((a, b) => (b.prio - a.prio) || (a.info.chrome_tab_id - b.info.chrome_tab_id));
    syncedSnapshot = {
        lms: lmsMatches.map((m) => m.info),
        gemini: gemMatches.map((m) => m.info)
    };
    return syncedSnapshot;
}

function sendWs(obj) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
        ws.send(JSON.stringify(obj));
        return true;
    } catch (_) {
        return false;
    }
}

function sendLog(role, message, level = 'INFO') {
    const cleanRole = role || 'EXT';
    const cleanMsg = String(message || '');
    const cleanLevel = level || 'INFO';
    extLogSeq++;
    extLogBuffer.push({
        id: extLogSeq,
        time: new Date().toLocaleTimeString('vi-VN'),
        level: cleanLevel,
        message: `[${cleanRole}] ${cleanMsg}`
    });
    while (extLogBuffer.length > 300) extLogBuffer.shift();
    sendWs({ type: 'log', role: cleanRole, message: cleanMsg, level: cleanLevel });
}

function setTabState(chromeTabId, state, statusText, currentId = '') {
    if (typeof chromeTabId === 'number' && chromeTabId > 0) {
        tabRuntimeState.set(chromeTabId, {
            state: state || 'idle',
            status_text: statusText || 'Sẵn sàng',
            current_id: currentId || ''
        });
    }
}

function sendHeartbeat(tabId, statusText, currentId = '', state = 'busy', chromeTabId = null) {
    if (chromeTabId) setTabState(chromeTabId, state, statusText, currentId);
    if (tabId) {
        sendWs({ type: 'heartbeat', tab_id: tabId, state, status_text: statusText, current_id: currentId });
    }
}

async function sendDiscordDirect(content) {
    if (!discordWebhookUrl || discordWebhookUrl === 'server' || !content) return false;
    let body = String(content);
    if (body.length > 1950) body = body.slice(0, 1900) + '\n...[BI CAT BOT]...';
    try {
        const res = await fetch(discordWebhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: body })
        });
        return res.ok;
    } catch (_) {
        return false;
    }
}

function setKeepAwake(active) {
    try {
        if (!chrome.power) return;
        if (active) chrome.power.requestKeepAwake('display');
        else chrome.power.releaseKeepAwake();
    } catch (_) {}
}

async function syncTabs() {
    const snap = await discoverMatchingTabs();
    sendWs({ type: 'tabs_sync', lms: snap.lms, gemini: snap.gemini });
    return snap;
}

function scheduleTabsSync(delayMs = 150) {
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
        syncDebounceTimer = null;
        syncTabs().catch(() => {});
    }, delayMs);
}

async function blobToDataUrl(blob) {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return 'data:image/png;base64,' + btoa(binary);
}

async function ensureLmsRelay(tabId) {
    try {
        const [{ result: upToDate }] = await chrome.scripting.executeScript({
            target: { tabId },
            world: 'ISOLATED',
            func: (rid) => !!(window.__KIID_LMS_RELAY_ID__ === rid && rid),
            args: [chrome.runtime.id]
        });
        if (!upToDate) {
            await chrome.scripting.executeScript({
                target: { tabId },
                world: 'ISOLATED',
                files: ['lms_relay.js']
            });
        }
    } catch (_) {}
}

async function ensureLmsBridge(tabId) {
    const [{ result: upToDate }] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: (ver) => !!(window.__KIID_LMS_VERSION__ === ver && window.__KIID_LMS_API),
        args: [EXPECTED_LMS_BRIDGE_VERSION]
    });
    if (!upToDate) {
        await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            files: ['lms_bridge.js']
        });
    }
}

async function ensureGeminiBridge(tabId) {
    const [{ result: upToDate }] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: (ver) => !!(
            window.__KIID_GEM_VERSION__ === ver &&
            window.__KIID_GEM_API &&
            window.__KIID_GEM_SHARED__
        ),
        args: [EXPECTED_BRIDGE_VERSION]
    });
    if (!upToDate) {
        await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            files: ['gemini_shared.js', 'gemini_bridge.js']
        });
    }
}

async function ensureGeminiPskill(tabId) {
    try {
        const [{ result: upToDate }] = await chrome.scripting.executeScript({
            target: { tabId },
            world: 'ISOLATED',
            func: () => !!(window.__KIID_GEMINI_PSKILL_LOADED__ && window.__KIID_GEM_SHARED__),
        });
        if (!upToDate) {
            await chrome.scripting.executeScript({
                target: { tabId },
                world: 'ISOLATED',
                files: ['gemini_shared.js', 'gemini_pskill.js']
            });
        }
    } catch (_) {}
}

async function callMainMethod(tabId, ns, method, args = []) {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (bridgeName, methodName, callArgs) => {
            const api = window[bridgeName];
            if (!api || typeof api[methodName] !== 'function') {
                throw new Error(`Bridge ${bridgeName}.${methodName} chưa sẵn sàng!`);
            }
            return await api[methodName](...callArgs);
        },
        args: [ns, method, args]
    });
    if (!results || results.length === 0) {
        throw new Error(`Không nhận được kết quả từ tab ${tabId}`);
    }
    return results[0].result;
}

async function resolveTabId(role, preferredTabId) {
    if (typeof preferredTabId === 'number' && preferredTabId > 0) {
        try {
            const tab = await chrome.tabs.get(preferredTabId);
            if (tab && tab.id) return tab.id;
        } catch (_) {}
    }
    const snap = await discoverMatchingTabs();
    const list = role === 'lms' ? snap.lms : snap.gemini;
    if (list && list.length > 0) return list[0].chrome_tab_id;
    throw new Error(`Không tìm thấy tab ${role.toUpperCase()} nào đang mở trong Chrome!`);
}

async function activateTabForDomAction(chromeTabId) {
    try {
        const tab = await chrome.tabs.get(chromeTabId);
        if (!tab) return;
        const win = await chrome.windows.get(tab.windowId);
        if (win && win.state === 'minimized') {
            await chrome.windows.update(tab.windowId, { state: 'normal' });
            await sleep(140);
        }
        if (!tab.active) {
            await chrome.tabs.update(chromeTabId, { active: true });
            await sleep(160);
        }
    } catch (_) {}
}

async function trustedClickAt(tabId, x, y) {
    const cx = Math.max(1, Math.round(Number(x) || 1));
    const cy = Math.max(1, Math.round(Number(y) || 1));
    const target = { tabId };
    await chrome.debugger.attach(target, '1.3');
    try {
        await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', clickCount: 0 });
        await sleep(30);
        await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
        await sleep(35);
        await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
    } finally {
        try { await chrome.debugger.detach(target); } catch (_) {}
    }
}

async function captureLmsQuestionImage(chromeTabId, questionId) {
    const targetTab = await chrome.tabs.get(chromeTabId);
    const winId = targetTab.windowId;
    const win = await chrome.windows.get(winId);
    const [prevActive] = await chrome.tabs.query({ active: true, windowId: winId });

    try {
        if (win.state === 'minimized') {
            await chrome.windows.update(winId, { state: 'normal' });
            await sleep(160);
        }
        if (!targetTab.active) {
            await chrome.tabs.update(chromeTabId, { active: true });
            await sleep(150);
        }

        let slice = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'prepareCapture', [questionId]);
        if (!slice || slice.targetWidth <= 0 || slice.targetHeight <= 0) {
            throw new Error(`Khung câu hỏi LMS bị rỗng (ID ${questionId})`);
        }

        let canvas = null;
        let ctx = null;
        let scaleX = slice.dpr || 1;
        let scaleY = slice.dpr || 1;

        for (let step = 0; step < 6; step++) {
            const rawDataUrl = await safeCaptureVisibleTab(winId);
            const rawBlob = await (await fetch(rawDataUrl)).blob();
            const bmp = await createImageBitmap(rawBlob);
            try {
                if (!canvas) {
                    scaleX = bmp.width / Math.max(1, slice.viewportWidth);
                    scaleY = bmp.height / Math.max(1, slice.viewportHeight);
                    const totalW = Math.max(1, Math.round(slice.targetWidth * scaleX));
                    const totalH = Math.max(1, Math.min(6500, Math.round(slice.targetHeight * scaleY)));
                    canvas = new OffscreenCanvas(totalW, totalH);
                    ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, totalW, totalH);
                }
                const { clip, destX, destY } = slice;
                const sx = Math.max(0, Math.round(clip.left * scaleX));
                const sy = Math.max(0, Math.round(clip.top * scaleY));
                const sw = Math.max(0, Math.min(bmp.width - sx, Math.round(clip.width * scaleX)));
                const sh = Math.max(0, Math.min(bmp.height - sy, Math.round(clip.height * scaleY)));
                const dx = Math.max(0, Math.round(destX * scaleX));
                const dy = Math.max(0, Math.round(destY * scaleY));
                if (sw > 0 && sh > 0 && dy < canvas.height) {
                    ctx.drawImage(bmp, sx, sy, Math.min(sw, canvas.width - dx), Math.min(sh, canvas.height - dy), dx, dy, Math.min(sw, canvas.width - dx), Math.min(sh, canvas.height - dy));
                }
            } finally {
                bmp.close();
            }
            if (slice.coveredBottomY >= slice.targetHeight - 2) break;
            const nextSlice = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'scrollCaptureSlice', [slice.coveredBottomY]);
            if (!nextSlice || nextSlice.coveredBottomY <= slice.coveredBottomY + 2) break;
            slice = nextSlice;
        }

        const outBlob = await canvas.convertToBlob({ type: 'image/png' });
        const finalUrl = await blobToDataUrl(outBlob);
        return { dataUrl: finalUrl, source: slice.source, width: canvas.width, height: canvas.height };
    } finally {
        try { await callMainMethod(chromeTabId, '__KIID_LMS_API', 'finishCapture', []); } catch (_) {}
        if (prevActive && prevActive.id && prevActive.id !== chromeTabId) {
            try { await chrome.tabs.update(prevActive.id, { active: true }); } catch (_) {}
        }
    }
}

async function performLmsCapture(chromeTabId, qid, extTabId = '') {
    return await runWithWindowUiLock(chromeTabId, async () => {
        await ensureLmsBridge(chromeTabId);
        sendHeartbeat(extTabId, `Tìm câu ${qid}`, qid, 'busy', chromeTabId);
        await callMainMethod(chromeTabId, '__KIID_LMS_API', 'searchQuestion', [qid]);
        sendHeartbeat(extTabId, `Chụp câu ${qid}`, qid, 'busy', chromeTabId);
        const cap = await captureLmsQuestionImage(chromeTabId, qid);
        sendLog('LMS', `Chụp ${qid} (${cap.width}x${cap.height})`, 'OK');
        setTabState(chromeTabId, 'idle', 'Sẵn sàng');
        return cap;
    });
}

async function performLmsOpenEdit(chromeTabId, qid) {
    await activateTabForDomAction(chromeTabId);
    await ensureLmsBridge(chromeTabId);
    let res = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'doOpenEdit', [qid, { allowHardwareFallback: true }]);
    for (let hwRound = 0; hwRound < 2; hwRound++) {
        if (res && res.ok) return res;
        if (!res || !res.needTrustedClick || typeof res.x !== 'number') break;
        await activateTabForDomAction(chromeTabId);
        await trustedClickAt(chromeTabId, res.x, res.y);
        await sleep(180);
        await ensureLmsBridge(chromeTabId);
        res = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'waitAndFinishOpenEdit', [qid, res.stage || 'pencil1', { allowHardwareFallback: hwRound === 0 }]);
    }
    if (!res || !res.ok) throw new Error('Không mở được chế độ Edit trên LotusLMS!');
    return res;
}

async function performLmsOpenStage1(chromeTabId, qid) {
    await activateTabForDomAction(chromeTabId);
    await ensureLmsBridge(chromeTabId);
    let res = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'openStage1Modal', [qid, { allowHardwareFallback: true }]);
    if (res && !res.ok && res.needTrustedClick && typeof res.x === 'number') {
        await activateTabForDomAction(chromeTabId);
        await trustedClickAt(chromeTabId, res.x, res.y);
        await sleep(220);
        await ensureLmsBridge(chromeTabId);
        res = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'openStage1Modal', [qid, { allowHardwareFallback: false }]);
    }
    if (!res || !res.ok) throw new Error('Không mở được modal chi tiết (Yêu cầu cần đạt) trên LotusLMS!');
    return res;
}

async function performLmsApplyClassification(chromeTabId, payload, extTabId = '') {
    const qid = String(payload.id || '').trim();
    if (!qid) throw new Error('Thiếu ID câu hỏi!');
    const parsed = payload.parsed || {};
    const statusCode = String(parsed.statusCode || payload.status_code || '').trim();
    const rejectReason = String(parsed.rejectReason || payload.reject_reason || '').trim();
    const kctIid = String(parsed.effectiveIid || parsed.kctIid || payload.kct_iid || '').trim();
    const kctName = String(parsed.kctName || payload.kct_name || '').trim();
    const ctvNote = String(parsed.ctvNote || payload.ctv_note || '').trim();
    const showFlow = payload.show_flow !== false;

    return await runWithWindowUiLock(chromeTabId, async () => {
        await activateTabForDomAction(chromeTabId);
        await ensureLmsBridge(chromeTabId);
        await callMainMethod(chromeTabId, '__KIID_LMS_API', 'setFlowHighlight', [showFlow]).catch(() => {});

        const logs = [];
        sendHeartbeat(extTabId, `Tìm ${qid}`, qid, 'busy', chromeTabId);
        await callMainMethod(chromeTabId, '__KIID_LMS_API', 'searchQuestion', [qid]);

        if (statusCode) {
            sendHeartbeat(extTabId, `Tick trạng thái ${qid}`, qid, 'busy', chromeTabId);
            const stRes = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'setStatusOutside', [qid, statusCode, rejectReason]);
            if (stRes && stRes.message) logs.push(stRes.message);
        }

        if (statusCode !== 'rejected') {
            const needKct = !!(kctIid && kctIid !== 'NONE');
            const needCtv = !!(ctvNote && !/^(KHÔNG|KHONG|NONE|N\/A)$/i.test(ctvNote) && /^CTV\s+/i.test(ctvNote));

            if (needCtv || needKct) {
                const stepLabel = needCtv && needKct
                    ? `Sửa CTV + Gán KCT ${kctIid}`
                    : (needCtv ? `Thêm ghi chú CTV ${qid}` : `Gán KCT ${kctIid}`);
                sendHeartbeat(extTabId, stepLabel, qid, 'busy', chromeTabId);
                await performLmsOpenEdit(chromeTabId, qid);
                const editRes = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'editPromptAndKctInOpenForm', [{
                    ctvNote: needCtv ? ctvNote : '',
                    kctIid: needKct ? kctIid : '',
                    kctName,
                    showFlow
                }]);
                if (editRes && editRes.message) logs.push(editRes.message);
                await sleep(220);
                await callMainMethod(chromeTabId, '__KIID_LMS_API', 'closeAnyOpenEditModal', []).catch(() => {});
            }
        }

        setTabState(chromeTabId, 'idle', 'Sẵn sàng');
        const msg = logs.join(' | ') || `Đã áp dụng câu ${qid}`;
        sendLog('LMS', msg, 'OK');
        return { ok: true, message: msg };
    });
}

async function performGeminiProcess(chromeTabId, payload, extTabId = '') {
    const qid = payload.question_id || '';
    const jobPayload = { ...payload, prefer_work: geminiWorkMode };
    activeGeminiTabs.add(chromeTabId);
    sendHeartbeat(extTabId, `Gửi câu ${qid} tới Gemini`, qid, 'busy', chromeTabId);

    let lastFgActivateAt = 0;
    let fgActivating = false;
    const hbTimer = setInterval(async () => {
        try {
            const results = await chrome.scripting.executeScript({
                target: { tabId: chromeTabId },
                world: 'MAIN',
                func: () => (window.__KIID_GEM_API ? window.__KIID_GEM_API.getState() : null)
            });
            const st = results && results[0] && results[0].result;
            if (st) {
                if (st.needsForeground && !fgActivating && Date.now() - lastFgActivateAt > 1500) {
                    fgActivating = true;
                    lastFgActivateAt = Date.now();
                    runWithWindowUiLock(chromeTabId, () => activateTabForDomAction(chromeTabId))
                        .catch(() => {})
                        .finally(() => { fgActivating = false; });
                }
                if (st.statusText) {
                    sendHeartbeat(extTabId, st.statusText, st.currentId || qid, 'busy', chromeTabId);
                }
            }
        } catch (_) {}
    }, 900);

    try {
        await runWithWindowUiLock(chromeTabId, async () => {
            await activateTabForDomAction(chromeTabId);
            await ensureGeminiBridge(chromeTabId);
            await callMainMethod(chromeTabId, '__KIID_GEM_API', 'startQuestion', [jobPayload]);
        });
        const res = await callMainMethod(chromeTabId, '__KIID_GEM_API', 'awaitQuestionResult', []);
        setTabState(chromeTabId, 'idle', 'Sẵn sàng');
        return { output: (res && res.output) || '' };
    } finally {
        clearInterval(hbTimer);
        activeGeminiTabs.delete(chromeTabId);
        setTabState(chromeTabId, 'idle', 'Sẵn sàng');
    }
}

async function handleCommand(cmd) {
    const session = cmd.session;
    const extTabId = cmd.tab_id || '';
    const role = (cmd.role || '').toLowerCase();
    const action = cmd.action || '';
    const payload = cmd.payload || {};

    let chromeTabId = cmd.chrome_tab_id;
    try {
        chromeTabId = await resolveTabId(role, chromeTabId);

        if (role === 'lms') {
            const qid = payload.id || '';
            if (action === 'search_and_capture') {
                const cap = await performLmsCapture(chromeTabId, qid, extTabId);
                sendWs({ type: 'done', tab_id: extTabId, session, ok: true, data: { image: cap.dataUrl } });
                return;
            }
            if (action === 'search_only') {
                await runWithWindowUiLock(chromeTabId, async () => {
                    await activateTabForDomAction(chromeTabId);
                    await ensureLmsBridge(chromeTabId);
                    await callMainMethod(chromeTabId, '__KIID_LMS_API', 'searchQuestion', [qid]);
                });
                sendWs({ type: 'done', tab_id: extTabId, session, ok: true, data: { message: `Đã tìm ${qid}` } });
                return;
            }
            if (action === 'apply_classification') {
                const res = await performLmsApplyClassification(chromeTabId, payload, extTabId);
                sendWs({ type: 'done', tab_id: extTabId, session, ok: true, data: res });
                return;
            }
            if (action === 'collect_folder_ids') {
                const res = await runWithWindowUiLock(chromeTabId, async () => {
                    await activateTabForDomAction(chromeTabId);
                    await ensureLmsBridge(chromeTabId);
                    return await callMainMethod(chromeTabId, '__KIID_LMS_API', 'collectAllFolderQuestionIds', [payload || {}]);
                });
                sendWs({ type: 'done', tab_id: extTabId, session, ok: true, data: res });
                return;
            }
            if (action === 'open_dom_scanner') {
                await activateTabForDomAction(chromeTabId);
                await ensureLmsRelay(chromeTabId);
                await ensureLmsBridge(chromeTabId);
                const res = await callMainMethod(chromeTabId, '__KIID_LMS_API', 'openDomScannerOverlay', []);
                sendWs({ type: 'done', tab_id: extTabId, session, ok: true, data: res });
                return;
            }
            throw new Error(`Lệnh LMS không hợp lệ: ${action}`);
        }

        if (role === 'gemini') {
            if (action !== 'process_question') throw new Error(`Lệnh Gemini không hợp lệ: ${action}`);
            const res = await performGeminiProcess(chromeTabId, payload, extTabId);
            sendWs({ type: 'done', tab_id: extTabId, session, ok: true, data: res });
            return;
        }

        throw new Error(`Role không hợp lệ: ${role}`);
    } catch (err) {
        const msg = (err && err.message) ? err.message : String(err);
        if (role === 'lms' && typeof chromeTabId === 'number' && chromeTabId > 0) {
            setTabState(chromeTabId, 'idle', 'Sẵn sàng');
        }
        sendLog(role ? role.toUpperCase() : 'EXT', `Lỗi '${action}': ${msg}`, 'ERROR');
        sendWs({ type: 'done', tab_id: extTabId, session, ok: false, error: msg });
    }
}

async function handleAbortAll() {
    const snap = await discoverMatchingTabs();
    const targetIds = new Set([...activeGeminiTabs, ...snap.gemini.map((g) => g.chrome_tab_id)]);
    for (const tabId of targetIds) {
        try {
            await chrome.scripting.executeScript({
                target: { tabId },
                world: 'MAIN',
                func: () => {
                    if (window.__KIID_GEM_API && window.__KIID_GEM_API.requestAbort) {
                        window.__KIID_GEM_API.requestAbort();
                    }
                }
            });
        } catch (_) {}
    }
}

function stopWsTimers() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
}

function scheduleReconnect() {
    if (reconnectTimer) return;
    const wait = reconnectDelayMs;
    reconnectDelayMs = Math.min(15000, Math.round(reconnectDelayMs * 1.5));
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectWebSocket();
    }, wait);
}

function connectWebSocket(force = false) {
    if (force && ws) { try { ws.close(); } catch (_) {} ws = null; }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    stopWsTimers();
    wsState = 'connecting';
    let sock;
    try {
        sock = new WebSocket(wsUrl);
    } catch (_) {
        wsState = 'disconnected';
        scheduleReconnect();
        return;
    }
    ws = sock;

    sock.onopen = () => {
        if (ws !== sock) return;
        wsState = 'connected';
        reconnectDelayMs = 1500;
        lastPongTime = Date.now();
        sendWs({ type: 'ping' });
        syncTabs().catch(() => {});
        pingTimer = setInterval(() => {
            if (ws === sock && sock.readyState === WebSocket.OPEN) sendWs({ type: 'ping' });
        }, 10000);
    };

    sock.onmessage = (ev) => {
        if (ws !== sock) return;
        try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'pong') {
                lastPongTime = Date.now();
                if (msg.stop_flag) handleAbortAll().catch(() => {});
                if (msg.discord_webhook_url) {
                    discordWebhookUrl = String(msg.discord_webhook_url).trim();
                }
            } else if (msg.type === 'command') {
                handleCommand(msg);
            } else if (msg.type === 'abort') {
                handleAbortAll().catch(() => {});
            }
        } catch (_) {}
    };

    sock.onclose = () => {
        if (ws !== sock) return;
        ws = null;
        wsState = 'disconnected';
        stopWsTimers();
        scheduleReconnect();
    };
    sock.onerror = () => {};
}

async function initExtension() {
    try {
        if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
            await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
        }
    } catch (_) {}
    try {
        const stored = await chrome.storage.local.get(['kiid_ws_url', 'kiid_gemini_work_mode']);
        if (stored && stored.kiid_ws_url && /^wss?:\/\//i.test(stored.kiid_ws_url)) wsUrl = stored.kiid_ws_url.trim();
        if (stored && typeof stored.kiid_gemini_work_mode === 'boolean') geminiWorkMode = stored.kiid_gemini_work_mode;
    } catch (_) {}
    try { chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 }); } catch (_) {}

    const snap = await discoverMatchingTabs().catch(() => ({ lms: [], gemini: [] }));
    for (const g of (snap.gemini || [])) {
        if (g && g.chrome_tab_id) await ensureGeminiPskill(g.chrome_tab_id);
    }
    connectWebSocket();
}

chrome.runtime.onInstalled.addListener(() => initExtension());
chrome.runtime.onStartup.addListener(() => initExtension());

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === KEEPALIVE_ALARM) {
        if (!ws || ws.readyState !== WebSocket.OPEN) connectWebSocket();
        else { sendWs({ type: 'ping' }); syncTabs().catch(() => {}); }
    }
});

chrome.tabs.onCreated.addListener(() => scheduleTabsSync(150));
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url || changeInfo.status === 'complete' || changeInfo.title) scheduleTabsSync(150);
    if (changeInfo.status === 'complete' && tab && classifyTab(tab)?.role === 'gemini') ensureGeminiPskill(tabId);
});
chrome.tabs.onRemoved.addListener(() => scheduleTabsSync(100));
chrome.tabs.onReplaced.addListener(() => scheduleTabsSync(150));

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'get_status') {
        const afterId = Number(msg.afterLogId || 0);
        discoverMatchingTabs().then((snap) => {
            const enrich = (arr, isGem) => (arr || []).map((t, idx) => {
                const rt = tabRuntimeState.get(t.chrome_tab_id) || {};
                return {
                    ...t,
                    slot: idx + 1,
                    tab_id: `${isGem ? 'gem' : 'lms'}_ext_${t.chrome_tab_id}`,
                    state: rt.state || 'idle',
                    status_text: rt.status_text || 'Sẵn sàng',
                    current_id: rt.current_id || ''
                };
            });
            sendResponse({
                wsState,
                wsUrl,
                lastPongTime,
                tabs: snap,
                lms: enrich(snap.lms, false),
                gemini: enrich(snap.gemini, true),
                logs: extLogBuffer.filter((l) => l.id > afterId)
            });
        }).catch((err) => {
            sendResponse({ wsState, wsUrl, error: err.message, tabs: syncedSnapshot, lms: [], gemini: [], logs: [] });
        });
        return true;
    }

    if (msg.type === 'reconnect') {
        connectWebSocket(true);
        sendResponse({ ok: true, wsState, wsUrl });
        return false;
    }

    if (msg.type === 'exec_job') {
        (async () => {
            const action = String(msg.action || '');
            try {
                if (action === 'lms_capture') {
                    const qid = String(msg.id || '').trim();
                    const lmsTabId = await resolveTabId('lms', msg.chromeTabId);
                    const cap = await performLmsCapture(lmsTabId, qid);
                    sendResponse({ ok: true, image: cap.dataUrl, width: cap.width, height: cap.height, source: cap.source });
                    return;
                }
                if (action === 'gemini_process') {
                    const gemTabId = await resolveTabId('gemini', msg.chromeTabId);
                    const res = await performGeminiProcess(gemTabId, {
                        question_id: msg.id || '',
                        image: msg.image || '',
                        prompt: msg.prompt || '',
                        timeout_ms: Number(msg.timeoutSec || 210) * 1000
                    });
                    sendResponse({ ok: true, output: res.output });
                    return;
                }
                if (action === 'apply_classification') {
                    const lmsTabId = await resolveTabId('lms', msg.chromeTabId);
                    const res = await performLmsApplyClassification(lmsTabId, msg);
                    sendResponse({ ok: true, message: res.message });
                    return;
                }
                if (action === 'collect_folder_ids') {
                    const lmsTabId = await resolveTabId('lms', msg.chromeTabId);
                    const res = await runWithWindowUiLock(lmsTabId, async () => {
                        await activateTabForDomAction(lmsTabId);
                        await ensureLmsBridge(lmsTabId);
                        return await callMainMethod(lmsTabId, '__KIID_LMS_API', 'collectAllFolderQuestionIds', [msg.options || {}]);
                    });
                    sendResponse({ ok: true, ...res });
                    return;
                }
                if (action === 'open_dom_scanner') {
                    const lmsTabId = await resolveTabId('lms', msg.chromeTabId);
                    await activateTabForDomAction(lmsTabId);
                    await ensureLmsRelay(lmsTabId);
                    await ensureLmsBridge(lmsTabId);
                    const res = await callMainMethod(lmsTabId, '__KIID_LMS_API', 'openDomScannerOverlay', []);
                    sendResponse({ ok: true, ...res });
                    return;
                }
                throw new Error(`Lệnh Extension không hợp lệ: ${action}`);
            } catch (err) {
                const errMsg = (err && err.message) ? err.message : String(err);
                sendLog(action.startsWith('gemini') ? 'GEMINI' : 'LMS', `Lỗi ${action}: ${errMsg}`, 'ERROR');
                sendResponse({ ok: false, error: errMsg });
            }
        })();
        return true;
    }

    if (msg.type === 'send_discord') {
        sendDiscordDirect(msg.content).then((ok) => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
        return true;
    }

    if (msg.type === 'set_keep_awake') {
        setKeepAwake(!!msg.active);
        sendResponse({ ok: true });
        return false;
    }

    if (msg.type === 'abort_all') {
        setKeepAwake(false);
        handleAbortAll().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
        return true;
    }

    if (msg.type === 'save_dom_dump') {
        const httpBase = wsUrl.replace(/^ws/i, 'http').replace(/\/ws$/i, '');
        fetch(`${httpBase}/api/dom_dump`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                section: msg.section || 'SCAN',
                url: msg.url || '',
                content: msg.content || '',
                mode: msg.mode || 'append'
            })
        })
            .then((r) => r.json())
            .then((j) => sendResponse(j))
            .catch((err) => sendResponse({ ok: false, error: (err && err.message) ? err.message : String(err) }));
        return true;
    }

    if (msg.type === 'log') {
        sendLog(msg.role || 'GEMINI', msg.message || '', msg.level || 'INFO');
        sendResponse({ ok: true });
        return false;
    }

    return false;
});

initExtension();
