'use strict';

/**
 * Модальные диалоги для режима «Обучение» (без window.prompt): список с поиском, формы.
 */

import { isRichTextMeaningfullyEmpty } from './training-user-curriculum.js';
import { createQuizEditor } from './training-quiz-editor.js';
import { mountTrainingRichEditor } from './training-rich-editor.js';
import { animateShake } from '../ui/motion.js';
import { showAppConfirm } from '../ui/app-confirm-modal.js';
import { ui } from '../ui/kit/recipes.js';
import { listenKeys, pushEscape } from '../services/hotkeys.js';
import { escapeHtml } from '../utils/text.js';

let activeOverlay = null;
/** Отписка клавиш открытого окна. */
let keydownTrap = null;
/** Есть ли в открытом редакторе несохранённые правки. */
let isDirty = null;

function trapFocus(overlay) {
    const focusable = () =>
        /** @type {HTMLElement[]} */ ([
            ...overlay.querySelectorAll(
                'button, [href], input, select, textarea, summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
            ),
        ]).filter((el) => !el.hasAttribute('disabled') && el.getClientRects().length);
    focusable()[0]?.focus();

    const onKey = (e) => {
        if (e.key !== 'Tab') return;
        const all = focusable();
        const first = all[0];
        const last = all[all.length - 1];
        if (e.shiftKey) {
            if (document.activeElement === first) {
                e.preventDefault();
                last?.focus();
            }
        } else if (document.activeElement === last) {
            e.preventDefault();
            first?.focus();
        }
    };
    const offTrap = listenKeys(onKey, { phase: 'capture' });
    const offEscape = pushEscape(() => void requestClose(), {
        element: overlay,
        asks: () => !!isDirty?.(),
    });
    keydownTrap = () => {
        offTrap();
        offEscape();
    };
}

const confirmLoss = (title, confirmText = 'Не сохранять') =>
    showAppConfirm({
        title,
        message: 'Сделанные изменения пропадут.',
        confirmText,
        cancelText: 'Вернуться',
        tone: 'danger',
    });

/** Закрыть по просьбе пользователя: если есть несохранённое — сначала спросить. */
async function requestClose() {
    if (isDirty?.() && !(await confirmLoss('Закрыть без сохранения?', 'Закрыть'))) return false;
    closeTrainingModal();
    return true;
}

/**
 * Закрывает активное модальное окно обучения.
 */
export function closeTrainingModal() {
    if (keydownTrap) {
        keydownTrap();
        keydownTrap = null;
    }
    if (activeOverlay && activeOverlay.parentNode) {
        activeOverlay.parentNode.removeChild(activeOverlay);
    }
    activeOverlay = null;
    isDirty = null;
    document.body.classList.remove('modal-open');
    document.body.classList.remove('overflow-hidden');
}

/**
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.subtitle]
 * @param {HTMLElement} opts.bodyEl
 * @param {() => void} [opts.onCancel]
 * @param {() => boolean} [opts.dirty] есть несохранённые правки — перед закрытием спросить
 * @param {boolean} [opts.wide]
 * @param {string} [opts.modalId]
 * @param {boolean} [opts.showUndoRedo]
 * @param {boolean} [opts.showFullscreen]
 * @param {boolean} [opts.closeOnBackdrop] устарело: закрытие по оверлею отключено глобально
 * @param {boolean} [opts.ultraWide] очень широкая панель (редакторы наставника и т.п.)
 */
export { requestClose as requestCloseTrainingModal };

