'use strict';

/**
 * Панель «Помощник» режима новичка — инспектор справа, как в приложениях Apple:
 * не перекрывает работу, обновляется по ходу разговора (по заметкам «Информация по обращению»).
 *
 *  • Подсказки   — тема обращения и почему так решено, что спросить у клиента, материалы
 *                  из вашей базы, как отвечали раньше, похожие обращения, чек-лист;
 *  • Диагностика — вопросы клиенту по одному, самый полезный — первым; вероятности причин;
 *  • Ответ       — черновик ответа с автодополнением (Tab), «Обработать» в одном из тонов
 *                  с подсветкой правок, типовые фразы;
 *  • Обучение    — что выучено из базы, загрузка переписок, переобучение.
 */

import { h, icon } from '../../ui/kit/dom.js';
import { ui } from '../../ui/kit/recipes.js';
import { notify } from '../../ui/kit/notify.js';
import {
    getAllFromIndexedDB,
    getFromIndexedDB,
    getStoreVersion,
    saveToIndexedDB,
} from '../../db/indexeddb.js';
import { buildKnowledge, advise, KIND_LABELS, SOURCE_STORES } from './novice-knowledge.js';
import {
    QUESTIONS,
    CHECKLISTS,
    applyAnswers,
    nextQuestion,
    confidenceLabel,
} from './novice-diagnosis.js';
import { rewriteText, diffWords, TONES, BUILTIN_PHRASES, ruleKey } from './novice-rewrite.js';
import {
    parseChatExport,
    participants,
    guessOperator,
    detectChatKind,
    buildCorpus,
} from './novice-dialogs.js';
import {
    appendDialogs,
    clearDialogs,
    loadDialogs,
    loadLearning,
    markHelpful,
    giveFeedback,
    resetFeedback,
    confirmTopic,
} from './novice-store.js';
import { clip } from './novice-text.js';
import { currentCall } from '../client-notes-calls.js';
import { minePhones, formatPhone, routeCall, ROUTE_KIND_LABELS, ROUTES } from './novice-routing.js';
import { feedbackSummary, FEEDBACK_KINDS, rejectedItems, trustedItems } from './novice-feedback.js';

const ROUTES_LABEL = new Map(ROUTES.map((r) => [r.id, r.label]));

const deps = {
    getAll: (s) => getAllFromIndexedDB(s),
    getOne: (s, k) => getFromIndexedDB(s, k),
    // Кэш текста PDF (preferences.novicePdfText) — извлечённый текст не разбирается повторно.
    save: (s, v) => saveToIndexedDB(s, v),
    onPdfProgress: (stage) => {
        state.stage = stage;
        if (state.tab === 'hints' || state.tab === 'learn') renderStage();
    },
};

/** Состояние помощника (одно на приложение). */
const state = {
    knowledge: null,
    building: null,
    signature: '',
    stage: '',
    tab: 'hints',
    answers: {},
    checked: new Set(),
    lastNotes: '',
    /** Обращение в заметках (между линиями Ctrl+Enter), которое разбирает помощник. */
    callKey: '',
    /** Подсказки, убранные 👎 в текущем звонке (вид|ключ). */
    hidden: new Set(),
    callIndex: 0,
    callTotal: 1,
    advice: null,
    /** Правки, отменённые в этом окне (до порога «уверенно отвергнуто»). */
    skipNow: new Set(),
    /** Варианты «возможной опечатки», выбранные в этом окне. */
    preferNow: new Set(),
    tone: 'professional',
    greet: false,
    close: false,
    learning: null,
    importDraft: null,
};

let root = null;
let body = null;
let tabButtons = null;
let notesTimer = null;
let revalidateTimer = null;

/**
 * Подпись версий источников. «preferences» не учитывается: туда же помощник пишет, что помогло
 * (иначе каждая отметка «Помогло» переучивала бы модель); импорт переписок переучивает явно.
 */
const signature = () =>
    SOURCE_STORES.filter((s) => s !== 'preferences')
        .map((s) => getStoreVersion(s))
        .join('.');
const notesField = () =>
    /** @type {HTMLTextAreaElement|null} */ (document.getElementById('clientNotes'));
/**
 * Текст текущего обращения. Ctrl+Enter в заметках ставит линию — новый звонок: помощник
 * разбирает только обращение, в котором стоит курсор (обычно последнее), а не все звонки дня.
 * Сменилось обращение — ответы диагностики и отметки начинаются заново.
 */
function currentNotes() {
    const f = notesField();
    if (!f) return '';
    const call = currentCall(f.value, f.selectionStart);
    const key = `${call.index}:${call.start}`;
    if (state.callKey && state.callKey !== key && call.index !== state.callIndex) {
        state.answers = {};
        state.checked.clear();
        state.hidden.clear();
    }
    state.callKey = key;
    state.callIndex = call.index;
    state.callTotal = call.total;
    return call.text;
}

async function ensureKnowledge(force = false) {
    const sig = signature();
    if (!force && state.knowledge && state.signature === sig) return state.knowledge;
    if (state.building) return state.building;
    state.building = (async () => {
        try {
            state.learning = await loadLearning();
            const k = await buildKnowledge(deps, (stage) => {
                state.stage = stage;
                if (state.tab === 'hints' || state.tab === 'learn') renderStage();
            });
            state.knowledge = k;
            state.signature = sig;
            return k;
        } finally {
            state.building = null;
            state.stage = '';
        }
    })();
    return state.building;
}

// ---------------------------------------------------------------------------
// Каркас
// ---------------------------------------------------------------------------

const TABS = [
    ['hints', 'Подсказки', 'fa-lightbulb'],
    ['diag', 'Диагностика', 'fa-stethoscope'],
    ['reply', 'Ответ', 'fa-pen-nib'],
    ['learn', 'Обучение', 'fa-graduation-cap'],
];

function buildShell() {
    document.addEventListener('copilot1co:remote-store-write', onRemoteWrite);
    const closeBtn = h(
        'button',
        {
            type: 'button',
            class: ui('btn ghost icon round'),
            title: 'Закрыть (Ctrl+Alt+H)',
            'aria-label': 'Закрыть помощника',
        },
        icon('fas fa-times'),
    );
    closeBtn.addEventListener('click', () => closeNovicePanel());
    tabButtons = TABS.map(([id, label, ic]) => {
        const b = h(
            'button',
            {
                type: 'button',
                class: 'nv-tab',
                role: 'tab',
                id: `nvTab-${id}`,
                'aria-controls': 'nvBody',
                dataset: { tab: id },
            },
            icon(`fas ${ic}`),
            h('span', null, label),
        );
        b.addEventListener('click', () => switchTab(id));
        return b;
    });
    body = h('div', { class: 'nv-body', id: 'nvBody', role: 'tabpanel', tabindex: '-1' });
    root = h(
        'aside',
        {
            class: 'nv-panel',
            id: 'noviceAssistantPanel',
            role: 'complementary',
            'aria-label': 'Помощник новичка',
        },
        h(
            'header',
            { class: 'nv-head' },
            h(
                'div',
                { class: 'nv-head-icon', 'aria-hidden': 'true' },
                icon('fas fa-hands-helping'),
            ),
            h(
                'div',
                { class: 'nv-head-text' },
                h('h2', null, 'Помощник'),
                h('p', { class: 'nv-sub', id: 'nvSub' }, 'Режим новичка'),
            ),
            closeBtn,
        ),
        h(
            'nav',
            { class: 'nv-tabs', role: 'tablist', 'aria-label': 'Разделы помощника' },
            tabButtons,
        ),
        body,
    );
    root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !root.querySelector('.nv-ghost-active')) {
            e.stopPropagation();
            closeNovicePanel();
        }
    });
    document.body.append(root);
}

function switchTab(id) {
    state.tab = id;
    for (const b of tabButtons) {
        const on = b.dataset.tab === id;
        b.setAttribute('aria-selected', String(on));
        b.classList.toggle('is-active', on);
        b.tabIndex = on ? 0 : -1;
    }
    body.setAttribute('aria-labelledby', `nvTab-${id}`);
    render();
}

function setSub(text) {
    const el = root?.querySelector('#nvSub');
    if (el) el.textContent = text;
}

function section(title, ...children) {
    return h(
        'section',
        { class: 'nv-section' },
        title ? h('h3', { class: 'nv-h' }, title) : null,
        ...children,
    );
}

/** Экран ожидания; force — и при готовых знаниях (долгий импорт выгрузки). */
function renderStage(force = false) {
    if (!body || (state.knowledge && !force)) return;
    body.replaceChildren(
        h(
            'div',
            { class: 'nv-loading', role: 'status' },
            h('span', { class: 'nv-spinner', 'aria-hidden': 'true' }),
            h('p', null, state.stage || 'Изучаю базу…'),
            h(
                'p',
                { class: 'nv-muted' },
                'Помощник читает алгоритмы, регламенты, закладки, обращения и переписки. Это делается один раз и после изменений в базе.',
            ),
        ),
    );
}

async function render() {
    if (!body) return;
    if (state.tab === 'reply') return renderReply();
    if (!state.knowledge) {
        renderStage();
        try {
            await ensureKnowledge();
        } catch (e) {
            console.error('[novice] сборка знаний:', e);
            body.replaceChildren(
                h(
                    'p',
                    { class: 'nv-error' },
                    'Не удалось изучить базу. Попробуйте ещё раз на вкладке «Обучение».',
                ),
            );
            return;
        }
    }
    updateSub();
    if (state.tab === 'hints') renderHints();
    else if (state.tab === 'diag') renderDiag();
    else if (state.tab === 'learn') renderLearn();
}

function updateSub() {
    const c = state.knowledge?.counts;
    if (!c) return;
    const n = (c.materials || 0) + (c.cases || 0);
    setSub(`Изучено: ${n.toLocaleString('ru-RU')} записей базы`);
}

// ---------------------------------------------------------------------------
// Подсказки
// ---------------------------------------------------------------------------

