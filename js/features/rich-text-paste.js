/**
 * Вставка из буфера: Word, Excel, Google Документы, сайты и мессенджеры.
 *
 * Word кладёт в буфер не списки, а абзацы с пометкой mso-list, а кегль и шрифт — в таблицу
 * стилей. Здесь это превращается в настоящие вложенные списки и стили на самом тексте,
 * поэтому панель показывает то, что видно, а инструменты работают как с набранным вручную.
 */

import { sanitizeBookmarkHtml } from './bookmark-rich-text.js';

export const PASTE_MODES = [
    ['source', 'Как в источнике', 'Шрифты, размеры и цвета сохраняются'],
    ['merge', 'Как в документе', 'Остаются жирный, курсив, списки, таблицы и ссылки'],
    ['text', 'Только текст', 'Без оформления'],
];

/** Свойства текста, которые переносятся с блока на сам текст. */
const TEXT_PROPS = [
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'color',
    'background-color',
    'text-decoration-line',
];
const BLOCK =
    /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE|TD|TH|UL|OL|TABLE|TR|TBODY|THEAD|TFOOT|SECTION|ARTICLE|MAIN|HEADER|FOOTER|FIGURE|HR)$/;

/** Правила <style> из буфера → в атрибуты элементов (свои стили элемента сильнее). */
function inlineStyles(doc, css) {
    if (!css.trim() || typeof CSSStyleSheet !== 'function') return;
    let rules = [];
    try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css.replace(/<!--|-->/g, '').replace(/@(list|page)[^{]*\{[^}]*\}/gi, ''));
        rules = [...sheet.cssRules].filter((r) => r.selectorText);
    } catch {
        return;
    }
    const wanted = new Map();
    for (const rule of rules.slice(0, 500)) {
        let found = [];
        try {
            found = doc.body.querySelectorAll(rule.selectorText);
        } catch {
            continue;
        }
        // Простой селектор тега слабее класса.
        const weight = /[.#]/.test(rule.selectorText) ? 1 : 0;
        for (const el of found) {
            const own = wanted.get(el) || {};
            for (const name of Array.from(rule.style)) {
                if (own[name] && own[name].weight > weight) continue;
                own[name] = { weight, value: rule.style.getPropertyValue(name) };
            }
            wanted.set(el, own);
        }
    }
    for (const [el, props] of wanted)
        for (const [name, { value }] of Object.entries(props))
            if (!el.style.getPropertyValue(name)) el.style.setProperty(name, value);
}

/** Уровни списков Word: «l0:level1» → нумерованный или маркированный. */
function listLevels(css) {
    const out = new Map();
    for (const m of css.matchAll(/@list\s+(l\d+):level(\d+)[^{]*\{([^}]*)\}/gi)) {
        const format = /mso-level-number-format:\s*([\w-]+)/i.exec(m[3])?.[1]?.toLowerCase();
        // Без формата Word подразумевает арабские цифры.
        out.set(`${m[1].toLowerCase()}:${m[2]}`, format || 'decimal');
    }
    return out;
}
const NUMBERING = {
    'alpha-lower': 'lower-alpha',
    'alpha-upper': 'upper-alpha',
    'roman-lower': 'lower-roman',
    'roman-upper': 'upper-roman',
};

/** Абзацы mso-list → вложенные <ul>/<ol>. */
function wordLists(doc, css) {
    const levels = listLevels(css);
    const infoOf = (el) => {
        const m = /^(l\d+)\s+level(\d+)/i.exec(el?.dataset?.mso || '');
        return m ? { list: m[1].toLowerCase(), level: Number(m[2]) } : null;
    };
    /** Маркер стоит в тексте абзаца: в списке его рисует браузер. */
    const takeMarker = (el) => {
        for (const mark of el.querySelectorAll('[data-mso]')) {
            if (!/^ignore/i.test(mark.dataset.mso)) continue;
            const text = mark.textContent.replace(/[\s\u00a0]+/g, '');
            mark.remove();
            return text;
        }
        return '';
    };
    const items = [...doc.body.querySelectorAll('[data-mso]')].filter(
        (el) => infoOf(el) && BLOCK.test(el.tagName) && el.tagName !== 'LI',
    );
    const done = new Set();
    for (const first of items) {
        if (done.has(first)) continue;
        const run = [first];
        let next = first.nextElementSibling;
        while (next && infoOf(next) && items.includes(next)) {
            run.push(next);
            next = next.nextElementSibling;
        }
        run.forEach((el) => done.add(el));
        const stack = [];
        let top = null;
        for (const el of run) {
            const { list, level } = infoOf(el);
            const marker = takeMarker(el);
            const format = levels.get(`${list}:${level}`);
            const ordered = format
                ? !/bullet|image/.test(format)
                : /^\(?(\d+|[a-zа-я]{1,4})[.)]$/i.test(marker);
            while (stack.length && stack.at(-1).level > level) stack.pop();
            let at = stack.at(-1);
            const tag = ordered ? 'OL' : 'UL';
            if (!at || at.level < level || at.el.tagName !== tag) {
                if (at && at.level === level) stack.pop();
                const box = doc.createElement(tag);
                const start = parseInt(marker.replace(/^.*?(\d+)[.)]?$/, '$1'), 10);
                if (ordered && start > 1) box.setAttribute('start', String(start));
                if (NUMBERING[format]) box.style.listStyleType = NUMBERING[format];
                const parent = stack.at(-1)?.el;
                if (parent) (parent.lastElementChild || parent).append(box);
                else if (!top) first.before(box);
                else top.after(box);
                if (!parent) top = box;
                at = { level, el: box };
                stack.push(at);
            }
            const li = doc.createElement('li');
            for (const name of TEXT_PROPS) {
                const value = el.style.getPropertyValue(name);
                if (value) li.style.setProperty(name, value);
            }
            li.append(...el.childNodes);
            at.el.append(li);
            el.remove();
        }
    }
}

