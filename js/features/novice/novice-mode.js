'use strict';

/**
 * Режим новичка (настройка «Режим новичка», noviceMode).
 *
 * Включает:
 *  • кнопку «Помощник» в шапке и Ctrl+Alt+H — панель подсказок по обращению;
 *  • «Обработать» — выделите текст в любом поле и нажмите Ctrl+Alt+P или кнопку
 *    «Обработать» над полем: текст станет деловым, правки видны и отменяются (Ctrl+Z тоже).
 * Тяжёлые модули (знания, модель тем) загружаются только при первом обращении.
 */

export const NOVICE_CLASS = 'novice-on';

let enabled = false;
let wired = false;
/** @type {HTMLElement|null} */
let chip = null;
/** @type {HTMLElement|null} */
let popover = null;
let chipTimer = null;

const panelModule = () => import('./novice-panel.js');

export function isNoviceModeOn() {
    return enabled;
}

/**
 * Включить или выключить режим.
 * @param {boolean} on
 */
export function applyNoviceMode(on) {
    if (typeof document === 'undefined') return;
    enabled = !!on;
    document.documentElement.classList.toggle(NOVICE_CLASS, enabled);
    const btn = document.getElementById('noviceAssistantBtn');
    if (btn) {
        btn.hidden = !enabled;
        if (!enabled) btn.setAttribute('aria-expanded', 'false');
    }
    if (enabled) wire();
    else {
        hideChip();
        closePopover();
        panelModule()
            .then((m) => m.destroyNovicePanel())
            .catch(() => {});
    }
}

/** Через сколько после включения режима (обычно — после запуска) изучать базу заранее. */
const PREWARM_DELAY_MS = 4000;

function schedulePrewarm() {
    setTimeout(async () => {
        try {
            const { waitForUserIdle } = await import('../../utils/user-idle.js');
            await waitForUserIdle({ quietMs: 1500, maxWaitMs: 20000 });
            if (!enabled) return;
            await (await panelModule()).prewarmNoviceKnowledge();
        } catch {
            /* изучит при первом открытии */
        }
    }, PREWARM_DELAY_MS);
}

function wire() {
    if (wired) return;
    wired = true;
    schedulePrewarm();
    document.getElementById('noviceAssistantBtn')?.addEventListener('click', () => {
        panelModule().then((m) => m.toggleNovicePanel());
    });
    document.addEventListener('keydown', onKeydown, true);
    document.addEventListener('mouseup', scheduleChip, true);
    document.addEventListener('keyup', onKeyup, true);
    document.addEventListener(
        'focusout',
        () => setTimeout(() => !chip?.matches(':focus-within') && hideChip(), 120),
        true,
    );
    window.addEventListener('scroll', () => hideChip(), { capture: true, passive: true });
    window.addEventListener('resize', () => {
        hideChip();
        closePopover();
    });
}

function onKeydown(e) {
    if (!enabled) return;
    if (!(e.ctrlKey || e.metaKey) || !e.altKey || e.shiftKey) return;
    if (e.code === 'KeyH') {
        e.preventDefault();
        e.stopPropagation();
        panelModule().then((m) => m.toggleNovicePanel());
    } else if (e.code === 'KeyP') {
        const sel = captureSelection();
        e.preventDefault();
        e.stopPropagation();
        if (!sel) {
            import('../../ui/kit/notify.js').then(({ notify }) =>
                notify.info(
                    'Выделите текст в поле ввода и нажмите Ctrl+Alt+P — помощник сделает его деловым.',
                ),
            );
            return;
        }
        openPopover(sel);
    }
}

function onKeyup(e) {
    if (e.shiftKey || e.key === 'Shift' || (e.ctrlKey && e.key.toLowerCase() === 'a'))
        scheduleChip();
    else if (chip && !chip.hidden && !e.ctrlKey && !e.altKey) hideChip();
}

// ---------------------------------------------------------------------------
// Выделение
// ---------------------------------------------------------------------------

const TEXT_INPUT_TYPES = new Set(['text', 'search', '']);