export function mountTrainingModal(opts) {
    closeTrainingModal();
    const overlay = document.createElement('div');
    if (opts.modalId) overlay.id = opts.modalId;
    overlay.className =
        'training-modal-overlay fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'trainingModalTitle');

    const panel = document.createElement('div');
    const maxW = opts.ultraWide ? 'max-w-4xl' : opts.wide ? 'max-w-2xl' : 'max-w-lg';
    panel.className = `training-modal-panel modal-inner-container relative w-full ${maxW} max-h-[90vh] flex flex-col rounded-2xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-2xl overflow-hidden`;

    const showFs = opts.showFullscreen !== false && !!(opts.wide || opts.ultraWide);
    const showUr = opts.showUndoRedo === true;

    const head = document.createElement('div');
    head.className =
        'flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-600 flex-shrink-0';
    head.innerHTML = `
        <div class="min-w-0 flex-1">
            <h2 id="trainingModalTitle" class="text-lg font-semibold text-gray-900 dark:text-gray-50">${escapeHtml(opts.title)}</h2>
            ${opts.subtitle ? `<p class="text-sm text-gray-500 dark:text-gray-400 mt-1">${escapeHtml(opts.subtitle)}</p>` : ''}
        </div>
        <div class="flex items-center gap-1 shrink-0">
            ${
                showUr
                    ? `<button type="button" id="trainingModalUndoBtn" class="${ui('btn ghost icon soft')}" aria-label="Отменить" title="Отменить (Ctrl+Z)"><i class="fas fa-undo" aria-hidden="true"></i></button>
            <button type="button" id="trainingModalRedoBtn" class="${ui('btn ghost icon soft')}" aria-label="Вернуть" title="Вернуть (Ctrl+Shift+Z)"><i class="fas fa-redo" aria-hidden="true"></i></button>`
                    : ''
            }
            ${showFs ? `<button type="button" id="trainingModalFsBtn" class="${ui('btn ghost icon soft')}" aria-label="Развернуть на весь экран" title="Развернуть на весь экран"><i class="fas fa-expand" aria-hidden="true"></i></button>` : ''}
            <button type="button" class="${ui('btn ghost icon soft', 'training-modal-close')}" aria-label="Закрыть">
                <i class="fas fa-times" aria-hidden="true"></i>
            </button>
        </div>`;

    const body = document.createElement('div');
    body.id = 'trainingUserCurriculumModalBody';
    body.className = 'training-modal-body-area flex-1 min-h-0 overflow-y-auto px-5 py-4';
    body.appendChild(opts.bodyEl);

    const closeBtn = head.querySelector('.training-modal-close');
    closeBtn?.addEventListener('click', async () => {
        if (await requestClose()) opts.onCancel?.();
    });
    /* Закрытие по клику на оверлей отключено глобально — только крестик / Esc / явные действия. */

    const fsBtn = head.querySelector('#trainingModalFsBtn');
    fsBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        overlay.classList.toggle('training-modal-overlay--fullscreen');
        const isFs = overlay.classList.contains('training-modal-overlay--fullscreen');
        const icon = fsBtn.querySelector('i');
        if (icon) {
            icon.classList.toggle('fa-expand', !isFs);
            icon.classList.toggle('fa-compress', isFs);
        }
        fsBtn.title = isFs ? 'Свернуть' : 'Развернуть на весь экран';
        fsBtn.setAttribute('aria-label', isFs ? 'Свернуть' : 'Развернуть на весь экран');
    });

    panel.appendChild(head);
    panel.appendChild(body);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    activeOverlay = overlay;
    isDirty = opts.dirty || null;
    document.body.classList.add('modal-open');
    document.body.classList.add('overflow-hidden');
    trapFocus(overlay);
    return { overlay, body, head };
}

/**
 * @param {object} p
 * @param {string} p.title
 * @param {Array<{ id: string|number, label: string, subtitle?: string }>} p.items
 * @param {(item: object) => void} p.onPick
 */