function refreshAdvice() {
    if (!state.knowledge) return null;
    state.lastNotes = currentNotes();
    state.advice = advise(state.knowledge, {
        notes: state.lastNotes,
        answers: state.answers,
        learning: state.learning,
    });
    return state.advice;
}

/** Неявный сигнал (вставил, скопировал, открыл) — слабее, чем 👍. */
function signal(kind, item, sig) {
    if (!item) return;
    giveFeedback({ kind, item, ctx: state.advice?.topicId || null, signal: sig }).then(
        (l) => (state.learning = l),
    );
}

function copyText(text, what = 'Скопировано') {
    navigator.clipboard?.writeText(text).then(
        () => notify.success(what),
        () => notify.warning('Не удалось скопировать: браузер не дал доступ к буферу обмена.'),
    );
}

function displayWord(stem) {
    const k = state.knowledge;
    return k?.cases.display?.get(stem) || k?.materials.display?.get(stem) || stem;
}

async function openMaterial(m) {
    if (!m.href) return;
    markHelpful(state.advice?.topicId, m.key, 0.5).then((l) => (state.learning = l));
    try {
        const { followAppLink } = await import('../app-link-picker.js');
        await followAppLink(m.href, { label: m.title });
    } catch (e) {
        console.warn('[novice] не удалось открыть материал:', e);
        notify.warning('Не удалось открыть материал.');
    }
}

function topicBars(topics) {
    return h(
        'ul',
        { class: 'nv-bars' },
        topics.map((t) =>
            h(
                'li',
                null,
                h('span', { class: 'nv-bar-label' }, t.label),
                h(
                    'span',
                    { class: 'nv-bar', 'aria-hidden': 'true' },
                    h('span', { style: { width: `${Math.max(3, Math.round(t.p * 100))}%` } }),
                ),
                h('span', { class: 'nv-bar-p' }, `${Math.round(t.p * 100)}%`),
            ),
        ),
    );
}

function answerButtons(q, onAnswered) {
    return h(
        'div',
        { class: 'nv-options', role: 'group', 'aria-label': `Ответ клиента: ${q.ask}` },
        q.options.map((o) => {
            const b = h('button', { type: 'button', class: 'nv-option' }, o.label);
            b.addEventListener('click', () => {
                state.answers[q.id] = o.id;
                onAnswered?.(o);
            });
            return b;
        }),
    );
}

/** Памятка из рабочего чата: открывается прямо в списке (своей карточки у неё нет). */
const isMemo = (m) => m.kind === 'tip' || m.kind === 'notice';
/** Раскрывается по клику: памятки и фрагменты PDF (полный текст — прямо в подсказке). */
const isExpandable = (m) => isMemo(m) || m.kind === 'pdf' || m.kind === 'kb';

function toggleMemo(btn, m) {
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    const snippet = btn.querySelector('.nv-item-snippet');
    if (!snippet) return;
    snippet.textContent = open ? m.text : clip(m.text, 150);
    snippet.classList.toggle('is-open', open);
}

function renderHints() {
    const a = refreshAdvice();
    if (!a) return;
    const parts = [];
    if (a.empty) {
        parts.push(
            h(
                'div',
                { class: 'nv-empty' },
                icon('fas fa-comments'),
                h('p', null, 'Записывайте в «Информацию по обращению» то, что говорит клиент.'),
                h(
                    'p',
                    { class: 'nv-muted' },
                    'Помощник по ходу разговора подскажет тему, вопросы, нужные алгоритмы и регламенты, а также как на такие вопросы отвечали раньше.',
                ),
            ),
        );
    } else {
        const head = h('div', { class: 'nv-topic' });
        if (a.topicId) {
            appendAll(
                head,
                h(
                    'p',
                    { class: 'nv-topic-title' },
                    h('span', { class: 'nv-muted' }, `${capital(a.topicConfidence)}: `),
                    a.topics[0].label,
                ),
                a.evidence.length
                    ? h(
                          'p',
                          { class: 'nv-muted nv-small' },
                          `Почему: ${a.evidence.map((s) => `«${displayWord(s)}»`).join(', ')}`,
                      )
                    : null,
            );
        } else
            head.append(
                h(
                    'p',
                    { class: 'nv-topic-title' },
                    'Тема пока не ясна — уточните у клиента, что он делает.',
                ),
            );
        if (a.intent.id !== 'other')
            head.append(
                h(
                    'p',
                    { class: 'nv-muted nv-small' },
                    `Обращение: ${a.intent.label.toLowerCase()}`,
                ),
            );
        head.append(topicBars(a.topics));
        parts.push(section(null, head));
    }
    if (state.callTotal > 1)
        parts.unshift(
            h(
                'p',
                { class: 'nv-muted nv-small nv-call-mark' },
                icon('fas fa-phone'),
                ` Обращение ${state.callIndex + 1} из ${state.callTotal}: подсказки только по нему. Ctrl+Enter в заметках — новый звонок.`,
            ),
        );
    for (const tip of a.empty ? [] : a.tips)
        parts.push(
            h('p', { class: 'nv-callout' }, icon('fas fa-circle-info'), h('span', null, tip)),
        );

    const routes = (a.routes || []).filter(notHidden('route'));
    if (routes.length && !a.empty) parts.push(routesSection(routes));

    if (a.client && !a.empty) parts.push(clientSection(a.client));

    const asks = [...a.facts.map((f) => ({ text: f.ask }))];
    if (a.question) asks.push({ text: a.question.ask, q: a.question });
    if (asks.length && !a.empty) {
        parts.push(
            section(
                'Спросите клиента',
                ...asks.map((x) =>
                    h(
                        'div',
                        { class: 'nv-ask' },
                        h(
                            'div',
                            { class: 'nv-ask-row' },
                            h('p', null, x.text),
                            iconButton('fa-copy', 'Скопировать вопрос', () =>
                                copyText(x.text, 'Вопрос скопирован'),
                            ),
                        ),
                        x.q ? answerButtons(x.q, () => renderHints()) : null,
                    ),
                ),
            ),
        );
    }
    if (a.materials.length) {
        parts.push(
            section(
                'Из вашей базы',
                h(
                    'ul',
                    { class: 'nv-list' },
                    a.materials.filter(notHidden('material')).map((m) =>
                        h(
                            'li',
                            { class: 'nv-item' },
                            h(
                                'button',
                                {
                                    type: 'button',
                                    class: 'nv-item-main',
                                    disabled: !m.href && !m.insert && !isExpandable(m),
                                    'aria-expanded': isExpandable(m) ? 'false' : null,
                                    onClick: (e) => {
                                        if (isExpandable(m)) {
                                            const btn = e.currentTarget;
                                            if (btn.getAttribute('aria-expanded') !== 'true')
                                                signal('material', m.key, 'open');
                                            return toggleMemo(e.currentTarget, m);
                                        }
                                        return m.insert
                                            ? insertIntoReply(m.insert)
                                            : openMaterial(m);
                                    },
                                },
                                h(
                                    'span',
                                    { class: `nv-kind nv-kind--${m.kind}` },
                                    `${KIND_LABELS[m.kind] || m.kind}${isMemo(m) && m.date ? ` · ${m.date}` : ''}`,
                                ),
                                h('span', { class: 'nv-item-title' }, m.title),
                                h('span', { class: 'nv-item-snippet' }, clip(m.text, 150)),
                            ),
                            m.kind === 'pdf' && m.href
                                ? h(
                                      'button',
                                      {
                                          type: 'button',
                                          class: ui('btn ghost icon round'),
                                          title: `Открыть «${m.source || 'карточку'}» с документом`,
                                          'aria-label': 'Открыть карточку с документом',
                                          onClick: () => openMaterial(m),
                                      },
                                      icon('fas fa-up-right-from-square'),
                                  )
                                : null,
                            m.kind === 'kb' && m.url
                                ? h(
                                      'a',
                                      {
                                          class: ui('btn ghost icon round'),
                                          href: m.url,
                                          target: '_blank',
                                          rel: 'noopener noreferrer',
                                          title: `Открыть статью в базе знаний${m.source ? ` (${m.source})` : ''}`,
                                          'aria-label': 'Открыть статью в базе знаний',
                                          onClick: () => signal('material', m.key, 'open'),
                                      },
                                      icon('fas fa-up-right-from-square'),
                                  )
                                : null,
                            rateButtons('material', m.key, '.nv-item'),
                        ),
                    ),
                ),
            ),
        );
    }
    if (a.replies.length) {
        parts.push(
            section(
                'Как отвечали раньше',
                ...a.replies.filter(notHidden('reply')).map((r) =>
                    h(
                        'div',
                        { class: 'nv-reply' },
                        h('p', { class: 'nv-muted nv-small' }, `Клиент: ${clip(r.text, 120)}`),
                        h('p', null, r.answer),
                        h(
                            'div',
                            { class: 'nv-actions' },
                            textButton('В ответ', 'fa-reply', () => {
                                signal('reply', r.key, 'insert');
                                insertIntoReply(r.answer);
                            }),
                            textButton('Копировать', 'fa-copy', () => {
                                signal('reply', r.key, 'copy');
                                copyText(r.answer);
                            }),
                            rateButtons('reply', r.key, '.nv-reply'),
                        ),
                    ),
                ),
            ),
        );
    }
    if (a.colleagues?.length || a.memos?.length) {
        parts.push(
            section(
                'Из рабочих чатов',
                a.memos?.length
                    ? h(
                          'ul',
                          { class: 'nv-list' },
                          a.memos.filter(notHidden('tip')).map((m) =>
                              h(
                                  'li',
                                  { class: 'nv-item' },
                                  h(
                                      'button',
                                      {
                                          type: 'button',
                                          class: 'nv-item-main',
                                          'aria-expanded': 'false',
                                          onClick: (e) => toggleMemo(e.currentTarget, m),
                                      },
                                      h(
                                          'span',
                                          { class: `nv-kind nv-kind--${m.kind}` },
                                          `${KIND_LABELS[m.kind]}${m.date ? ` · ${m.date}` : ''}`,
                                      ),
                                      h('span', { class: 'nv-item-title' }, m.title),
                                      h('span', { class: 'nv-item-snippet' }, clip(m.text, 150)),
                                  ),
                                  rateButtons('tip', m.key, '.nv-item'),
                              ),
                          ),
                      )
                    : null,
                ...(a.colleagues || []).filter(notHidden('reply')).map((c) =>
                    h(
                        'div',
                        { class: 'nv-reply' },
                        h(
                            'p',
                            { class: 'nv-muted nv-small' },
                            `${c.mentor ? 'Вопрос наставнику' : 'Вопрос в рабочем чате'}${c.date ? ` · ${c.date}` : ''}: ${clip(c.text, 160)}`,
                        ),
                        h('p', null, c.answer),
                        h(
                            'div',
                            { class: 'nv-actions' },
                            textButton('Копировать', 'fa-copy', () => {
                                signal('reply', c.key, 'copy');
                                copyText(c.answer);
                            }),
                            rateButtons('reply', c.key, '.nv-reply'),
                        ),
                    ),
                ),
            ),
        );
    }
    if (a.quiz?.length) {
        parts.push(
            section(
                'Как правильно (из тестов)',
                ...a.quiz.map((q) =>
                    h(
                        'div',
                        { class: 'nv-reply' },
                        h(
                            'p',
                            { class: 'nv-muted nv-small' },
                            `${q.source || 'Тест'}: ${clip(q.title, 220)}`,
                        ),
                        h('p', null, q.text.replace(/^Правильно:\s*/, '')),
                    ),
                ),
            ),
        );
    }
    if (a.cases.length) {
        parts.push(
            section(
                'Похожие обращения',
                h(
                    'ul',
                    { class: 'nv-list' },
                    a.cases.filter(notHidden('case')).map((c) =>
                        h(
                            'li',
                            { class: 'nv-item' },
                            h(
                                'button',
                                {
                                    type: 'button',
                                    class: 'nv-item-main',
                                    disabled: !c.href,
                                    onClick: () => openMaterial(c),
                                },
                                h(
                                    'span',
                                    { class: 'nv-kind' },
                                    `${KIND_LABELS[c.kind] || ''}${c.date ? ` · ${c.date}` : ''}${c.count > 1 ? ` · похожих: ${c.count}` : ''}`,
                                ),
                                h('span', { class: 'nv-item-snippet' }, clip(c.text, 200)),
                            ),
                            rateButtons('case', c.key, '.nv-item'),
                        ),
                    ),
                ),
            ),
        );
    }
    if (a.checklist.length) parts.push(section('Что проверить', checklist(a.topicId, a.checklist)));
    if (!a.empty && !a.materials.length && !a.replies.length)
        parts.push(
            h(
                'p',
                { class: 'nv-muted nv-small' },
                'В базе пока нет материалов по этому обращению. Добавьте алгоритм или регламент — помощник начнёт их предлагать.',
            ),
        );
    body.replaceChildren(...parts);
}