/** @param {Element|null} el */
function editableOf(el) {
    if (!el) return null;
    if (el instanceof HTMLTextAreaElement) return el.readOnly || el.disabled ? null : el;
    if (el instanceof HTMLInputElement)
        return TEXT_INPUT_TYPES.has(el.type) && !el.readOnly && !el.disabled ? el : null;
    const host = el.closest?.('[contenteditable="true"], [contenteditable=""]');
    return host && host.isContentEditable ? host : null;
}

/**
 * Текущее выделение в поле ввода.
 * @returns {null | {el:HTMLElement, text:string, start?:number, end?:number, range?:Range}}
 */
function captureSelection() {
    const el = editableOf(document.activeElement);
    if (!el) return null;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        const start = el.selectionStart ?? 0;
        const end = el.selectionEnd ?? 0;
        const text = el.value.slice(start, end);
        return text.trim() ? { el, text, start, end } : null;
    }
    const s = window.getSelection();
    if (!s || !s.rangeCount || s.isCollapsed) return null;
    const range = s.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return null;
    const text = s.toString();
    return text.trim() ? { el, text, range: range.cloneRange() } : null;
}

/** Заменить выделенный текст так, чтобы работал Ctrl+Z. */
function replaceSelection(sel, text) {
    const { el } = sel;
    el.focus({ preventScroll: true });
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        el.setSelectionRange(sel.start, sel.end);
        let ok = false;
        try {
            ok = document.execCommand('insertText', false, text);
        } catch {
            ok = false;
        }
        if (!ok || el.value.slice(sel.start, sel.start + text.length) !== text) {
            el.setRangeText(text, sel.start, sel.end, 'end');
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
    }
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(sel.range);
    try {
        if (document.execCommand('insertText', false, text)) return;
    } catch {
        /* ниже — запасной путь */
    }
    sel.range.deleteContents();
    sel.range.insertNode(document.createTextNode(text));
    el.dispatchEvent(new Event('input', { bubbles: true }));
}

// ---------------------------------------------------------------------------
// Кнопка «Обработать» над полем
// ---------------------------------------------------------------------------

function scheduleChip() {
    if (!enabled) return;
    clearTimeout(chipTimer);
    chipTimer = setTimeout(showChipForSelection, 60);
}

function showChipForSelection() {
    const sel = captureSelection();
    if (!sel || sel.text.trim().split(/\s+/).length < 2 || popover) return hideChip();
    if (sel.el.closest('#noviceProcessPopover')) return hideChip();
    if (!chip) {
        chip = document.createElement('button');
        chip.type = 'button';
        chip.id = 'noviceProcessChip';
        chip.className = 'nv-process-chip';
        const ic = document.createElement('i');
        ic.className = 'fas fa-wand-magic-sparkles';
        ic.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = 'Обработать';
        chip.append(ic, label);
        chip.title = 'Сделать выделенный текст деловым (Ctrl+Alt+P)';
        // Нажатие не должно снимать выделение в поле.
        chip.addEventListener('mousedown', (e) => e.preventDefault());
        document.body.append(chip);
    }
    chip.onclick = () => {
        const fresh = captureSelection() || sel;
        hideChip();
        openPopover(fresh);
    };
    chip.hidden = false;
    const r = anchorRect(sel);
    const w = chip.offsetWidth || 120;
    const hgt = chip.offsetHeight || 28;
    let top = r.top - hgt - 6;
    if (top < 8) top = r.bottom + 6;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
    chip.style.top = `${Math.round(Math.min(window.innerHeight - hgt - 8, top))}px`;
    chip.style.left = `${Math.round(left)}px`;
}

/** Вне текста: над правым верхним краем поля (для редактора — над выделенной строкой). */
function anchorRect(sel) {
    const field = sel.el.getBoundingClientRect();
    if (sel.range) {
        const rr = sel.range.getBoundingClientRect();
        if (rr.width || rr.height)
            return { top: rr.top, bottom: rr.bottom, right: Math.min(field.right, rr.right + 60) };
    }
    const top = Math.max(field.top, 8);
    return { top, bottom: Math.min(field.bottom, window.innerHeight - 8), right: field.right };
}

