'use strict';

/**
 * Классы-флаги вместо широких селекторов `:has()`.
 *
 * Правила вида `html:has(> body.modal-open)` и `body:has(> .fixed.inset-0[id$="Modal"]:not(.hidden))`
 * заставляли Chrome перепроверять `:has()` у html/body при любой вставке узлов в документ
 * (прокрутка виртуального списка, смена вкладки, ввод в поиск) и пересчитывать стили большого
 * поддерева. Здесь те же условия вычисляются точечно и ставятся классом:
 *
 * - на html — зеркало нужных классов body (`is-body-modal-open`, `is-body-ac-studio-open`,
 *   `is-body-mw-free`);
 * - на body — `has-open-modal` (видимое окно `.fixed.inset-0[id$="Modal"]` ребёнком или внуком
 *   body) и `has-health-report-open` (видимый `#healthReportModal` с `display: flex`).
 *
 * MutationObserver срабатывает микрозадачей до отрисовки кадра, поэтому классы обновляются в том же
 * кадре, что и раньше `:has()`. Наблюдение точечное: класс body, состав детей body и его детей
 * (не всё дерево), атрибуты class/style самих окон.
 */

/** Классы body, зеркалируемые на html. */
export const BODY_MIRROR = Object.freeze({
    'modal-open': 'is-body-modal-open',
    'ac-studio-open': 'is-body-ac-studio-open',
    'mw-free': 'is-body-mw-free',
});

/** Окно-оверлей: `.fixed.inset-0[id$="Modal"]` (ребёнок или внук body). */
function isOverlayCandidate(el) {
    return (
        el.id.endsWith('Modal') &&
        el.classList.contains('fixed') &&
        el.classList.contains('inset-0')
    );
}

/*
 * Обход детей и внуков body вручную, а не querySelectorAll(':scope > …, :scope > * > …'): движок
 * селекторов проверял такое правило на КАЖДОМ потомке body (на больших базах — ~90 тыс. узлов
 * карточек), а пересчёт идёт при каждой вставке узла в body (подсказки, уведомления, окна).
 * Порядок результата — порядок документа, как у querySelectorAll.
 */
function collectOverlays(body) {
    const out = [];
    for (const child of body.children) {
        if (isOverlayCandidate(child)) out.push(child);
        for (const grand of child.children) {
            if (isOverlayCandidate(grand)) out.push(grand);
        }
    }
    return out;
}

/** Окно показано: нет `.hidden` и в style нет `display: none` (как в прежнем селекторе). */
export function isOverlayShown(el) {
    if (!el || el.classList.contains('hidden')) return false;
    return !String(el.getAttribute('style') || '').includes('display: none');
}

/** Вычисляет флаги body по окнам-детям и внукам body. */
export function computeBodyFlags(body) {
    const overlays = body ? collectOverlays(body) : [];
    const open = overlays.some(isOverlayShown);
    const health = overlays.some(
        (el) =>
            el.id === 'healthReportModal' &&
            !el.classList.contains('hidden') &&
            String(el.getAttribute('style') || '').includes('flex'),
    );
    return { overlays, open, health };
}

/** Применяет зеркало классов body на html. */
export function syncHtmlMirror(doc = document) {
    const body = doc.body;
    const html = doc.documentElement;
    if (!body || !html) return;
    for (const [from, to] of Object.entries(BODY_MIRROR)) {
        const on = body.classList.contains(from);
        if (html.classList.contains(to) !== on) html.classList.toggle(to, on);
    }
}

/** Первый блок раздела (не .grid), в котором есть h2 у себя или во вложенном блоке. */
export function isSectionHead(el) {
    if (!el || el.tagName !== 'DIV' || el.previousElementSibling || el.classList.contains('grid'))
        return false;
    for (const c of el.children) {
        if (c.tagName === 'H2') return true;
        if (c.tagName === 'DIV' && [...c.children].some((g) => g.tagName === 'H2')) return true;
    }
    return false;
}

/** Ставит .section-head на шапки разделов внутри .tab-content (замена :has(> h2, > div > h2)). */
export function markSectionHeads(root) {
    if (!root) return;
    for (const tab of root.querySelectorAll('.tab-content')) {
        for (const block of tab.children) {
            if (block.tagName !== 'DIV') continue;
            for (const el of block.children) {
                const on = isSectionHead(el);
                if (el.classList.contains('section-head') !== on)
                    el.classList.toggle('section-head', on);
            }
        }
    }
}

let started = false;

/** Запуск наблюдения. Повторный вызов ничего не делает. Возвращает функцию остановки. */
export function initStyleFlags(doc = document) {
    if (started || !doc?.body || typeof MutationObserver !== 'function') return () => {};
    started = true;
    const body = doc.body;
    const stops = [];

    const applyBody = (flags) => {
        const { open, health } = flags?.overlays ? flags : computeBodyFlags(body);
        if (body.classList.contains('has-open-modal') !== open)
            body.classList.toggle('has-open-modal', open);
        if (body.classList.contains('has-health-report-open') !== health)
            body.classList.toggle('has-health-report-open', health);
    };

    const attrMo = new MutationObserver(() => applyBody());
    const treeMo = new MutationObserver(() => rescan());
    const rescan = () => {
        attrMo.disconnect();
        treeMo.disconnect();
        treeMo.observe(body, { childList: true });
        for (const child of body.children) treeMo.observe(child, { childList: true });
        const flags = computeBodyFlags(body);
        for (const el of flags.overlays) {
            attrMo.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
        }
        applyBody(flags);
    };

    // Шапки разделов: состав .tab-content и их блоков (до глубины шапки, не всё дерево).
    const app = doc.getElementById('appContent');
    if (app) {
        let pending = 0;
        const headsMo = new MutationObserver(() => {
            if (pending) return;
            pending = 1;
            queueMicrotask(() => {
                pending = 0;
                markSectionHeads(app);
                observeHeads();
            });
        });
        const observeHeads = () => {
            headsMo.disconnect();
            headsMo.observe(app, { childList: true });
            for (const tab of app.querySelectorAll('.tab-content')) {
                headsMo.observe(tab, { childList: true });
                for (const block of tab.children) {
                    headsMo.observe(block, { childList: true });
                    // h2 во вложенном блоке шапки: первый ребёнок блока.
                    if (block.firstElementChild)
                        headsMo.observe(block.firstElementChild, { childList: true });
                }
            }
        };
        markSectionHeads(app);
        observeHeads();
        stops.push(() => headsMo.disconnect());
    }

    const bodyMo = new MutationObserver(() => syncHtmlMirror(doc));
    bodyMo.observe(body, { attributes: true, attributeFilter: ['class'] });

    syncHtmlMirror(doc);
    rescan();

    return () => {
        attrMo.disconnect();
        treeMo.disconnect();
        bodyMo.disconnect();
        stops.forEach((f) => f());
        started = false;
    };
}
