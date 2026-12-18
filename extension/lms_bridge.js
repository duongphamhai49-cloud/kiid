(() => {
    'use strict';

    const BRIDGE_VERSION = '20261218_kiid_v10';
    if (window.__KIID_LMS_VERSION__ === BRIDGE_VERSION && window.__KIID_LMS_API) return;
    window.__KIID_LMS_BRIDGE__ = true;
    window.__KIID_LMS_VERSION__ = BRIDGE_VERSION;

    let captureRestoreState = null;

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function nextFrames(count = 2) {
        return new Promise((resolve) => {
            const step = (n) => {
                if (n <= 0) {
                    resolve();
                    return;
                }
                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => step(n - 1));
                } else {
                    setTimeout(() => step(n - 1), 16);
                }
            };
            step(count);
        });
    }

    function isElementVisible(el) {
        if (!el || !el.isConnected) return false;
        if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
        try {
            const st = window.getComputedStyle(el);
            if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
        } catch (_) {}
        if (el.closest('.ant-tabs-tabpane-inactive, .d-none, [hidden], [aria-hidden="true"], #kiid-dom-scanner-panel, #kiid-lms-toast, .kiid-flow-tag, .kiid-verify-tag')) {
            return false;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const tabPane = el.closest('.ant-tabs-tabpane');
        if (tabPane) {
            if (tabPane.classList.contains('ant-tabs-tabpane-inactive') || tabPane.getAttribute('aria-hidden') === 'true') {
                return false;
            }
            if (!tabPane.classList.contains('ant-tabs-tabpane-active') && tabPane.closest('.ant-tabs-content-animated')) {
                const vw = window.innerWidth || document.documentElement.clientWidth || 1920;
                const paneRect = tabPane.getBoundingClientRect();
                if (paneRect.right <= -20 || paneRect.left >= vw + 100) return false;
            }
        }
        return true;
    }

    function simulateClick(element) {
        if (!element) return;
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const baseInit = {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            screenX: x,
            screenY: y,
            button: 0,
            buttons: 1
        };
        try {
            element.dispatchEvent(new PointerEvent('pointerdown', { ...baseInit, pointerId: 1, pointerType: 'mouse' }));
        } catch (_) {}
        element.dispatchEvent(new MouseEvent('mousedown', { ...baseInit, detail: 1 }));
        try {
            element.dispatchEvent(new PointerEvent('pointerup', { ...baseInit, pointerId: 1, pointerType: 'mouse' }));
        } catch (_) {}
        element.dispatchEvent(new MouseEvent('mouseup', { ...baseInit, detail: 1 }));
        element.dispatchEvent(new MouseEvent('click', { ...baseInit, detail: 1 }));
    }

    function setSearchReactInputValue(element, value) {
        if (!element) return;
        const lastValue = element.value || '';
        try {
            const wrap = element.closest('.ant-input-affix-wrapper');
            const clearBtn = wrap ? wrap.querySelector('.ant-input-clear-icon') : null;
            if (lastValue && clearBtn && isElementVisible(clearBtn)) {
                clearBtn.click();
            }
        } catch (_) {}

        try { element.focus(); } catch (_) {}
        try { element.click(); } catch (_) {}

        try {
            if (typeof element.select === 'function') element.select();
            document.execCommand('insertText', false, value);
        } catch (_) {}

        const proto = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (nativeSetter) {
            try { nativeSetter.call(element, value); } catch (_) { element.value = value; }
        } else {
            element.value = value;
        }
        element.setAttribute('value', value);

        try {
            const tracker = element._valueTracker;
            if (tracker) tracker.setValue(lastValue === value ? lastValue + '\u200B' : lastValue);
        } catch (_) {}

        try {
            element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        } catch (_) {
            element.dispatchEvent(new Event('input', { bubbles: true }));
        }
        element.dispatchEvent(new Event('change', { bubbles: true }));

        try {
            const propsKey = Object.keys(element).find((k) => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
            const rProps = propsKey ? element[propsKey] : null;
            if (rProps && typeof rProps.onChange === 'function') {
                rProps.onChange({ target: element, currentTarget: element, type: 'change', bubbles: true });
            }
        } catch (_) {}
    }

    window.__KIID_FLOW_HIGHLIGHT__ = window.__KIID_FLOW_HIGHLIGHT__ !== false;
    const _kiidFlowState = new WeakMap();

    function setFlowHighlight(enabled) {
        window.__KIID_FLOW_HIGHLIGHT__ = !!enabled;
        if (!enabled) clearAllFlowHighlights();
        return { ok: true, enabled: window.__KIID_FLOW_HIGHLIGHT__ };
    }

    function clearAllFlowHighlights() {
        document.querySelectorAll('.kiid-flow-tag, .kiid-verify-tag').forEach((n) => n.remove());
        document.querySelectorAll('[data-kiid-flow="1"], [data-kiid-hl="1"]').forEach((el) => {
            const st = _kiidFlowState.get(el);
            if (st) {
                if (st.timer) clearTimeout(st.timer);
                try {
                    el.style.outline = st.outline;
                    el.style.outlineOffset = st.outlineOffset;
                    el.style.boxShadow = st.boxShadow;
                    el.style.backgroundColor = st.bg;
                } catch (_) {}
                _kiidFlowState.delete(el);
            } else {
                try {
                    el.style.outline = el._kiidOldOutline || '';
                    el.style.boxShadow = el._kiidOldShadow || '';
                } catch (_) {}
            }
            el.removeAttribute('data-kiid-flow');
            el.removeAttribute('data-kiid-hl');
        });
    }

    function flashFlowStep(el, stepLabel, color = '#0d9488', durationMs = 2600) {
        if (stepLabel) showToast(stepLabel, 'run', Math.max(1800, durationMs));
        if (!window.__KIID_FLOW_HIGHLIGHT__ || !el || !el.isConnected) return;
        try {
            let st = _kiidFlowState.get(el);
            if (!st) {
                st = {
                    timer: null,
                    outline: el.style.outline,
                    outlineOffset: el.style.outlineOffset,
                    boxShadow: el.style.boxShadow,
                    bg: el.style.backgroundColor
                };
                _kiidFlowState.set(el, st);
            } else if (st.timer) {
                clearTimeout(st.timer);
            }
            el.setAttribute('data-kiid-flow', '1');
            el.style.outline = `3px solid ${color}`;
            el.style.outlineOffset = '2px';
            el.style.boxShadow = `0 0 0 4px ${color}38`;

            document.querySelectorAll('.kiid-flow-tag').forEach((n) => n.remove());
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0 && stepLabel) {
                const tag = document.createElement('div');
                tag.className = 'kiid-flow-tag';
                tag.setAttribute('data-html2canvas-ignore', 'true');
                tag.textContent = stepLabel;
                tag.style.cssText = `position:fixed;left:${Math.max(4, Math.round(r.left))}px;top:${Math.max(4, Math.round(r.top - 22))}px;z-index:2147483646;background:${color};color:#fff;font-family:system-ui,sans-serif;font-size:11px;font-weight:700;padding:2px 8px;border-radius:5px;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,0.3);`;
                document.body.appendChild(tag);
                setTimeout(() => { if (tag.isConnected) tag.remove(); }, durationMs);
            }

            st.timer = setTimeout(() => {
                const cur = _kiidFlowState.get(el);
                if (!cur) return;
                try {
                    el.style.outline = cur.outline;
                    el.style.outlineOffset = cur.outlineOffset;
                    el.style.boxShadow = cur.boxShadow;
                    el.style.backgroundColor = cur.bg;
                    el.removeAttribute('data-kiid-flow');
                } catch (_) {}
                _kiidFlowState.delete(el);
            }, durationMs);
        } catch (_) {}
    }

    function showToast(text, tone = 'run', durationMs = 2200) {
        try {
            if (!document.body) return;
            let toast = document.getElementById('kiid-lms-toast');
            if (!toast) {
                toast = document.createElement('div');
                toast.id = 'kiid-lms-toast';
                toast.setAttribute('data-html2canvas-ignore', 'true');
                document.body.appendChild(toast);
            }
            const palette = tone === 'ok'
                ? { bg: 'rgba(6, 78, 59, 0.94)', bd: '#14b8a6', fg: '#ecfdf5' }
                : (tone === 'err'
                    ? { bg: 'rgba(127, 29, 29, 0.94)', bd: '#ef4444', fg: '#fef2f2' }
                    : { bg: 'rgba(15, 23, 42, 0.92)', bd: '#2dd4bf', fg: '#f0fdfa' });
            toast.style.cssText = `position:fixed;bottom:16px;right:16px;z-index:2147483647;pointer-events:none;padding:8px 14px;border-radius:10px;font-family:system-ui,-apple-system,sans-serif;font-size:12.5px;font-weight:700;background:${palette.bg};color:${palette.fg};border:1.5px solid ${palette.bd};box-shadow:0 8px 24px rgba(0,0,0,0.28);`;
            toast.textContent = `KiID • ${text}`;
            clearTimeout(toast._hideTimer);
            if (durationMs > 0) {
                toast._hideTimer = setTimeout(() => {
                    if (toast && toast.isConnected) toast.remove();
                }, durationMs);
            }
        } catch (_) {}
    }

    // ==========================================
    // SEARCH & CAPTURE (LOTUSLMS)
    // ==========================================
    function getVisibleModalBodies() {
        const bodies = Array.from(document.querySelectorAll('.ant-modal-body, .ant-drawer-body, [role="dialog"] .ant-modal-body, div[role="dialog"]:not(.ant-modal-wrap)'));
        const seen = new Set();
        const out = [];
        for (const el of bodies) {
            if (!el || seen.has(el)) continue;
            seen.add(el);
            const wrap = el.closest('.ant-modal-wrap');
            if (wrap && window.getComputedStyle(wrap).display === 'none') continue;
            if (!isElementVisible(el)) continue;
            out.push(el);
        }
        return out;
    }

    async function closeAnyOpenEditModal() {
        for (let attempt = 0; attempt < 4; attempt++) {
            const modals = getVisibleModalBodies();
            const topBody = modals.length > 0
                ? modals[modals.length - 1]
                : Array.from(document.querySelectorAll('.ant-modal-wrap, .ant-modal')).find((m) => {
                    return isElementVisible(m) && !!m.querySelector('.wrapper-quill, .ql-editor, .grid-editor, form');
                });
            if (!topBody) return;
            const scope = topBody.closest('.ant-modal-content, .ant-modal-wrap, .ant-modal, [role="dialog"]') || topBody;
            const closeX = scope.querySelector('button.close-button, button[aria-label="Close"], .ant-modal-close');
            const cancelBtn = Array.from(scope.querySelectorAll('button')).find((b) => {
                if (!isElementVisible(b)) return false;
                const t = (b.textContent || '').trim().toLowerCase();
                return t === 'hủy' || t === 'đóng' || t === 'cancel' || t === 'close';
            });
            const btn = (closeX && isElementVisible(closeX)) ? closeX : cancelBtn;
            if (!btn) return;
            btn.click();
            const closeDeadline = Date.now() + 260;
            while (Date.now() < closeDeadline) {
                if (!isElementVisible(topBody)) break;
                await sleep(30);
            }
        }
    }

    function findSearchInput() {
        const exactInputSelector = 'div.ant-col.ant-form-item-control-wrapper:nth-of-type(2) > div.ant-form-item-control > span.ant-form-item-children > input.ant-input';
        const exactEl = document.querySelector(exactInputSelector);
        if (exactEl && isElementVisible(exactEl)) {
            return { el: exactEl, reason: 'exactSelector' };
        }

        const allInputs = Array.from(document.querySelectorAll('div.schema-form input.ant-input, .question-bank-search input, input.ant-input, input[type="text"], input[type="search"], input:not([type])'))
            .filter((el) => isElementVisible(el) && !el.disabled && !el.classList.contains('ant-input-disabled') && !el.closest('table, .ant-modal, .question-panel') && !el.classList.contains('ant-select-search__field'));

        let best = null;
        let bestScore = -1;
        for (const el of allInputs) {
            let score = 0;
            const ph = (el.placeholder || '').toLowerCase();
            const itemWrap = el.closest('.ant-form-item, .form-group, .col-md-3, .col-md-4, .question-bank-search__config');
            const labelTxt = itemWrap ? (itemWrap.textContent || '').toLowerCase() : '';
            if (ph.includes('mã') || ph.includes('id câu hỏi') || ph.includes('nhập mã')) score += 40;
            else if (ph.includes('tìm') || ph.includes('nhập') || ph.includes('search') || ph.includes('id')) score += 25;
            if (labelTxt.includes('nhập nội dung muốn tìm kiếm') || labelTxt.includes('tìm kiếm')) score += 35;
            if (labelTxt.includes('mã câu hỏi') || labelTxt.includes('id câu hỏi') || labelTxt.includes('id')) score += 20;
            if (el.closest('.question-bank-search, .schema-form, .content-manager-container')) score += 10;
            if (el.offsetWidth >= 180) score += 8;
            if (score > bestScore) {
                bestScore = score;
                best = el;
            }
        }
        if (best) return { el: best, reason: `scored(${bestScore})` };
        if (exactEl) return { el: exactEl, reason: 'exactSelectorUnchecked' };
        return { el: null, reason: 'none' };
    }

    function findSearchButton(searchInput) {
        const bankSubmitBtn = document.querySelector('.question-bank-search__submit button.btn-primary, .question-bank-search__submit button.ant-btn-primary, .question-bank-search__submit button');
        if (bankSubmitBtn && isElementVisible(bankSubmitBtn)) return { el: bankSubmitBtn, reason: 'question-bank-search__submit' };

        const scope = searchInput ? (searchInput.closest('.ant-tabs-tabpane, form, .ant-form, .content-manager-container, main') || document) : document;
        const scopedBtns = Array.from(scope.querySelectorAll('button')).filter(isElementVisible);
        const byText = scopedBtns.find((btn) => {
            const txt = (btn.textContent || '').trim().toLowerCase();
            return txt.includes('tìm kiếm') || txt === 'tìm' || txt.includes('search');
        });
        if (byText) return { el: byText, reason: `scopedBtn("${byText.textContent.trim()}")` };

        const globalBtns = Array.from(document.querySelectorAll('button')).filter(isElementVisible);
        const gBtn = globalBtns.find((btn) => {
            const txt = (btn.textContent || '').trim().toLowerCase();
            return txt.includes('tìm kiếm') || txt.includes('search');
        });
        return { el: gBtn || null, reason: gBtn ? 'globalBtn' : 'enterKeyFallback' };
    }

    function getSearchResultSignature(questionId = '') {
        const rows = Array.from(document.querySelectorAll('tr.ant-table-row, table.tw-table tbody tr, table.tw-table tr:not(:first-child)')).filter(isElementVisible);
        const panels = Array.from(document.querySelectorAll('div.question-panel, div[id^="question-wrapper-id-"]')).filter(isElementVisible);
        const links = Array.from(document.querySelectorAll('a[href*="questionId"]')).filter(isElementVisible);
        const hasIdMatch = !!(questionId && (
            document.getElementById(`question-wrapper-id-${questionId}`) ||
            document.getElementById(`question-header-${questionId}`) ||
            links.some((a) => (a.getAttribute('href') || '').includes(questionId)) ||
            panels.some((p) => (p.id || '').includes(questionId) || (p.textContent || '').includes(questionId)) ||
            rows.some((r) => (r.textContent || '').includes(questionId))
        ));
        const sig = rows.map((r) => (r.textContent || '').slice(0, 60)).join('|') + '##' + panels.map((p) => p.id || (p.textContent || '').slice(0, 40)).join('|');
        const hasAnyRow = rows.length > 0 || panels.length > 0 || links.length > 0;
        const emptyVisible = Array.from(document.querySelectorAll('.ant-empty, .ant-table-placeholder')).some(isElementVisible);
        return { sig, hasAnyRow, hasIdMatch, emptyVisible, rowCount: rows.length, panelCount: panels.length };
    }

    async function searchQuestion(questionId) {
        await closeAnyOpenEditModal();

        const qStr = String(questionId || '').trim();
        const isExactHexId = /^[a-f0-9]{24}$/i.test(qStr);
        const inpFound = findSearchInput();
        const searchInput = inpFound.el;
        if (!searchInput) {
            throw new Error(`Không tìm thấy ô nhập ID trên LMS (URL: ${location.pathname} — hãy mở tab Ngân hàng câu hỏi)!`);
        }

        const triggerSearch = () => {
            flashFlowStep(searchInput, `Tìm câu ${qStr}`, '#0284c7', 1600);
            setSearchReactInputValue(searchInput, qStr);
            const btnFound = findSearchButton(searchInput);
            const searchBtn = btnFound.el;
            if (searchBtn) {
                flashFlowStep(searchBtn, 'Bấm Tìm kiếm', '#0284c7', 1400);
                searchBtn.click();
            } else {
                for (const evType of ['keydown', 'keypress', 'keyup']) {
                    searchInput.dispatchEvent(new KeyboardEvent(evType, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                }
            }
            return btnFound;
        };

        const beforeState = getSearchResultSignature(qStr);
        const btnFound = triggerSearch();
        const searchBtn = btnFound.el;
        await sleep(90);

        let sawBusy = false;
        const busyDeadline = Date.now() + 1200;
        while (Date.now() < busyDeadline) {
            const busy = (searchBtn && (searchBtn.disabled || searchBtn.classList.contains('ant-btn-loading') || searchBtn.classList.contains('is-loading'))) ||
                !!Array.from(document.querySelectorAll('.ant-table-spin-holder, .ant-spin-spinning, .ant-table-loading')).some(isElementVisible);
            if (busy) {
                sawBusy = true;
                break;
            }
            const probe = getSearchResultSignature(qStr);
            if (probe.hasIdMatch) break;
            await sleep(80);
        }

        let searchFinished = false;
        let retried = false;
        const waitStart = Date.now();
        const waitDeadline = waitStart + 20000;
        while (Date.now() < waitDeadline) {
            const curBtn = findSearchButton(searchInput).el || searchBtn;
            const disabled = curBtn ? (curBtn.disabled || curBtn.getAttribute('disabled') !== null || curBtn.classList.contains('ant-btn-loading') || curBtn.classList.contains('disabled')) : false;
            const spinning = Array.from(document.querySelectorAll('.ant-table-spin-holder, .ant-spin-spinning, .ant-spin, .ant-table-loading')).some(isElementVisible);

            if (!disabled && !spinning) {
                const curState = getSearchResultSignature(qStr);
                if (curState.emptyVisible && !curState.hasAnyRow && (sawBusy || (Date.now() - waitStart) > 1000)) {
                    throw new Error(`LMS không có dữ liệu cho ID ${qStr}.`);
                }
                if (isExactHexId) {
                    if (curState.hasIdMatch) {
                        searchFinished = true;
                        break;
                    }
                    if (!retried && (Date.now() - waitStart) > 2800) {
                        retried = true;
                        triggerSearch();
                        await sleep(160);
                        continue;
                    }
                } else {
                    const updatedEnough = curState.hasIdMatch || sawBusy || (curState.sig !== beforeState.sig) || (Date.now() - waitStart >= 900);
                    if (curState.hasAnyRow && updatedEnough) {
                        searchFinished = true;
                        break;
                    }
                }
            }
            await sleep(110);
        }
        if (!searchFinished) {
            throw new Error(`Tìm kiếm ID ${qStr} bị timeout hoặc bảng chưa tải đúng câu ${qStr}.`);
        }

        const panelDeadline = Date.now() + 3000;
        while (Date.now() < panelDeadline) {
            const p = document.getElementById(`question-wrapper-id-${qStr}`) ||
                (!isExactHexId ? Array.from(document.querySelectorAll('div.question-panel, div[id^="question-wrapper-id-"], div.question-panel__content')).find(isElementVisible) : null);
            if (p && isElementVisible(p) && p.offsetHeight > 30) break;
            await sleep(100);
        }
        await sleep(180);
        return { ok: true, inputReason: inpFound.reason, btnReason: btnFound.reason };
    }

    function pickCaptureTarget(questionId = '') {
        const qStr = String(questionId || '').trim();
        const isExactHexId = /^[a-f0-9]{24}$/i.test(qStr);
        if (qStr) {
            const exactWrapper = document.getElementById(`question-wrapper-id-${qStr}`);
            if (exactWrapper && isElementVisible(exactWrapper)) {
                return { el: exactWrapper, source: `#question-wrapper-id-${qStr}` };
            }
            const byIdPanel = Array.from(document.querySelectorAll('div[id^="question-wrapper-id-"], div.question-panel')).find((el) => {
                return isElementVisible(el) && ((el.id || '').includes(qStr) || !!el.querySelector(`[id*="${qStr}"]`));
            });
            if (byIdPanel) {
                return { el: byIdPanel, source: `panel-match(${qStr})` };
            }
            if (isExactHexId) {
                throw new Error(`Không tìm thấy đúng khung câu hỏi ID ${qStr} — hủy chụp để tránh trùng ảnh câu cũ!`);
            }
        }
        const selectors = [
            'div.question-panel',
            'div[id^="question-wrapper-id-"]',
            'div.question-panel__content'
        ];
        for (const sel of selectors) {
            const el = Array.from(document.querySelectorAll(sel)).find(isElementVisible);
            if (el) return { el, source: sel };
        }
        const row = Array.from(document.querySelectorAll('tr.ant-table-row, .tw-table tbody tr, .tw-table tr:not(:first-child)')).find(isElementVisible);
        if (row) return { el: row, source: 'table-row' };
        return { el: document.body, source: 'document.body' };
    }

    function findScrollContainer(el) {
        let cur = el ? el.parentElement : null;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            try {
                const st = window.getComputedStyle(cur);
                const ov = st.overflowY;
                if ((ov === 'auto' || ov === 'scroll' || ov === 'overlay') && cur.scrollHeight > cur.clientHeight + 4) {
                    return cur;
                }
            } catch (_) {}
            cur = cur.parentElement;
        }
        return document.scrollingElement || document.documentElement || document.body;
    }

    async function scrollTargetOffsetToTop(target, sc, offsetY) {
        let scTop = 0;
        if (sc && sc !== document.scrollingElement && sc !== document.documentElement && sc !== document.body) {
            try { scTop = Math.max(0, sc.getBoundingClientRect().top); } catch (_) {}
        }
        const padTop = scTop + 12;
        const rBefore = target.getBoundingClientRect();
        const delta = (rBefore.top + offsetY) - padTop;
        if (Math.abs(delta) > 1) {
            if (sc && sc !== document.scrollingElement && sc !== document.documentElement && sc !== document.body) {
                const prev = sc.scrollTop;
                sc.scrollTop += delta;
                const leftover = delta - (sc.scrollTop - prev);
                if (Math.abs(leftover) > 1) window.scrollBy(0, leftover);
            } else {
                window.scrollBy(0, delta);
            }
        }
        await nextFrames(2);
        await sleep(55);
    }

    function hideOneOverlayElement(el) {
        if (!el || !captureRestoreState || captureRestoreState.hiddenSet.has(el)) return;
        captureRestoreState.hiddenSet.add(el);
        captureRestoreState.hiddenEls.push({
            el,
            vis: el.style.getPropertyValue('visibility'),
            pri: el.style.getPropertyPriority('visibility'),
            pe: el.style.getPropertyValue('pointer-events'),
            pePri: el.style.getPropertyPriority('pointer-events')
        });
        el.style.setProperty('visibility', 'hidden', 'important');
        el.style.setProperty('pointer-events', 'none', 'important');
    }

    function hideObstructingOverlays(target) {
        if (!target || !captureRestoreState) return;
        const knownSelectors = '#kiid-dom-scanner-panel, #kiid-lms-toast, header, nav, .ui-header-admin, .ant-layout-header, .ant-affix';
        for (const el of document.querySelectorAll(knownSelectors)) {
            if (el === target || target.contains(el) || el.contains(target)) continue;
            hideOneOverlayElement(el);
        }
        for (const el of document.querySelectorAll('*')) {
            if (el === document.body || el === document.documentElement || el === target) continue;
            if (target.contains(el) || el.contains(target)) continue;
            try {
                const st = window.getComputedStyle(el);
                if (!st || st.display === 'none' || st.visibility === 'hidden') continue;
                if (st.position === 'fixed' || st.position === 'sticky') {
                    const er = el.getBoundingClientRect();
                    if (er.width > 0 && er.height > 0) hideOneOverlayElement(el);
                }
            } catch (_) {}
        }
    }

    function measureCaptureSlice(target, sc, source) {
        const r = target.getBoundingClientRect();
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement.clientHeight || 720;
        const dpr = window.devicePixelRatio || 1;
        let scLeft = 0, scTop = 0, scRight = vw, scBot = vh;
        if (sc && sc !== document.scrollingElement && sc !== document.documentElement && sc !== document.body) {
            const sr = sc.getBoundingClientRect();
            scLeft = Math.max(0, sr.left);
            scTop = Math.max(0, sr.top);
            scRight = Math.min(vw, sr.right);
            scBot = Math.min(vh, sr.bottom);
        }
        const clipLeft = Math.max(0, scLeft, r.left);
        const clipRight = Math.min(vw, scRight, r.right);
        const clipTop = Math.max(0, scTop, r.top);
        const clipBottom = Math.min(vh, scBot, r.bottom);
        return {
            ok: true,
            source,
            dpr,
            viewportWidth: vw,
            viewportHeight: vh,
            targetWidth: Math.max(1, Math.round(r.width)),
            targetHeight: Math.max(1, Math.round(r.height)),
            clip: {
                left: clipLeft,
                top: clipTop,
                width: Math.max(0, clipRight - clipLeft),
                height: Math.max(0, clipBottom - clipTop)
            },
            destX: Math.max(0, Math.round(clipLeft - r.left)),
            destY: Math.max(0, Math.round(clipTop - r.top)),
            coveredBottomY: Math.max(0, clipBottom - r.top)
        };
    }

    async function prepareCapture(questionId = '') {
        finishCapture();
        clearAllFlowHighlights();
        const picked = pickCaptureTarget(questionId);
        const target = picked.el;
        const sc = findScrollContainer(target);

        const restore = {
            winScrollX: window.scrollX,
            winScrollY: window.scrollY,
            sc,
            scScrollTop: sc ? sc.scrollTop : 0,
            hiddenEls: [],
            hiddenSet: new Set()
        };

        try {
            const imgs = Array.from(target.querySelectorAll('img')).filter((im) => !im.complete);
            imgs.forEach((im) => { try { im.loading = 'eager'; } catch (_) {} });
            if (imgs.length > 0) {
                await Promise.race([
                    Promise.all(imgs.map((im) => new Promise((res) => {
                        im.addEventListener('load', res, { once: true });
                        im.addEventListener('error', res, { once: true });
                    }))),
                    sleep(2500)
                ]);
            }
        } catch (_) {}

        captureRestoreState = { ...restore, target, source: picked.source };
        hideObstructingOverlays(target);
        await scrollTargetOffsetToTop(target, sc, 0);
        hideObstructingOverlays(target);
        await nextFrames(2);
        return measureCaptureSlice(target, sc, picked.source);
    }

    async function scrollCaptureSlice(offsetY) {
        if (!captureRestoreState || !captureRestoreState.target || !captureRestoreState.target.isConnected) {
            throw new Error('Capture target bị mất khỏi DOM khi đang cuộn.');
        }
        const { target, sc, source } = captureRestoreState;
        await scrollTargetOffsetToTop(target, sc, Number(offsetY) || 0);
        hideObstructingOverlays(target);
        await nextFrames(2);
        return measureCaptureSlice(target, sc, source);
    }

    function finishCapture() {
        const st = captureRestoreState;
        captureRestoreState = null;
        if (!st) return { ok: true };
        for (const h of st.hiddenEls || []) {
            try {
                if (h.vis) h.el.style.setProperty('visibility', h.vis, h.pri || '');
                else h.el.style.removeProperty('visibility');
                if (h.pe) h.el.style.setProperty('pointer-events', h.pe, h.pePri || '');
                else h.el.style.removeProperty('pointer-events');
            } catch (_) {}
        }
        try {
            if (st.sc && st.sc !== document.scrollingElement && st.sc !== document.documentElement && st.sc !== document.body) {
                st.sc.scrollTop = st.scScrollTop;
            }
            window.scrollTo(st.winScrollX, st.winScrollY);
        } catch (_) {}
        return { ok: true };
    }

    // ==========================================
    // FOLDER ID COLLECTOR (LẤY TOÀN BỘ ID KHO)
    // ==========================================
    function extractIdsFromCurrentPage() {
        const ids = [];
        const seen = new Set();
        const pushId = (cand) => {
            const c = String(cand || '').trim();
            if (/^[a-f0-9]{24}$/i.test(c) && !seen.has(c)) {
                seen.add(c);
                ids.push(c);
            }
        };

        // 1. Direct question wrappers (matches dom_dump_lms.txt)
        document.querySelectorAll('div[id^="question-wrapper-id-"]').forEach((el) => {
            pushId(el.id.replace(/^question-wrapper-id-/, ''));
        });
        document.querySelectorAll('div[id^="question-inline-"], div[id^="question-header-"]').forEach((el) => {
            pushId(el.id.replace(/^question-(?:inline|header)-/, ''));
        });

        // 2. Edit / detail links with questionId=
        document.querySelectorAll('a[href*="questionId="]').forEach((a) => {
            const m = (a.getAttribute('href') || '').match(/questionId=([a-f0-9]{24})/i);
            if (m) pushId(m[1]);
        });

        // 3. Input IDs inside fill-in-the-blank questions
        document.querySelectorAll('input[id*="-input-"]').forEach((inp) => {
            const m = (inp.id || '').match(/^([a-f0-9]{24})-input-/i);
            if (m) pushId(m[1]);
        });

        // 4. React Fiber fallback on table rows
        document.querySelectorAll('table.tw-table tbody tr, tr.tw-table-row, tr.ant-table-row').forEach((tr) => {
            try {
                const fKey = Object.keys(tr).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                let cur = fKey ? tr[fKey] : null;
                for (let depth = 0; cur && depth < 6; depth++, cur = cur.return) {
                    const p = cur.memoizedProps;
                    if (!p) continue;
                    const rec = p.record || p.question || p.item || p.row;
                    if (rec && (rec._id || rec.id)) pushId(rec._id || rec.id);
                    if (typeof p.rowKey === 'string') pushId(p.rowKey);
                }
            } catch (_) {}
        });

        return ids;
    }

    function getPaginationControls() {
        const pagers = Array.from(document.querySelectorAll('.ant-pagination, ul.ant-pagination')).filter(isElementVisible);
        const pager = pagers[pagers.length - 1] || null;
        if (!pager) return null;
        const nextLi = pager.querySelector('li.ant-pagination-next');
        const nextBtn = nextLi ? (nextLi.querySelector('button, a') || nextLi) : null;
        const nextDisabled = !nextLi || nextLi.classList.contains('ant-pagination-disabled') || nextLi.getAttribute('aria-disabled') === 'true' || (nextBtn && nextBtn.disabled);
        const activeLi = pager.querySelector('li.ant-pagination-item-active');
        const currentPage = activeLi ? parseInt((activeLi.textContent || '').trim(), 10) || 1 : 1;
        const pageItems = Array.from(pager.querySelectorAll('li.ant-pagination-item'));
        const maxPage = pageItems.reduce((mx, li) => {
            const n = parseInt((li.textContent || '').trim(), 10);
            return (!isNaN(n) && n > mx) ? n : mx;
        }, currentPage);
        return { pager, nextLi, nextBtn, nextDisabled, currentPage, maxPage };
    }

    async function waitTableChange(prevSig, timeoutMs = 12000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const spinning = Array.from(document.querySelectorAll('.ant-table-spin-holder, .ant-spin-spinning, .ant-table-loading')).some(isElementVisible);
            const cur = getSearchResultSignature('').sig;
            if (!spinning && cur && cur !== prevSig) {
                await sleep(160);
                return true;
            }
            await sleep(120);
        }
        return false;
    }

    async function collectAllFolderQuestionIds(options = {}) {
        const maxPages = Math.max(1, Math.min(200, Number(options.maxPages || 100)));
        const allIds = [];
        const seen = new Set();
        const addBatch = (arr) => {
            let added = 0;
            for (const id of arr) {
                if (!seen.has(id)) {
                    seen.add(id);
                    allIds.push(id);
                    added++;
                }
            }
            return added;
        };

        // Optional: jump to page 1 first if not on page 1
        const p0 = getPaginationControls();
        if (p0 && p0.currentPage > 1) {
            const page1 = p0.pager.querySelector('li.ant-pagination-item-1, li.ant-pagination-item[title="1"]');
            if (page1) {
                const sig0 = getSearchResultSignature('').sig;
                simulateClick(page1.querySelector('a') || page1);
                await waitTableChange(sig0, 10000);
            }
        }

        let pagesVisited = 0;
        for (let pageLoop = 0; pageLoop < maxPages; pageLoop++) {
            pagesVisited++;
            const pageIds = extractIdsFromCurrentPage();
            addBatch(pageIds);
            showToast(`Đã quét trang ${pagesVisited}: ${allIds.length} ID`, 'run', 2500);

            const pg = getPaginationControls();
            if (!pg || pg.nextDisabled || !pg.nextBtn) {
                break;
            }

            const prevSig = getSearchResultSignature('').sig;
            try { pg.nextBtn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
            simulateClick(pg.nextBtn);
            const changed = await waitTableChange(prevSig, 12000);
            if (!changed) {
                break;
            }
        }

        showToast(`Hoàn tất quét kho: ${allIds.length} ID (${pagesVisited} trang)`, 'ok', 3000);
        return {
            ok: true,
            ids: allIds,
            total: allIds.length,
            pagesVisited
        };
    }

    // ==========================================
    // ROW HELPERS & STATUS TICK (OUTSIDE TABLE)
    // ==========================================
    function findQuestionRow(questionId = '') {
        if (questionId) {
            const wrap = document.getElementById(`question-wrapper-id-${questionId}`);
            if (wrap) {
                const tr = wrap.closest('tr.tw-table-row, tr.ant-table-row, tr');
                if (tr) return tr;
            }
            const link = document.querySelector(`a[href*="questionId=${questionId}"]`);
            if (link) {
                const tr = link.closest('tr.tw-table-row, tr.ant-table-row, tr');
                if (tr) return tr;
            }
        }
        return Array.from(document.querySelectorAll('table.tw-table tbody tr, tr.tw-table-row, tr.ant-table-row')).find(isElementVisible) || null;
    }

    async function setStatusOutside(questionId, statusCode, rejectReason = '') {
        if (!statusCode) throw new Error('Thiếu mã trạng thái cần tick (editing / completed_editing / rejected).');
        const row = findQuestionRow(questionId);
        if (!row) {
            throw new Error(`Không tìm thấy dòng câu hỏi ${questionId} trên bảng LMS.`);
        }

        const radioInput = row.querySelector(`input.ant-radio-input[value="${statusCode}"]`);
        if (!radioInput) {
            throw new Error(`Không tìm thấy radio trạng thái "${statusCode}" ở câu ${questionId}.`);
        }

        const label = radioInput.closest('label.ant-radio-wrapper') || radioInput.parentElement;
        if (radioInput.disabled || (label && label.classList.contains('ant-radio-wrapper-disabled'))) {
            throw new Error(`Radio trạng thái "${statusCode}" đang bị khóa (disabled) trên LMS!`);
        }

        const alreadyChecked = radioInput.checked || (label && label.classList.contains('ant-radio-wrapper-checked'));
        flashFlowStep(label || radioInput, `Tick trạng thái: ${statusCode}`, statusCode === 'rejected' ? '#dc2626' : '#0d9488', 2200);
        if (!alreadyChecked) {
            try { (label || radioInput).scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
            simulateClick(label || radioInput);
            await sleep(180);
        }

        if (statusCode === 'rejected') {
            // Wait for "Lý do loại" modal (.ant-modal.ant-modal-confirm)
            let rejectModal = null;
            const modalDeadline = Date.now() + 5000;
            while (Date.now() < modalDeadline) {
                const modals = Array.from(document.querySelectorAll('.ant-modal-content, .ant-modal.ant-modal-confirm, [role="dialog"]')).filter(isElementVisible);
                rejectModal = modals.find((m) => {
                    const titleEl = m.querySelector('.ant-modal-confirm-title');
                    const titleTxt = (titleEl ? titleEl.textContent : m.textContent || '').toLowerCase();
                    return titleTxt.includes('lý do loại');
                });
                if (rejectModal) break;
                await sleep(100);
            }
            if (!rejectModal) {
                throw new Error('Đã bấm radio Loại nhưng không thấy hiện bảng "Lý do loại"!');
            }

            const formScope = rejectModal.querySelector('.ant-modal-confirm-content .schema-form, .ant-modal-confirm-content') || rejectModal;
            const textarea = formScope.querySelector('textarea');
            if (textarea && rejectReason && rejectReason !== 'NONE') {
                setSearchReactInputValue(textarea, rejectReason);
                await sleep(80);
            }

            const rejectBtn = Array.from(formScope.querySelectorAll('button')).find((b) => {
                if (!isElementVisible(b)) return false;
                const t = (b.textContent || '').trim().toLowerCase();
                return t.includes('loại câu hỏi');
            });
            if (!rejectBtn) {
                throw new Error('Không thấy nút "Loại câu hỏi" trong bảng Lý do loại!');
            }
            try { rejectBtn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
            rejectBtn.click();

            // Wait for reject action to settle, then click OK on outer Ant Modal.info to close it
            const settleDeadline = Date.now() + 5000;
            while (Date.now() < settleDeadline) {
                await sleep(140);
                if (!isElementVisible(rejectModal)) break;
                const busy = rejectBtn.isConnected && (rejectBtn.disabled || rejectBtn.classList.contains('ant-btn-loading'));
                const okToast = document.querySelector('.ant-message-success, .ant-notification-notice-success');
                if (!busy && ((okToast && isElementVisible(okToast)) || (Date.now() > settleDeadline - 4450))) {
                    break;
                }
            }

            if (isElementVisible(rejectModal)) {
                const modalRoot = rejectModal.closest('.ant-modal-content, .ant-modal') || rejectModal;
                const okBtn = modalRoot.querySelector('.ant-modal-confirm-btns button.ant-btn-primary')
                    || Array.from(modalRoot.querySelectorAll('button')).find((b) => isElementVisible(b) && /^(ok|đồng ý|đóng)$/i.test((b.textContent || '').trim()))
                    || modalRoot.querySelector('.ant-modal-close');
                if (okBtn && isElementVisible(okBtn)) {
                    okBtn.click();
                }
            }

            const closeDeadline = Date.now() + 5000;
            while (Date.now() < closeDeadline) {
                if (!isElementVisible(rejectModal)) break;
                await sleep(120);
            }
            return { ok: true, message: `Đã chọn Loại & đóng modal câu ${questionId}` };
        }

        // For "Mới khởi tạo" & "Đã biên tập": click Tìm kiếm lại 1 lần nữa
        await sleep(260);
        const inpFound = findSearchInput();
        const btnFound = findSearchButton(inpFound.el);
        if (btnFound.el) {
            btnFound.el.click();
            await sleep(450);
        }
        return { ok: true, message: `Đã tick ${statusCode} & tìm kiếm lại câu ${questionId}` };
    }

    // ==========================================
    // ASSIGN KCT IID ("Yêu cầu cần đạt" / "Chọn kỹ năng")
    // ==========================================
    function findKctSection(scope = document) {
        const root = scope || document;
        const modalBodies = getVisibleModalBodies();
        const searchScopes = modalBodies.length > 0 ? [modalBodies[modalBodies.length - 1], root] : [root];

        for (const sc of searchScopes) {
            const headers = Array.from(sc.querySelectorAll('div.cursor-pointer')).filter((h) => {
                if (!isElementVisible(h)) return false;
                const lbl = h.querySelector('span.text-muted') || h;
                return (lbl.textContent || '').includes('Yêu cầu cần đạt');
            });
            for (const header of headers) {
                const section = header.parentElement;
                if (!section) continue;
                const formWrap = section.querySelector('.form-inside-collapsible');
                const selectBox = section.querySelector('.ant-select-selection--multiple') || section.querySelector('.ant-select');
                const skillInput = section.querySelector('input.ant-select-search__field');
                const updateBtn = section.querySelector('.form-button-groups button[type="submit"]')
                    || Array.from(section.querySelectorAll('button')).find((b) => (b.textContent || '').toLowerCase().includes('cập nhật'));
                const removeIcons = Array.from(section.querySelectorAll('span.ant-select-selection__choice__remove'));
                const choices = Array.from(section.querySelectorAll('li.ant-select-selection__choice'));
                return { section, header, formWrap, selectBox, skillInput, updateBtn, removeIcons, choices };
            }
        }
        return null;
    }

    async function openStage1Modal(questionId = '', options = {}) {
        const allowHw = !!(options && options.allowHardwareFallback);
        if (findKctSection(document)) {
            return { ok: true, alreadyOpen: true };
        }
        const { editBtn1 } = findEditCandidates(questionId);
        if (!editBtn1) {
            throw new Error(`Không tìm thấy nút "Cập nhật câu hỏi" ở câu ${questionId}.`);
        }
        const inner = editBtn1.querySelector('a, button, svg, i') || editBtn1;
        simulateClick(inner);
        for (let i = 0; i < (allowHw ? 6 : 16); i++) {
            await sleep(90);
            if (findKctSection(document) || findPencil2InScope(document, editBtn1)) {
                return { ok: true, stage: 'stage1' };
            }
        }
        if (tryReactFiberOnClick(editBtn1)) {
            for (let i = 0; i < 10; i++) {
                await sleep(90);
                if (findKctSection(document) || findPencil2InScope(document, editBtn1)) {
                    return { ok: true, stage: 'stage1_react' };
                }
            }
        }
        if (allowHw) {
            const pos1 = scrollBtnIntoSafeView(inner);
            return { ok: false, needTrustedClick: true, stage: 'pencil1', x: pos1.x, y: pos1.y, desc: 'Cập nhật câu hỏi' };
        }
        throw new Error(`Không mở được modal chi tiết cho câu ${questionId}.`);
    }

    function findEditKctAutocomplete(scope = null) {
        const container = scope || getActiveEditContainer();
        if (!container) return null;
        const candidates = Array.from(container.querySelectorAll('div.autocomplete')).filter((ac) => {
            if (!isElementVisible(ac) || ac.closest('.question-bank-search')) return false;
            const lbl = ac.querySelector('.input-text-label');
            const lblTxt = ((lbl ? lbl.textContent : '') || ac.textContent || '').toLowerCase();
            return lblTxt.includes('chọn kỹ năng') || lblTxt.includes('tìm trong danh sách kỹ năng');
        });
        const ac = candidates[0] || null;
        if (!ac) return null;
        const selectBox = ac.querySelector('.ant-select-selection--multiple, .ant-select-selection, .ant-select');
        const skillInput = ac.querySelector('input.ant-select-search__field');
        const choices = Array.from(ac.querySelectorAll('li.ant-select-selection__choice'));
        const removeIcons = Array.from(ac.querySelectorAll('span.ant-select-selection__choice__remove'));
        return { container: ac, selectBox, skillInput, choices, removeIcons };
    }

    async function selectKctInAutocomplete(acGetter, kctIid, kctName = '') {
        let ac = acGetter();
        if (!ac || !ac.skillInput) {
            throw new Error('Không tìm thấy ô input "Chọn kỹ năng" (.ant-select-search__field).');
        }

        // 1. Remove ALL existing KCT cards (li.ant-select-selection__choice) cleanly
        if (ac.choices.length > 0) {
            try { (ac.selectBox || ac.skillInput).scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
            flashFlowStep(ac.selectBox || ac.container, `Xóa ${ac.choices.length} KCT cũ...`, '#f59e0b', 2200);
        }
        for (let pass = 0; pass < 15; pass++) {
            ac = acGetter();
            if (!ac || ac.choices.length === 0) break;
            const prevCount = ac.choices.length;
            const firstChoice = ac.choices[0];
            const removeEl = firstChoice.querySelector('span.ant-select-selection__choice__remove')
                || ac.removeIcons.find(isElementVisible);
            if (removeEl) {
                try { removeEl.click(); } catch (_) {}
            }
            let decreased = false;
            for (let w = 0; w < 8; w++) {
                await sleep(55);
                const cur = acGetter();
                if (!cur || cur.choices.length < prevCount) {
                    decreased = true;
                    break;
                }
            }
            if (!decreased && removeEl) {
                tryReactFiberOnClick(removeEl);
                const innerIcon = removeEl.querySelector('i, svg');
                if (innerIcon) {
                    try { innerIcon.click(); } catch (_) {}
                }
                for (let w = 0; w < 6; w++) {
                    await sleep(60);
                    const cur = acGetter();
                    if (!cur || cur.choices.length < prevCount) {
                        decreased = true;
                        break;
                    }
                }
            }
            if (!decreased) {
                try {
                    ac.skillInput.focus();
                    ac.skillInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, bubbles: true }));
                } catch (_) {}
                await sleep(160);
                const cur = acGetter();
                if (cur && cur.choices.length >= prevCount) {
                    throw new Error('Không xóa được thẻ KCT cũ trong ô Chọn kỹ năng!');
                }
            }
        }

        ac = acGetter();
        if (!ac || ac.choices.length > 0) {
            throw new Error('Vẫn còn thẻ KCT cũ chưa xóa hết trong ô Chọn kỹ năng!');
        }

        // 2. Open & search kctIid without blurring
        try { (ac.selectBox || ac.skillInput).scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
        flashFlowStep(ac.selectBox || ac.container, `Tìm & chọn KCT ${kctIid}`, '#0d9488', 2800);
        try { (ac.selectBox || ac.skillInput).click(); } catch (_) {}
        await sleep(120);

        const getVisibleDropdownOpts = () => {
            const visibleMenus = Array.from(document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden)'))
                .filter(isElementVisible);
            const opts = [];
            for (const menu of visibleMenus) {
                menu.querySelectorAll('li.ant-select-dropdown-menu-item').forEach((li) => {
                    if (isElementVisible(li)) opts.push(li);
                });
            }
            return opts;
        };
        const beforeOptSig = getVisibleDropdownOpts().map((o) => (o.textContent || '').trim()).slice(0, 6).join('|');

        try { ac.skillInput.focus(); } catch (_) {}
        setSearchReactInputValue(ac.skillInput, String(kctIid));

        // 3. Wait for remote search dropdown item matching kctIid (or updated kctName)
        let matchedOpt = null;
        const ddDeadline = Date.now() + 5500;
        const cleanKctName = (kctName && kctName !== 'NONE') ? kctName.slice(0, 24).toLowerCase() : '';
        while (Date.now() < ddDeadline) {
            const candidateOpts = getVisibleDropdownOpts();
            if (candidateOpts.length > 0) {
                const curOptSig = candidateOpts.map((o) => (o.textContent || '').trim()).slice(0, 6).join('|');
                const byIid = candidateOpts.find((o) => (o.textContent || '').includes(String(kctIid)));
                if (byIid) {
                    matchedOpt = byIid;
                    break;
                }
                if (curOptSig !== beforeOptSig && candidateOpts.length <= 5) {
                    matchedOpt = (cleanKctName ? candidateOpts.find((o) => (o.textContent || '').toLowerCase().includes(cleanKctName)) : null)
                        || candidateOpts.find((o) => !o.classList.contains('ant-select-dropdown-menu-item-disabled'))
                        || candidateOpts[0];
                    if (matchedOpt) break;
                }
            }
            await sleep(120);
        }

        if (!matchedOpt) {
            throw new Error(`Không thấy dòng KCT khớp mã ${kctIid} trong danh sách xổ xuống.`);
        }

        // 4. Select option with EXACTLY ONE CLICK (avoid Ant Design multiple-select toggle-off!)
        try { matchedOpt.scrollIntoView({ behavior: 'instant', block: 'nearest' }); } catch (_) {}
        flashFlowStep(matchedOpt, `Chọn KCT ${kctIid}`, '#14b8a6', 1800);
        matchedOpt.click();

        let cardAdded = false;
        const cardDeadline = Date.now() + 1200;
        while (Date.now() < cardDeadline) {
            const cur = acGetter();
            if (cur && cur.choices.length > 0) {
                cardAdded = true;
                break;
            }
            await sleep(90);
        }
        if (!cardAdded) {
            simulateClick(matchedOpt);
            const fallbackDeadline = Date.now() + 900;
            while (Date.now() < fallbackDeadline) {
                const cur = acGetter();
                if (cur && cur.choices.length > 0) {
                    cardAdded = true;
                    break;
                }
                await sleep(90);
            }
        }
        if (!cardAdded) {
            throw new Error(`Không thể gắn card KCT ${kctIid} vào ô Chọn kỹ năng!`);
        }

        // Enforce STRICTLY ONE KCT card (MỘT VÀ CHỈ MỘT)
        let finalAc = acGetter();
        while (finalAc && finalAc.choices.length > 1) {
            const extraRemove = finalAc.choices[finalAc.choices.length - 1].querySelector('span.ant-select-selection__choice__remove');
            if (!extraRemove) break;
            extraRemove.click();
            await sleep(120);
            finalAc = acGetter();
        }
        if (!finalAc || finalAc.choices.length !== 1) {
            throw new Error(`Yêu cầu chỉ gắn đúng 1 KCT, hiện có ${finalAc ? finalAc.choices.length : 0} thẻ!`);
        }

        // Highlight newly attached card & close dropdown cleanly
        if (finalAc.choices[0]) {
            flashFlowStep(finalAc.choices[0], `Đã gắn 1 KCT: ${kctIid}`, '#059669', 2200);
        }
        try {
            ac.skillInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        } catch (_) {}
        await sleep(140);
        return { ok: true, count: finalAc ? finalAc.choices.length : 1 };
    }

    async function assignKctIid(questionId, kctIid, kctName = '') {
        if (!kctIid || kctIid === 'NONE') {
            return { ok: true, skipped: true, message: 'Không có KCT IID để gán.' };
        }

        let kct = findKctSection(document);
        if (!kct) {
            throw new Error(`Chưa mở được khung "Yêu cầu cần đạt" cho câu ${questionId}.`);
        }

        if (!kct.formWrap || !isElementVisible(kct.formWrap)) {
            flashFlowStep(kct.header, 'Mở rộng Yêu cầu cần đạt', '#0284c7', 1600);
            simulateClick(kct.header);
            for (let i = 0; i < 12; i++) {
                await sleep(80);
                kct = findKctSection(document);
                if (kct && kct.formWrap && isElementVisible(kct.formWrap)) break;
            }
        }
        if (!kct || !kct.formWrap || !isElementVisible(kct.formWrap)) {
            throw new Error('Không mở rộng được khung .form-inside-collapsible của Yêu cầu cần đạt!');
        }

        await selectKctInAutocomplete(() => findKctSection(document), kctIid, kctName);

        kct = findKctSection(document);
        const updateBtn = kct ? kct.updateBtn : null;
        if (!updateBtn || !isElementVisible(updateBtn)) {
            throw new Error('Không thấy nút "Cập nhật" trong khung Yêu cầu cần đạt.');
        }

        const perfCount = (typeof performance !== 'undefined' && performance.getEntriesByType)
            ? performance.getEntriesByType('resource').length : 0;
        const markerTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

        try { updateBtn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
        flashFlowStep(updateBtn, 'Lưu KCT', '#059669', 2000);
        updateBtn.click();

        const isLocalUrl = (u) => /127\.0\.0\.1|localhost/i.test(String(u || ''));
        const saveDeadline = Date.now() + 10000;
        let confirmed = false;
        while (Date.now() < saveDeadline) {
            const errToast = document.querySelector('.ant-message-error .ant-message-custom-content, .ant-notification-notice-error');
            if (errToast && isElementVisible(errToast)) {
                throw new Error('LMS báo lỗi khi lưu KCT: ' + (errToast.textContent || '').trim());
            }

            let sawOkHttp = false;
            try {
                if (typeof performance !== 'undefined' && performance.getEntriesByType) {
                    const recent = performance.getEntriesByType('resource').slice(perfCount);
                    for (const entry of recent) {
                        if (!entry || isLocalUrl(entry.name)) continue;
                        if (entry.initiatorType !== 'fetch' && entry.initiatorType !== 'xmlhttprequest') continue;
                        if (/\.(png|jpe?g|gif|svg|css|js|woff2?)(\?|$)/i.test(entry.name)) continue;
                        if (entry.startTime + 25 < markerTime) continue;
                        if (typeof entry.responseStatus === 'number' && entry.responseStatus > 0) {
                            if (entry.responseStatus >= 400) {
                                throw new Error(`LMS trả về HTTP ${entry.responseStatus} khi lưu KCT!`);
                            }
                            if (entry.responseStatus >= 200 && entry.responseStatus < 400) {
                                sawOkHttp = true;
                            }
                        }
                    }
                }
            } catch (e) {
                if (e && String(e.message || '').includes('LMS trả về HTTP')) throw e;
            }

            const btnBusy = !!(updateBtn.isConnected && (updateBtn.disabled || updateBtn.classList.contains('ant-btn-loading')));
            const okToast = document.querySelector('.ant-message-success, .ant-notification-notice-success');
            if (!btnBusy && ((okToast && isElementVisible(okToast)) || sawOkHttp)) {
                confirmed = true;
                break;
            }
            await sleep(90);
        }
        if (!confirmed) {
            throw new Error(`Đã bấm Cập nhật KCT ${kctIid} nhưng LMS không xác nhận lưu (timeout 10s).`);
        }
        await sleep(160);
        return { ok: true, message: `Đã gán & xác nhận lưu KCT ${kctIid} cho câu ${questionId}` };
    }

    // ==========================================
    // OPEN EDIT & APPEND BOLD CTV NOTE AT END OF PROMPT
    // ==========================================
    const PENCIL2_PRIORITY_SELECTORS = [
        'a[title="Chỉnh sửa câu hỏi"]',
        'a[title*="Chỉnh sửa câu hỏi" i]',
        'span[title*="Chỉnh sửa câu hỏi" i]',
        '[title="Chỉnh sửa câu hỏi"]',
        '.ant-modal-body a[title*="Chỉnh sửa" i]',
        '.ant-modal-body a[href*="questionId"]',
        '.ant-modal-body a[title*="sửa" i]',
        '.text-muted-700 a[href*="questionId"]',
        '.question-header-toolbar a[title*="Chỉnh sửa" i]',
        '.question-header-toolbar a[href*="questionId"]',
        '.question-header-toolbar a',
        'a[title*="Chỉnh sửa" i]'
    ];

    function isPencil1UpdateTitle(el) {
        if (!el) return false;
        const t = (el.getAttribute('title') || el.title || '').trim().toLowerCase();
        return t === 'cập nhật câu hỏi' || t.includes('cập nhật câu hỏi');
    }

    function findPencil2InScope(scopeRoot = document, skipEl = null) {
        const root = scopeRoot || document;
        for (const sel of PENCIL2_PRIORITY_SELECTORS) {
            for (const el of root.querySelectorAll(sel)) {
                if (el === skipEl || (skipEl && skipEl.contains(el)) || !isElementVisible(el)) continue;
                const target = el.matches('a, button, span[title], span.cursor-pointer, [role="button"]')
                    ? el
                    : (el.closest('a, button, span[title], span.cursor-pointer, [role="button"]') || el);
                if (target !== skipEl && !isPencil1UpdateTitle(el) && !isPencil1UpdateTitle(target)) return target;
            }
        }
        return null;
    }

    function isEditFormOpen() {
        const modals = getVisibleModalBodies();
        const activeScope = modals.length > 0 ? modals[modals.length - 1] : document;
        if (findPencil2InScope(activeScope, null)) return false;
        const directQuills = activeScope.querySelectorAll('.wrapper-quill, .ql-editor, .ql-container');
        if (Array.from(directQuills).some((el) => isElementVisible(el) || !!el.closest('.wrapper-quill'))) {
            return true;
        }
        return false;
    }

    function hasLoadingSpinner() {
        return Array.from(document.querySelectorAll('.ant-spin-spinning, [aria-busy="true"]')).some(isElementVisible);
    }

    function scrollBtnIntoSafeView(el) {
        try { el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }); } catch (_) {}
        const rect = el.getBoundingClientRect();
        return {
            x: Math.round(rect.left + Math.max(2, rect.width) / 2),
            y: Math.round(rect.top + Math.max(2, rect.height) / 2),
            rect
        };
    }

    function tryReactFiberOnClick(el) {
        const targets = [el, el && el.querySelector('svg, i, a'), el && el.parentElement].filter(Boolean);
        for (const node of targets) {
            try {
                const propsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
                const props = propsKey ? node[propsKey] : null;
                if (props && typeof props.onClick === 'function') {
                    const pos = scrollBtnIntoSafeView(node);
                    props.onClick({
                        type: 'click',
                        target: node,
                        currentTarget: node,
                        clientX: pos.x,
                        clientY: pos.y,
                        button: 0,
                        buttons: 1,
                        preventDefault: () => {},
                        stopPropagation: () => {},
                        nativeEvent: new MouseEvent('click', { bubbles: true, cancelable: true, clientX: pos.x, clientY: pos.y })
                    });
                    return true;
                }
            } catch (_) {}
        }
        return false;
    }

    function findEditCandidates(questionId = '') {
        const rowScope = findQuestionRow(questionId);
        const searchRoots = rowScope ? [rowScope, document] : [document];
        let editBtn1 = null;
        const selectors1 = [
            'table.tw-table tbody tr span[title="Cập nhật câu hỏi"]',
            'table.tw-table tbody tr span.cursor-pointer[title*="Cập nhật" i]',
            '[title="Cập nhật câu hỏi"]',
            'table.tw-table tbody tr a[href*="questionId"]',
            'table.tw-table tbody tr svg.lucide-square-pen'
        ];
        for (const root of searchRoots) {
            for (const sel of selectors1) {
                for (const el of root.querySelectorAll(sel)) {
                    if (!isElementVisible(el) || el.closest('.question-panel__content')) continue;
                    editBtn1 = el.matches('a, button, span[title], span.cursor-pointer, [role="button"]')
                        ? el
                        : (el.closest('a, button, span[title], span.cursor-pointer, [role="button"]') || el);
                    break;
                }
                if (editBtn1) break;
            }
            if (editBtn1) break;
        }
        const findVisiblePencil2 = (skipEl = editBtn1) => {
            const modals = getVisibleModalBodies();
            const topBody = modals.length > 0 ? modals[modals.length - 1] : null;
            const topWrap = topBody ? (topBody.closest('.ant-modal-content, .ant-modal-wrap, [role="dialog"]') || topBody) : document;
            return findPencil2InScope(topWrap, skipEl);
        };
        return { editBtn1, findVisiblePencil2 };
    }

    async function waitAndFinishOpenEdit(questionId = '', prevStage = 'pencil1', options = {}) {
        const allowHw = !!(options && options.allowHardwareFallback);
        const { editBtn1, findVisiblePencil2 } = findEditCandidates(questionId);
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            const editBtn2 = prevStage === 'pencil1' ? findVisiblePencil2(editBtn1) : null;
            if (editBtn2) {
                const inner2 = editBtn2.querySelector('a, button, svg, i') || editBtn2;
                scrollBtnIntoSafeView(inner2);
                simulateClick(inner2);
                for (let w = 0; w < (allowHw ? 4 : 10); w++) {
                    await sleep(90);
                    if (isEditFormOpen()) return { ok: true, stage: 'pencil2' };
                }
                if (tryReactFiberOnClick(editBtn2)) {
                    await sleep(160);
                    if (isEditFormOpen()) return { ok: true, stage: 'pencil2_react' };
                }
                if (allowHw) {
                    const pos2 = scrollBtnIntoSafeView(inner2);
                    return { ok: false, needTrustedClick: true, stage: 'pencil2', x: pos2.x, y: pos2.y, desc: editBtn2.title || editBtn2.tagName };
                }
            }
            if (isEditFormOpen()) return { ok: true, stage: prevStage };
            await sleep(95);
        }
        throw new Error('Không mở được form Edit trên LotusLMS.');
    }

    async function doOpenEdit(questionId = '', options = {}) {
        const allowHw = !!(options && options.allowHardwareFallback);
        if (isEditFormOpen()) return { ok: true, alreadyOpen: true };

        // If Stage 1 modal (opened for KCT assignment) is already open, jump straight to clicking Pencil 2 inside it
        const initialModals = getVisibleModalBodies();
        if (initialModals.length > 0) {
            const topBody = initialModals[initialModals.length - 1];
            const topWrap = topBody.closest('.ant-modal-content, .ant-modal-wrap, [role="dialog"]') || topBody;
            if (findPencil2InScope(topWrap, null) || findKctSection(topWrap)) {
                return await waitAndFinishOpenEdit(questionId, 'pencil1', options);
            }
        }

        const { editBtn1, findVisiblePencil2 } = findEditCandidates(questionId);
        if (editBtn1) {
            const inner = editBtn1.querySelector('a, button, svg, i') || editBtn1;
            simulateClick(inner);
            for (let w = 0; w < (allowHw ? 4 : 10); w++) {
                await sleep(85);
                if (findVisiblePencil2(editBtn1)) break;
                if (isEditFormOpen() && !findVisiblePencil2(editBtn1)) return { ok: true, stage: 'pencil1' };
            }
            if (!findVisiblePencil2(editBtn1) && !isEditFormOpen()) {
                if (tryReactFiberOnClick(editBtn1)) {
                    await sleep(140);
                    if (isEditFormOpen() && !findVisiblePencil2(editBtn1)) return { ok: true, stage: 'pencil1_react' };
                }
                if (allowHw && !findVisiblePencil2(editBtn1) && !hasLoadingSpinner()) {
                    const pos1 = scrollBtnIntoSafeView(inner);
                    return { ok: false, needTrustedClick: true, stage: 'pencil1', x: pos1.x, y: pos1.y, desc: editBtn1.title || 'Cập nhật câu hỏi' };
                }
            }
            return await waitAndFinishOpenEdit(questionId, 'pencil1', options);
        }
        if (findVisiblePencil2(null)) {
            return await waitAndFinishOpenEdit(questionId, 'pencil1', options);
        }
        throw new Error(`Không tìm thấy nút mở Edit cho câu ${questionId}.`);
    }

    function getActiveEditContainer() {
        const modals = getVisibleModalBodies();
        for (let i = modals.length - 1; i >= 0; i--) {
            if (modals[i].querySelector('form .wrapper-quill, .wrapper-quill, .ql-editor')) return modals[i];
        }
        return document;
    }

    function findUpdateButton(container) {
        const exactSels = [
            'form div.form-button-groups button',
            'div.form-button-groups button',
            'div.text-center.m-t-20 button.btn-primary.btn'
        ];
        for (const sel of exactSels) {
            for (const b of container.querySelectorAll(sel)) {
                if (isElementVisible(b)) {
                    const t = (b.textContent || '').trim().toLowerCase();
                    if (!t || t.includes('cập nhật') || t.includes('lưu') || t.includes('update')) return b;
                }
            }
        }
        for (const b of container.querySelectorAll('button')) {
            if (!isElementVisible(b)) continue;
            const t = (b.textContent || '').trim().toLowerCase();
            if (t.includes('cập nhật') || t.includes('lưu') || t.includes('update')) return b;
        }
        return null;
    }

    async function appendCtvNoteTextInContainer(container, ctvNote) {
        const debaiWrapper = container.querySelector('.col-md-12 .wrapper-quill')
            || Array.from(container.querySelectorAll('.wrapper-quill')).find((w) => !w.closest('.hints') && !w.closest('.solutions') && !w.closest('.col-md-9'))
            || container.querySelector('.wrapper-quill');

        let editor = debaiWrapper ? debaiWrapper.querySelector('.ql-editor') : container.querySelector('.ql-editor');
        if (debaiWrapper && (!editor || editor.offsetHeight <= 5)) {
            const clickTarget = debaiWrapper.querySelector('.display-html-wrapper, .content-display, i[aria-label="icon: edit"], .quill') || debaiWrapper;
            simulateClick(clickTarget);
            for (let i = 0; i < 15; i++) {
                await sleep(50);
                editor = debaiWrapper.querySelector('.ql-editor');
                if (editor && editor.offsetHeight > 5) break;
            }
        }
        if (!editor) {
            throw new Error('Không tìm thấy ô đề bài (.ql-editor) trong form Edit!');
        }

        try { (debaiWrapper || editor).scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
        flashFlowStep(debaiWrapper || editor, '1. Thêm ghi chú CTV (in đậm)', '#4f46e5', 2600);

        const existingNorm = (editor.textContent || '').replace(/\s+/g, ' ').trim();
        if (existingNorm.includes(ctvNote)) {
            return { added: false, alreadyPresent: true };
        }

        try { editor.focus({ preventScroll: true }); } catch (_) {}

        let appended = false;
        try {
            const qlContainer = editor.closest('.ql-container');
            const quillInst = (qlContainer && qlContainer.__quill)
                || (editor.__quill)
                || (window.Quill && typeof window.Quill.find === 'function' && qlContainer ? window.Quill.find(qlContainer) : null);
            if (quillInst && typeof quillInst.getLength === 'function' && typeof quillInst.insertText === 'function') {
                const len = Math.max(0, quillInst.getLength() - 1);
                quillInst.insertText(len, '\n' + ctvNote, { bold: true }, 'user');
                appended = true;
            }
        } catch (_) {}

        if (!appended) {
            const p = document.createElement('p');
            const strong = document.createElement('strong');
            strong.textContent = ctvNote;
            p.appendChild(strong);
            editor.appendChild(p);
            editor.classList.remove('ql-blank');
            try {
                editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ctvNote }));
            } catch (_) {
                editor.dispatchEvent(new Event('input', { bubbles: true }));
            }
            editor.dispatchEvent(new Event('change', { bubbles: true }));
        }
        await sleep(160);
        return { added: true, alreadyPresent: false };
    }

    async function waitAndConfirmEditSave(updateBtn, modalsBefore) {
        const saveDeadline = Date.now() + 15000;
        while (Date.now() < saveDeadline) {
            const errToast = document.querySelector('.ant-message-error .ant-message-custom-content, .ant-notification-notice-error');
            if (errToast && isElementVisible(errToast)) {
                throw new Error('LMS báo lỗi khi lưu Form Edit: ' + (errToast.textContent || '').trim());
            }
            const okToast = document.querySelector('.ant-message-success, .ant-notification-notice-success');
            if (okToast && isElementVisible(okToast)) {
                await sleep(140);
                return true;
            }
            if (modalsBefore > 0 && getVisibleModalBodies().length < modalsBefore) {
                await sleep(140);
                return true;
            }
            await sleep(100);
        }
        throw new Error('Timeout 15s sau khi bấm Cập nhật trong form Edit.');
    }

    async function editPromptAndKctInOpenForm(options = {}) {
        const ctvNote = String(options.ctvNote || '').trim();
        const kctIid = String(options.kctIid || '').trim();
        const kctName = String(options.kctName || '').trim();
        if (typeof options.showFlow === 'boolean') {
            setFlowHighlight(options.showFlow);
        }

        const wantNote = !!(ctvNote && !/^(KHÔNG|KHONG|NONE|N\/A)$/i.test(ctvNote) && /^CTV\s+/i.test(ctvNote));
        const wantKct = !!(kctIid && kctIid !== 'NONE');
        if (!wantNote && !wantKct) {
            return { ok: true, skipped: true, message: 'Không có thay đổi cần sửa trong form Edit.' };
        }

        const container = getActiveEditContainer();
        const logs = [];

        if (wantNote) {
            const noteRes = await appendCtvNoteTextInContainer(container, ctvNote);
            logs.push(noteRes.alreadyPresent ? 'Đã có sẵn ghi chú CTV' : `Đã thêm ghi chú: "${ctvNote}"`);
        }

        if (wantKct) {
            const ac = findEditKctAutocomplete(container);
            if (!ac) {
                throw new Error('Không thấy mục "Chọn kỹ năng" trong form Chỉnh sửa câu hỏi!');
            }
            await selectKctInAutocomplete(() => findEditKctAutocomplete(getActiveEditContainer()), kctIid, kctName);
            logs.push(`Đã gán KCT ${kctIid}`);
        }

        const updateBtn = findUpdateButton(container);
        if (!updateBtn) {
            throw new Error('Không thấy nút "Cập nhật" trong form Chỉnh sửa câu hỏi!');
        }

        const modalsBefore = getVisibleModalBodies().length;
        try { updateBtn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
        flashFlowStep(updateBtn, '3. Bấm Cập nhật lưu Form', '#059669', 2600);
        await sleep(80);
        updateBtn.click();

        await waitAndConfirmEditSave(updateBtn, modalsBefore);
        return { ok: true, message: logs.join(' | ') };
    }

    async function appendCtvNoteToOpenForm(ctvNote) {
        if (!ctvNote || ctvNote === 'KHÔNG') {
            return { ok: true, skipped: true, message: 'Không có ghi chú CTV cần thêm.' };
        }
        return await editPromptAndKctInOpenForm({ ctvNote });
    }

    // ==========================================
    // KIID DOM SCANNER OVERLAY (CHO USER QUÉT GỬI LẠI)
    // ==========================================
    function cssPathOf(el) {
        if (!el || el.nodeType !== 1) return '';
        const parts = [];
        let cur = el;
        for (let i = 0; cur && cur.nodeType === 1 && i < 6; i++) {
            let seg = cur.tagName.toLowerCase();
            if (cur.id) {
                seg += `#${cur.id}`;
                parts.unshift(seg);
                break;
            }
            const cls = Array.from(cur.classList || []).slice(0, 3).join('.');
            if (cls) seg += `.${cls}`;
            parts.unshift(seg);
            cur = cur.parentElement;
        }
        return parts.join(' > ');
    }

    function describeNodeCompact(el) {
        if (!el) return '';
        const r = el.getBoundingClientRect();
        const rKeys = Object.keys(el).filter((k) => k.startsWith('__react'));
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90);
        const outer = (el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 340);
        return [
            `Path: ${cssPathOf(el)}`,
            `Rect: ${Math.round(r.width)}x${Math.round(r.height)} @ (${Math.round(r.left)},${Math.round(r.top)}) | vis=${isElementVisible(el)}`,
            `ReactKeys: [${rKeys.join(', ')}]`,
            txt ? `Text: "${txt}"` : '',
            `OuterHTML: ${outer}`
        ].filter(Boolean).join('\n  ');
    }

    function dumpDomSubtree(root, depth = 0, maxDepth = 6, out = []) {
        if (!root || depth > maxDepth) return out;
        const pad = '  '.repeat(depth);
        const tag = root.tagName ? root.tagName.toLowerCase() : '#text';
        const id = root.id ? `#${root.id}` : '';
        const cls = root.classList && root.classList.length ? '.' + Array.from(root.classList).slice(0, 4).join('.') : '';
        const extra = [];
        if (root.getAttribute) {
            const tp = root.getAttribute('type');
            const ph = root.getAttribute('placeholder');
            const ttl = root.getAttribute('title');
            const val = root.value;
            if (tp) extra.push(`type="${tp}"`);
            if (ph) extra.push(`ph="${ph}"`);
            if (ttl) extra.push(`title="${ttl}"`);
            if (val !== undefined && val !== '' && typeof val === 'string') extra.push(`val="${val.slice(0, 40)}"`);
        }
        const directTxt = Array.from(root.childNodes || [])
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent.trim())
            .filter(Boolean)
            .join(' ')
            .slice(0, 70);
        if (directTxt) extra.push(`text="${directTxt}"`);
        out.push(`${pad}<${tag}${id}${cls}> ${extra.join(' ')}`);
        const children = Array.from(root.children || []).slice(0, 40);
        for (const ch of children) {
            dumpDomSubtree(ch, depth + 1, maxDepth, out);
        }
        return out;
    }

    function sendDomDumpToServer(section, content, mode = 'append') {
        return new Promise((resolve, reject) => {
            const reqId = `kiid_dd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const timer = setTimeout(() => {
                window.removeEventListener('kiid-dom-dump-res', onRes);
                reject(new Error('Timeout chờ Extension lưu file (:5066). Hãy kiểm tra Server đang chạy và đã Reload extension.'));
            }, 6000);

            function onRes(ev) {
                const d = (ev && ev.detail) || {};
                if (d.reqId !== reqId) return;
                clearTimeout(timer);
                window.removeEventListener('kiid-dom-dump-res', onRes);
                if (d.ok) resolve(d);
                else reject(new Error(d.error || 'Server trả về lỗi khi lưu DOM dump.'));
            }

            window.addEventListener('kiid-dom-dump-res', onRes);
            window.dispatchEvent(new CustomEvent('kiid-dom-dump-req', {
                detail: { reqId, section, url: location.href, content, mode }
            }));
        });
    }

    function openDomScannerOverlay() {
        const existing = document.getElementById('kiid-dom-scanner-panel');
        if (existing) existing.remove();

        const panel = document.createElement('div');
        panel.id = 'kiid-dom-scanner-panel';
        panel.setAttribute('data-html2canvas-ignore', 'true');
        panel.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483647;width:320px;background:rgba(15,23,42,0.96);color:#e2e8f0;border:2px solid #14b8a6;border-radius:12px;padding:12px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;box-shadow:0 12px 32px rgba(0,0,0,0.55);';

        let lastReport = '';
        let inspectOn = false;
        let hoveredEl = null;

        const hdr = document.createElement('div');
        hdr.style.cssText = 'display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #334155;padding-bottom:8px;margin-bottom:10px;cursor:move;';
        const title = document.createElement('strong');
        title.textContent = '🔍 KiID DOM Scanner (LotusLMS)';
        title.style.color = '#2dd4bf';
        const closeBtn = document.createElement('button');
        closeBtn.textContent = '✕';
        closeBtn.style.cssText = 'background:transparent;border:none;color:#94a3b8;font-size:15px;cursor:pointer;font-weight:bold;';
        closeBtn.onclick = () => {
            inspectOn = false;
            document.removeEventListener('mousemove', onMove, true);
            document.removeEventListener('click', onClick, true);
            panel.remove();
        };
        hdr.onmousedown = (e) => {
            if (e.target === closeBtn) return;
            const startX = e.clientX, startY = e.clientY;
            const rect = panel.getBoundingClientRect();
            const onDrag = (mv) => {
                panel.style.left = Math.max(4, rect.left + (mv.clientX - startX)) + 'px';
                panel.style.top = Math.max(4, rect.top + (mv.clientY - startY)) + 'px';
                panel.style.right = 'auto';
            };
            const onUp = () => {
                document.removeEventListener('mousemove', onDrag);
                document.removeEventListener('mouseup', onUp);
            };
            document.addEventListener('mousemove', onDrag);
            document.addEventListener('mouseup', onUp);
        };
        hdr.append(title, closeBtn);

        const statusBox = document.createElement('div');
        statusBox.style.cssText = 'margin-top:8px;max-height:170px;overflow:auto;background:#090e1a;border:1px solid #1e293b;border-radius:6px;padding:8px;font-family:Consolas,monospace;font-size:11px;white-space:pre-wrap;word-break:break-word;color:#cbd5e1;';
        statusBox.textContent = 'Chọn nút quét bên trên để xuất DOM (tự lưu vào KiID/dom_dump_kiid.txt).';

        const mkBtn = (label, bg, onClick) => {
            const b = document.createElement('button');
            b.textContent = label;
            b.style.cssText = `width:100%;text-align:left;padding:7px 10px;border:none;border-radius:6px;background:${bg};color:#fff;font-weight:600;cursor:pointer;font-size:12px;`;
            b.onmousedown = (e) => e.preventDefault();
            b.onclick = onClick;
            return b;
        };

        const runAndSave = async (section, buildFn) => {
            try {
                const report = buildFn();
                lastReport = report;
                try { await navigator.clipboard.writeText(report); } catch (_) {}
                statusBox.textContent = report.slice(0, 1800) + (report.length > 1800 ? '\n...[đã cắt bớt hiển thị, toàn bộ đã gửi về file]...' : '');
                const r = await sendDomDumpToServer(section, report, 'append');
                showToast(`Đã lưu [${section}] vào dom_dump_kiid.txt & copy`, 'ok');
                statusBox.textContent = `✅ Đã lưu vào ${r.path || 'dom_dump_kiid.txt'} (${report.length} ký tự)\n\n` + statusBox.textContent;
            } catch (err) {
                statusBox.textContent = `❌ Lỗi gửi server (:5066): ${err.message}\n\n${lastReport}`;
            }
        };

        const clearVerifyHighlights = () => {
            document.querySelectorAll('.kiid-verify-tag').forEach((n) => n.remove());
            document.querySelectorAll('[data-kiid-hl="1"]').forEach((el) => {
                el.style.outline = el._kiidOldOutline || '';
                el.style.boxShadow = el._kiidOldShadow || '';
                el.removeAttribute('data-kiid-hl');
            });
        };

        const highlightVerify = (el, label, color = '#14b8a6') => {
            if (!el) return false;
            try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
            el._kiidOldOutline = el.style.outline;
            el._kiidOldShadow = el.style.boxShadow;
            el.setAttribute('data-kiid-hl', '1');
            el.style.outline = `3px solid ${color}`;
            el.style.boxShadow = `0 0 0 4px ${color}44`;
            const r = el.getBoundingClientRect();
            const tag = document.createElement('div');
            tag.className = 'kiid-verify-tag';
            tag.setAttribute('data-html2canvas-ignore', 'true');
            tag.textContent = label;
            tag.style.cssText = `position:fixed;left:${Math.max(4, Math.round(r.left))}px;top:${Math.max(4, Math.round(r.top - 22))}px;z-index:2147483647;background:${color};color:#fff;font-family:system-ui,sans-serif;font-size:11px;font-weight:700;padding:2px 7px;border-radius:5px;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,0.35);`;
            document.body.appendChild(tag);
            setTimeout(() => {
                if (tag.isConnected) tag.remove();
                if (el.getAttribute('data-kiid-hl') === '1') {
                    el.style.outline = el._kiidOldOutline || '';
                    el.style.boxShadow = el._kiidOldShadow || '';
                    el.removeAttribute('data-kiid-hl');
                }
            }, 4200);
            return true;
        };

        const btnGrid = document.createElement('div');
        btnGrid.style.cssText = 'display:flex;flex-direction:column;gap:6px;';

        btnGrid.appendChild(mkBtn('✅ 1. Kiểm tra Tìm kiếm & Bảng ID', '#0f766e', () => {
            clearVerifyHighlights();
            const inp = findSearchInput();
            const btn = findSearchButton(inp.el);
            const ids = extractIdsFromCurrentPage();
            highlightVerify(inp.el, 'Ô Tìm kiếm', '#14b8a6');
            highlightVerify(btn.el, 'Nút Tìm kiếm', '#0284c7');
            statusBox.textContent = [
                `Ô tìm kiếm: ${inp.el ? '✅ Đã khớp (' + inp.reason + ')' : '❌ Không thấy'}`,
                `Nút Tìm kiếm: ${btn.el ? '✅ Đã khớp (' + btn.reason + ')' : '❌ Không thấy'}`,
                `ID quét được trang hiện tại: ${ids.length} ID`,
                ids.length ? `Mẫu: ${ids.slice(0, 3).join(', ')}` : ''
            ].filter(Boolean).join('\n');
        }));

        btnGrid.appendChild(mkBtn('✅ 2. Kiểm tra Radio Trạng thái', '#0d9488', () => {
            clearVerifyHighlights();
            const row = findQuestionRow('');
            if (!row) { statusBox.textContent = '❌ Không thấy dòng câu hỏi nào trong bảng!'; return; }
            const rEditing = row.querySelector('input.ant-radio-input[value="editing"]');
            const rDone = row.querySelector('input.ant-radio-input[value="completed_editing"]');
            const rRej = row.querySelector('input.ant-radio-input[value="rejected"]');
            const rg = row.querySelector('.ant-radio-group');
            highlightVerify(rg, 'Nhóm Trạng thái', '#0d9488');
            if (rEditing) highlightVerify(rEditing.closest('label'), 'Mới khởi tạo', '#2563eb');
            if (rDone) highlightVerify(rDone.closest('label'), 'Đã biên tập', '#059669');
            if (rRej) highlightVerify(rRej.closest('label'), 'Loại', '#dc2626');
            statusBox.textContent = [
                `Mới khởi tạo (editing): ${rEditing ? (rEditing.disabled ? '⚠️ Disabled' : '✅ Sẵn sàng') : '❌'}`,
                `Đã biên tập (completed_editing): ${rDone ? (rDone.disabled ? '⚠️ Disabled' : '✅ Sẵn sàng') : '❌'}`,
                `Loại (rejected): ${rRej ? (rRej.disabled ? '⚠️ Disabled' : '✅ Sẵn sàng') : '❌'}`
            ].join('\n');
        }));

        btnGrid.appendChild(mkBtn('✅ 3. Kiểm tra Phân trang (Lấy ID kho)', '#0369a1', () => {
            clearVerifyHighlights();
            const pg = getPaginationControls();
            if (!pg) { statusBox.textContent = '❌ Không thấy thanh phân trang (.ant-pagination)!'; return; }
            const totalTxt = pg.pager.querySelector('.ant-pagination-total-text')?.textContent?.trim() || '';
            highlightVerify(pg.pager, 'Thanh phân trang', '#0369a1');
            if (pg.nextLi) highlightVerify(pg.nextLi, 'Trang kế tiếp', '#f59e0b');
            statusBox.textContent = [
                `Phân trang: ✅ Đã khớp (${totalTxt || 'ok'})`,
                `Trang hiện tại: ${pg.currentPage} | Max hiển thị: ${pg.maxPage}`,
                `Nút Trang kế: ${pg.nextDisabled ? 'Đang ở trang cuối (disabled)' : '✅ Sẵn sàng bấm chuyển trang'}`
            ].join('\n');
        }));

        btnGrid.appendChild(mkBtn('✅ 4. Kiểm tra Modal "Lý do loại"', '#b45309', () => {
            clearVerifyHighlights();
            const modals = Array.from(document.querySelectorAll('.ant-modal-content, .ant-modal.ant-modal-confirm, [role="dialog"]')).filter(isElementVisible);
            const rejModal = modals.find((m) => (m.textContent || '').toLowerCase().includes('lý do loại'));
            if (!rejModal) {
                statusBox.textContent = '⚠️ Chưa thấy Modal "Lý do loại" đang mở (hãy bấm thử radio Loại rồi bấm lại nút này).';
                return;
            }
            const formScope = rejModal.querySelector('.ant-modal-confirm-content .schema-form, .ant-modal-confirm-content') || rejModal;
            const ta = formScope.querySelector('textarea');
            const rejBtn = Array.from(formScope.querySelectorAll('button')).find((b) => isElementVisible(b) && (b.textContent || '').toLowerCase().includes('loại câu hỏi'));
            highlightVerify(ta, 'Ô nhập Lý do loại', '#d97706');
            highlightVerify(rejBtn, 'Nút Loại câu hỏi', '#dc2626');
            statusBox.textContent = [
                `Modal Lý do loại: ✅ Đã khớp`,
                `Ô textarea lý do: ${ta ? '✅ Đã khớp' : '❌ Không thấy'}`,
                `Nút "Loại câu hỏi": ${rejBtn ? '✅ Đã khớp' : '❌ Không thấy'}`
            ].join('\n');
        }));

        btnGrid.appendChild(mkBtn('✅ 5. Kiểm tra Khung Gán KCT ("Yêu cầu cần đạt")', '#0284c7', () => {
            clearVerifyHighlights();
            const kct = findKctSection(document);
            if (!kct) {
                statusBox.textContent = '⚠️ Chưa thấy khung "Yêu cầu cần đạt" trong modal (hãy bấm icon ✏️ Cập nhật câu hỏi ở cột Thao tác trước).';
                return;
            }
            highlightVerify(kct.header, 'Tiêu đề Yêu cầu cần đạt', '#0284c7');
            if (kct.removeIcons.length > 0) highlightVerify(kct.removeIcons[0], 'Nút xóa (x) KCT cũ', '#dc2626');
            if (kct.selectBox) highlightVerify(kct.selectBox, 'Khung Chọn kỹ năng', '#0d9488');
            if (kct.updateBtn) highlightVerify(kct.updateBtn, 'Nút Cập nhật KCT', '#4f46e5');
            statusBox.textContent = [
                `Khung Yêu cầu cần đạt: ✅ Đã khớp (mở rộng=${!!(kct.formWrap && isElementVisible(kct.formWrap))})`,
                `Card KCT đang gắn: ${kct.choices.length} (nút xóa x: ${kct.removeIcons.length})`,
                `Ô tìm KCT (input.ant-select-search__field): ${kct.skillInput ? '✅ Đã khớp' : '❌'}`,
                `Nút Cập nhật KCT: ${kct.updateBtn ? '✅ Đã khớp' : '❌'}`
            ].join('\n');
        }));

        btnGrid.appendChild(mkBtn('✅ 6. Kiểm tra Ô Đề bài (Quill Editor)', '#4f46e5', () => {
            clearVerifyHighlights();
            const container = getActiveEditContainer();
            const debaiWrapper = container.querySelector('.col-md-12 .wrapper-quill')
                || Array.from(container.querySelectorAll('.wrapper-quill')).find((w) => !w.closest('.hints') && !w.closest('.solutions') && !w.closest('.col-md-9'))
                || container.querySelector('.wrapper-quill');
            const editor = debaiWrapper ? debaiWrapper.querySelector('.ql-editor') : null;
            const updateBtn = findUpdateButton(container);
            if (!debaiWrapper) {
                statusBox.textContent = '⚠️ Chưa thấy form Edit chứa ô Đề bài (.wrapper-quill) — hãy mở form Chỉnh sửa câu hỏi trước.';
                return;
            }
            highlightVerify(debaiWrapper, 'Ô Đề bài (chèn ghi chú CTV)', '#4f46e5');
            if (updateBtn) highlightVerify(updateBtn, 'Nút Cập nhật Edit', '#059669');
            statusBox.textContent = [
                `Ô Đề bài (.wrapper-quill): ✅ Đã khớp`,
                `Quill .ql-editor: ${editor ? '✅ Đã tìm thấy' : '⚠️ Chưa click mở'}`,
                `Nút Cập nhật form Edit: ${updateBtn ? '✅ Đã khớp' : '❌'}`
            ].join('\n');
        }));

        btnGrid.appendChild(mkBtn('✅ 7. Kiểm tra KCT trong form Chỉnh sửa', '#0d9488', () => {
            clearVerifyHighlights();
            const container = getActiveEditContainer();
            const ac = findEditKctAutocomplete(container);
            const updateBtn = findUpdateButton(container);
            if (!ac) {
                statusBox.textContent = '⚠️ Chưa thấy mục "Chọn kỹ năng" trong form "Đang chỉnh sửa câu hỏi" — hãy mở form Chỉnh sửa câu hỏi trước.';
                return;
            }
            highlightVerify(ac.selectBox || ac.container, 'Khung Chọn kỹ năng (Edit)', '#0d9488');
            if (ac.removeIcons.length > 0) highlightVerify(ac.removeIcons[0], 'Nút xóa (x) KCT cũ', '#dc2626');
            if (updateBtn) highlightVerify(updateBtn, 'Nút Cập nhật Edit', '#059669');
            statusBox.textContent = [
                `Mục Chọn kỹ năng (Edit): ✅ Đã khớp`,
                `Card KCT đang gắn: ${ac.choices.length} (nút xóa x: ${ac.removeIcons.length})`,
                `Ô tìm KCT (.ant-select-search__field): ${ac.skillInput ? '✅ Đã khớp' : '❌'}`,
                `Nút Cập nhật form Edit: ${updateBtn ? '✅ Đã khớp' : '❌'}`
            ].join('\n');
        }));

        const inspectBtn = mkBtn('🎯 Soi DOM bằng chuột + Lưu file', '#475569', () => {
            inspectOn = !inspectOn;
            inspectBtn.textContent = inspectOn ? '🛑 Tắt Soi DOM (Click phần tử để lưu!)' : '🎯 Soi DOM bằng chuột + Lưu file';
            inspectBtn.style.background = inspectOn ? '#dc2626' : '#475569';
        });
        btnGrid.appendChild(inspectBtn);

        const onMove = (ev) => {
            if (!inspectOn) return;
            const t = ev.target;
            if (!t || panel.contains(t)) return;
            if (hoveredEl && hoveredEl !== t) hoveredEl.style.outline = hoveredEl._kiidOldOutline || '';
            hoveredEl = t;
            hoveredEl._kiidOldOutline = t.style.outline;
            t.style.outline = '2px solid #f59e0b';
        };
        const onClick = (ev) => {
            if (!inspectOn) return;
            const t = ev.target;
            if (!t || panel.contains(t)) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (hoveredEl) hoveredEl.style.outline = hoveredEl._kiidOldOutline || '';
            inspectOn = false;
            inspectBtn.textContent = '🎯 5. Bật Soi DOM bằng chuột (Hover + Click)';
            inspectBtn.style.background = '#059669';
            runAndSave('PICKED_ELEMENT', () => {
                const chain = [];
                let cur = t;
                for (let i = 0; cur && i < 4; i++) {
                    chain.push(`[Level ${i}]\n  ${describeNodeCompact(cur)}`);
                    cur = cur.parentElement;
                }
                return chain.join('\n\n');
            });
        };

        document.addEventListener('mousemove', onMove, true);
        document.addEventListener('click', onClick, true);

        panel.append(hdr, btnGrid, statusBox);
        document.body.appendChild(panel);
        return { ok: true, message: 'Đã mở KiID DOM Scanner trên trang LotusLMS.' };
    }

    window.__KIID_LMS_API = {
        searchQuestion,
        prepareCapture,
        scrollCaptureSlice,
        finishCapture,
        isEditFormOpen,
        doOpenEdit,
        waitAndFinishOpenEdit,
        closeAnyOpenEditModal,
        collectAllFolderQuestionIds,
        setStatusOutside,
        setFlowHighlight,
        openStage1Modal,
        assignKctIid,
        editPromptAndKctInOpenForm,
        appendCtvNoteToOpenForm,
        openDomScannerOverlay
    };
})();
