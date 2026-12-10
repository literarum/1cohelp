'use strict';

/**
 * Внутренние ссылки приложения: из текста закладки, шага алгоритма, регламента и т.д.
 * можно сослаться на любой объект, который находит поиск (он же — поисковый индекс).
 *
 * Формат адреса (одинаковый для простого текста и для оформленного текста закладок):
 *     #app/<тип>/<раздел>/<id>[?s=шаг&b=блок&c=категория&t=таблица&r=строка&f=поле]
 * Каждый сегмент кодируется encodeURIComponent, поэтому адрес не содержит пробелов, кавычек и
 * угловых скобок: его безопасно класть в атрибут href и он проходит санитайзер закладок.
 *
 * В простом тексте ссылка записывается как в Markdown: [Текст ссылки](#app/bookmark/bookmarks/12).
 * Так её видно и можно поправить руками, а старые версии приложения просто покажут этот текст.
 */

export const APP_LINK_PREFIX = '#app/';

/** Типы результатов поиска, на которые можно сослаться (см. handleSearchResultClick). */
export const APP_LINK_TYPES = Object.freeze([
    'main',
    'algorithm',
    'bookmark',
    'bookmark_note',
    'bookmarkFolder',
    'reglament',
    'extLink',
    'extLinkCategory',
    'link',
    'sedoInfoItem',
    'shablony_block',
    'blacklistedClient',
    'clientAnalyticsRecord',
    'reminder',
    'section_link',
    'preference',
    'uiSetting',
]);
const TYPE_SET = new Set(APP_LINK_TYPES);

/** Дополнительные поля результата поиска ↔ короткие ключи в адресе. */
const EXTRA_KEYS = Object.freeze({
    stepIndex: 's',
    blockIndex: 'b',
    categoryId: 'c',
    sedoTableIndex: 't',
    sedoRowIndex: 'r',
    sedoHighlightField: 'f',
});
const INT_EXTRAS = new Set(['stepIndex', 'blockIndex', 'sedoTableIndex', 'sedoRowIndex']);

