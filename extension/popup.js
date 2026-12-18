'use strict';

const wsBadge = document.getElementById('wsBadge');
const lmsInfo = document.getElementById('lmsInfo');
const gemInfo = document.getElementById('gemInfo');
const msgEl = document.getElementById('msg');

function setMsg(txt, color = '#475569') {
    msgEl.textContent = txt;
    msgEl.style.color = color;
}

function renderStatus(res) {
    if (!res) return;
    wsBadge.className = 'badge';
    if (res.wsState === 'connected') {
        wsBadge.classList.add('ok');
        wsBadge.textContent = '● Online :5066';
    } else if (res.wsState === 'connecting') {
        wsBadge.classList.add('wait');
        wsBadge.textContent = '● Đang nối...';
    } else {
        wsBadge.textContent = '● Offline :5066';
    }
    const lms = (res.tabs && res.tabs.lms) || [];
    const gem = (res.tabs && res.tabs.gemini) || [];
    lmsInfo.textContent = lms.length > 0 ? `${lms.length} tab (#${lms[0].chrome_tab_id})` : 'Chưa mở LMS';
    lmsInfo.style.color = lms.length > 0 ? '#065f46' : '#dc2626';
    gemInfo.textContent = gem.length > 0 ? `${gem.length} tab` : 'Chưa mở Gemini';
    gemInfo.style.color = gem.length > 0 ? '#065f46' : '#dc2626';
}

function refresh() {
    chrome.runtime.sendMessage({ type: 'get_status' }, (res) => {
        if (!chrome.runtime.lastError && res) renderStatus(res);
    });
}

document.getElementById('openSidePanelBtn').addEventListener('click', () => {
    chrome.windows.getCurrent((w) => {
        if (chrome.sidePanel && chrome.sidePanel.open && w && w.id) {
            chrome.sidePanel.open({ windowId: w.id }).catch(() => {
                chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
            });
        } else {
            chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
        }
    });
});

document.getElementById('openScannerBtn').addEventListener('click', () => {
    setMsg('Đang mở KiID DOM Scanner trên tab LMS...', '#0d9488');
    chrome.runtime.sendMessage({ type: 'exec_job', action: 'open_dom_scanner' }, (res) => {
        if (chrome.runtime.lastError) {
            setMsg('Lỗi: ' + chrome.runtime.lastError.message, '#dc2626');
            return;
        }
        if (res && res.ok) setMsg('✅ Đã bật DOM Scanner trên tab LMS!', '#065f46');
        else setMsg('❌ ' + ((res && res.error) || 'Không mở được Scanner'), '#dc2626');
    });
});

document.getElementById('openDashBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: 'http://127.0.0.1:5066/' });
});

document.getElementById('openDpBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: 'http://127.0.0.1:5066/data_processor.html' });
});

document.getElementById('reconnectBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'reconnect' }, () => {
        setMsg('Đã gửi yêu cầu kết nối lại :5066', '#0d9488');
        setTimeout(refresh, 400);
    });
});

refresh();
setInterval(refresh, 1500);