const rgb = (value) => {
    const m = /^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(value);
    return m ? m.slice(1, 4).map(Number) : null;
};
/** Почти чёрный или почти белый: «авто» в Word. Иначе в тёмной теме чёрный текст не виден. */
function isNeutral(value) {
    const probe = document.createElement('span');
    probe.style.color = value;
    const c =
        rgb(probe.style.color) ||
        (/^(black|windowtext|canvastext)$/i.test(value)
            ? [0, 0, 0]
            : /^white$/i.test(value)
              ? [255, 255, 255]
              : null);
    if (!c) return /^(initial|inherit|currentcolor|unset)$/i.test(value);
    const max = Math.max(...c);
    const min = Math.min(...c);
    return max - min < 40 && (max < 80 || min > 215);
}

/** Стиль блока → на его текст: блок при вставке сливается с текущим абзацем и терял бы вид. */
function pushDown(root) {
    for (const el of [...root.querySelectorAll('*')]) {
        if (!BLOCK.test(el.tagName)) continue;
        const styles = TEXT_PROPS.map((n) => [n, el.style.getPropertyValue(n)]).filter(
            ([, v]) => v,
        );
        if (!styles.length) continue;
        for (const [name] of styles) el.style.removeProperty(name);
        for (const child of [...el.childNodes]) {
            if (child.nodeType === 1 && (BLOCK.test(child.tagName) || child.tagName === 'SPAN')) {
                for (const [name, value] of styles)
                    if (!child.style.getPropertyValue(name)) child.style.setProperty(name, value);
            } else if (child.nodeType === 1 || child.data?.trim()) {
                const span = document.createElement('span');
                for (const [name, value] of styles) span.style.setProperty(name, value);
                child.replaceWith(span);
                span.append(child);
            }
        }
    }
}

/** Заголовки документа на ступень ниже: первый уровень занят названием записи. */
function shiftHeadings(root) {
    if (!root.querySelector('h1')) return;
    for (let level = 6; level >= 1; level--)
        for (const h of root.querySelectorAll(`h${level}`)) {
            const next = document.createElement(`h${Math.min(4, level + 1)}`);
            if (h.hasAttribute('style')) next.setAttribute('style', h.getAttribute('style'));
            next.append(...h.childNodes);
            h.replaceWith(next);
        }
}

/** Оставить только смысловое оформление: жирный, курсив, подчёркнутый, зачёркнутый. */
function mergeStyles(root) {
    const heading = (el) => el.closest('h1,h2,h3,h4,th');
    for (const el of root.querySelectorAll('[style]')) {
        const keep = {
            'font-weight':
                /^(bold|[6-9]00)$/.test(el.style.fontWeight) && !heading(el) ? 'bold' : '',
            'font-style': el.style.fontStyle === 'italic' ? 'italic' : '',
            'text-decoration-line': el.style.textDecorationLine.replace('none', ''),
            'vertical-align': /^(sub|super)$/.test(el.style.verticalAlign)
                ? el.style.verticalAlign
                : '',
            'list-style-type': el.style.listStyleType,
        };
        el.removeAttribute('style');
        for (const [name, value] of Object.entries(keep))
            if (value) el.style.setProperty(name, value);
    }
}

/**
 * HTML из буфера → разметка редактора.
 * @param {string} html
 * @param {'source'|'merge'} mode
 */