export function openTrainingPickModal(p) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
        <label class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2" for="trainingPickFilter">Поиск</label>
        <input id="trainingPickFilter" type="search" autocomplete="off"
            class="${ui('field inset smooth', 'w-full text-sm mb-3')}"
            placeholder="Начните вводить название…" />
        <ul id="trainingPickList" class="space-y-1 max-h-[50vh] overflow-y-auto pr-1"></ul>
        <p id="trainingPickEmpty" class="${ui('empty', 'hidden text-sm')}">Ничего не найдено</p>`;

    const listEl = /** @type {HTMLUListElement} */ (wrap.querySelector('#trainingPickList'));
    const filterEl = /** @type {HTMLInputElement} */ (wrap.querySelector('#trainingPickFilter'));
    const emptyEl = /** @type {HTMLElement} */ (wrap.querySelector('#trainingPickEmpty'));

    function renderList(filter) {
        const q = (filter || '').trim().toLowerCase();
        listEl.innerHTML = '';
        const items = p.items.filter((it) => {
            const hay = `${it.label} ${it.subtitle || ''}`.toLowerCase();
            return !q || hay.includes(q);
        });
        emptyEl.classList.toggle('hidden', items.length > 0);
        items.forEach((it) => {
            const li = document.createElement('li');
            li.innerHTML = `<button type="button" class="training-pick-row w-full text-left px-3 py-2.5 rounded-xl border border-transparent hover:border-primary/40 hover:bg-primary/5 dark:hover:bg-gray-700/50 transition">
                <span class="block text-sm font-medium text-gray-900 dark:text-gray-100">${escapeHtml(it.label)}</span>
                ${it.subtitle ? `<span class="block text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate">${escapeHtml(it.subtitle)}</span>` : ''}
            </button>`;
            const btn = li.querySelector('button');
            btn?.addEventListener('click', () => {
                closeTrainingModal();
                p.onPick(it);
            });
            listEl.appendChild(li);
        });
    }

    filterEl.addEventListener('input', () => renderList(filterEl.value));
    renderList('');

    mountTrainingModal({
        title: p.title,
        bodyEl: wrap,
    });
    requestAnimationFrame(() => filterEl.focus());
}

/**
 * @param {object} p
 * @param {{ front: string, back: string }} [p.initial] карточка для правки
 * @param {(fields: { front: string, back: string }) => void} p.onSubmit
 */
export function openTrainingManualCardModal(p) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
        <label class="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1" for="tcFront">Вопрос</label>
        <textarea id="tcFront" rows="3" class="${ui('field inset smooth', 'w-full text-sm mb-4')}"></textarea>
        <label class="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1" for="tcBack">Ответ</label>
        <textarea id="tcBack" rows="4" class="${ui('field inset smooth', 'w-full text-sm mb-4')}"></textarea>
        <div class="flex justify-end gap-2 pt-2">
            <button type="button" id="tcCancel" class="${ui('btn secondary smooth', 'text-sm')}">Отмена</button>
            <button type="button" id="tcSave" class="${ui('btn smooth', 'text-sm font-medium')}">Сохранить</button>
        </div>`;

    const was = [p.initial?.front || '', p.initial?.back || ''];
    mountTrainingModal({
        title: p.initial ? 'Карточка' : 'Новая карточка',
        bodyEl: wrap,
        dirty: () => front.value !== was[0] || back.value !== was[1],
    });

    const front = /** @type {HTMLTextAreaElement} */ (wrap.querySelector('#tcFront'));
    const back = /** @type {HTMLTextAreaElement} */ (wrap.querySelector('#tcBack'));
    front.value = p.initial?.front || '';
    back.value = p.initial?.back || '';
    wrap.querySelector('#tcCancel')?.addEventListener('click', () => void requestClose());
    wrap.querySelector('#tcSave')?.addEventListener('click', () => {
        const f = front?.value?.trim() || '';
        const b = back?.value?.trim() || '';
        if (!f || !b) {
            const missing = f ? back : front;
            animateShake(missing);
            missing.focus();
            return;
        }
        closeTrainingModal();
        p.onSubmit({ front: f, back: b });
    });
}

/**
 * @param {object} p
 * @param {(note: string) => void} p.onSubmit
 */