function hideChip() {
    clearTimeout(chipTimer);
    if (chip) chip.hidden = true;
}

// ---------------------------------------------------------------------------
// Окно результата «Обработать»
// ---------------------------------------------------------------------------

function closePopover(restoreFocus = null) {
    if (!popover) return;
    popover.remove();
    popover = null;
    document.removeEventListener('mousedown', onOutside, true);
    restoreFocus?.focus({ preventScroll: true });
}

function onOutside(e) {
    if (popover && !popover.contains(e.target)) closePopover();
}

async function openPopover(sel) {
    closePopover();
    const [{ rewriteText, TONES, ruleKey }, panel, { h, icon }] = await Promise.all([
        import('./novice-rewrite.js'),
        panelModule(),
        import('../../ui/kit/dom.js'),
    ]);
    let tone = 'professional';
    const bank = await Promise.race([
        panel.getPhraseBank(),
        new Promise((r) => setTimeout(() => r(null), 400)),
    ]);
    // Словарь для опечаток: если ещё грузится — результат пересчитается, когда загрузится.
    let speller = await Promise.race([
        panel.getSpeller(),
        new Promise((r) => setTimeout(() => r(null), 300)),
    ]);
    const skip = new Set(panel.rejectedRules());
    const prefer = panel.trustedRules();
    popover = h('div', {
        class: 'nv-popover',
        id: 'noviceProcessPopover',
        role: 'dialog',
        'aria-label': 'Обработать текст',
        tabindex: '-1',
    });
    const content = h('div', { class: 'nv-popover-body' });
    const tones = h('div', { class: 'nv-seg', role: 'radiogroup', 'aria-label': 'Тон' });
    const draw = () => {
        const r = rewriteText(sel.text, {
            tone,
            bank,
            speller,
            skip,
            prefer,
            learned: panel.learnedRewrite?.() || null,
        });
        tones.replaceChildren(
            ...Object.values(TONES).map((t) => {
                const b = h(
                    'button',
                    {
                        type: 'button',
                        role: 'radio',
                        class: 'nv-seg-btn',
                        'aria-checked': String(t.id === tone),
                    },
                    t.label,
                );
                b.addEventListener('click', () => {
                    tone = t.id;
                    draw();
                });
                return b;
            }),
        );
        content.replaceChildren(
            panel.resultView(
                r,
                sel.text,
                (text) => {
                    closePopover();
                    replaceSelection(sel, keepEdges(sel.text, text));
                },
                () => closePopover(sel.el),
                {
                    onUndo: (c) => {
                        skip.add(ruleKey(c.from, c.to));
                        draw();
                    },
                    onPick: (c) => {
                        prefer.add(ruleKey(c.from, c.to));
                        draw();
                    },
                },
            ),
        );
    };
    popover.append(
        h(
            'div',
            { class: 'nv-popover-head' },
            icon('fas fa-wand-magic-sparkles'),
            h('strong', null, 'Обработать'),
            tones,
        ),
        content,
    );
    popover.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closePopover(sel.el);
        }
    });
    draw();
    if (!speller)
        panel.getSpeller().then((sp) => {
            if (!sp || !popover) return;
            speller = sp;
            draw();
        });
    document.body.append(popover);
    const r = anchorRect(sel);
    const pw = popover.offsetWidth;
    const ph = popover.offsetHeight;
    let top = r.bottom + 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 8);
    popover.style.top = `${Math.round(Math.max(8, Math.min(top, window.innerHeight - ph - 8)))}px`;
    popover.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - pw - 8, r.right - pw)))}px`;
    popover.focus({ preventScroll: true });
    setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
}

/** Пробелы и переводы строк по краям выделения сохраняются. */
function keepEdges(original, text) {
    const lead = original.match(/^\s*/)[0];
    const trail = original.match(/\s*$/)[0];
    return `${lead}${text.trim()}${trail}`;
}