const SEGMENT_RE = /^[A-Za-z0-9\-_.!~*'()%]{1,160}$/;
const HREF_RE = /^#app\/([^/?#\s]+)\/([^/?#\s]+)\/([^/?#\s]+)(?:\?([^#\s]*))?$/;

/** Текст ссылки в простом тексте: без скобок и переводов строки, не длиннее 200 символов. */
export function sanitizeAppLinkLabel(label) {
    return String(label ?? '')
        .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
        .replace(/\[/g, '(')
        .replace(/\]/g, ')')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
}

function enc(v) {
    return encodeURIComponent(String(v));
}

function dec(v) {
    try {
        return decodeURIComponent(v);
    } catch {
        return null;
    }
}

/**
 * @param {{type:string, section?:string, id?:string|number} & Record<string, unknown>} ref
 * @returns {string|null}
 */
export function buildAppLinkHref(ref) {
    if (!ref || !TYPE_SET.has(ref.type)) return null;
    const section = ref.section == null || ref.section === '' ? '-' : String(ref.section);
    const id = ref.id == null || ref.id === '' ? '-' : String(ref.id);
    const parts = [enc(ref.type), enc(section), enc(id)];
    if (!parts.every((p) => SEGMENT_RE.test(p))) return null;
    const params = [];
    for (const [field, key] of Object.entries(EXTRA_KEYS)) {
        const v = ref[field];
        if (v == null || v === '') continue;
        if (INT_EXTRAS.has(field) && !Number.isInteger(Number(v))) continue;
        params.push(`${key}=${enc(v)}`);
    }
    return APP_LINK_PREFIX + parts.join('/') + (params.length ? `?${params.join('&')}` : '');
}

export function isAppLinkHref(href) {
    return parseAppLinkHref(href) !== null;
}

/** @returns {null | {type:string, section:string|null, id:string|null} & Record<string, unknown>} */
export function parseAppLinkHref(href) {
    if (typeof href !== 'string' || href.length > 600) return null;
    const m = HREF_RE.exec(href.trim());
    if (!m) return null;
    if (![m[1], m[2], m[3]].every((p) => SEGMENT_RE.test(p))) return null;
    const type = dec(m[1]);
    const section = dec(m[2]);
    const id = dec(m[3]);
    if (!type || !TYPE_SET.has(type) || section == null || id == null) return null;
    const ref = { type, section: section === '-' ? null : section, id: id === '-' ? null : id };
    if (m[4]) {
        const byKey = Object.fromEntries(Object.entries(EXTRA_KEYS).map(([f, k]) => [k, f]));
        for (const pair of m[4].split('&')) {
            const [k, raw] = pair.split('=');
            const field = byKey[k];
            if (!field || raw == null) continue;
            const v = dec(raw);
            if (v == null) continue;
            if (INT_EXTRAS.has(field)) {
                const n = Number(v);
                if (Number.isInteger(n) && n >= 0) ref[field] = n;
            } else ref[field] = v.slice(0, 160);
        }
    }
    return ref;
}

/** Ссылка из результата поиска: тип, раздел, id и уточнения (шаг, блок, строка СЭДО…). */
export function appLinkRefFromSearchResult(result) {
    if (!result || !TYPE_SET.has(result.type)) return null;
    const ref = { type: result.type, section: result.section ?? null, id: result.id ?? null };
    for (const field of Object.keys(EXTRA_KEYS)) {
        if (result[field] != null && result[field] !== '') ref[field] = result[field];
    }
    return ref;
}

/** Ссылка в простом тексте: [Текст](#app/…). */
export function buildAppLinkToken(label, ref) {
    const href = typeof ref === 'string' ? (isAppLinkHref(ref) ? ref : null) : buildAppLinkHref(ref);
    if (!href) return '';
    const text = sanitizeAppLinkLabel(label) || 'ссылка';
    return `[${text}](${href})`;
}

export const APP_LINK_TOKEN_RE = /\[([^[\]\n]{1,200})\]\((#app\/[^\s()]{1,600})\)/g;

/**
 * Делит простой текст на куски: обычный текст и внутренние ссылки.
 * @returns {Array<{type:'text', text:string} | {type:'link', label:string, href:string}>}
 */
export function splitAppLinkTokens(text) {
    const src = String(text ?? '');
    const out = [];
    let last = 0;
    APP_LINK_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = APP_LINK_TOKEN_RE.exec(src))) {
        if (!isAppLinkHref(m[2])) continue;
        if (m.index > last) out.push({ type: 'text', text: src.slice(last, m.index) });
        out.push({ type: 'link', label: m[1], href: m[2] });
        last = m.index + m[0].length;
    }
    if (last < src.length) out.push({ type: 'text', text: src.slice(last) });
    return out;
}

export function hasAppLinkTokens(text) {
    return splitAppLinkTokens(text).some((p) => p.type === 'link');
}

/** Для превью, поиска и копирования: оставляет только текст ссылки. */
export function stripAppLinkTokens(text) {
    if (typeof text !== 'string' || !text.includes('](#app/')) return text;
    return splitAppLinkTokens(text)
        .map((p) => (p.type === 'link' ? p.label : p.text))
        .join('');
}

const TYPE_META = Object.freeze({
    main: { icon: 'fa-house', label: 'Главный алгоритм', modal: 'algorithmModal' },
    algorithm: { icon: 'fa-sitemap', label: 'Алгоритм', modal: 'algorithmModal' },
    bookmark: { icon: 'fa-bookmark', label: 'Закладка', modal: 'bookmarkDetailModal' },
    bookmark_note: { icon: 'fa-note-sticky', label: 'Заметка', modal: 'bookmarkDetailModal' },
    bookmarkFolder: { icon: 'fa-folder', label: 'Папка закладок' },
    reglament: { icon: 'fa-file-lines', label: 'Регламент', modal: 'reglamentDetailModal' },
    extLink: { icon: 'fa-up-right-from-square', label: 'Внешний ресурс' },
    extLinkCategory: { icon: 'fa-layer-group', label: 'Категория ресурсов' },
    link: { icon: 'fa-link', label: 'Ссылка 1С' },
    sedoInfoItem: { icon: 'fa-table', label: 'СЭДО' },
    shablony_block: { icon: 'fa-file-signature', label: 'Шаблон' },
    blacklistedClient: { icon: 'fa-user-slash', label: 'Чёрный список' },
    clientAnalyticsRecord: { icon: 'fa-chart-line', label: 'Обращение' },
    reminder: { icon: 'fa-bell', label: 'Напоминание' },
    section_link: { icon: 'fa-compass', label: 'Раздел' },
    preference: { icon: 'fa-gear', label: 'Настройка' },
    uiSetting: { icon: 'fa-sliders', label: 'Настройки' },
});

export function appLinkTypeMeta(type) {
    return TYPE_META[type] || { icon: 'fa-link', label: 'Объект' };
}

/**
 * Модалка, в которой откроется объект (если он вообще открывается в модалке).
 * Шаг главного алгоритма открывается на главной странице, а не в окне.
 */
export function appLinkTargetModalId(ref) {
    if (!ref) return null;
    if (ref.type === 'main' && Number.isInteger(ref.stepIndex)) return null;
    return TYPE_META[ref.type]?.modal || null;
}

function escapeAttr(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/** HTML внутренней ссылки (текст экранируется; href уже проверен parseAppLinkHref). */
export function appLinkAnchorHtml(label, href) {
    const ref = parseAppLinkHref(href);
    if (!ref) return escapeAttr(label);
    const meta = appLinkTypeMeta(ref.type);
    return `<a href="${escapeAttr(href)}" class="app-link" data-app-link-type="${escapeAttr(
        ref.type,
    )}" title="${escapeAttr(`${meta.label}: открыть в приложении`)}">${escapeAttr(label)}</a>`;
}
