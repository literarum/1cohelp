/**
 * Состояние оформления под курсором и точечное применение стилей.
 *
 * Читает то, что человек видит (вычисленные стили), а не то, что записано в разметке:
 * вставленный из Word или с сайта текст показывает в панели настоящий шрифт и кегль.
 * Кегль везде в пунктах, как в Word; хранится в px (1 пт = 4/3 px).
 */

import { BOOKMARK_FONTS, fontStack, cleanFontName } from './bookmark-rich-text.js';

/** Список кеглей Word. */
export const FONT_SIZES_PT = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
export const MIN_PT = 6;
export const MAX_PT = 96;
const BLOCKS = 'p,div,h1,h2,h3,h4,li,blockquote,pre,td,th,figcaption';
const ZWSP = '\u200b';

export const pxToPt = (px) => Math.round(px * 7.5) / 10;
export const ptToPx = (pt) => Math.round((pt * 400) / 3) / 100;
export const clampPt = (pt) => Math.round(Math.min(MAX_PT, Math.max(MIN_PT, pt)) * 10) / 10;
/** «10,5», «10.5 пт» → 10.5; не число — null. */
export function parsePt(value) {
    const n = Number(
        String(value ?? '')
            .replace(',', '.')
            .replace(/\s*(пт|pt)\.?\s*$/i, '')
            .trim(),
    );
    return Number.isFinite(n) && n > 0 ? clampPt(n) : null;
}
export const formatPt = (pt) => (pt == null ? '' : String(pt).replace('.', ','));

/** Текстовые узлы внутри диапазона (пробелы разметки списков и таблиц не в счёт). */
export function textNodesIn(range, root, limit = Infinity) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    if (range.startContainer !== root) walker.currentNode = range.startContainer;
    let node = walker.currentNode.nodeType === 3 ? walker.currentNode : walker.nextNode();
    for (; node && out.length < limit; node = walker.nextNode()) {
        if (!range.intersectsNode(node)) {
            if (range.comparePoint(node, 0) > 0) break;
            continue;
        }
        const from = node === range.startContainer ? range.startOffset : 0;
        const to = node === range.endContainer ? range.endOffset : node.length;
        if (to <= from) continue;
        if (/^(UL|OL|TABLE|TBODY|THEAD|TFOOT|TR)$/.test(node.parentElement?.tagName)) continue;
        if (node.parentElement?.closest('figure')) continue;
        out.push({ node, from, to });
    }
    return out;
}

/** Элемент, оформление которого продолжит набор с этого места. */
function elementAt(range, root) {
    let node = range.startContainer;
    if (node.nodeType === 1 && node.childNodes.length) {
        node = node.childNodes[range.startOffset] || node.childNodes[range.startOffset - 1] || node;
        while (node.nodeType === 1 && node.firstChild && node.firstChild.nodeName !== 'BR')
            node = node.firstChild;
    }
    const el = node.nodeType === 1 && node.nodeName !== 'BR' ? node : node.parentElement;
    return el && root.contains(el) ? el : root;
}

const firstFamily = (value) => cleanFontName(String(value || '').split(',')[0]);

/** Оформление одного элемента так, как оно выглядит. */
export function formatOf(el, root) {
    const css = getComputedStyle(el);
    const base = getComputedStyle(root);
    const out = {
        size: pxToPt(parseFloat(css.fontSize) || 16),
        font: css.fontFamily === base.fontFamily ? 'system-ui' : firstFamily(css.fontFamily),
        bold: (parseInt(css.fontWeight, 10) || (css.fontWeight === 'bold' ? 700 : 400)) >= 600,
        italic: /italic|oblique/.test(css.fontStyle),
        underline: false,
        strikeThrough: false,
        subscript: false,
        superscript: false,
        color: '',
        highlight: '',
    };
    for (let n = el; n && n !== root; n = n.parentElement) {
        const line = `${n.style?.textDecorationLine || ''} ${n.style?.textDecoration || ''}`;
        if (n.nodeName === 'U' || line.includes('underline')) out.underline = true;
        if (/^(S|STRIKE|DEL)$/.test(n.nodeName) || line.includes('line-through'))
            out.strikeThrough = true;
        if (n.nodeName === 'SUB' || n.style?.verticalAlign === 'sub') out.subscript = true;
        if (n.nodeName === 'SUP' || n.style?.verticalAlign === 'super') out.superscript = true;
        out.color ||= n.style?.color || '';
        const back = n.style?.backgroundColor || '';
        if (back && back !== 'transparent') out.highlight ||= back;
    }
    return out;
}

/**
 * Состояние выделения: значение, если оно одно на всё выделение, иначе null («разное»).
 */