function checklist(topicId, items) {
    return h(
        'ul',
        { class: 'nv-check' },
        items.map((text, i) => {
            const key = `${topicId}:${i}`;
            const box = h('input', {
                type: 'checkbox',
                class: ui('check'),
                checked: state.checked.has(key),
            });
            box.addEventListener('change', () =>
                box.checked ? state.checked.add(key) : state.checked.delete(key),
            );
            return h('li', null, h('label', null, box, h('span', null, text)));
        }),
    );
}

/** append без «null» в тексте (Element.append превращает null в строку). */
const appendAll = (el, ...nodes) =>
    el.append(...nodes.filter((n) => n !== null && n !== undefined && n !== false));

const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function iconButton(ic, label, onClick) {
    const b = h(
        'button',
        { type: 'button', class: 'nv-icon-btn', title: label, 'aria-label': label },
        icon(`fas ${ic}`),
    );
    b.addEventListener('click', onClick);
    return b;
}

/**
 * 👍/👎 к подсказке — обучение с подкреплением (novice-feedback.js). 👎 убирает подсказку
 * из этого звонка сразу, а после нескольких 👎 она перестаёт предлагаться совсем.
 * @param {string} kind вид подсказки (material, reply, case, route, tip, phrase…)
 * @param {string} item ключ подсказки
 * @param {string} [hostSel] селектор элемента подсказки, который скрыть по 👎
 */
function rateButtons(kind, item, hostSel) {
    const ctx = state.advice?.topicId || null;
    const box = h('span', { class: 'nv-rate', role: 'group', 'aria-label': 'Оценить подсказку' });
    const up = iconButton('fa-thumbs-up', 'Полезно — показывать выше', () => {
        if (up.classList.contains('is-on')) return;
        giveFeedback({ kind, item, ctx, signal: 'up' }).then((l) => (state.learning = l));
        up.classList.add('is-on');
        down.classList.remove('is-on');
        up.setAttribute('aria-pressed', 'true');
        notify.success('Учту: такие подсказки будут выше в похожих обращениях.');
    });
    const down = iconButton('fa-thumbs-down', 'Не подходит — убрать и реже предлагать', () => {
        if (down.classList.contains('is-on')) return;
        giveFeedback({ kind, item, ctx, signal: 'down' }).then((l) => (state.learning = l));
        down.classList.add('is-on');
        up.classList.remove('is-on');
        down.setAttribute('aria-pressed', 'true');
        state.hidden.add(`${kind}|${item}`);
        const host = hostSel ? box.closest(hostSel) : null;
        if (host) host.classList.add('nv-dismissed');
        notify.info('Учту: эта подсказка будет реже. В этом звонке она скрыта.');
        if (host) setTimeout(() => host.remove(), 320);
    });
    up.setAttribute('aria-pressed', 'false');
    down.setAttribute('aria-pressed', 'false');
    box.append(up, down);
    return box;
}

/** Подсказка скрыта 👎 в текущем звонке. */
const notHidden = (kind) => (x) => !state.hidden.has(`${kind}|${x.key || x.id}`);

function textButton(label, ic, onClick, primary = false) {
    const b = h(
        'button',
        { type: 'button', class: primary ? 'nv-btn nv-btn--primary' : 'nv-btn' },
        ic ? icon(`fas ${ic}`) : null,
        h('span', null, label),
    );
    b.addEventListener('click', onClick);
    return b;
}

// ---------------------------------------------------------------------------
// Диагностика
// ---------------------------------------------------------------------------

function renderDiag() {
    const k = state.knowledge;
    const notes = currentNotes();
    const prior = k.topicModel.posterior(notes, state.learning?.topics);
    const post = applyAnswers(prior, state.answers).filter((t) => t.id !== '_none');
    const nq = nextQuestion(applyAnswers(prior, state.answers), state.answers);
    const parts = [];
    // Продукт или вопрос не нашей линии (Астрал.Отчет, 1С-ЭДО, оплата…) — сначала маршрут.
    const routes = routeCall(notes, {
        phones: k.phones,
        learning: state.learning,
        topicId: post[0]?.id || null,
    }).filter(notHidden('route'));
    if (routes.length) parts.push(routesSection(routes));
    parts.push(
        section(
            'Вероятные причины',
            topicBars(post.slice(0, 4)),
            notes.trim()
                ? null
                : h(
                      'p',
                      { class: 'nv-muted nv-small' },
                      'Заметки пусты — вывод строится только по ответам клиента.',
                  ),
        ),
    );
    if (nq) {
        const q = nq.question;
        parts.push(
            section(
                `Вопрос ${Object.keys(state.answers).length + 1}`,
                h(
                    'div',
                    { class: 'nv-qcard' },
                    h('p', { class: 'nv-q' }, q.ask),
                    q.hint ? h('p', { class: 'nv-muted nv-small' }, q.hint) : null,
                    answerButtons(q, (o) => {
                        if (o.tip) notify.info(o.tip);
                        renderDiag();
                    }),
                    h(
                        'div',
                        { class: 'nv-actions' },
                        textButton('Скопировать вопрос', 'fa-copy', () =>
                            copyText(q.ask, 'Вопрос скопирован'),
                        ),
                        textButton('Клиент не знает', 'fa-forward', () => {
                            state.answers[q.id] = '_skip';
                            renderDiag();
                        }),
                    ),
                ),
            ),
        );
    } else {
        const top = post[0];
        parts.push(
            section(
                'Итог',
                h(
                    'p',
                    { class: 'nv-topic-title' },
                    `${capital(confidenceLabel(top.p))}: ${top.label}`,
                ),
                checklist(top.id, CHECKLISTS[top.id] || []),
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton(
                        'Подтвердилось',
                        'fa-check',
                        () => {
                            confirmTopic(top.id);
                            notify.success('Спасибо! Помощник учтёт это в следующих обращениях.');
                        },
                        true,
                    ),
                    textButton('Итог в заметки', 'fa-file-pen', () =>
                        appendToNotes(diagSummary(top)),
                    ),
                ),
            ),
        );
    }
    const answered = Object.entries(state.answers).filter(([, v]) => v !== '_skip');
    if (answered.length) {
        parts.push(
            section(
                'Ответы клиента',
                h(
                    'ul',
                    { class: 'nv-answers' },
                    answered.map(([qid, oid]) => {
                        const q = QUESTIONS.find((x) => x.id === qid);
                        const o = q?.options.find((x) => x.id === oid);
                        return h(
                            'li',
                            null,
                            h('span', null, `${q?.ask || qid} — `, h('b', null, o?.label || oid)),
                            iconButton('fa-rotate-left', 'Изменить ответ', () => {
                                delete state.answers[qid];
                                renderDiag();
                            }),
                        );
                    }),
                ),
            ),
        );
    }
    parts.push(
        h(
            'div',
            { class: 'nv-actions' },
            textButton('Начать заново', 'fa-arrows-rotate', () => {
                state.answers = {};
                state.checked.clear();
                renderDiag();
            }),
        ),
    );
    body.replaceChildren(...parts);
}

