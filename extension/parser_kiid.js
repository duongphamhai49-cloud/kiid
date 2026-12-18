(function (global) {
    'use strict';

    const VALID_CONVERT_TYPES = [
        'Đúng sai',
        'Trắc nghiệm lựa chọn',
        'Điền đáp án',
        'Điền từ có gợi ý',
        'Ghép nối'
    ];

    function stripOuterBlock(raw) {
        const txt = String(raw || '').replace(/\r/g, '').trim();
        if (!txt) return '';
        const fenceMatch = txt.match(/```(?:text|txt|markdown|md)?\s*\n([\s\S]*?)```/i);
        if (fenceMatch && fenceMatch[1]) {
            return fenceMatch[1].trim();
        }
        return txt;
    }

    function normalizeStatus(rawStatus) {
        const s = String(rawStatus || '').trim().toLowerCase();
        if (!s) return { status: '', statusCode: '' };
        if (s.includes('loại') || s === 'loai' || s === 'rejected') {
            return { status: 'Loại', statusCode: 'rejected' };
        }
        if (s.includes('đã biên tập') || s.includes('da bien tap') || s === 'completed_editing') {
            return { status: 'Đã biên tập', statusCode: 'completed_editing' };
        }
        if (s.includes('mới khởi tạo') || s.includes('moi khoi tao') || s === 'editing') {
            return { status: 'Mới khởi tạo', statusCode: 'editing' };
        }
        return { status: '', statusCode: '' };
    }

    function normalizeConvertType(rawVal) {
        const v = String(rawVal || '').trim();
        if (!v || /^(không|khong|none|n\/a|không cần|-)$/i.test(v)) return 'KHÔNG';
        const low = v.toLowerCase();
        if (low.includes('đúng sai') || low.includes('dung sai')) return 'Đúng sai';
        if (low.includes('trắc nghiệm') || low.includes('trac nghiem')) return 'Trắc nghiệm lựa chọn';
        if (low.includes('điền từ') || low.includes('dien tu') || low.includes('gợi ý')) return 'Điền từ có gợi ý';
        if (low.includes('điền đáp án') || low.includes('dien dap an') || low.includes('điền số')) return 'Điền đáp án';
        if (low.includes('ghép nối') || low.includes('ghep noi') || low.includes('nối cột')) return 'Ghép nối';
        for (const t of VALID_CONVERT_TYPES) {
            if (low === t.toLowerCase()) return t;
        }
        return 'KHÔNG';
    }

    function cleanNoneValue(val, fallback = '') {
        const v = String(val || '').replace(/^[*`\s]+|[*`\s]+$/g, '').trim();
        if (!v || /^(none|n\/a|null|-|không có)$/i.test(v)) return fallback;
        return v;
    }

    function extractEightDigitIid(val) {
        const m = String(val || '').match(/\b([34]\d{7})\b/);
        return m ? m[1] : '';
    }

    function parseKiIDOutput(rawText) {
        const block = stripOuterBlock(rawText);
        const kv = {};

        for (const rawLine of block.split('\n')) {
            const line = rawLine.trim();
            if (!line) continue;
            const m = line.match(/^(?:[-*•]\s*)?(?:\*\*)?([A-Za-z0-9_À-ỹ\s]{2,32}?)(?:\*\*)?\s*:\s*(.+)$/);
            if (!m) continue;
            const rawKey = m[1]
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/[đĐ]/g, 'd')
                .toUpperCase()
                .replace(/\s+/g, '_')
                .trim();
            const val = m[2].trim();
            kv[rawKey] = val;
        }

        const rawStatus = kv.TRANG_THAI || kv.STATUS || kv.PHAN_LOAI || '';
        let { status, statusCode } = normalizeStatus(rawStatus);
        if (!statusCode) {
            const low = block.toLowerCase();
            if (/\btrạng\s*thái\b.*loại|\bloại\b/i.test(low) && !/không\s*bị\s*loại/i.test(low)) {
                ({ status, statusCode } = normalizeStatus('Loại'));
            } else if (/đã\s*biên\s*tập/i.test(low)) {
                ({ status, statusCode } = normalizeStatus('Đã biên tập'));
            } else if (/mới\s*khởi\s*tạo/i.test(low)) {
                ({ status, statusCode } = normalizeStatus('Mới khởi tạo'));
            }
        }

        const difficulty = cleanNoneValue(kv.DO_KHO || kv.MUC_DO || '', '');
        const currentType = cleanNoneValue(kv.DANG_HIEN_TAI || kv.DANG_CAU_HOI || '', '');

        let kctIid = extractEightDigitIid(kv.KCT_IID || kv.IID || kv.MA_KCT || '');
        let kctIidBackup = extractEightDigitIid(kv.KCT_IID_BACKUP || kv.IID_BACKUP || '');
        if (!kctIid) {
            const allIids = [...block.matchAll(/\b([34]\d{7})\b/g)].map((m) => m[1]);
            if (allIids.length > 0) kctIid = allIids[0];
            if (allIids.length > 1 && !kctIidBackup) kctIidBackup = allIids[1];
        }

        let kctName = cleanNoneValue(kv.KCT_TEN || kv.TEN_KCT || '', '');
        let convertType = normalizeConvertType(kv.CHUYEN_DANG || '');
        let ctvNote = cleanNoneValue(kv.GHI_CHU_CTV || '', 'KHÔNG');
        let rejectReason = cleanNoneValue(kv.LY_DO_LOAI || '', '');
        const summary = cleanNoneValue(kv.MO_TA_NGAN || kv.GIAI_THICH || '', '');

        if (statusCode === 'rejected') {
            kctIid = 'NONE';
            kctIidBackup = 'NONE';
            kctName = 'NONE';
            convertType = 'KHÔNG';
            ctvNote = 'KHÔNG';
            if (!rejectReason) {
                rejectReason = summary || 'Vượt chương trình hoặc không phù hợp định dạng hệ thống.';
            }
        } else {
            rejectReason = 'NONE';
            if (statusCode === 'completed_editing') {
                convertType = 'KHÔNG';
                ctvNote = 'KHÔNG';
            } else {
                if (/^CTV\s+chuyển\s+câu\s+hỏi\s+sang\s+dạng/i.test(ctvNote)) {
                    const inferred = normalizeConvertType(ctvNote);
                    if (inferred !== 'KHÔNG') {
                        convertType = inferred;
                        // Preserve exact ctvNote including any parenthetical instructions (e.g. "(Khẳng định nào sau đây đúng/sai?)")
                    } else {
                        ctvNote = 'KHÔNG';
                    }
                } else if (/^CTV\s+/i.test(ctvNote)) {
                    // Preserve standalone CTV instructions (e.g. "CTV thiết kế câu hỏi có 2 vị trí điền")
                } else if (convertType !== 'KHÔNG') {
                    ctvNote = `CTV chuyển câu hỏi sang dạng ${convertType}`;
                } else {
                    ctvNote = 'KHÔNG';
                }
            }
            if (!kctIid) kctIid = 'NONE';
            if (!kctIidBackup) kctIidBackup = 'NONE';
            if (!kctName) kctName = 'NONE';
        }

        const effectiveIid = extractEightDigitIid(
            (kctIid && kctIid !== 'NONE')
                ? (kctIid.startsWith('4') && kctIidBackup && kctIidBackup.startsWith('3') ? kctIidBackup : kctIid)
                : ''
        );

        return {
            valid: !!statusCode,
            status: status || 'Không rõ',
            statusCode: statusCode || '',
            difficulty,
            currentType,
            kctIid,
            kctIidBackup,
            effectiveIid,
            kctName,
            convertType,
            ctvNote,
            rejectReason,
            summary,
            rawBlock: block
        };
    }

    global.__KIID_PARSER__ = {
        parseKiIDOutput,
        normalizeStatus,
        normalizeConvertType,
        VALID_CONVERT_TYPES
    };
})(typeof window !== 'undefined' ? window : globalThis);
