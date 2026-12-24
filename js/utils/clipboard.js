'use strict';

/**
 * Буфер обмена — единое место копирования и вставки.
 *
 * copyText — без сообщений (true, если текст точно передан), copyToClipboard — с уведомлением,
 * readClipboardText — вставка по явному нажатию. Копирование никогда не вызывает запрос
 * «сайт хочет прочитать буфер»: перечитываем для проверки, только если разрешение уже выдано.
 */

let deps = {
    NotificationService: null,
    showNotification: null,
};

/**
 * Устанавливает зависимости модуля
 */
export function setClipboardDependencies(dependencies) {
    if (dependencies.NotificationService)
        deps.NotificationService = dependencies.NotificationService;
    if (dependencies.showNotification) deps.showNotification = dependencies.showNotification;
    console.log('[clipboard.js] Зависимости установлены');
}

function notify(msg, type = 'success') {
    if (typeof deps.showNotification === 'function') deps.showNotification(msg, type, 3000);
    else if (typeof deps.NotificationService?.add === 'function')
        deps.NotificationService.add(msg, type);
    else if (typeof window.showNotification === 'function')
        window.showNotification(msg, type, 3000);
}

const normalizeForVerify = (val) =>
    String(val ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/\u00A0/g, ' ')
        .replace(/[ \t]+$/g, '')
        .replace(/\n+$/g, '');

/** false — в буфере точно не наш текст; null — проверить нельзя без вопроса пользователю. */
async function verify(text) {
    try {
        const p = await navigator.permissions?.query({ name: 'clipboard-read' });
        if (p?.state !== 'granted') return null;
        const got = await navigator.clipboard.readText();
        return normalizeForVerify(got) === normalizeForVerify(text);
    } catch {
        return null;
    }
}

/** Прежний способ — для страниц без Clipboard API; фокус и выделение возвращаются на место. */
function copyByCommand(text) {
    const active = document.activeElement;
    let sel = null;
    try {
        if (typeof active?.selectionStart === 'number')
            sel = [active.selectionStart, active.selectionEnd, active.selectionDirection];
    } catch {
        // у части полей выделения нет
    }
    const top = active?.scrollTop;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.setAttribute('aria-hidden', 'true');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    // Окно, удерживающее фокус, может забрать его у поля — текст отдаём и через само событие.
    const put = (e) => {
        if (!e.clipboardData) return;
        e.clipboardData.setData('text/plain', text);
        e.preventDefault();
        e.stopImmediatePropagation();
    };
    document.addEventListener('copy', put, true);
    document.body.appendChild(ta);
    try {
        ta.focus({ preventScroll: true });
        ta.select();
        return !!document.execCommand?.('copy');
    } catch {
        return false;
    } finally {
        document.removeEventListener('copy', put, true);
        ta.remove();
        if (active && active !== document.body) {
            active.focus?.({ preventScroll: true });
            try {
                if (sel) active.setSelectionRange(sel[0], sel[1], sel[2] || 'none');
                if (top) active.scrollTop = top;
            } catch {
                // выделение возвращаем, где это возможно
            }
        }
    }
}

/**
 * Копирует текст без сообщений.
 * @param {unknown} text
 * @returns {Promise<boolean>}
 */
export async function copyText(text) {
    const s = String(text ?? '');
    if (!s) return false;
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(s);
            if ((await verify(s)) !== false) return true;
        } catch (err) {
            console.warn('[clipboard] writeText не сработал, запасной способ:', err);
        }
    }
    return copyByCommand(s);
}

/**
 * Копирует текст и сообщает результат.
 * @param {unknown} text
 * @param {string} [successMessage]
 * @returns {Promise<boolean>}
 */
export async function copyToClipboard(text, successMessage = 'Скопировано!') {
    if (!String(text ?? '').trim()) {
        notify('Нечего копировать', 'info');
        return false;
    }
    const ok = await copyText(text);
    if (ok) notify(successMessage, 'success');
    else notify('Не удалось скопировать', 'error');
    return ok;
}

/** Текст из буфера по явному нажатию «Вставить»; null — браузер не разрешил. */
export async function readClipboardText() {
    try {
        return await navigator.clipboard.readText();
    } catch {
        return null;
    }
}
