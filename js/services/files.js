'use strict';

/**
 * Файлы: сохранение на компьютер и чтение — единое место.
 *
 * downloadFile — обычное скачивание браузером. saveFile — окно «Сохранить как», а если браузер его
 * не даёт (нет поддержки, прошло слишком много времени после нажатия, запрещено политикой) —
 * скачивание. Ссылка на данные живёт минуту: освобождённая сразу после щелчка, она обрывала
 * загрузку в части браузеров.
 */

const REVOKE_MS = 60000;
const DEFAULT_MIME = 'application/octet-stream';
/** Имена, которые Windows не даёт создать. */
const RESERVED_RE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

export const MIME = Object.freeze({
    json: 'application/json;charset=utf-8',
    text: 'text/plain;charset=utf-8',
    pdf: 'application/pdf',
    zip: 'application/zip',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
});

/** Имя, которое примет любая система: без запрещённых знаков, точек в конце и лишней длины. */
export function safeFileName(name, fallback = 'file') {
    let s = String(name ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/, '');
    if (!s || /^_+$/.test(s)) s = fallback;
    if (RESERVED_RE.test(s)) s = `_${s}`;
    if (s.length > 180) {
        const ext = /\.[^. ]{1,10}$/.exec(s)?.[0] || '';
        s = s.slice(0, 180 - ext.length).trimEnd() + ext;
    }
    return s;
}

const toBlob = (data, mime) =>
    data instanceof Blob ? data : new Blob([data], { type: mime || DEFAULT_MIME });

/**
 * Скачивание браузером: в папку загрузок или с вопросом — как настроено у пользователя.
 * @param {Blob|BufferSource|string} data
 * @param {string} name
 * @param {string} [mime] для данных, которые не Blob
 */
export function downloadFile(data, name, mime) {
    const url = URL.createObjectURL(toBlob(data, mime));
    const a = document.createElement('a');
    a.href = url;
    a.download = safeFileName(name);
    a.rel = 'noopener';
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_MS);
}

/**
 * Окно «Сохранить как», при его недоступности — скачивание.
 * 'saved' — записан туда, куда указал пользователь; 'downloaded' — передан браузеру;
 * 'cancelled' — пользователь передумал. Нехватка места на диске — исключение.
 * @param {Blob|BufferSource|string} data
 * @param {string} name
 * @param {{ mime?: string, description?: string }} [opts]
 * @returns {Promise<'saved'|'downloaded'|'cancelled'>}
 */
export async function saveFile(data, name, { mime, description } = {}) {
    const blob = toBlob(data, mime);
    const fileName = safeFileName(name);
    if (typeof window.showSaveFilePicker === 'function') {
        const ext = /\.[a-z0-9]{1,16}$/i.exec(fileName)?.[0];
        const type = (blob.type || DEFAULT_MIME).split(';')[0];
        let writable = null;
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: fileName,
                ...(ext && {
                    types: [{ description: description || 'Файл', accept: { [type]: [ext] } }],
                }),
            });
            writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            return 'saved';
        } catch (e) {
            // Недописанный файл не должен остаться вместо прежнего.
            await writable?.abort?.().catch(() => {});
            if (e?.name === 'AbortError') return 'cancelled';
            if (e?.name === 'QuotaExceededError')
                throw new Error('на диске недостаточно места', { cause: e });
            console.warn('[files] Окно сохранения недоступно, скачиваю обычным способом:', e);
        }
    }
    downloadFile(blob, fileName);
    return 'downloaded';
}

function read(blob, method, onProgress) {
    return new Promise((resolve, reject) => {
        if (!(blob instanceof Blob)) {
            reject(new Error('Нет данных файла'));
            return;
        }
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error || new Error('Не удалось прочитать файл'));
        if (onProgress)
            r.onprogress = (e) => {
                if (e.lengthComputable) onProgress(e.loaded / e.total);
            };
        r[method](blob);
    });
}

/** Содержимое как data:-строка (картинки в PDF и в настройках). */
export const readAsDataUrl = (blob) => read(blob, 'readAsDataURL');
/** Содержимое как base64 без заголовка data:. */
export const readAsBase64 = async (blob) => (await readAsDataUrl(blob)).split(',')[1] || '';
/** @param {Blob} blob @param {(share: number) => void} [onProgress] доля 0…1 */
export const readAsBuffer = (blob, onProgress) =>
    !onProgress && typeof blob?.arrayBuffer === 'function'
        ? blob.arrayBuffer()
        : read(blob, 'readAsArrayBuffer', onProgress);
export const readAsText = (blob) => read(blob, 'readAsText');