function diagSummary(top) {
    const lines = Object.entries(state.answers)
        .filter(([, v]) => v !== '_skip')
        .map(([qid, oid]) => {
            const q = QUESTIONS.find((x) => x.id === qid);
            return `— ${q?.ask || qid}: ${q?.options.find((o) => o.id === oid)?.label || oid}`;
        });
    return [`Диагностика: ${top.label} (${confidenceLabel(top.p)}).`, ...lines].join('\n');
}

function appendToNotes(text) {
    const f = notesField();
    if (!f) {
        notify.warning('Поле «Информация по обращению» не найдено.');
        return;
    }
    f.value = f.value.trimEnd() ? `${f.value.trimEnd()}\n${text}` : text;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    notify.success('Добавлено в заметки.');
}

// ---------------------------------------------------------------------------
// Ответ: черновик, автодополнение, «Обработать»
// ---------------------------------------------------------------------------

let replyDraft = '';
let replyResult = null;

function insertIntoReply(text) {
    replyDraft = replyDraft.trim() ? `${replyDraft.trimEnd()} ${text}` : text;
    replyResult = null;
    switchTab('reply');
}

const PHRASE_GROUPS = [
    ['Начало', [0, 1, 2, 3, 4]],
    ['Ожидание', [6, 7, 8, 9]],
    ['Сочувствие', [10, 11, 12]],
    ['Завершение', [16, 17, 18, 19]],
];

function renderReply() {
    const parts = [];
    const area = h('textarea', {
        class: 'nv-draft',
        id: 'noviceReplyDraft',
        rows: 6,
        spellcheck: true,
        placeholder:
            'Напишите ответ клиенту своими словами — помощник предложит продолжение (Tab) и приведёт текст к деловому стилю.',
        'aria-label': 'Черновик ответа клиенту',
        dataset: { noAppLinks: '' },
    });
    area.value = replyDraft;
    const ghost = h('div', { class: 'nv-ghost', 'aria-hidden': 'true' });
    const wrap = h('div', { class: 'nv-draft-wrap' }, ghost, area);
    attachAutocomplete(area, ghost);
    area.addEventListener('input', () => {
        replyDraft = area.value;
    });
    const live = h('div', { class: 'nv-live', 'aria-live': 'polite' });
    const refreshLive = attachLiveSuggestions(area, live, () => ({
        tone: state.tone,
        speller: spellerReady,
        skip: new Set([...rejectedRules(), ...state.skipNow]),
        prefer: trustedRules(),
        onDismiss: (c) => state.skipNow.add(ruleKey(c.from, c.to)),
        onChange: () => (replyDraft = area.value),
    }));
    // Словарь опечаток грузится при первом открытии вкладки «Ответ».
    if (!spellerReady) getSpeller().then((sp) => sp && area.isConnected && refreshLive());

    const tones = h(
        'div',
        { class: 'nv-seg', role: 'radiogroup', 'aria-label': 'Тон' },
        Object.values(TONES).map((t) => {
            const b = h(
                'button',
                {
                    type: 'button',
                    role: 'radio',
                    class: 'nv-seg-btn',
                    'aria-checked': String(state.tone === t.id),
                },
                t.label,
            );
            b.addEventListener('click', () => {
                state.tone = t.id;
                if (replyResult) runRewrite(area.value);
                renderReply();
            });
            return b;
        }),
    );
    const opt = (label, key) => {
        const box = h('input', { type: 'checkbox', class: ui('check'), checked: state[key] });
        box.addEventListener('change', () => {
            state[key] = box.checked;
        });
        return h('label', { class: 'nv-opt' }, box, h('span', null, label));
    };
    parts.push(
        section(
            'Черновик ответа',
            wrap,
            h('div', { class: 'nv-row' }, tones),
            h('div', { class: 'nv-row' }, opt('Приветствие', 'greet'), opt('Завершение', 'close')),
            h(
                'div',
                { class: 'nv-actions' },
                textButton(
                    'Обработать',
                    'fa-wand-magic-sparkles',
                    () => {
                        runRewrite(area.value);
                        renderReply();
                    },
                    true,
                ),
                textButton(
                    'Копировать',
                    'fa-copy',
                    () => area.value.trim() && copyText(area.value, 'Ответ скопирован'),
                ),
                textButton('Очистить', 'fa-eraser', () => {
                    replyDraft = '';
                    replyResult = null;
                    renderReply();
                }),
            ),
            live,
            h(
                'p',
                { class: 'nv-muted nv-small' },
                'Обработать текст в любом поле приложения: выделите его и нажмите Ctrl+Alt+P.',
            ),
        ),
    );
    if (replyResult)
        parts.push(
            resultView(
                replyResult,
                area.value,
                (text) => {
                    replyDraft = text;
                    replyResult = null;
                    renderReply();
                },
                () => {
                    replyResult = null;
                    renderReply();
                },
                {
                    onUndo: (c) => {
                        state.skipNow.add(ruleKey(c.from, c.to));
                        runRewrite(area.value);
                        renderReply();
                    },
                    onPick: (c) => {
                        state.preferNow.add(ruleKey(c.from, c.to));
                        runRewrite(area.value);
                        renderReply();
                    },
                },
            ),
        );
    parts.push(
        section(
            'Типовые фразы',
            ...PHRASE_GROUPS.map(([label, idx]) =>
                h(
                    'div',
                    { class: 'nv-phrases' },
                    h('span', { class: 'nv-muted nv-small' }, label),
                    idx.map((i) => {
                        const text = BUILTIN_PHRASES[i];
                        const b = h(
                            'button',
                            { type: 'button', class: 'nv-chip', title: text },
                            text.replace(/\{имя\}/, '…'),
                        );
                        b.addEventListener('click', () =>
                            insertIntoReply(text.replace(/\{имя\}/, '').replace(/\s+,/, ',')),
                        );
                        return b;
                    }),
                ),
            ),
        ),
    );
    body.replaceChildren(...parts);
}

/** Правки текста, которые специалист раз за разом отменял: «Обработать» их не делает. */
export function rejectedRules() {
    return rejectedItems(state.learning, 'rule');
}

function runRewrite(text) {
    replyResult = rewriteText(text, {
        tone: state.tone,
        greet: state.greet,
        close: state.close,
        bank: state.knowledge?.bank || null,
        speller: spellerReady,
        skip: new Set([...rejectedRules(), ...state.skipNow]),
        prefer: trustedRules(),
    });
    // Словарь ещё грузится — пересчитать, когда загрузится (опечатки по словарю).
    if (!spellerReady)
        getSpeller().then((sp) => {
            if (sp && replyResult && state.tab === 'reply') {
                runRewrite(replyDraft || text);
                renderReply();
            }
        });
}

const REASON_ORDER = [
    'опечатка',
    'разговорное слово',
    'речевой стандарт',
    'слово-паразит',
    'обращение на «Вы»',
    'обращение «Вы» с заглавной',
    'деловой стиль',
    'как пишет наставник',
    'короче и проще',
    'лишний оборот',
    'текст без КАПСа',
    'аббревиатура',
    'пунктуация',
    'приветствие',
    'завершение ответа',
];

/**
 * Результат «Обработать»: правки подсвечены, ниже — советы и формулировки из базы.
 * @param {ReturnType<typeof rewriteText>} r
 */