export function readFormat(range, root) {
    const nodes = range.collapsed ? [] : textNodesIn(range, root, 300);
    const elements = nodes.length
        ? [...new Set(nodes.map((n) => n.node.parentElement))]
        : [elementAt(range, root)];
    const first = formatOf(elements[0], root);
    for (const el of elements.slice(1)) {
        const next = formatOf(el, root);
        for (const key of Object.keys(first)) if (first[key] !== next[key]) first[key] = null;
    }
    const blocks = blocksIn(range, root);
    const align = (b) => {
        const a = getComputedStyle(b).textAlign;
        return /center|right|justify/.test(a) ? a : 'left';
    };
    const aligns = new Set(blocks.map(align));
    const leads = new Set(blocks.map((b) => b.style.lineHeight || ''));
    first.align = aligns.size === 1 ? [...aligns][0] : aligns.size ? null : 'left';
    first.lineHeight = leads.size === 1 ? [...leads][0] : leads.size ? null : '';
    return first;
}

/** Абзацы, которых касается диапазон (самые вложенные). */
export function blocksIn(range, root) {
    const found = new Set();
    const add = (el) => {
        const block = el?.closest?.(BLOCKS);
        if (block && block !== root && root.contains(block)) found.add(block);
    };
    for (const { node } of textNodesIn(range, root)) add(node.parentElement);
    if (!found.size) add(elementAt(range, root));
    return [...found];
}

/** Правка стилей каждого куска выделенного текста; выделение сохраняется. */
export function styleRuns(range, root, stylesFor) {
    const runs = textNodesIn(range, root);
    if (!runs.length) return null;
    const touched = [];
    for (let { node, from, to } of runs) {
        const styles = stylesFor(node.parentElement);
        if (to < node.length) node.splitText(to);
        if (from > 0) node = node.splitText(from);
        touched.push(node);
        if (!styles) continue;
        let holder = node.parentElement;
        if (holder.tagName !== 'SPAN' || holder.childNodes.length > 1 || holder === root) {
            holder = document.createElement('span');
            node.replaceWith(holder);
            holder.append(node);
        }
        Object.assign(holder.style, styles);
    }
    const next = document.createRange();
    next.setStart(touched[0], 0);
    next.setEnd(touched.at(-1), touched.at(-1).length);
    return next;
}

/** Курсор без выделения: следующий набранный текст получит эти стили. */
export function styleCaret(range, root, styles) {
    let holder = elementAt(range, root);
    if (holder.tagName !== 'SPAN' || holder.textContent !== ZWSP) {
        holder = document.createElement('span');
        holder.append(ZWSP);
        const block = elementAt(range, root).closest(BLOCKS);
        range.insertNode(holder);
        // Пустой абзац держит <br>: рядом с набираемым текстом он дал бы лишнюю строку.
        if (block && block !== root && !block.textContent.replaceAll(ZWSP, ''))
            block.querySelector('br')?.remove();
    }
    Object.assign(holder.style, styles);
    const next = document.createRange();
    next.setStart(holder.firstChild, 1);
    next.collapse(true);
    return next;
}

/** Служебный знак больше не нужен, как только рядом набран текст. */
export function dropCaretMark(selection) {
    const node = selection?.anchorNode;
    if (node?.nodeType !== 3 || node.length < 2) return;
    const at = node.data.indexOf(ZWSP);
    if (at < 0) return;
    const offset = selection.anchorOffset;
    node.deleteData(at, 1);
    selection.collapse(node, Math.min(node.length, offset - (offset > at ? 1 : 0)));
}

export const sizeStyle = (pt) => ({ fontSize: `${ptToPx(clampPt(pt))}px` });
export const fontStyle = (name) => ({ fontFamily: fontStack(name) || 'system-ui' });
/** Шаг как в Word: каждый кусок выделения меняется от своего кегля. */
export const stepSize = (root, by) => (el) =>
    sizeStyle(Math.round((pxToPt(parseFloat(getComputedStyle(el).fontSize)) + by) * 10) / 10);
/** Следующий кегль из списка (Ctrl+Shift+> и <). */
export const nextListSize = (pt, dir) =>
    dir > 0
        ? (FONT_SIZES_PT.find((n) => n > pt + 0.05) ?? clampPt(pt + 10))
        : (FONT_SIZES_PT.findLast((n) => n < pt - 0.05) ?? clampPt(pt - 1));

/** Стили «кисти»: то, что видно в образце. */
export const painterStyles = (f) => ({
    fontFamily: f.font === 'system-ui' ? '' : fontStack(f.font) || '',
    fontSize: `${ptToPx(f.size)}px`,
    fontWeight: f.bold ? 'bold' : 'normal',
    fontStyle: f.italic ? 'italic' : 'normal',
    textDecorationLine:
        [f.underline && 'underline', f.strikeThrough && 'line-through'].filter(Boolean).join(' ') ||
        '',
    color: f.color || '',
    backgroundColor: f.highlight || '',
});

