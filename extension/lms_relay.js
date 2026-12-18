(() => {
    'use strict';

    const runtimeId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) ? chrome.runtime.id : '';
    if (window.__KIID_LMS_RELAY_ID__ === runtimeId && runtimeId) return;

    if (typeof window.__KIID_LMS_RELAY_CLEANUP__ === 'function') {
        try { window.__KIID_LMS_RELAY_CLEANUP__(); } catch (_) {}
    }

    window.__KIID_LMS_RELAY_ID__ = runtimeId;

    const onDumpReq = (ev) => {
        const detail = (ev && ev.detail) || {};
        const reqId = detail.reqId || '';
        if (!reqId) return;

        try {
            chrome.runtime.sendMessage(
                {
                    type: 'save_dom_dump',
                    reqId,
                    section: detail.section || 'SCAN',
                    url: detail.url || location.href,
                    content: detail.content || '',
                    mode: detail.mode || 'append'
                },
                (res) => {
                    if (chrome.runtime.lastError) {
                        window.dispatchEvent(
                            new CustomEvent('kiid-dom-dump-res', {
                                detail: { ok: false, reqId, error: chrome.runtime.lastError.message }
                            })
                        );
                        return;
                    }
                    window.dispatchEvent(
                        new CustomEvent('kiid-dom-dump-res', {
                            detail: { ...(res || { ok: false }), reqId }
                        })
                    );
                }
            );
        } catch (err) {
            window.dispatchEvent(
                new CustomEvent('kiid-dom-dump-res', {
                    detail: { ok: false, reqId, error: (err && err.message) ? err.message : String(err) }
                })
            );
        }
    };

    window.addEventListener('kiid-dom-dump-req', onDumpReq);
    window.__KIID_LMS_RELAY_CLEANUP__ = () => {
        window.removeEventListener('kiid-dom-dump-req', onDumpReq);
    };
})();