export function normalizePastedHtml(html, mode = 'source') {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    const css = [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    // Свойство mso-list браузеру неизвестно и пропадает при первой правке стиля.
    for (const el of doc.querySelectorAll('[style*="mso-list"]')) {
        const mark = /mso-list:\s*([^;"]+)/i.exec(el.getAttribute('style'))?.[1];
        if (mark) el.dataset.mso = mark.trim();
    }
    inlineStyles(doc, css);
    wordLists(doc, css);
    doc.querySelectorAll('style,script,meta,link,title').forEach((el) => el.remove());
    // Google Документы оборачивают весь фрагмент в <b> с обычной толщиной.
    for (const b of doc.querySelectorAll('b[id^="docs-internal-guid"]'))
        b.replaceWith(...b.childNodes);
    for (const el of doc.querySelectorAll('[style]')) {
        for (const name of ['color', 'background-color'])
            if (el.style.getPropertyValue(name) && isNeutral(el.style.getPropertyValue(name)))
                el.style.removeProperty(name);
        // Отступы и интервалы источника чужие: абзацы подчиняются документу.
        for (const name of ['margin-left', 'line-height', 'text-indent'])
            el.style.removeProperty(name);
    }
    shiftHeadings(doc.body);
    const box = document.createElement('div');
    box.innerHTML = sanitizeBookmarkHtml(doc.body.innerHTML);
    if (mode === 'merge') mergeStyles(box);
    else pushDown(box);
    // Пустые строки между абзацами Word и Outlook.
    for (const p of box.querySelectorAll('p'))
        if (!p.textContent.replace(/[\s\u00a0]/g, '') && !p.querySelector('img,figure,br'))
            p.remove();
    return sanitizeBookmarkHtml(box.innerHTML);
}

/** Выделенное в приложении: разметка вместе со стилями предков, без цветов темы. */
export function selectionHtml(range, root) {
    let holder = document.createElement('div');
    holder.append(range.cloneContents());
    let node = range.commonAncestorContainer;
    if (node.nodeType === 3) node = node.parentElement;
    for (; node && node !== root && root.contains(node); node = node.parentElement) {
        if (BLOCK.test(node.tagName) && !/^(UL|OL)$/.test(node.tagName)) continue;
        const shell = node.cloneNode(false);
        shell.append(...holder.childNodes);
        holder.append(shell);
    }
    return sanitizeBookmarkHtml(holder.innerHTML);
}

/**
 * Вставка разметки в место курсора без вмешательства браузера: execCommand('insertHTML')
 * теряет оформление первого абзаца и дописывает свои стили.
 * @returns {Range} курсор после вставленного
 */
export function insertHtmlAt(range, root, html) {
    const box = document.createElement('template');
    box.innerHTML = html;
    const nodes = [...box.content.childNodes].filter(
        (n) => n.nodeType !== 3 || n.data.trim() || box.content.childNodes.length === 1,
    );
    const caret = document.createRange();
    const after = (node) => {
        let last = node;
        while (last.lastChild && !/^(FIGURE|TABLE)$/.test(last.nodeName)) last = last.lastChild;
        if (last.nodeType === 3) caret.setStart(last, last.length);
        else if (last.nodeName === 'BR') caret.setStartBefore(last);
        else if (/^(FIGURE|TABLE|HR)$/.test(last.nodeName)) caret.setStartAfter(last);
        else caret.setStart(last, last.childNodes.length);
        caret.collapse(true);
        return caret;
    };
    if (!nodes.length) return range;
    const at = range.startContainer;
    const el = at.nodeType === 1 ? at : at.parentElement;
    const host = el.closest('li,p,div,h1,h2,h3,h4,blockquote,pre,td,th');
    const inside = host && host !== root && root.contains(host) ? host : null;
    const hasBlocks = nodes.some((n) => BLOCK.test(n.nodeName));
    const dropHolder = (block) => {
        if (!block.textContent.replace(/[\u200b\u00a0\s]/g, ''))
            block.querySelector('br')?.remove();
    };
    // Один абзац без других блоков — это просто текст в строке.
    const single = nodes.length === 1 && nodes[0].nodeName === 'P' ? nodes[0] : null;
    if (inside && (!hasBlocks || (single && inside.textContent.trim()))) {
        const list = single ? [...single.childNodes] : nodes;
        dropHolder(inside);
        for (const n of list) {
            range.insertNode(n);
            range.setStartAfter(n);
            range.collapse(true);
        }
        return after(list.at(-1));
    }
    if (!inside || /^(TD|TH)$/.test(inside.nodeName)) {
        if (inside) dropHolder(inside);
        for (const n of nodes) {
            range.insertNode(n);
            range.setStartAfter(n);
            range.collapse(true);
        }
        return after(nodes.at(-1));
    }
    // Хвост текущего абзаца уходит вниз, вставленное встаёт между половинами.
    const tail = document.createRange();
    tail.setStart(range.startContainer, range.startOffset);
    tail.setEnd(inside, inside.childNodes.length);
    const rest = inside.cloneNode(false);
    rest.append(tail.extractContents());
    const empty = (b) =>
        !b.textContent.replace(/[\u200b\s]/g, '') && !b.querySelector('figure,table,img');
    let list = nodes;
    if (inside.nodeName === 'LI')
        list = nodes.flatMap((n) => {
            if (/^(UL|OL)$/.test(n.nodeName)) return [...n.children];
            const li = document.createElement('li');
            li.append(
                ...(BLOCK.test(n.nodeName) && !/^(TABLE|FIGURE)$/.test(n.nodeName)
                    ? n.childNodes
                    : [n]),
            );
            return [li];
        });
    inside.after(...list);
    if (!empty(rest)) list.at(-1).after(rest);
    if (empty(inside)) inside.remove();
    const last = list.at(-1);
    if (/^(FIGURE|TABLE|HR)$/.test(last.nodeName) && !last.nextSibling) {
        const p = document.createElement('p');
        p.append(document.createElement('br'));
        last.after(p);
        return after(p);
    }
    return after(last);
}
