import { linkify } from '../utils/html.js';
import { isAppLinkHref } from './app-links.js';

const TAGS = new Set(
    'P DIV BR SPAN STRONG B EM I U S STRIKE SUB SUP UL OL LI H1 H2 H3 H4 BLOCKQUOTE PRE CODE HR A TABLE THEAD TBODY TFOOT TR TD TH CAPTION'.split(
        ' ',
    ),
);
const DROP = new Set(
    'SCRIPT STYLE IFRAME OBJECT EMBED SVG MATH FORM INPUT BUTTON TEXTAREA SELECT OPTION LINK META BASE TEMPLATE NOSCRIPT AUDIO VIDEO CANVAS FRAME FRAMESET APPLET TITLE HEAD PICTURE SOURCE TRACK DIALOG XMP PLAINTEXT LISTING'.split(
        ' ',
    ),
);
export const BOOKMARK_FONTS = [
    'system-ui',
    'Arial',
    'Calibri',
    'Cambria',
    'Consolas',
    'Courier New',
    'Georgia',
    'Segoe UI',
    'Tahoma',
    'Times New Roman',
    'Trebuchet MS',
    'Verdana',
];
/** Прежний набор хранится без запасного шрифта — записи не меняются от одного открытия. */
const PLAIN_FONTS = new Set([
    'system-ui',
    'Arial',
    'Verdana',
    'Georgia',
    'Times New Roman',
    'Courier New',
]);
const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|inherit|initial|unset|-apple-system|BlinkMacSystemFont|ui-[a-z-]+)$/i;
/** Имя шрифта из CSS → чистое имя; общие и системные семейства — ''. */
export function cleanFontName(value) {
    const name = String(value || '')
        .split(',')[0]
        .replace(/["']/g, '')
        .trim();
    if (/^system-ui$/i.test(name)) return 'system-ui';
    const known = BOOKMARK_FONTS.find((f) => f.toLowerCase() === name.toLowerCase());
    if (known) return known;
    return GENERIC.test(name) || !/^[\p{L}][\p{L}\d .-]{1,40}$/u.test(name) ? '' : name;
}
/** Имя → значение font-family с запасным шрифтом того же рода: на другом ПК шрифта может не быть. */
export function fontStack(value) {
    const name = cleanFontName(value);
    if (!name || PLAIN_FONTS.has(name)) return name;
    const spare = /mono|consol|courier|code/i.test(name)
        ? 'monospace'
        : /cambria|serif|roman|garamond|book|palatino|times/i.test(name) && !/sans/i.test(name)
          ? 'serif'
          : 'sans-serif';
    return `"${name}", ${spare}`;
}
export const BOOKMARK_SIZES = { 1: 10, 2: 13, 3: 16, 4: 18, 5: 24, 6: 32, 7: 48 };

/*
 * Встроенные изображения. В HTML хранится только ссылка на запись хранилища `screenshots`
 * (data-shot="ID") или, до сохранения, на черновик (data-shot-temp="t…"). Сам Blob в разметку
 * не попадает никогда: так не раздуваются запись закладки, поисковый индекс и история правок,
 * а резервные копии, слияние, удаление закладки и проверка целостности продолжают работать
 * со скриншотами по прежним правилам (они остаются в bookmark.screenshotIds).
 */
/** row — «рядом»: соседние изображения в одну строку (ширины делят строку). */
export const FIGURE_ALIGNS = ['left', 'center', 'right', 'wide', 'row'];
/** Поворот по часовой стрелке, градусы. */
export const FIGURE_ROTATIONS = [0, 90, 180, 270];
export const FIGURE_FLIPS = ['', 'h', 'v', 'hv'];
/** Оформление рамки: '' — стандартное (скругление и тонкий контур), none — без рамки, shadow — с тенью. */
export const FIGURE_FRAMES = ['', 'none', 'shadow'];
export const FIGURE_MIN_WIDTH = 15;
const SHOT_ID_RE = /^[1-9]\d{0,12}$/;
const SHOT_TEMP_RE = /^t[a-z0-9]{6,32}$/;
const round4 = (n) => Math.round(n * 10000) / 10000;
const plainText = (value, max) =>
    String(value || '')
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);

/** "x,y,w,h" в долях исходного изображения; null — без кадрирования или некорректно. */
export function parseFigureCrop(value) {
    const parts = String(value || '')
        .split(',')
        .map((s) => Number(s.trim()));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
    const [x, y, w, h] = parts;
    if (x < 0 || y < 0 || w < 0.02 || h < 0.02 || x + w > 1.0001 || y + h > 1.0001) return null;
    if (x < 0.0005 && y < 0.0005 && w > 0.9995 && h > 0.9995) return null;
    return { x: round4(x), y: round4(y), w: round4(Math.min(w, 1 - x)), h: round4(Math.min(h, 1 - y)) };
}
export function formatFigureCrop(crop) {
    const c = crop && parseFigureCrop(`${crop.x},${crop.y},${crop.w},${crop.h}`);
    return c ? `${c.x},${c.y},${c.w},${c.h}` : '';
}

/** Нормализованная модель figure (из исходного или уже очищенного элемента). */
export function readFigureModel(el) {
    const shot = el.getAttribute('data-shot');
    const temp = el.getAttribute('data-shot-temp');
    const align = el.getAttribute('data-align');
    const width = Number(el.getAttribute('data-width'));
    const ratio = Number(el.getAttribute('data-ratio'));
    const rotate = Number(el.getAttribute('data-rotate'));
    const flip = el.getAttribute('data-flip') || '';
    const frame = el.getAttribute('data-frame') || '';
    const caption = Array.from(el.children).find((c) => c.tagName === 'FIGCAPTION');
    return {
        shot: SHOT_ID_RE.test(shot || '') ? Number(shot) : null,
        temp: !SHOT_ID_RE.test(shot || '') && SHOT_TEMP_RE.test(temp || '') ? temp : null,
        align: FIGURE_ALIGNS.includes(align) ? align : 'center',
        width:
            Number.isFinite(width) && width >= FIGURE_MIN_WIDTH && width <= 100
                ? Math.round(width)
                : 100,
        crop: parseFigureCrop(el.getAttribute('data-crop')),
        ratio: Number.isFinite(ratio) && ratio >= 0.02 && ratio <= 50 ? round4(ratio) : null,
        rotate: FIGURE_ROTATIONS.includes(rotate) ? rotate : 0,
        flip: FIGURE_FLIPS.includes(flip) ? flip : '',
        frame: FIGURE_FRAMES.includes(frame) ? frame : '',
        alt: plainText(el.getAttribute('data-alt'), 300),
        caption: caption ? plainText(caption.textContent, 500) : null,
    };
}

/** Каноническая разметка: значения по умолчанию не пишутся, чтобы сравнение «есть ли изменения» было стабильным. */
export function buildFigureElement(model) {
    const fig = document.createElement('figure');
    if (model.shot) fig.setAttribute('data-shot', String(model.shot));
    else if (model.temp) fig.setAttribute('data-shot-temp', model.temp);
    else return null;
    const align = FIGURE_ALIGNS.includes(model.align) ? model.align : 'center';
    if (align !== 'center') fig.setAttribute('data-align', align);
    // «Во всю ширину» по определению 100 %; для остальных 100 % — значение по умолчанию.
    if (align !== 'wide' && model.width && model.width !== 100)
        fig.setAttribute('data-width', String(model.width));
    const crop = formatFigureCrop(model.crop);
    if (crop) fig.setAttribute('data-crop', crop);
    if (model.ratio) fig.setAttribute('data-ratio', String(round4(model.ratio)));
    if (FIGURE_ROTATIONS.includes(model.rotate) && model.rotate)
        fig.setAttribute('data-rotate', String(model.rotate));
    if (FIGURE_FLIPS.includes(model.flip) && model.flip) fig.setAttribute('data-flip', model.flip);
    if (FIGURE_FRAMES.includes(model.frame) && model.frame) fig.setAttribute('data-frame', model.frame);
    if (model.alt) fig.setAttribute('data-alt', model.alt);
    if (model.caption) {
        const cap = document.createElement('figcaption');
        cap.textContent = model.caption;
        fig.append(cap);
    }
    return fig;
}

export function hasBookmarkFigures(html) {
    return typeof html === 'string' && /<figure\b[^>]*\sdata-shot(-temp)?="/i.test(html);
}

/** ID сохранённых скриншотов, на которые ссылается текст. Без DOM: используется и при слиянии БД. */
export function bookmarkInlineShotIds(html) {
    const ids = new Set();
    if (typeof html !== 'string') return ids;
    for (const m of html.matchAll(/<figure\b[^>]*?\sdata-shot="([1-9]\d{0,12})"/gi)) ids.add(Number(m[1]));
    return ids;
}
export function bookmarkInlineTempKeys(html) {
    const keys = new Set();
    if (typeof html !== 'string') return keys;
    for (const m of html.matchAll(/<figure\b[^>]*?\sdata-shot-temp="(t[a-z0-9]{6,32})"/gi)) keys.add(m[1]);
    return keys;
}

/** Перепривязка ссылок при импорте/слиянии (старый ID → новый ID). */
export function remapBookmarkInlineShotIds(html, idMap) {
    if (typeof html !== 'string' || !idMap || !idMap.size) return html;
    return html.replace(
        /(<figure\b[^>]*?\sdata-shot=")([1-9]\d{0,12})(")/gi,
        (all, a, id, b) => {
            const mapped = idMap.get(Number(id)) ?? idMap.get(id) ?? idMap.get(String(id));
            return SHOT_ID_RE.test(String(mapped ?? '')) ? a + String(mapped) + b : all;
        },
    );
}

/** Черновики → сохранённые ID. Ссылки на черновики без записи удаляются, а не сохраняются «битыми». */
export function resolveBookmarkInlineTempShots(html, tempToId) {
    if (typeof html !== 'string' || !html) return html;
    const template = document.createElement('template');
    template.innerHTML = sanitizeBookmarkHtml(html);
    for (const fig of template.content.querySelectorAll('figure[data-shot-temp]')) {
        const id = tempToId?.get(fig.getAttribute('data-shot-temp'));
        if (!SHOT_ID_RE.test(String(id ?? ''))) {
            fig.remove();
            continue;
        }
        fig.removeAttribute('data-shot-temp');
        fig.setAttribute('data-shot', String(id));
    }
    return sanitizeBookmarkHtml(template.innerHTML);
}

/** Links created by the editor are explicit, non-executable destinations. */
export function bookmarkLink(value, normalizeHost = true) {
    let text = String(value || '').trim();
    if (!text || /[\u0000-\u001f\u007f-\u009f]/.test(text) || text.startsWith('//')) return null;
    if (/^#[\w.-]+$/.test(text)) return text;
    // Внутренняя ссылка приложения (#app/тип/раздел/id) — открывается внутри приложения.
    if (isAppLinkHref(text)) return text;
    if (normalizeHost && !/^[a-z][a-z\d+.-]*:/i.test(text) && /^[^\s/]+\.[^\s]+/.test(text))
        text = 'https://' + text;
    try {
        const url = new URL(text);
        if (!['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol)) return null;
        if (
            ['https:', 'http:'].includes(url.protocol) &&
            (!url.hostname || url.username || url.password)
        )
            return null;
        return url.href;
    } catch {
        return null;
    }
}

function color(value) {
    if (!/^(#[\da-f]{3,8}|[a-z]{1,24}|rgba?\([\d.%\s,/]+\)|hsla?\([\d.%\s,/deg]+\))$/i.test(value))
        return '';
    const probe = document.createElement('span');
    probe.style.color = value;
    return probe.style.color;
}
function cleanStyles(source, target) {
    const style = source.style;
    for (const key of ['color', 'background-color']) {
        const v = color(style.getPropertyValue(key).trim());
        if (v) target.style.setProperty(key, v);
    }
    const font = fontStack(style.fontFamily);
    if (font) target.style.fontFamily = font;
    const namedSizes = {
        'xx-small': '10px',
        'x-small': '13px',
        small: '13px',
        medium: '16px',
        large: '18px',
        'x-large': '24px',
        'xx-large': '32px',
        '-webkit-xxx-large': '48px',
    };
    const size = Object.hasOwn(namedSizes, style.fontSize)
        ? namedSizes[style.fontSize]
        : style.fontSize;
    if (/^\d*\.?\d+(px|pt)$/.test(size)) {
        // Word хранит кегль в пунктах; 6–96 пт.
        const px = parseFloat(size) * (size.endsWith('pt') ? 4 / 3 : 1);
        if (px >= 8 && px <= 128) target.style.fontSize = `${Math.round(px * 100) / 100}px`;
    }
    if (/^[1-3](\.\d{1,2})?$/.test(style.lineHeight)) target.style.lineHeight = style.lineHeight;
    if (/^(left|center|right|justify)$/.test(style.textAlign))
        target.style.textAlign = style.textAlign;
    if (/^(normal|bold|[4-9]00)$/.test(style.fontWeight))
        target.style.fontWeight = style.fontWeight;
    if (/^(normal|italic)$/.test(style.fontStyle)) target.style.fontStyle = style.fontStyle;
    if (/^(baseline|sub|super)$/.test(style.verticalAlign))
        target.style.verticalAlign = style.verticalAlign;
    const decoration = style.textDecorationLine || style.textDecoration;
    if (
        /^(underline|line-through|underline line-through|line-through underline|none)$/.test(
            decoration,
        )
    )
        target.style.textDecorationLine = decoration;
    const indent = style.marginLeft;
    if (
        /^\d+(\.\d+)?(px|em)$/.test(indent) &&
        parseFloat(indent) <= (indent.endsWith('em') ? 8 : 160)
    )
        target.style.marginLeft = indent;
    if (
        /^(disc|circle|square|decimal|lower-alpha|upper-alpha|lower-roman|upper-roman)$/.test(
            style.listStyleType,
        )
    )
        target.style.listStyleType = style.listStyleType;
}

/** Inert parsing + strict allowlists. Applied to editor load, paste, save and every rich view. */
export function sanitizeBookmarkHtml(value) {
    if (typeof value !== 'string' || !value || typeof document === 'undefined') return '';
    const template = document.createElement('template');
    template.innerHTML = value;
    // Postorder without recursive JS calls: deeply nested imported markup cannot exhaust the stack.
    for (const original of Array.from(template.content.querySelectorAll('*')).reverse()) {
        let el = original;
        const tag = el.tagName;
        if (DROP.has(tag) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
            el.remove();
            continue;
        }
        if (tag === 'FIGCAPTION') {
            // Подпись — только простой текст и только внутри figure; иначе остаётся текстом.
            if (el.parentElement?.tagName === 'FIGURE') {
                const cap = document.createElement('figcaption');
                cap.textContent = plainText(el.textContent, 500);
                el.replaceWith(cap);
            } else el.replaceWith(...el.childNodes);
            continue;
        }
        if (tag === 'FIGURE') {
            // Всё содержимое, кроме подписи (img, рамки, ручки редактора), отбрасывается.
            const clean = buildFigureElement(readFigureModel(el));
            if (clean) el.replaceWith(clean);
            else el.remove();
            continue;
        }
        if (tag === 'FONT') {
            const span = document.createElement('span');
            span.style.cssText = el.style.cssText;
            const face = el.getAttribute('face');
            if (fontStack(face)) span.style.fontFamily = fontStack(face);
            const size = Object.hasOwn(BOOKMARK_SIZES, el.getAttribute('size'))
                ? BOOKMARK_SIZES[el.getAttribute('size')]
                : null;
            if (size) span.style.fontSize = size + 'px';
            const ink = color(el.getAttribute('color') || '');
            if (ink) span.style.color = ink;
            span.append(...el.childNodes);
            el.replaceWith(span);
            el = span;
        } else if (!TAGS.has(tag)) {
            el.replaceWith(...el.childNodes);
            continue;
        }
        const clean = document.createElement(el.tagName.toLowerCase());
        cleanStyles(el, clean);
        if (el.tagName === 'A') {
            const href = bookmarkLink(el.getAttribute('href'), false);
            if (href && isAppLinkHref(href)) {
                clean.setAttribute('href', href);
            } else if (href) {
                clean.setAttribute('href', href);
                clean.setAttribute('target', '_blank');
                clean.setAttribute('rel', 'noopener noreferrer');
            }
            if (el.hasAttribute('title')) clean.title = el.getAttribute('title');
        }
        if (['TD', 'TH'].includes(el.tagName))
            for (const name of ['colspan', 'rowspan']) {
                const n = Number(el.getAttribute(name));
                if (Number.isInteger(n) && n > 1 && n <= 100) clean.setAttribute(name, String(n));
            }
        if (el.tagName === 'OL') {
            const start = Number(el.getAttribute('start'));
            if (Number.isInteger(start) && start > 0 && start <= 9999)
                clean.setAttribute('start', String(start));
        }
        clean.append(...el.childNodes);
        el.replaceWith(clean);
    }
    const comments = document.createTreeWalker(template.content, NodeFilter.SHOW_COMMENT);
    const remove = [];
    while (comments.nextNode()) remove.push(comments.currentNode);
    remove.forEach((node) => node.remove());
    return template.innerHTML.trim();
}

export function bookmarkHtmlToText(html) {
    const template = document.createElement('template');
    template.innerHTML = sanitizeBookmarkHtml(html);
    template.content.querySelectorAll('br').forEach((el) => el.replaceWith('\n'));
    template.content.querySelectorAll('td,th').forEach((el) => el.append('\t'));
    template.content
        .querySelectorAll('p,div,li,h1,h2,h3,h4,blockquote,pre,hr,tr,table,figure,figcaption')
        .forEach((el) => el.append('\n'));
    return (template.content.textContent || '')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function bookmarkDescriptionHtml(bookmark) {
    if (typeof bookmark?.descriptionHtml === 'string' && bookmark.descriptionHtml.trim()) {
        const clean = sanitizeBookmarkHtml(bookmark.descriptionHtml);
        if (bookmarkHtmlToText(clean) || hasBookmarkFigures(clean)) return clean;
    }
    return bookmark?.description ? `<p>${linkify(String(bookmark.description))}</p>` : '';
}

const previewCache = new Map();
const PREVIEW_CACHE_MAX = 400;

/** Удаляет всё, что идёт в документе после узла (узел остаётся). */
function dropFollowing(node, root) {
    for (let n = node; n && n !== root; n = n.parentNode)
        while (n.nextSibling) n.nextSibling.remove();
}

/**
 * Начало оформленного текста для карточки закладки. Карточка показывает лишь первые строки
 * (max-height 6rem, изображения скрыты), поэтому в DOM не нужно класть весь текст: длинная
 * закладка давала сотни узлов на карточку и замедляла вкладку. Обрезка идёт с запасом — видимая
 * часть совпадает с полным текстом. Результат кэшируется по содержимому.
 * @param {{description?: string, descriptionHtml?: string|null}} bookmark
 * @param {{maxChars?: number, maxNodes?: number}} [opts]
 */
export function bookmarkPreviewHtml(bookmark, { maxChars = 900, maxNodes = 80 } = {}) {
    const key = `${maxChars}|${maxNodes}|${bookmark?.descriptionHtml || ''}\u0000${bookmark?.description || ''}`;
    const hit = previewCache.get(key);
    if (hit !== undefined) return hit;
    let html = bookmarkDescriptionHtml(bookmark);
    if (html && typeof document !== 'undefined') {
        const template = document.createElement('template');
        template.innerHTML = html;
        const root = template.content;
        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        );
        let chars = 0;
        let nodes = 0;
        let cut = false;
        while (walker.nextNode()) {
            const n = walker.currentNode;
            if (n.nodeType === 3) {
                const len = n.data.length;
                if (chars + len > maxChars) {
                    n.data = n.data.slice(0, Math.max(0, maxChars - chars)) + '…';
                    dropFollowing(n, root);
                    cut = true;
                    break;
                }
                chars += len;
            } else if (++nodes > maxNodes) {
                // Пустой элемент сверх лимита не нужен; всё после него — тоже.
                const prev = n.previousSibling || n.parentNode;
                n.remove();
                if (prev && prev !== root) dropFollowing(prev, root);
                else while (root.lastChild && root.lastChild !== prev) root.lastChild.remove();
                cut = true;
                break;
            }
        }
        if (cut) {
            const div = document.createElement('div');
            div.append(root);
            html = div.innerHTML;
        }
    }
    if (previewCache.size >= PREVIEW_CACHE_MAX) previewCache.clear();
    previewCache.set(key, html);
    return html;
}

export function bookmarkDescriptionState(form) {
    const rich = form?.elements.bookmarkDescriptionHtml;
    if (rich) {
        const html = sanitizeBookmarkHtml(rich.value);
        const text = bookmarkHtmlToText(html);
        const hasImages = hasBookmarkFigures(html);
        return { description: text, descriptionHtml: text || hasImages ? html : null, hasImages };
    }
    return {
        description: form?.elements.bookmarkDescription?.value.trim() || '',
        descriptionHtml: null,
        hasImages: false,
    };
}

/**
 * Вид оформленного текста (просмотр): та же типографика, что в редакторе.
 * @param {HTMLElement} target
 * @param {{ html?: string, text?: string, empty?: string }} content
 */
export function renderRichTextInto(target, { html = '', text = '', empty = '' } = {}) {
    if (!target) return;
    const markup = bookmarkDescriptionHtml({ description: text, descriptionHtml: html });
    target.classList.add('bookmark-rich-content', 'rich-text-view');
    if (markup) target.innerHTML = markup;
    else target.textContent = empty;
}