/** Правки, которые можно отменить по одной (пунктуация и рамка ответа — целиком). */
const UNDO_SKIP_REASONS = new Set(['пунктуация', 'приветствие', 'завершение ответа']);
export function undoableChanges(r) {
    const seen = new Set();
    return r.changes.filter((c) => {
        if (!c.from || UNDO_SKIP_REASONS.has(c.reason) || !/\p{L}/u.test(c.from)) return false;
        const k = ruleKey(c.from, c.to);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

/** «Возможно, опечатка» — варианты исправления (до двух на слово), выбираются кликом. */
export function doubtEdits(r) {
    return (r.spelling || []).flatMap((d) =>
        (d.suggestions || [])
            .slice(0, 2)
            .map((to) => ({ from: d.found, to, reason: 'возможно, опечатка', doubt: true })),
    );
}

/** Исправления опечаток, которые специалист выбирал не раз, — делаются сразу. */
export function trustedRules() {
    return new Set([...trustedItems(state.learning, 'rule'), ...state.preferNow]);
}

/** Отзыв о правках «Обработать»: принято — награда правилам, отменено — штраф. */
export function rateRules(changes, sig) {
    const evs = changes
        .slice(0, 40)
        .map((c) => ({ kind: 'rule', item: ruleKey(c.from, c.to), signal: sig }));
    if (evs.length) giveFeedback(evs).then((l) => (state.learning = l));
}

export function resultView(r, original, onAccept, onCancel, opts = {}) {
    const diff = h(
        'p',
        { class: 'nv-diff' },
        diffWords(original, r.text).map((p) =>
            p.type === 'same' ? p.text : h(p.type === 'add' ? 'ins' : 'del', null, p.text),
        ),
    );
    const counts = new Map();
    for (const c of r.changes) counts.set(c.reason, (counts.get(c.reason) || 0) + 1);
    const summary = [...counts.entries()]
        .sort((a, b) => REASON_ORDER.indexOf(a[0]) - REASON_ORDER.indexOf(b[0]))
        .map(([reason, n]) => `${reason}${n > 1 ? ` ×${n}` : ''}`)
        .join(' · ');
    let current = r.text;
    const undoable = opts.onUndo ? undoableChanges(r) : [];
    const accept = (text) => {
        rateRules(undoable, 'accept');
        onAccept(text);
    };
    const box = section(
        'Результат',
        diff,
        h('p', { class: 'nv-muted nv-small' }, summary || 'Текст уже в порядке — правок нет.'),
        undoable.length
            ? h(
                  'div',
                  { class: 'nv-edits', role: 'list', 'aria-label': 'Правки' },
                  undoable.map((c) =>
                      h(
                          'span',
                          { class: 'nv-edit', role: 'listitem', title: c.reason },
                          h('del', null, c.from),
                          ' → ',
                          h('ins', null, c.to || '∅'),
                          h(
                              'button',
                              {
                                  type: 'button',
                                  class: 'nv-edit-undo',
                                  title: 'Не исправлять так (помощник запомнит)',
                                  'aria-label': `Отменить правку «${c.from}» → «${c.to}»`,
                                  onClick: () => {
                                      rateRules([c], 'down');
                                      opts.onUndo(c);
                                  },
                              },
                              icon('fas fa-xmark'),
                          ),
                      ),
                  ),
              )
            : null,
        opts.onPick && r.spelling?.length
            ? h(
                  'div',
                  { class: 'nv-edits', role: 'list', 'aria-label': 'Возможные опечатки' },
                  h('span', { class: 'nv-muted nv-small' }, 'Возможно, опечатка:'),
                  doubtEdits(r).map((c) =>
                      h(
                          'button',
                          {
                              type: 'button',
                              class: 'nv-edit nv-edit--doubt',
                              role: 'listitem',
                              title: 'Исправить (помощник запомнит выбор)',
                              onClick: () => {
                                  rateRules([c], 'up');
                                  opts.onPick(c);
                              },
                          },
                          h('del', null, c.from),
                          ' → ',
                          h('ins', null, c.to),
                      ),
                  ),
              )
            : null,
        ...r.advice.map((a) =>
            h(
                'div',
                { class: 'nv-advice' },
                h(
                    'p',
                    null,
                    icon('fas fa-lightbulb'),
                    h('span', null, a.found ? ` «${a.found}»: ${a.tip}` : ` ${a.tip}`),
                ),
                a.better ? h('p', { class: 'nv-better' }, a.better) : null,
                a.replace
                    ? h(
                          'div',
                          { class: 'nv-actions' },
                          textButton(`Заменить на «${a.replace}»`, 'fa-right-left', () => {
                              const at = findWord(current, a.found);
                              if (at >= 0)
                                  current =
                                      current.slice(0, at) +
                                      a.replace +
                                      current.slice(at + a.found.length);
                              accept(current);
                          }),
                      )
                    : null,
                a.better && a.kind !== 'structure'
                    ? h(
                          'div',
                          { class: 'nv-actions' },
                          textButton('Добавить в ответ', 'fa-plus', () => {
                              current = `${current.trimEnd()} ${a.better}`;
                              accept(current);
                          }),
                      )
                    : null,
            ),
        ),
        ...r.suggestions.map((s) =>
            h(
                'div',
                { class: 'nv-advice' },
                h('p', { class: 'nv-muted nv-small' }, `Обычно пишут (${s.source.toLowerCase()}):`),
                h('p', { class: 'nv-better' }, s.better),
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton('Заменить предложение', 'fa-right-left', () => {
                        current = current.replace(s.sentence, s.better);
                        accept(current);
                    }),
                ),
            ),
        ),
        h(
            'div',
            { class: 'nv-actions' },
            textButton('Принять', 'fa-check', () => accept(current), true),
            textButton('Оставить как было', 'fa-rotate-left', onCancel),
        ),
    );
    return box;
}

/** Позиция слова целиком (кириллица: границы по буквам, а не \b). */
function findWord(text, w, from = 0) {
    const re = new RegExp(
        `(?<![\\p{L}\\d])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\d])`,
        'gu',
    );
    re.lastIndex = from;
    const m = re.exec(text);
    return m ? m.index : -1;
}

/** Заменить первое вхождение слова в поле, сохранив курсор и историю правки (Ctrl+Z). */
function applyEdit(area, c) {
    const at = findWord(area.value, c.from);
    if (at < 0) return false;
    const caret = area.selectionStart;
    area.focus({ preventScroll: true });
    area.setSelectionRange(at, at + c.from.length);
    const ok = document.execCommand?.('insertText', false, c.to);
    if (!ok) area.setRangeText(c.to, at, at + c.from.length, 'end');
    const shift = c.to.length - c.from.length;
    const pos = caret > at ? Math.max(at, caret + shift) : caret;
    area.setSelectionRange(pos, pos);
    if (!ok) area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
}

/**
 * Подсказки по ходу набора: под полем — правки «было → стало» по законченным словам
 * (слово, которое ещё набирается, не трогается). Клик — применить, ✕ — не исправлять так
 * (отзыв в обучение), «Исправить всё» — все правки разом. Кнопка «Обработать» остаётся
 * для готовых длинных текстов: пунктуация, структура, приветствие.
 * @param {HTMLTextAreaElement} area
 * @param {HTMLElement} box
 * @param {() => {tone?:string, speller?:any, skip?:Set<string>, onDismiss?:Function, onChange?:Function}} getOpts
 */
export function attachLiveSuggestions(area, box, getOpts) {
    let timer = null;
    const refresh = () => {
        const text = area.value;
        const o = getOpts() || {};
        if (!text.trim() || text.length > 6000) return box.replaceChildren();
        // Слово под курсором ещё набирается: проверяется текст до его начала и после.
        const caret = area.selectionStart ?? text.length;
        let cut = caret;
        while (cut > 0 && /[\p{L}\d-]/u.test(text[cut - 1])) cut--;
        const typingWord = caret === text.length || !/[\p{L}\d]/u.test(text[caret] || '');
        const r = rewriteText(text, {
            tone: o.tone,
            greet: false,
            close: false,
            speller: o.speller,
            skip: o.skip,
            prefer: o.prefer,
        });
        const fromDocs = r.advice
            .filter((a) => a.replace)
            .map((a) => ({ from: a.found, to: a.replace, reason: 'по документу' }));
        const edits = [...undoableChanges(r), ...fromDocs, ...doubtEdits(r)].filter((c) => {
            const at = findWord(text, c.from);
            if (at < 0) return false;
            // Ещё набирается — не мешать.
            return !(typingWord && at === cut && at + c.from.length >= caret);
        });
        if (!edits.length) return box.replaceChildren();
        // «Исправить всё» — только уверенные правки; опечатку с вариантами выбирают сами.
        const sure = edits.filter((c) => !c.doubt);
        const applyAll = () => {
            let n = 0;
            for (const c of sure) if (applyEdit(area, c)) n++;
            if (n) rateRules(sure, 'accept');
            o.onChange?.();
            schedule();
        };
        box.replaceChildren(
            h('span', { class: 'nv-muted nv-small' }, icon('fas fa-spell-check'), ' '),
            ...edits.slice(0, 8).map((c) =>
                h(
                    'span',
                    { class: 'nv-edit nv-edit--live', title: c.reason },
                    h(
                        'button',
                        {
                            type: 'button',
                            class: 'nv-edit-apply',
                            title: `Исправить: ${c.reason}`,
                            onClick: () => {
                                if (applyEdit(area, c)) rateRules([c], c.doubt ? 'up' : 'accept');
                                o.onChange?.();
                                schedule();
                            },
                        },
                        h('del', null, c.from),
                        ' → ',
                        h('ins', null, c.to || '∅'),
                    ),
                    h(
                        'button',
                        {
                            type: 'button',
                            class: 'nv-edit-undo',
                            title: 'Не исправлять так (помощник запомнит)',
                            'aria-label': `Не исправлять «${c.from}»`,
                            onClick: () => {
                                rateRules([c], 'down');
                                o.onDismiss?.(c);
                                schedule();
                            },
                        },
                        icon('fas fa-xmark'),
                    ),
                ),
            ),
            sure.length > 1
                ? h(
                      'button',
                      { type: 'button', class: 'nv-chip nv-live-all', onClick: applyAll },
                      `Исправить всё (${sure.length})`,
                  )
                : null,
        );
    };
    const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(refresh, 300);
    };
    area.addEventListener('input', schedule);
    area.addEventListener('keyup', (e) => {
        if (e.key === ' ' || e.key === 'Enter' || /^[.,!?;:]$/.test(e.key)) schedule();
    });
    area.addEventListener('blur', schedule);
    schedule();
    return refresh;
}

/** Серый «призрачный» текст продолжения поверх поля; Tab — принять, Esc — скрыть. */
export function attachAutocomplete(area, ghost) {
    let suggestion = null;
    let timer = null;
    const clear = () => {
        suggestion = null;
        ghost.textContent = '';
        area.classList.remove('nv-ghost-active');
    };
    const update = () => {
        const lm = state.knowledge?.lm;
        if (!lm || document.activeElement !== area || area.selectionStart !== area.value.length)
            return clear();
        const s = lm.suggest(area.value);
        if (!s) return clear();
        suggestion = s.completion;
        ghost.replaceChildren(
            h('span', { class: 'nv-ghost-pre' }, area.value),
            h('span', { class: 'nv-ghost-add' }, suggestion),
            h('span', { class: 'nv-ghost-key' }, ' Tab'),
        );
        ghost.scrollTop = area.scrollTop;
        area.classList.add('nv-ghost-active');
    };
    area.addEventListener('input', () => {
        clear();
        clearTimeout(timer);
        timer = setTimeout(update, 160);
    });
    area.addEventListener('scroll', () => (ghost.scrollTop = area.scrollTop));
    area.addEventListener('blur', clear);
    area.addEventListener('keydown', (e) => {
        if (!suggestion) return;
        if (e.key === 'Tab' && !e.shiftKey) {
            e.preventDefault();
            area.setRangeText(suggestion, area.value.length, area.value.length, 'end');
            area.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (e.key === 'Escape') {
            e.preventDefault();
            clear();
        }
    });
    if (!state.knowledge) ensureKnowledge().catch(() => {});
}

// ---------------------------------------------------------------------------
// Обучение
// ---------------------------------------------------------------------------

/** История клиента по ИНН из заметок. */
/**
 * «Куда направить»: продукт или ситуация не нашей линии — что сказать, какой номер
 * продиктовать, можно ли перевести (правила наставника, novice-routing.js).
 */
function routesSection(routes) {
    return section(
        'Куда направить',
        ...routes.map((r) => {
            const say = r.say.join('. ').replace(/\.\./g, '.');
            return h(
                'div',
                { class: `nv-route nv-route--${r.kind}` },
                h(
                    'p',
                    { class: 'nv-route-head' },
                    icon(
                        `fas ${r.kind === 'transfer' ? 'fa-phone-volume' : r.kind === 'internal' ? 'fa-people-arrows' : r.kind === 'dictate' ? 'fa-hashtag' : 'fa-comment-dots'}`,
                    ),
                    h('strong', null, r.label),
                    h('span', { class: 'nv-kind' }, ROUTE_KIND_LABELS[r.kind] || ''),
                ),
                r.phone
                    ? h(
                          'p',
                          { class: 'nv-route-phone' },
                          'Номер: ',
                          h('strong', null, formatPhone(r.phone)),
                          ' ',
                          iconButton('fa-copy', 'Скопировать номер', () => {
                              signal('route', r.id, 'copy');
                              copyText(formatPhone(r.phone), 'Номер скопирован');
                          }),
                      )
                    : r.kind === 'transfer' || r.kind === 'dictate'
                      ? h(
                            'p',
                            { class: 'nv-muted nv-small' },
                            'Номер возьмите в справочнике (Манго). Добавьте его в закладку или регламент рядом с названием продукта — помощник будет подставлять его сам.',
                        )
                      : null,
                h(
                    'ol',
                    { class: 'nv-route-steps' },
                    r.steps.map((t) => h('li', null, t)),
                ),
                h('p', { class: 'nv-route-say' }, say),
                r.comment
                    ? h('p', { class: 'nv-muted nv-small' }, `Комментарий к переводу: ${r.comment}`)
                    : null,
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton('В ответ', 'fa-reply', () => {
                        signal('route', r.id, 'insert');
                        insertIntoReply(say);
                    }),
                    textButton('Копировать', 'fa-copy', () => {
                        signal('route', r.id, 'copy');
                        copyText(say);
                    }),
                    rateButtons('route', r.id, '.nv-route'),
                ),
            );
        }),
    );
}

function clientSection(c) {
    return section(
        `Клиент ${c.inn}`,
        c.blacklisted
            ? h(
                  'button',
                  {
                      type: 'button',
                      class: 'nv-btn',
                      onClick: () =>
                          openMaterial({ href: c.blacklisted.href, title: 'Чёрный список' }),
                  },
                  icon('fas fa-user-slash'),
                  h('span', null, 'Заметка в «Чёрном списке»'),
              )
            : null,
        c.count
            ? h('p', { class: 'nv-muted nv-small' }, `Обращений в базе: ${c.count}. Последние:`)
            : null,
        c.items.length
            ? h(
                  'ul',
                  { class: 'nv-list' },
                  c.items.map((x) =>
                      h(
                          'li',
                          { class: 'nv-item' },
                          h(
                              'button',
                              {
                                  type: 'button',
                                  class: 'nv-item-main',
                                  disabled: !x.href,
                                  onClick: () => openMaterial({ href: x.href, title: x.text }),
                              },
                              h('span', { class: 'nv-kind' }, x.date || ''),
                              h('span', { class: 'nv-item-snippet' }, clip(x.text, 160)),
                          ),
                      ),
                  ),
              )
            : null,
    );
}

const COUNT_LABELS = [
    ['algorithms', 'Алгоритмы'],
    ['steps', 'Шаги алгоритмов'],
    ['reglaments', 'Регламенты'],
    ['bookmarks', 'Закладки и заметки'],
    ['links', 'Ссылки 1С'],
    ['extLinks', 'Внешние ресурсы'],
    ['snippets', 'Быстрые фразы'],
    ['training', 'Учебные материалы'],
    ['quiz', 'Кейсы из тестов'],
    ['clientTexts', 'Инструкции клиентам'],
    ['favorites', 'В избранном'],
    ['appeals', 'Обращения клиентов (без повторов)'],
    ['appealsSkipped', 'Пропущено (без текста вопроса)'],
    ['clients', 'Клиентов с историей'],
    ['blacklist', 'В «Чёрном списке»'],
    ['archive', 'Архив заметок'],
    ['dialogPairs', 'Вопросы и ответы из переписок'],
    ['replies', 'Фразы оператора для клиента'],
    ['colleaguePairs', 'Советы коллег из рабочих чатов'],
    ['tips', 'Памятки и объявления из чатов'],
    ['bannedWords', 'Слова, отмеченные наставником'],
    ['speechRules', 'Правила общения'],
    ['phrases', 'Формулировок для «Обработать»'],
    ['pdfDocs', 'PDF-документы (прочитан текст)'],
    ['pdfChunks', 'Фрагменты PDF'],
    ['kbArticles', 'Статьи загруженной базы знаний'],
    ['docSpeech', 'Замены из речевых стандартов'],
];

/** Качество модели тем (на отложенной части базы) и выученные сокращения. */
function qualityView(k) {
    const c = k.topicModel?.calibration;
    const abbr = k.abbreviations ? [...k.abbreviations] : [];
    return h(
        'div',
        { class: 'nv-qcard' },
        c
            ? h(
                  'p',
                  { class: 'nv-small' },
                  c.builtIn
                      ? `Тема обращения угадывается в ${Math.round(c.accuracy * 100)}% случаев (встроенная модель, проверка на ${c.n.toLocaleString('ru-RU')} обращениях эталонной базы). Когда в вашей базе наберётся 140 обращений с понятной темой, уверенность подстроится под неё.`
                      : `Тема обращения угадывается в ${Math.round(c.accuracy * 100)}% случаев (проверка на ${c.n.toLocaleString('ru-RU')} обращениях, отложенных при обучении). Уверенность подстроена под вашу базу.`,
              )
            : h(
                  'p',
                  { class: 'nv-small nv-muted' },
                  'Для оценки точности нужно хотя бы 140 обращений с понятной темой.',
              ),
        abbr.length
            ? h(
                  'p',
                  { class: 'nv-small nv-muted' },
                  `Известные сокращения: ${abbr
                      .slice(0, 16)
                      .map(([a, b]) => `${a} → ${b}`)
                      .join(', ')}.`,
              )
            : null,
    );
}

/** Встроенные знания: работают сразу, даже на новой пустой базе. */
function builtInView(k) {
    const c = k.counts || {};
    const absorbed = k.topicModel?.absorbed || 0;
    if (!absorbed && !c.builtInPhrases && !c.builtInMemos) return null;
    const n = (x) => (x || 0).toLocaleString('ru-RU');
    return h(
        'div',
        { class: 'nv-qcard' },
        h('p', { class: 'nv-q' }, 'Встроено в приложение'),
        h(
            'p',
            { class: 'nv-small' },
            `Помощник умеет это сразу, даже на новой пустой базе: модель тем обучена на ${n(c.builtInAppeals || absorbed)} обращениях эталонной базы, эталонных формулировок наставника — ${n(c.builtInPhrases)}, ответов наставника на вопросы — ${n(c.builtInAdvice)}, памяток из рабочих чатов — ${n(c.builtInMemos)}. Ваша база и загруженные чаты дополняют эти знания.`,
        ),
    );
}

/** Памятка наставника: отмеченные слова и правила общения из рабочих чатов. */
function speechView(k) {
    const banned = k.speech?.banned || [];
    const rules = k.speech?.rules || [];
    if (!banned.length && !rules.length) return null;
    const list = (items) =>
        h(
            'ul',
            { class: 'nv-rules' },
            items.map((r) => h('li', null, r)),
        );
    return h(
        'div',
        { class: 'nv-qcard' },
        h('p', { class: 'nv-q' }, 'Памятка наставника'),
        banned.length
            ? h(
                  'p',
                  { class: 'nv-small' },
                  'Не говорить: ',
                  banned
                      .slice(0, 24)
                      .map((b) => `«${b.phrase}»${b.count > 1 ? ` ×${b.count}` : ''}`)
                      .join(', '),
                  '. «Обработать» заменяет или подсвечивает эти слова.',
              )
            : null,
        rules.length ? list(rules.slice(0, 8)) : null,
        rules.length > 8
            ? h(
                  'details',
                  { class: 'nv-more' },
                  h('summary', null, `Ещё правила: ${rules.length - 8}`),
                  list(rules.slice(8, 60)),
              )
            : null,
    );
}

/** Отзывы специалиста (👍/👎 и неявные сигналы): чему помощник научился на них. */
function feedbackView(learning) {
    const sum = feedbackSummary(learning);
    const rows = Object.entries(sum.byKind).filter(([, v]) => v.up + v.down >= 0.5);
    const label = (x) => {
        if (x.kind === 'route') return ROUTES_LABEL.get(x.item) || x.item;
        const m = state.knowledge?.byKey?.get(x.item);
        return clip(m?.title || m?.answer || m?.text || x.item, 80);
    };
    return section(
        'Обучение на ваших оценках',
        h(
            'p',
            { class: 'nv-muted nv-small' },
            '👍 поднимает подсказку выше в похожих обращениях, 👎 опускает (после нескольких 👎 подсказка не предлагается). Копирование, вставка в ответ и открытие материала считаются слабым «полезно». Старые оценки постепенно забываются — помощник подстраивается под новые правила.',
        ),
        rows.length
            ? h(
                  'dl',
                  { class: 'nv-stats' },
                  rows.map(([kind, v]) => [
                      h('dt', null, FEEDBACK_KINDS[kind] || kind),
                      h('dd', null, `👍 ${Math.round(v.up)} · 👎 ${Math.round(v.down)}`),
                  ]),
              )
            : h('p', { class: 'nv-muted nv-small' }, 'Оценок пока нет.'),
        sum.best.length
            ? h(
                  'p',
                  { class: 'nv-small' },
                  `Чаще помогает: ${sum.best.slice(0, 3).map(label).join('; ')}`,
              )
            : null,
        sum.worst.length
            ? h(
                  'p',
                  { class: 'nv-small' },
                  `Не подходит: ${sum.worst.slice(0, 3).map(label).join('; ')}`,
              )
            : null,
        sum.total
            ? h(
                  'div',
                  { class: 'nv-actions' },
                  textButton('Забыть оценки', 'fa-eraser', async () => {
                      state.learning = await resetFeedback();
                      notify.success('Оценки забыты: порядок подсказок — как до обучения.');
                      renderLearn();
                  }),
              )
            : null,
    );
}

async function renderLearn() {
    const k = state.knowledge;
    const dialogs = await loadDialogs();
    const parts = [];
    parts.push(
        section(
            'Чему научился помощник',
            h(
                'dl',
                { class: 'nv-stats' },
                COUNT_LABELS.map(([key, label]) => [
                    h('dt', null, label),
                    h('dd', null, (k.counts[key] || 0).toLocaleString('ru-RU')),
                ]),
            ),
            qualityView(k),
            builtInView(k),
            speechView(k),
            h(
                'p',
                { class: 'nv-muted nv-small' },
                `Обновлено: ${new Date(k.builtAt).toLocaleString('ru-RU')}. Помощник переучивается сам после изменений в базе.`,
            ),
            h(
                'div',
                { class: 'nv-actions' },
                textButton('Переобучить сейчас', 'fa-arrows-rotate', async () => {
                    state.knowledge = null;
                    renderStage();
                    await ensureKnowledge(true);
                    switchTab('learn');
                }),
            ),
        ),
    );
    parts.push(feedbackView(await loadLearning()));
    const file = h('input', {
        type: 'file',
        accept: '.json,.html,.htm,.txt',
        multiple: true,
        class: 'nv-file',
        id: 'noviceChatFiles',
    });
    file.addEventListener('change', () => importFiles([...file.files]));
    parts.push(
        section(
            'Переписки и рабочие чаты',
            h(
                'p',
                { class: 'nv-small' },
                'Загрузите выгрузку Telegram (JSON или HTML: «Экспорт истории чата») или текст переписки. Из переписок с клиентами помощник выучит, как отвечают опытные сотрудники. Из рабочего чата с наставником — фразы для клиента, советы коллег, памятки и отметки наставника («Угу ❌»). Болтовня, личное и ругательства не сохраняются.',
            ),
            h(
                'label',
                { class: 'nv-btn nv-btn--primary nv-file-label', for: 'noviceChatFiles' },
                icon('fas fa-file-import'),
                h('span', null, 'Загрузить переписки'),
            ),
            file,
            state.importDraft ? importDraftView() : null,
            dialogs.sources.length
                ? h(
                      'ul',
                      { class: 'nv-sources' },
                      dialogs.sources
                          .slice(0, 12)
                          .map((s) =>
                              h(
                                  'li',
                                  null,
                                  h('span', null, s.name),
                                  h(
                                      'span',
                                      { class: 'nv-muted nv-small' },
                                      s.kind === 'staff'
                                          ? `${new Date(s.importedAt).toLocaleDateString('ru-RU')} · рабочий чат · советов: ${s.pairs} · фраз: ${s.replies} · памяток: ${s.tips || 0}`
                                          : `${new Date(s.importedAt).toLocaleDateString('ru-RU')} · пар: ${s.pairs} · ответов: ${s.replies}`,
                                  ),
                              ),
                          ),
                  )
                : null,
            dialogs.sources.length || dialogs.pairs.length || dialogs.replies.length
                ? h(
                      'div',
                      { class: 'nv-actions' },
                      textButton('Забыть все переписки', 'fa-trash-can', async () => {
                          if (
                              !window.confirm(
                                  'Удалить все выученные переписки? Материалы базы останутся.',
                              )
                          )
                              return;
                          await clearDialogs();
                          state.knowledge = null;
                          await ensureKnowledge(true);
                          switchTab('learn');
                      }),
                  )
                : null,
            h(
                'p',
                { class: 'nv-muted nv-small' },
                'Телефоны, почта, номера карт, СНИЛС, ИНН и имена в приветствиях скрываются до сохранения; имена участников не сохраняются. Всё хранится только на этом компьютере и попадает в резервную копию.',
            ),
        ),
    );
    parts.push(await kbSection());
    body.replaceChildren(...parts);
}

/** Раздел «База знаний и документы»: импорт выгрузок с решениями ошибок и инструкций. */
async function kbSection() {
    const { loadKb } = await import('./novice-kb.js');
    const kb = await loadKb();
    const file = h('input', {
        type: 'file',
        accept: '.zip,.json,.html,.htm,.md,.txt,.csv,.tsv,.xlsx,.xls,.pdf,.docx',
        multiple: true,
        class: 'nv-file',
        id: 'noviceKbFiles',
    });
    file.addEventListener('change', () => importKbFiles([...file.files]));
    return section(
        'База знаний и документы',
        h(
            'p',
            { class: 'nv-small' },
            'Загрузите выгрузку базы знаний с решениями ошибок, инструкции или регламенты: ZIP-архив выгрузки целиком (в том числе выгрузку Confluence в Markdown и вложенные архивы), JSON (любая структура, в том числе резервная копия приложения), HTML, Markdown, TXT, CSV/XLSX (строка — «ошибка → решение»), PDF, DOCX. Помощник разобьёт их на статьи и разделы и будет находить нужную по записям в заметках. Номера поддержек из статей попадут в маршрутизацию, таблицы «как говорить нельзя → как правильно» — в «Обработать». Выгрузки чатов Telegram из архива сразу переходят к обучению на переписках.',
        ),
        h(
            'label',
            { class: 'nv-btn nv-btn--primary nv-file-label', for: 'noviceKbFiles' },
            icon('fas fa-book-medical'),
            h('span', null, 'Загрузить базу знаний'),
        ),
        file,
        kb.sources.length
            ? h(
                  'ul',
                  { class: 'nv-sources' },
                  kb.sources
                      .slice(0, 20)
                      .map((s) =>
                          h(
                              'li',
                              null,
                              h('span', null, s.name),
                              h(
                                  'span',
                                  { class: 'nv-muted nv-small' },
                                  `${new Date(s.importedAt).toLocaleDateString('ru-RU')} · статей: ${s.articles}`,
                              ),
                          ),
                      ),
              )
            : null,
        kb.articles.length
            ? h(
                  'div',
                  { class: 'nv-actions' },
                  textButton('Забыть базу знаний', 'fa-trash-can', async () => {
                      if (
                          !window.confirm(
                              'Удалить загруженную базу знаний? Материалы приложения останутся.',
                          )
                      )
                          return;
                      const { clearKb } = await import('./novice-kb.js');
                      await clearKb();
                      state.knowledge = null;
                      await ensureKnowledge(true);
                      switchTab('learn');
                  }),
              )
            : null,
        h(
            'p',
            { class: 'nv-muted nv-small' },
            'Статьи хранятся только на этом компьютере (в резервной копии приложения) и никуда не отправляются. PDF, прикреплённые к закладкам, помощник читает сам — загружать их сюда не нужно.',
        ),
    );
}

async function importKbFiles(files) {
    if (!files.length) return;
    const { parseKbFile, parseKbArchive, appendKb } = await import('./novice-kb.js');
    let total = 0;
    const chatFiles = [];
    const failed = [];
    let skipped = 0;
    const stage = (text) => {
        state.stage = text;
        if (text) renderStage(true);
    };
    for (const f of files) {
        try {
            stage(`Читаю «${f.name}»…`);
            if (/\.zip$/i.test(f.name)) {
                const res = await parseKbArchive(f, {
                    onFile: (name, n, all) =>
                        stage(`Читаю архив «${f.name}»: ${n} из ${all} — ${name}`),
                });
                for (const g of res.groups) {
                    stage(`Сохраняю «${g.name}»…`);
                    await appendKb(`${f.name} · ${g.name}`, g.articles);
                    total += g.articles.length;
                }
                chatFiles.push(...res.chats);
                failed.push(...res.failed.map((x) => `${x.name} (${x.error})`));
                skipped += res.skipped.length;
                continue;
            }
            const articles = await parseKbFile(f);
            if (!articles.length) {
                notify.warning(`В «${f.name}» не нашлось статей с текстом.`);
                continue;
            }
            await appendKb(f.name, articles);
            total += articles.length;
        } catch (e) {
            console.warn('[novice] не удалось разобрать базу знаний', f.name, e);
            notify.warning(
                `Не удалось прочитать «${f.name}»: ${e?.message || 'неизвестный формат'}.`,
            );
        }
    }
    stage('');
    if (failed.length)
        notify.warning(
            `Не удалось прочитать: ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? '…' : ''}`,
        );
    if (total) {
        state.knowledge = null;
        await ensureKnowledge(true);
        notify.success(
            `Выучено статей и разделов: ${total.toLocaleString('ru-RU')}.${skipped ? ` Картинки и другие файлы без текста пропущены: ${skipped}.` : ''}`,
        );
    }
    // Чаты из архива — к обычному обучению на переписках (выбор наставника, затем «Выучить»).
    if (chatFiles.length) {
        notify.info(
            `В архиве есть выгрузки чатов: ${chatFiles.length}. Выберите наставника и нажмите «Выучить».`,
        );
        switchTab('learn');
        stage('Читаю выгрузки чатов…');
        await importFiles(chatFiles);
        stage('');
        return;
    }
    switchTab('learn');
}

async function importFiles(files) {
    if (!files.length) return;
    const chats = [];
    for (const f of files) {
        try {
            const text = await f.text();
            chats.push(...parseChatExport(f.name, text));
        } catch (e) {
            console.warn('[novice] не удалось прочитать файл', f.name, e);
            notify.warning(`Не удалось прочитать «${f.name}».`);
        }
    }
    if (!chats.length) {
        notify.warning(
            'В файлах не найдено сообщений. Нужна выгрузка Telegram (JSON/HTML) или текст переписки.',
        );
        return;
    }
    state.importDraft = {
        chats,
        names: files.map((f) => f.name),
        people: participants(chats),
        operator: guessOperator(chats),
        kind: detectChatKind(chats),
    };
    renderLearn();
}

function importDraftView() {
    const d = state.importDraft;
    const total = d.chats.reduce((n, c) => n + c.messages.length, 0);
    const option = (p) => {
        const r = h('input', {
            type: 'radio',
            name: 'nvOperator',
            value: p.id,
            class: ui('check'),
            checked: p.id === d.operator,
        });
        r.addEventListener('change', () => (d.operator = p.id));
        return h(
            'label',
            { class: 'nv-opt' },
            r,
            h('span', null, `${p.name} — чатов: ${p.chats}, сообщений: ${p.messages}`),
        );
    };
    /** Самые активные участники и выбранный; в больших чатах — поиск по имени. */
    const shown = () => {
        const q = String(d.filter || '')
            .trim()
            .toLowerCase();
        const match = q ? d.people.filter((p) => p.name.toLowerCase().includes(q)) : d.people;
        const top = match.slice(0, 12);
        const chosen = d.people.find((p) => p.id === d.operator);
        if (!q && chosen && !top.includes(chosen)) top.push(chosen);
        return top.length
            ? top.map(option)
            : [h('p', { class: 'nv-muted nv-small' }, 'Никого не нашлось.')];
    };
    const list = h(
        'div',
        { class: 'nv-people', role: 'radiogroup', 'aria-label': 'Кто из участников — оператор' },
        shown(),
    );
    const finder =
        d.people.length > 12
            ? h('input', {
                  type: 'search',
                  class: ui('field compact', 'w-full nv-people-find'),
                  placeholder: `Найти участника (всего ${d.people.length})`,
                  'aria-label': 'Найти участника по имени',
                  value: d.filter || '',
                  onInput: (e) => {
                      d.filter = e.target.value;
                      list.replaceChildren(...shown());
                  },
              })
            : null;
    const kinds = h(
        'div',
        { class: 'nv-seg', role: 'radiogroup', 'aria-label': 'Вид переписки' },
        [
            ['clients', 'С клиентами'],
            ['staff', 'Рабочий чат сотрудников'],
        ].map(([id, label]) => {
            const b = h(
                'button',
                {
                    type: 'button',
                    role: 'radio',
                    class: 'nv-seg-btn',
                    'aria-checked': String(d.kind === id),
                },
                label,
            );
            b.addEventListener('click', () => {
                d.kind = id;
                renderLearn();
            });
            return b;
        }),
    );
    return h(
        'div',
        { class: 'nv-qcard' },
        h(
            'p',
            null,
            `Найдено чатов: ${d.chats.length}, сообщений: ${total.toLocaleString('ru-RU')}.`,
        ),
        h('div', { class: 'nv-row' }, kinds),
        h(
            'p',
            { class: 'nv-small' },
            d.kind === 'staff'
                ? 'Кто из участников — наставник (его отметки и советы помощник считает образцом)?'
                : 'Кто из участников — сотрудник (его ответы помощник будет считать образцом)?',
        ),
        finder,
        list,
        h(
            'div',
            { class: 'nv-actions' },
            textButton(
                'Выучить',
                'fa-graduation-cap',
                async () => {
                    // Большие выгрузки (сотни тысяч сообщений) разбираются несколько секунд.
                    const total = d.chats.reduce((n, c) => n + c.messages.length, 0);
                    if (total > 20000) {
                        state.stage = `Разбираю ${total.toLocaleString('ru-RU')} сообщений…`;
                        renderStage(true);
                        await new Promise((r) => setTimeout(r, 50));
                    }
                    const corpus = buildCorpus(d.chats, {
                        kind: d.kind,
                        operatorIds: [d.operator],
                    });
                    const tips = corpus.tips?.length || 0;
                    if (!corpus.pairs.length && !corpus.replies.length && !tips) {
                        notify.warning(
                            d.kind === 'staff'
                                ? 'В чате не нашлось рабочих сообщений.'
                                : 'У выбранного участника нет ответов в этих чатах.',
                        );
                        state.stage = '';
                        renderLearn();
                        return;
                    }
                    // Номера поддержек рядом с названиями продуктов — для «Куда направить».
                    // Мобильные (8-9xx) пропускаются — это личные номера; остальные хранятся только локально.
                    corpus.phones = minePhones(
                        d.chats.flatMap((c) => (c.messages || []).map((m) => m.text || '')),
                    ).filter((x) => !/^89/.test(x.phone));
                    await appendDialogs(corpus, { name: d.names.join(', '), operator: d.operator });
                    state.importDraft = null;
                    notify.success(
                        d.kind === 'staff'
                            ? `Выучено: фраз для клиента — ${corpus.replies.length}, советов коллег — ${corpus.pairs.length}, памяток — ${tips}, отметок наставника — ${corpus.banned?.length || 0}. Болтовня и личное пропущены.`
                            : `Выучено: вопросов и ответов — ${corpus.pairs.length}, ответов оператора — ${corpus.replies.length}.`,
                    );
                    state.knowledge = null;
                    renderStage();
                    await ensureKnowledge(true);
                    switchTab('learn');
                },
                true,
            ),
            textButton('Отмена', 'fa-times', () => {
                state.importDraft = null;
                renderLearn();
            }),
        ),
    );
}

// ---------------------------------------------------------------------------
// Открытие и закрытие
// ---------------------------------------------------------------------------

function onNotesInput(e) {
    if (e.target?.id !== 'clientNotes' || !root || root.hidden) return;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => {
        if (state.tab === 'hints' && state.knowledge) renderHints();
        else if (state.tab === 'diag' && state.knowledge) renderDiag();
    }, 650);
}