// ─── Регистр ────────────────────────────────────────────────────────────────
export const CASES = [
    ['sentence', 'Как в предложениях'],
    ['lower', 'все строчные'],
    ['upper', 'ВСЕ ПРОПИСНЫЕ'],
    ['title', 'Каждое Слово С Прописной'],
];
/** Регистр строки; длина не меняется, поэтому границы кусков остаются на месте. */
export function changeCase(text, mode) {
    const one = (ch, up) => {
        const next = up ? ch.toLocaleUpperCase('ru') : ch.toLocaleLowerCase('ru');
        return next.length === ch.length ? next : ch;
    };
    let start = true;
    return [...text]
        .map((ch) => {
            const letter = /\p{L}/u.test(ch);
            if (mode === 'upper' || mode === 'lower') return one(ch, mode === 'upper');
            const out = letter ? one(ch, start) : ch;
            if (letter || /\d/.test(ch)) start = false;
            else if (mode === 'title' ? !/['’-]/.test(ch) : /[.!?…\n]/.test(ch)) start = true;
            return out;
        })
        .join('');
}
/** Что сделает Shift+F3: ПРОПИСНЫЕ → строчные → Как в предложениях → ПРОПИСНЫЕ. */
export function nextCase(text) {
    const letters = text.replace(/[^\p{L}]/gu, '');
    if (!letters) return 'upper';
    if (letters === letters.toLocaleUpperCase('ru') && letters.length > 1) return 'lower';
    if (letters === letters.toLocaleLowerCase('ru')) return 'sentence';
    return 'upper';
}
export function applyCase(range, root, mode) {
    const runs = textNodesIn(range, root);
    if (!runs.length) return null;
    // Слово или предложение может состоять из кусков с разным оформлением — регистр считается сквозным.
    let previous = null;
    let source = '';
    for (const r of runs) {
        const block = r.node.parentElement.closest(BLOCKS);
        if (previous && block !== previous) source += '\n';
        previous = block;
        r.at = source.length;
        source += r.node.data.slice(r.from, r.to);
    }
    const done = changeCase(source, mode);
    for (const r of runs)
        r.node.replaceData(r.from, r.to - r.from, done.slice(r.at, r.at + r.to - r.from));
    const next = document.createRange();
    next.setStart(runs[0].node, runs[0].from);
    next.setEnd(runs.at(-1).node, runs.at(-1).to);
    return next;
}

/** Слово под курсором: команды без выделения действуют на него, как в Word. */
export function wordAt(range) {
    const node = range.startContainer;
    if (node.nodeType !== 3) return null;
    const isWord = (ch) => !!ch && /[\p{L}\p{N}_-]/u.test(ch);
    let from = range.startOffset;
    let to = from;
    while (isWord(node.data[from - 1])) from--;
    while (isWord(node.data[to])) to++;
    if (from === to) return null;
    const word = document.createRange();
    word.setStart(node, from);
    word.setEnd(node, to);
    return word;
}

/**
 * Порядок в разметке перед сохранением: без служебных знаков и пустых обёрток, одинаковые
 * соседние куски слиты. Вид текста не меняется.
 */
export function tidyRuns(html) {
    if (!html || !/<span|\u200b/i.test(html)) return html;
    const box = document.createElement('template');
    box.innerHTML = html.replaceAll(ZWSP, '');
    for (const span of [...box.content.querySelectorAll('span')].reverse()) {
        if (!span.childNodes.length) {
            span.remove();
            continue;
        }
        const only = span.childNodes.length === 1 ? span.firstChild : null;
        if (only?.nodeName === 'SPAN') {
            // Внутренний стиль сильнее внешнего; у зачёркивания и подчёркивания оба видны.
            const a = span.style.textDecorationLine;
            const b = only.style.textDecorationLine;
            if (!a || !b || a === b) {
                for (const name of Array.from(span.style))
                    if (!only.style.getPropertyValue(name))
                        only.style.setProperty(name, span.style.getPropertyValue(name));
                span.replaceWith(only);
                continue;
            }
        }
        if (!span.getAttribute('style')) span.replaceWith(...span.childNodes);
    }
    for (const span of [...box.content.querySelectorAll('span')]) {
        let next = span.nextSibling;
        while (next?.nodeName === 'SPAN' && sameStyle(next, span)) {
            span.append(...next.childNodes);
            next.remove();
            next = span.nextSibling;
        }
    }
    box.content.normalize();
    return box.innerHTML;
}
const sameStyle = (a, b) => {
    const key = (el) => Array.from(el.style).map((n) => `${n}:${el.style.getPropertyValue(n)}`).sort();
    return key(a).join(';') === key(b).join(';');
};

/** Список шрифтов панели; неизвестный шрифт вставленного текста добавляется в него. */
export const fontItems = () =>
    BOOKMARK_FONTS.map((v) => [v, v === 'system-ui' ? 'Шрифт приложения' : v]);