export function openTrainingWeakNoteModal(p) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
        <label class="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1" for="twNote">Что здесь сложного или как не ошибиться</label>
        <textarea id="twNote" rows="4" maxlength="800"
            class="${ui('field inset smooth', 'w-full text-sm mb-2')}"
            placeholder="Например: сначала проверить срок сертификата"></textarea>
        <div class="flex justify-end gap-2">
            <button type="button" id="twCancel" class="${ui('btn secondary smooth', 'text-sm')}">Отмена</button>
            <button type="button" id="twSave" class="${ui('btn smooth', 'text-sm font-medium')}">Сохранить</button>
        </div>`;

    mountTrainingModal({
        title: 'Отметить как сложное',
        bodyEl: wrap,
        dirty: () => !!ta.value.trim(),
    });

    const ta = /** @type {HTMLTextAreaElement} */ (wrap.querySelector('#twNote'));
    wrap.querySelector('#twCancel')?.addEventListener('click', () => void requestClose());
    wrap.querySelector('#twSave')?.addEventListener('click', () => {
        const n = ta?.value?.trim() || '';
        if (!n) {
            animateShake(ta);
            ta.focus();
            return;
        }
        closeTrainingModal();
        p.onSubmit(n);
    });
    requestAnimationFrame(() => ta?.focus());
}

/**
 * @typedef {import('./training-curriculum.js').TrainingTrack} TrainingTrack
 * @typedef {import('./training-curriculum.js').TrainingStep} TrainingStep
 * @typedef {import('./training-curriculum.js').TrainingQuizItem} TrainingQuizItem
 */

/**
 * @param {object} p
 * @param {TrainingTrack | null} [p.initialTrack]
 * @param {(track: TrainingTrack) => Promise<void>} p.onSave
 * @param {(id: string) => Promise<void>} [p.onDelete]
 * @param {'user'|'builtin'} [p.mode] встроенный трек — без удаления модуля
 */
export function openUserCurriculumEditorModal(p) {
    const isBuiltin = p.mode === 'builtin';
    const initial = p.initialTrack;
    /** @type {TrainingTrack} */
    const draft = initial
        ? {
              ...initial,
              steps: Array.isArray(initial.steps) ? [...initial.steps] : [],
          }
        : {
              id: '',
              title: '',
              subtitle: '',
              mode: 'textbook',
              steps: [],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
          };

    let editingStepIndex = /** @type {number | null} */ (null);

    const wrap = document.createElement('div');
    wrap.className = 'training-user-editor space-y-4';
    wrap.innerHTML = `
        <div class="training-user-editor-blur-when-step space-y-4">
        <div>
            <label class="training-label" for="uctTitle">Название модуля</label>
            <input id="uctTitle" type="text" maxlength="500" class="${ui('field inset smooth', 'w-full text-sm')}" />
        </div>
        <div>
            <label class="training-label" for="uctSubtitle">Пояснение, если нужно</label>
            <input id="uctSubtitle" type="text" maxlength="500" class="${ui('field inset smooth', 'w-full text-sm')}" />
        </div>
        <div>
            <div class="nvl-h-row">
                <span class="training-label">Шаги</span>
                <button type="button" id="uctAddStep" class="nvl-btn">Добавить шаг</button>
            </div>
            <ul id="uctStepList" class="nvl-list hidden list-none" aria-label="Шаги модуля"></ul>
            <p id="uctStepEmpty" class="nvl-text">Шаг — это короткий материал и, если нужно, проверка к нему. Добавьте первый.</p>
        </div>
        </div>
        <div id="uctStepEditor" class="training-user-editor-step-panel hidden space-y-4">
            <p class="text-base font-semibold text-gray-800 dark:text-gray-100" id="uctStepEditorTitle">Новый шаг</p>
            <div>
                <label class="training-label" for="uctStepTitle">Название шага</label>
                <input id="uctStepTitle" type="text" maxlength="500" class="${ui('field inset smooth', 'w-full text-sm')}" />
            </div>
            <div>
                <span id="uctStepBodyLabel" class="training-label">Материал</span>
                <div id="uctStepBodyHost" class="training-rich-editor-host" role="group" aria-labelledby="uctStepBodyLabel"></div>
            </div>
            <div class="space-y-3">
                <label class="training-switch-row">
                    <span><b>Проверка</b><span>Вопросы по материалу этого шага</span></span>
                    <span class="nvl-switch"><input type="checkbox" id="uctHasQuiz" aria-label="Проверка к шагу" /><span aria-hidden="true"></span></span>
                </label>
                <div id="uctQuizBox" class="hidden"></div>
            </div>
            <div class="flex justify-end gap-2 pt-2">
                <button type="button" id="uctStepCancel" class="nvl-btn">Отмена</button>
                <button type="button" id="uctStepSave" class="nvl-btn nvl-btn--primary">Готово</button>
            </div>
        </div>
        <div class="training-user-editor-blur-when-step">
        <div class="flex flex-wrap justify-between gap-2 pt-2 border-t border-gray-200 dark:border-gray-600">
            <div class="flex flex-wrap gap-2 items-center">
                <button type="button" id="uctDeleteTrack" class="nvl-btn nvl-btn--danger hidden">Удалить модуль</button>
            </div>
            <div class="flex gap-2 ml-auto">
                <button type="button" id="uctCancelAll" class="nvl-btn">Закрыть</button>
                <button type="button" id="uctSaveTrack" class="nvl-btn nvl-btn--primary">Сохранить модуль</button>
            </div>
        </div>
        </div>`;

    const titleEl = /** @type {HTMLTextAreaElement} */ (wrap.querySelector('#uctTitle'));
    const subEl = /** @type {HTMLTextAreaElement} */ (wrap.querySelector('#uctSubtitle'));
    const listEl = /** @type {HTMLUListElement} */ (wrap.querySelector('#uctStepList'));
    const emptyEl = /** @type {HTMLElement} */ (wrap.querySelector('#uctStepEmpty'));
    const editorEl = /** @type {HTMLElement} */ (wrap.querySelector('#uctStepEditor'));
    const stepTitleEl = /** @type {HTMLInputElement} */ (wrap.querySelector('#uctStepTitle'));
    const stepBodyHost = /** @type {HTMLElement | null} */ (wrap.querySelector('#uctStepBodyHost'));
    /** @type {ReturnType<typeof mountTrainingRichEditor> | null} */
    let stepBodyRich = null;
    const hasQuizEl = /** @type {HTMLInputElement} */ (wrap.querySelector('#uctHasQuiz'));
    const quizBox = /** @type {HTMLElement} */ (wrap.querySelector('#uctQuizBox'));
    let quizEditor = createQuizEditor([]);
    /** Открытый шаг в том виде, в каком его показали: правкой считается только отличие от него. */
    let stepWas = '';
    const stepNow = () =>
        JSON.stringify([stepTitleEl.value.trim(), stepBodyRich?.getHtml() ?? '', hasQuizEl.checked]);
    const stepDirty = () =>
        !editorEl.classList.contains('hidden') &&
        (stepNow() !== stepWas || (hasQuizEl.checked && quizEditor.changed()));
    const setQuiz = (quiz) => {
        quizEditor = createQuizEditor(quiz?.length ? quiz : [{ question: '', options: ['', '', ''], correctIndex: 0 }]);
        quizBox.replaceChildren(quizEditor.el);
    };

    titleEl.value = draft.title || '';
    subEl.value = draft.subtitle || '';

    const delTrackBtn = /** @type {HTMLButtonElement | null} */ (
        wrap.querySelector('#uctDeleteTrack')
    );
    if (!isBuiltin && initial?.id) {
        delTrackBtn?.classList.remove('hidden');
    }

    /** @type {string[]} */
    let hist = [];
    let histPtr = 0;
    function snap() {
        return JSON.stringify({
            title: draft.title,
            subtitle: draft.subtitle || '',
            steps: JSON.parse(JSON.stringify(draft.steps)),
            createdAt: draft.createdAt,
            updatedAt: draft.updatedAt,
            id: draft.id,
        });
    }
    function applySnap(s) {
        const o = JSON.parse(s);
        draft.title = o.title;
        draft.subtitle = o.subtitle;
        draft.steps = o.steps;
        draft.createdAt = o.createdAt;
        draft.updatedAt = o.updatedAt;
        draft.id = o.id;
        titleEl.value = draft.title || '';
        subEl.value = draft.subtitle || '';
        renderStepList();
        clearStepEditor();
    }
    function recordHistory() {
        hist = hist.slice(0, histPtr + 1);
        hist.push(snap());
        histPtr = hist.length - 1;
        if (hist.length > 40) {
            hist.shift();
            histPtr--;
        }
        syncUr();
    }
    function doUndo() {
        if (histPtr <= 0) return;
        histPtr--;
        applySnap(hist[histPtr]);
        syncUr();
    }
    function doRedo() {
        if (histPtr >= hist.length - 1) return;
        histPtr++;
        applySnap(hist[histPtr]);
        syncUr();
    }
    function syncUr() {
        const ub = document.getElementById('trainingModalUndoBtn');
        const rb = document.getElementById('trainingModalRedoBtn');
        if (ub) ub.disabled = histPtr <= 0;
        if (rb) rb.disabled = histPtr >= hist.length - 1;
    }

    function setStepFocusMode(on) {
        wrap.classList.toggle('training-user-editor--step-focus', on);
        wrap.querySelectorAll('.training-user-editor-blur-when-step').forEach((node) => {
            if (node instanceof HTMLElement) {
                node.inert = on;
            }
        });
    }

    function clearStepEditor() {
        editingStepIndex = null;
        editorEl.classList.add('hidden');
        setStepFocusMode(false);
        stepTitleEl.value = '';
        stepBodyRich?.destroy();
        stepBodyRich = null;
        if (stepBodyHost) stepBodyHost.innerHTML = '';
        hasQuizEl.checked = false;
        quizBox.classList.add('hidden');
        setQuiz([]);
    }

    function openStepEditor(index) {
        editingStepIndex = index;
        editorEl.classList.remove('hidden');
        const edTitle = wrap.querySelector('#uctStepEditorTitle');
        if (edTitle) edTitle.textContent = index === null ? 'Новый шаг' : 'Редактирование шага';
        editorEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        stepBodyRich?.destroy();
        stepBodyRich = null;
        if (stepBodyHost) stepBodyHost.innerHTML = '';
        if (stepBodyHost) {
            stepBodyRich = mountTrainingRichEditor(stepBodyHost, {
                ariaLabel: 'Текст шага',
                placeholder: 'Начните вводить материал шага…',
            });
        }
        if (index === null) {
            stepTitleEl.value = '';
            stepBodyRich?.setHtml('');
            hasQuizEl.checked = false;
            quizBox.classList.add('hidden');
            setQuiz([]);
        } else {
            const s = draft.steps[index];
            if (!s) return clearStepEditor();
            stepTitleEl.value = s.title;
            stepBodyRich?.setHtml(s.bodyHtml || '');
            const hasQ = !!(s.quiz && s.quiz.length);
            hasQuizEl.checked = hasQ;
            quizBox.classList.toggle('hidden', !hasQ);
            setQuiz(hasQ ? s.quiz : []);
        }
        setStepFocusMode(true);
        stepWas = stepNow();
        stepTitleEl.focus();
    }

    function handleStepListClick(e) {
        const btn = e.target.closest?.('button[data-act]');
        if (!btn || !(btn instanceof HTMLElement) || !listEl.contains(btn)) return;
        const act = btn.getAttribute('data-act');
        const si = parseInt(btn.getAttribute('data-idx') || '0', 10);
        if (act === 'up' && si > 0) {
            [draft.steps[si - 1], draft.steps[si]] = [draft.steps[si], draft.steps[si - 1]];
            renderStepList();
            recordHistory();
        } else if (act === 'down' && si < draft.steps.length - 1) {
            [draft.steps[si + 1], draft.steps[si]] = [draft.steps[si], draft.steps[si + 1]];
            renderStepList();
            recordHistory();
        } else if (act === 'edit') {
            openStepEditor(si);
        } else if (act === 'del') {
            draft.steps.splice(si, 1);
            clearStepEditor();
            renderStepList();
            recordHistory();
        }
    }

    function renderStepList() {
        listEl.innerHTML = '';
        const hasSteps = draft.steps.length > 0;
        listEl.classList.toggle('hidden', !hasSteps);
        listEl.setAttribute('aria-hidden', hasSteps ? 'false' : 'true');
        emptyEl.classList.toggle('hidden', hasSteps);
        draft.steps.forEach((s, i) => {
            const li = document.createElement('li');
            li.className = 'nvl-row training-edit-step';
            const act = (name, icon, label, disabled = false) =>
                `<button type="button" data-idx="${i}" data-act="${name}" class="training-icon" aria-label="${label}" title="${label}"${disabled ? ' disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i></button>`;
            const quiz = s.quiz?.length ? `<span>Вопросов: ${s.quiz.length}</span>` : '';
            li.innerHTML = `
                <button type="button" data-idx="${i}" data-act="edit" class="nvl-row-head nvl-row-open"><span class="nvl-row-text"><b>${i + 1}. ${escapeHtml(s.title)}</b>${quiz}</span></button>
                ${act('up', 'fa-arrow-up', 'Выше', i === 0)}
                ${act('down', 'fa-arrow-down', 'Ниже', i === draft.steps.length - 1)}
                ${act('del', 'fa-trash-alt', 'Удалить шаг')}`;
            listEl.appendChild(li);
        });
    }

    hasQuizEl.addEventListener('change', () => {
        quizBox.classList.toggle('hidden', !hasQuizEl.checked);
    });

    wrap.querySelector('#uctAddStep')?.addEventListener('click', () => openStepEditor(null));

    wrap.querySelector('#uctStepCancel')?.addEventListener('click', async () => {
        if (!stepDirty() || (await confirmLoss('Отменить правки шага?'))) clearStepEditor();
    });

    wrap.querySelector('#uctStepSave')?.addEventListener('click', () => {
        // Шаг открыли и не меняли: сохранять нечего, и вопроса при закрытии не будет.
        if (editingStepIndex !== null && !stepDirty()) {
            clearStepEditor();
            return;
        }
        const st = stepTitleEl.value.trim();
        const body = stepBodyRich?.getHtml() ?? '';
        const shake = (/** @type {HTMLElement | null} */ el) =>
            animateShake(el);
        if (!st) {
            shake(stepTitleEl);
            return;
        }
        if (isRichTextMeaningfullyEmpty(body)) {
            shake(stepBodyHost);
            return;
        }
        const unfinished = hasQuizEl.checked && quizEditor.incomplete();
        if (unfinished) {
            shake(unfinished);
            unfinished.scrollIntoView({ block: 'nearest' });
            return;
        }
        const qz = hasQuizEl.checked ? quizEditor.read() : [];
        if (hasQuizEl.checked && !qz.length) {
            shake(quizBox);
            return;
        }
        /** @type {TrainingStep} */
        const step = {
            id:
                editingStepIndex !== null && draft.steps[editingStepIndex]
                    ? draft.steps[editingStepIndex].id
                    : '',
            title: st,
            bodyHtml: body,
        };
        if (!step.id) {
            step.id =
                typeof crypto !== 'undefined' && crypto.randomUUID
                    ? `st-${crypto.randomUUID().slice(0, 10)}`
                    : `st-${Date.now().toString(36)}`;
        }
        if (qz.length) step.quiz = qz;
        if (editingStepIndex === null) {
            draft.steps.push(step);
        } else {
            draft.steps[editingStepIndex] = step;
        }
        clearStepEditor();
        renderStepList();
        recordHistory();
    });

    wrap.querySelector('#uctCancelAll')?.addEventListener('click', () => void requestClose());

    wrap.querySelector('#uctDeleteTrack')?.addEventListener('click', async () => {
        if (!initial?.id || !p.onDelete) return;
        try {
            await p.onDelete(initial.id);
        } catch {
            // родитель показывает уведомление
        }
    });

    wrap.querySelector('#uctSaveTrack')?.addEventListener('click', async () => {
        const tit = titleEl.value.trim();
        if (!tit) {
            titleEl.focus();
            return;
        }
        if (draft.steps.length < 1) {
            depsNotifyMissingSteps();
            return;
        }
        draft.title = tit;
        draft.subtitle = subEl.value.trim();
        try {
            await p.onSave(/** @type {TrainingTrack} */ (draft));
            closeTrainingModal();
        } catch {
            // окно открыто — пользователь может исправить и повторить
        }
    });

    function depsNotifyMissingSteps() {
        const w = /** @type {HTMLElement} */ (wrap.querySelector('#uctSaveTrack'));
        animateShake(w);
    }

    hist.push(snap());
    histPtr = 0;
    const saved = snap();
    const dirty = () => {
        const now = { ...JSON.parse(snap()), title: titleEl.value.trim(), subtitle: subEl.value.trim() };
        const was = JSON.parse(saved);
        const same = { ...was, title: String(was.title || '').trim(), subtitle: String(was.subtitle || '').trim() };
        return stepDirty() || JSON.stringify(now) !== JSON.stringify(same);
    };

    mountTrainingModal({
        title: isBuiltin
            ? initial?.title || 'Модуль'
            : initial
              ? 'Изменить модуль'
              : 'Новый модуль',
        bodyEl: wrap,
        dirty,
        wide: true,
        showUndoRedo: true,
        showFullscreen: true,
        modalId: 'trainingUserCurriculumModal',
    });

    const trainingModalEl = document.getElementById('trainingUserCurriculumModal');
    trainingModalEl?.addEventListener(
        'keydown',
        (e) => {
            if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
            e.preventDefault();
            if (e.shiftKey) doRedo();
            else doUndo();
        },
        true,
    );
    document.getElementById('trainingModalUndoBtn')?.addEventListener('click', () => doUndo());
    document.getElementById('trainingModalRedoBtn')?.addEventListener('click', () => doRedo());
    syncUr();

    if (!listEl.dataset.stepListBound) {
        listEl.dataset.stepListBound = '1';
        listEl.addEventListener('click', handleStepListClick);
    }

    renderStepList();
}