/** Курсор перешёл в другое обращение заметок (щелчок, стрелки) — подсказки по нему. */
function onNotesCaret(e) {
    if (e.target?.id !== 'clientNotes' || !root || root.hidden || !state.knowledge) return;
    const f = notesField();
    if (!f) return;
    const call = currentCall(f.value, f.selectionStart);
    if (call.index === state.callIndex && call.total === state.callTotal) return;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => {
        if (state.tab === 'hints') renderHints();
        else if (state.tab === 'diag') renderDiag();
    }, 120);
}

function onRemoteWrite() {
    // Запись в соседнем окне не меняет местные версии хранилищ — знания помечаются устаревшими.
    state.signature = '';
    if (root && !root.hidden) scheduleRevalidate();
}

function scheduleRevalidate() {
    clearTimeout(revalidateTimer);
    revalidateTimer = setTimeout(async () => {
        if (!root || root.hidden || state.building || signature() === state.signature) return;
        try {
            await ensureKnowledge(true);
            if (state.tab !== 'reply') render();
        } catch {
            /* оставим прежние знания */
        }
    }, 1500);
}

export function isNovicePanelOpen() {
    return !!root && !root.hidden;
}

export function openNovicePanel(tab) {
    if (!root) buildShell();
    root.hidden = false;
    document.documentElement.classList.add('novice-panel-open');
    document.getElementById('noviceAssistantBtn')?.setAttribute('aria-expanded', 'true');
    document.addEventListener('input', onNotesInput, true);
    document.addEventListener('keyup', onNotesCaret, true);
    document.addEventListener('mouseup', onNotesCaret, true);
    switchTab(tab || state.tab);
    if (state.knowledge && signature() !== state.signature) scheduleRevalidate();
}

export function closeNovicePanel() {
    if (!root || root.hidden) return;
    root.hidden = true;
    document.documentElement.classList.remove('novice-panel-open');
    const btn = document.getElementById('noviceAssistantBtn');
    btn?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('input', onNotesInput, true);
    document.removeEventListener('keyup', onNotesCaret, true);
    document.removeEventListener('mouseup', onNotesCaret, true);
    if (root.contains(document.activeElement)) btn?.focus();
}

export function toggleNovicePanel() {
    if (isNovicePanelOpen()) closeNovicePanel();
    else openNovicePanel();
}

/** Знания для «Обработать» в любом поле (база формулировок). */
/**
 * Орфографический словарь (Hunspell + рабочие слова). Грузится лениво при первом
 * «Обработать»; рабочие слова базы добавляются порциями, чтобы не подвешивать интерфейс.
 */
let spellerPromise = null;
let spellerReady = null;
const spellerFed = new WeakSet();
export function getSpeller() {
    if (!spellerPromise)
        spellerPromise = (async () => {
            const { loadSpeller } = await import('./novice-spell.js');
            const { NOVICE_STARTER } = await import('../../data/novice-starter.js').catch(() => ({
                NOVICE_STARTER: null,
            }));
            const sp = await loadSpeller(NOVICE_STARTER?.lexicon || []);
            if (!sp) spellerPromise = null;
            spellerReady = sp;
            return sp;
        })();
    return spellerPromise.then(async (sp) => {
        const k = state.knowledge;
        if (sp && k?.lexicon && !spellerFed.has(k)) {
            spellerFed.add(k);
            const { addWorkWords } = await import('./novice-spell.js');
            const fresh = k.lexicon.filter(([w]) => !sp.freq.has(w));
            for (let i = 0; i < fresh.length; i += 150) {
                addWorkWords(sp, fresh.slice(i, i + 150));
                await new Promise((r) => setTimeout(r, 0));
            }
        }
        return sp;
    });
}

export async function getPhraseBank() {
    try {
        return (await ensureKnowledge())?.bank || null;
    } catch {
        return null;
    }
}

/** Полное удаление панели (режим выключен). */
export function destroyNovicePanel() {
    closeNovicePanel();
    document.removeEventListener('copilot1co:remote-store-write', onRemoteWrite);
    root?.remove();
    root = null;
    body = null;
}
