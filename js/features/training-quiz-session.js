'use strict';

/**
 * Тренажёр теста: один вопрос на экране, оценка уверенности, мгновенный разбор,
 * повтор ошибок до правильного ответа в той же сессии и итог с приоритетами.
 *
 * Почему так (см. отчёт к изменению):
 *  - практика извлечения (retrieval practice) и распределённое повторение — самые полезные
 *    техники по обзору Dunlosky et al., 2013;
 *  - немедленная обратная связь с правильным ответом и пояснением;
 *  - оценка уверенности: ошибки, сделанные уверенно, после исправления запоминаются лучше
 *    (hypercorrection effect, Butterfield & Metcalfe), поэтому в итоге они показаны первыми;
 *  - ошибки и угаданные ответы возвращаются в конец очереди (successive relearning);
 *  - порядок вопросов и вариантов перемешивается, чтобы не запоминать «позицию» ответа.
 *
 * Зачёт (exam): без подсказок и повторов, можно отложить вопрос, время идёт и при закрытом окне.
 * Этот файл вместе с training-quiz-core.js встраивается в самостоятельную страницу теста
 * (training-quiz-export.js), поэтому новые импорты нужно добавить и в её заготовку.
 */

import { activateModalFocus, deactivateModalFocus } from '../ui/modals-manager.js';
import { isReducedMotion } from '../utils/motion-pref.js';
import { readJsonSetting, removeSetting, writeJsonSetting } from '../services/settings-store.js';
import { listenKeys, pushEscape } from '../services/hotkeys.js';
import { escapeHtml as esc } from '../utils/text.js';
import { answerText, gradeAnswer, typeOf } from './training-quiz-core.js';

/** @typedef {'sure' | 'unsure' | 'guess'} Confidence */

export const CONFIDENCE_LABELS = Object.freeze({ sure: 'Уверен', unsure: 'Сомневаюсь', guess: 'Наугад' });
export const PASS_THRESHOLD = 0.8;
/** Вопросы перемешаны, поэтому номер, записанный прямо в тексте, только сбивает. */
export const plainQuestion = (s) => String(s).replace(/^\s*\d{1,3}[.)]\s+(?=\S)/, '');
/** Сколько раз один вопрос может вернуться в очередь за сессию. */
const MAX_ATTEMPTS = 3;

/**
 * @param {number} n
 * @param {() => number} rng
 * @returns {number[]}
 */
export function shuffledIndices(n, rng = Math.random) {
    const a = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

const isPlayable = (q) => {
    if (!q) return false;
    if (typeOf(q) === 'text') return q.answers?.length > 0;
    if (typeOf(q) === 'match') return q.pairs?.length >= 2;
    return Array.isArray(q.options) && q.options.length >= 2;
};

/** Порядок показа. «Расставьте по порядку» никогда не показывается уже расставленным. */
function displayOrder(q, shuffle, rng) {
    const type = typeOf(q);
    if (type === 'text') return [];
    if (type === 'match') return shuffledIndices(q.pairs.length, rng);
    if (type !== 'order') return shuffle ? shuffledIndices(q.options.length, rng) : q.options.map((_, i) => i);
    const a = shuffledIndices(q.options.length, rng);
    return gradeAnswer(q, a) ? [...a.slice(1), a[0]] : a;
}

/**
 * @param {Array<object>} questions вопросы любых типов (training-quiz-core.js)
 * @param {{ shuffle?: boolean, take?: number, exam?: boolean, rng?: () => number, now?: number }} [opts]
 *        take — сколько случайных вопросов задать, 0 — все
 */
export function createQuizSession(
    questions,
    { shuffle = true, take = 0, exam = false, rng = Math.random, now = Date.now() } = {},
) {
    const list = (questions || []).filter(isPlayable);
    let order = shuffle ? shuffledIndices(list.length, rng) : list.map((_, i) => i);
    if (take > 0 && take < list.length) {
        order = shuffle
            ? order.slice(0, take)
            : shuffledIndices(list.length, rng).slice(0, take).sort((a, b) => a - b);
    }
    return {
        questions: list,
        exam,
        /** какие вопросы заданы: итог считается по ним */
        asked: [...order],
        /** порядок вариантов для каждого вопроса: display → исходный индекс */
        optionOrder: list.map((q) => displayOrder(q, shuffle, rng)),
        queue: order,
        pos: 0,
        /** @type {Record<number, { attempts: number, firstCorrect: boolean, firstConfidence: Confidence, firstResponse: unknown, finalCorrect: boolean }>} */
        results: {},
        startedAt: now,
        finishedAt: 0,
        last: null,
    };
}

export function currentQuestionIndex(s) {
    return s.pos < s.queue.length ? s.queue[s.pos] : -1;
}

export function isSessionDone(s) {
    return s.pos >= s.queue.length;
}

/**
 * Ответ на текущий вопрос.
 * @param {ReturnType<typeof createQuizSession>} s
 * @param {unknown} answer один ответ — индекс варианта в перемешанном порядке; остальные типы —
 *        ответ в исходных номерах (см. gradeAnswer)
 * @param {Confidence} confidence
 */
export function answerQuestion(s, answer, confidence = 'unsure') {
    const qi = currentQuestionIndex(s);
    if (qi < 0) return null;
    const q = s.questions[qi];
    const order = s.optionOrder[qi];
    const chosen = typeOf(q) === 'single' ? order[answer] : answer;
    const correct = gradeAnswer(q, chosen);
    const prev = s.results[qi];
    const r = prev || { attempts: 0, firstCorrect: correct, firstConfidence: confidence, firstResponse: chosen, finalCorrect: false };
    r.attempts += 1;
    r.finalCorrect = correct;
    s.results[qi] = r;
    // ошибка или угаданный ответ — вопрос вернётся в конец очереди (не больше MAX_ATTEMPTS раз)
    const requeue = !s.exam && (!correct || confidence === 'guess') && r.attempts < MAX_ATTEMPTS && !(correct && prev);
    if (requeue) s.queue.push(qi);
    s.last = { qi, chosen, correct, confidence, requeued: requeue, correctDisplayIdx: order.indexOf(q.correctIndex) };
    return s.last;
}

export function nextQuestion(s, now = Date.now()) {
    s.pos += 1;
    s.last = null;
    if (isSessionDone(s) && !s.finishedAt) s.finishedAt = now;
}

/** Отложить вопрос: он вернётся после остальных. Единственный оставшийся отложить нельзя. */
export function postponeQuestion(s) {
    if (s.pos >= s.queue.length - 1) return false;
    s.queue.push(...s.queue.splice(s.pos, 1));
    return true;
}

/** Время вышло: вопросы без ответа остаются без ответа. */
export function endSession(s, now = Date.now()) {
    s.pos = s.queue.length;
    s.last = null;
    s.finishedAt = now;
}

/**
 * Итог: оценка по первой попытке (честная мера знания), списки для разбора.
 * @param {ReturnType<typeof createQuizSession>} s
 * @param {number} [threshold]
 */
export function summarizeQuizSession(s, threshold = PASS_THRESHOLD) {
    const total = s.asked.length;
    let firstTry = 0;
    const confidentWrong = [];
    const wrong = [];
    const lucky = [];
    const skipped = [];
    let sureCount = 0;
    let sureCorrect = 0;
    for (const qi of [...s.asked].sort((a, b) => a - b)) {
        const r = s.results[qi];
        if (!r) {
            if (isSessionDone(s)) skipped.push(qi);
            continue;
        }
        if (r.firstConfidence === 'sure') {
            sureCount++;
            if (r.firstCorrect) sureCorrect++;
        }
        if (r.firstCorrect && r.firstConfidence !== 'guess') firstTry++;
        else if (r.firstCorrect) lucky.push(qi);
        else if (r.firstConfidence === 'sure') confidentWrong.push(qi);
        else wrong.push(qi);
    }
    const score = total ? firstTry / total : 0;
    return {
        total,
        firstTry,
        score,
        passed: total > 0 && score >= threshold,
        confidentWrong,
        wrong,
        lucky,
        skipped,
        /** точность уверенных ответов — «калибровка»: насколько можно доверять своему «знаю» */
        sureAccuracy: sureCount ? sureCorrect / sureCount : null,
        durationMs: Math.max(0, (s.finishedAt || Date.now()) - s.startedAt),
    };
}

/** Вопросы, которые стоит повторить (уверенные ошибки первыми). */
export function missedQuestions(s) {
    const sum = summarizeQuizSession(s);
    return [...sum.confidentWrong, ...sum.wrong, ...sum.skipped, ...sum.lucky].map((qi) => s.questions[qi]);
}

// ---------------------------------------------------------------------------
// Незаконченный тест: место и ответы хранятся в браузере, сами вопросы — нет.
// ---------------------------------------------------------------------------
export const SAVE_PREFIX = 'trainingQuiz.v1.';

/** Отпечаток вопросов: изменённый тест нельзя продолжать со старыми ответами. */
function signature(questions) {
    let x = 5381;
    const text = JSON.stringify(questions.map((q) => (typeOf(q) === 'single' ? [q.question, q.options, q.correctIndex] : [q.question, q.type, q.options || q.answers || q.pairs, q.correct])));
    for (let i = 0; i < text.length; i++) x = ((x * 33) ^ text.charCodeAt(i)) >>> 0;
    return `${questions.length}.${x.toString(36)}`;
}

export function saveQuizSession(key, s, now = Date.now()) {
    const { optionOrder, queue, results, asked, exam } = s;
    const pos = s.pos + (s.last ? 1 : 0);
    // Не записалось — тест продолжается без запоминания места.
    writeJsonSetting(SAVE_PREFIX + key, {
        sig: signature(s.questions),
        optionOrder,
        queue,
        results,
        asked,
        pos,
        spent: now - s.startedAt,
        // В зачёте время не останавливается, поэтому нужен сам момент начала.
        ...(exam ? { exam, startedAt: s.startedAt } : {}),
    });
}

export function clearQuizSession(key) {
    removeSetting(SAVE_PREFIX + key);
}

/** Продолжить с того же места; null, если нечего продолжать или вопросы изменились. */
export function restoreQuizSession(key, questions, now = Date.now()) {
    try {
        const raw = readJsonSetting(SAVE_PREFIX + key);
        const fresh = createQuizSession(questions, { shuffle: false, now });
        if (!raw || raw.sig !== signature(fresh.questions) || !(raw.pos > 0 || raw.exam)) return null;
        return {
            ...fresh,
            optionOrder: raw.optionOrder,
            queue: raw.queue,
            results: raw.results,
            asked: raw.asked || fresh.asked,
            exam: !!raw.exam,
            pos: raw.pos,
            startedAt: Number(raw.startedAt) || now - (Number(raw.spent) || 0),
        };
    } catch {
        return null;
    }
}

/** Сколько вопросов уже отвечено в незаконченном тесте (0 — не начат). */
export const answeredInSaved = (key, questions) =>
    Object.keys(restoreQuizSession(key, questions)?.results || {}).length;

/** Начат ли тест: в зачёте время идёт ещё до первого ответа. */
export const isQuizStarted = (key, questions) => !!restoreQuizSession(key, questions);

// ---------------------------------------------------------------------------
// Интерфейс
// ---------------------------------------------------------------------------
const MODAL_ID = 'trainingQuizSessionModal';

function fmtDuration(ms) {
    const sec = Math.round(ms / 1000);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m ? `${m} мин ${s} с` : `${s} с`;
}

/**
 * Поле ответа для вопроса любого типа.
 * @param {object} q
 * @param {number[]} order display → исходный номер
 * @param {(ready: boolean) => void} onChange ответ готов (можно отправлять)
 */
function createAnswerInput(q, order, onChange) {
    const type = typeOf(q);
    /** @type {HTMLElement} */
    let root;
    const all = (sel) => [...root.querySelectorAll(sel)];
    if (type === 'text') {
        const value = () => root.querySelector('.tq-input').value.trim();
        return {
            hint: 'Напишите ответ. Регистр и точка в конце не важны.',
            html: '<input type="text" class="tq-input" maxlength="500" autocomplete="off" aria-labelledby="tqQ">',
            mount: (el) => {
                root = el;
                el.querySelector('.tq-input').addEventListener('input', () => onChange(!!value()));
            },
            read: () => value() || null,
            lock: (res) => {
                const f = root.querySelector('.tq-input');
                f.disabled = true;
                f.classList.add(res.correct ? 'is-correct' : 'is-wrong');
            },
        };
    }
    if (type === 'match') {
        return {
            hint: 'Подберите пару к каждой строке.',
            html: `<div class="tq-match">${q.pairs
                .map(
                    ([left], i) => `<label class="tq-match-row"><span>${esc(left)}</span><select data-pair="${i}" class="tq-input">
<option value="">Выберите…</option>${order.map((o) => `<option value="${o}">${esc(q.pairs[o][1])}</option>`).join('')}</select></label>`,
                )
                .join('')}</div>`,
            mount: (el) => {
                root = el;
                el.querySelector('.tq-match').addEventListener('change', () =>
                    onChange(all('select').every((x) => x.value !== '')),
                );
            },
            read: () => {
                const v = all('select').map((x) => x.value);
                return v.every((x) => x !== '') ? v.map(Number) : null;
            },
            lock: () =>
                all('select').forEach((x, i) => {
                    x.disabled = true;
                    x.classList.add(q.pairs[Number(x.value)][1] === q.pairs[i][1] ? 'is-correct' : 'is-wrong');
                }),
        };
    }
    if (type === 'order') {
        const now = [...order];
        const draw = (focus) => {
            const box = root.querySelector('.tq-order');
            box.innerHTML = now
                .map(
                    (o, i) => `<li draggable="true" data-at="${i}"><span class="tq-order-n">${i + 1}</span><span class="tq-order-text">${esc(q.options[o])}</span>
<button type="button" class="tq-icon-btn" data-move="-1" aria-label="Выше: ${esc(q.options[o])}" ${i ? '' : 'disabled'}><i class="fas fa-chevron-up" aria-hidden="true"></i></button>
<button type="button" class="tq-icon-btn" data-move="1" aria-label="Ниже: ${esc(q.options[o])}" ${i < now.length - 1 ? '' : 'disabled'}><i class="fas fa-chevron-down" aria-hidden="true"></i></button></li>`,
                )
                .join('');
            if (focus) {
                const li = box.children[focus.at];
                (li.querySelector(`[data-move="${focus.by}"]:not(:disabled)`) || li.querySelector('button:not(:disabled)'))?.focus();
            }
        };
        const move = (from, to, by) => {
            if (to < 0 || to >= now.length || from === to) return;
            now.splice(to, 0, ...now.splice(from, 1));
            draw(by && { at: to, by });
        };
        let locked = false;
        return {
            hint: 'Расставьте по порядку: стрелками или перетаскиванием.',
            html: '<ol class="tq-order"></ol>',
            mount: (el) => {
                root = el;
                draw();
                const box = el.querySelector('.tq-order');
                let from = -1;
                const at = (e) => Number(e.target.closest?.('[data-at]')?.dataset.at ?? -1);
                box.addEventListener('click', (e) => {
                    const b = e.target.closest('[data-move]');
                    if (b) move(at(e), at(e) + Number(b.dataset.move), b.dataset.move);
                });
                box.addEventListener('dragstart', (e) => {
                    from = at(e);
                    if (locked) e.preventDefault();
                    else e.dataTransfer?.setData('text/plain', String(from));
                });
                box.addEventListener('dragover', (e) => from >= 0 && e.preventDefault());
                box.addEventListener('drop', (e) => {
                    e.preventDefault();
                    if (from >= 0 && at(e) >= 0) move(from, at(e));
                    from = -1;
                });
                box.addEventListener('dragend', () => (from = -1));
                onChange(true);
            },
            read: () => [...now],
            lock: () => {
                locked = true;
                all('.tq-order li').forEach((li, i) =>
                    li.classList.add(q.options[now[i]] === q.options[i] ? 'is-correct' : 'is-wrong'),
                );
                all('.tq-order button').forEach((b) => (b.disabled = true));
            },
        };
    }
    const multi = type === 'multi';
    const picked = new Set();
    return {
        hint: multi ? 'Отметьте все верные ответы.' : '',
        html: `<div class="tq-options" role="${multi ? 'group' : 'radiogroup'}" aria-labelledby="tqQ">
    ${order.map((orig, di) => `<button type="button" role="${multi ? 'checkbox' : 'radio'}" aria-checked="false" class="tq-opt" data-opt="${di}"><kbd>${di + 1}</kbd><span>${esc(q.options[orig])}</span></button>`).join('')}
  </div>`,
        mount: (el) => {
            root = el;
            el.querySelector('.tq-options').addEventListener('click', (e) => {
                const b = e.target.closest('.tq-opt');
                if (!b || b.disabled) return;
                const di = Number(b.dataset.opt);
                if (!multi) picked.clear();
                if (multi && picked.has(di)) picked.delete(di);
                else picked.add(di);
                all('.tq-opt').forEach((x, i) => x.setAttribute('aria-checked', String(picked.has(i))));
                onChange(picked.size > 0);
            });
        },
        read: () => {
            if (!picked.size) return null;
            return multi ? [...picked].map((di) => order[di]).sort((a, b) => a - b) : [...picked][0];
        },
        lock: () =>
            all('.tq-opt').forEach((b, di) => {
                b.disabled = true;
                const right = multi ? q.correct.includes(order[di]) : order[di] === q.correctIndex;
                if (right) b.classList.add('is-correct');
                else if (picked.has(di)) b.classList.add('is-wrong');
            }),
    };
}

/**
 * Открыть тренажёр.
 * @param {{
 *   title: string,
 *   subtitle?: string,
 *   questions: Array<object>, // вопросы любых типов
 *   threshold?: number,
 *   rules?: import('./training-quiz-core.js').DEFAULT_RULES, // правила теста наставника
 *   noRestart?: () => boolean, // попытки кончились: пройти заново нельзя
 *   share?: { name: string, code: (name: string, sum: object, session: object) => string, copy: (code: string) => Promise<boolean>, save: (code: string, name: string) => void }, // результат для наставника
 *   saveKey?: string, // запоминать место: закрытый тест продолжится с того же вопроса
 *   onFinish?: (summary: ReturnType<typeof summarizeQuizSession>, session: ReturnType<typeof createQuizSession>, partial: boolean) => void | Promise<void>, // partial — повтор одних ошибок: за весь тест не считается
 *   onClose?: () => void,
 *   onAddCards?: (missed: Array<object>) => void | Promise<void>,
 * }} cfg
 */
export function openQuizSession(cfg) {
    const threshold = cfg.threshold ?? PASS_THRESHOLD;
    const rules = cfg.rules || {};
    const exam = rules.mode === 'exam';
    const minutes = exam ? rules.minutes || 0 : 0;
    const reveal = !exam || rules.showAnswers !== false;
    const make = (questions, all = true) =>
        createQuizSession(questions, { exam, shuffle: rules.shuffle !== false, take: all ? rules.take || 0 : 0 });
    let session = (cfg.saveKey && restoreQuizSession(cfg.saveKey, cfg.questions)) || make(cfg.questions);
    let partial = false;
    const remember = () => cfg.saveKey && !partial && saveQuizSession(cfg.saveKey, session);
    if (!session.questions.length) return null;
    /** @type {{ html: string, mount: (el: HTMLElement) => void, read: () => unknown, lock: (res: object) => void }} */
    let input = null;
    let clock = 0;
    let reported = false;
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    document.getElementById(MODAL_ID)?.remove();
    const modal = document.createElement('div');
    modal.id = MODAL_ID;
    modal.className = 'tq-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'tqTitle');
    modal.innerHTML = `<div class="tq-shell">
  <header class="tq-head">
    <div class="tq-head-text"><h2 id="tqTitle" class="tq-title">${esc(cfg.title)}</h2><p class="tq-sub" data-role="counter"></p></div>
    <p class="tq-clock" data-role="clock" role="timer" hidden></p>
    <button type="button" class="tq-icon-btn" data-tq="close" aria-label="Закрыть тест"><i class="fas fa-times" aria-hidden="true"></i></button>
  </header>
  <div class="tq-progress" aria-hidden="true"><span data-role="bar"></span></div>
  <main class="tq-body" data-role="body" tabindex="-1"></main>
</div>`;
    document.body.appendChild(modal);
    document.body.classList.add('overflow-hidden', 'modal-open');
    activateModalFocus(modal);
    if (!isReducedMotion()) modal.classList.add('tq-anim');

    const body = /** @type {HTMLElement} */ (modal.querySelector('[data-role="body"]'));
    const bar = /** @type {HTMLElement} */ (modal.querySelector('[data-role="bar"]'));
    const counter = /** @type {HTMLElement} */ (modal.querySelector('[data-role="counter"]'));

    function close() {
        clearInterval(clock);
        offKeys();
        offEscape();
        deactivateModalFocus(modal);
        modal.remove();
        if (!document.querySelector('[role="dialog"][aria-modal="true"]:not(.hidden)')) document.body.classList.remove('overflow-hidden', 'modal-open');
        prevFocus?.focus?.();
        cfg.onClose?.();
    }

    function updateProgress() {
        const total = session.asked.length;
        const pos = Math.min(session.pos + (session.last ? 1 : 0), session.queue.length);
        bar.style.width = `${Math.round((pos / Math.max(1, session.queue.length)) * 100)}%`;
        if (isSessionDone(session)) {
            counter.textContent = 'Итог';
            return;
        }
        const repeats = session.queue.length - total;
        const left = session.queue.length - pos;
        counter.textContent = session.pos < total ? `Вопрос ${session.pos + 1} из ${total}` : `Повтор ошибок · осталось ${left}`;
        if (session.pos < total && repeats > 0) counter.textContent += ` · вернутся на повтор: ${repeats}`;
    }

    const leftMs = () => session.startedAt + minutes * 60000 - Date.now();

    function tick() {
        const el = modal.querySelector('[data-role="clock"]');
        if (!minutes || isSessionDone(session)) {
            clearInterval(clock);
            el.hidden = true;
            return;
        }
        const sec = Math.max(0, Math.ceil(leftMs() / 1000));
        el.hidden = false;
        el.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
        el.classList.toggle('is-low', sec <= 60);
        if (sec > 0) return;
        endSession(session);
        renderSummary(true);
    }

    function renderQuestion() {
        const qi = currentQuestionIndex(session);
        const q = session.questions[qi];
        const isRepeat = (session.results[qi]?.attempts || 0) > 0;
        input = createAnswerInput(q, session.optionOrder[qi], (ready) => {
            const conf = body.querySelector('[data-role="conf"]');
            if (conf) conf.hidden = !ready;
        });
        const later = exam && session.pos < session.queue.length - 1;
        body.innerHTML = `<section class="tq-card" aria-live="polite">
  ${isRepeat ? '<p class="tq-chip tq-chip--repeat"><i class="fas fa-rotate-left" aria-hidden="true"></i> Повтор вопроса</p>' : ''}
  <h3 class="tq-question" id="tqQ">${esc(plainQuestion(q.question))}</h3>
  ${q.image ? `<img class="tq-image" src="${esc(q.image)}" alt="Иллюстрация к вопросу">` : ''}
  ${input.hint ? `<p class="tq-confidence-label">${esc(input.hint)}</p>` : ''}
  ${input.html}
  ${
      exam
          ? `<div class="tq-actions">
    ${later ? '<button type="button" class="tq-btn" data-tq="later">Вернуться позже</button>' : ''}
    <span data-role="conf" hidden><button type="button" class="tq-btn tq-btn--primary" data-conf="unsure">Ответить <kbd>Enter</kbd></button></span>
  </div>`
          : `<div class="tq-confidence" data-role="conf" hidden>
    <p class="tq-confidence-label">Насколько вы уверены?</p>
    <div class="tq-confidence-btns">
      <button type="button" class="tq-btn tq-btn--primary" data-conf="sure">Уверен <kbd>Enter</kbd></button>
      <button type="button" class="tq-btn" data-conf="unsure">Сомневаюсь</button>
      <button type="button" class="tq-btn" data-conf="guess">Наугад</button>
    </div>
  </div>`
  }
</section>`;
        input.mount(body);
        updateProgress();
        body.scrollTop = 0;
        body.querySelector('.tq-opt, .tq-input, .tq-order button:not(:disabled), .tq-match select')?.focus();
    }

    function submit(confidence) {
        const answer = input?.read();
        if (answer === null || answer === undefined || session.last || isSessionDone(session)) return;
        const res = answerQuestion(session, answer, confidence);
        remember();
        if (exam) return advance();
        const q = session.questions[res.qi];
        input.lock(res);
        const conf = body.querySelector('[data-role="conf"]');
        if (conf) conf.remove();
        let head;
        let tone;
        if (res.correct && confidence === 'guess') {
            head = 'Верно, но наугад — вопрос вернётся в конце, чтобы закрепить.';
            tone = 'info';
        } else if (res.correct) {
            head = confidence === 'sure' ? 'Верно!' : 'Верно — теперь можно быть увереннее.';
            tone = 'good';
        } else if (confidence === 'sure') {
            head = 'Уверенная ошибка. Разберите ответ: такие исправления запоминаются лучше всего.';
            tone = 'bad';
        } else {
            head = 'Неверно.';
            tone = 'bad';
        }
        const right = answerText(q);
        const expl = q.explanation ? `<p class="tq-expl">${esc(q.explanation)}</p>` : '';
        const tail = !res.correct ? `<p class="tq-right">Правильный ответ: <b>${esc(right.includes('\n') ? `\n${right}` : right)}</b></p>` : '';
        const again = res.requeued && !res.correct ? '<p class="tq-note">Вопрос вернётся в конце теста.</p>' : '';
        body.querySelector('.tq-card')?.insertAdjacentHTML(
            'beforeend',
            `<div class="tq-feedback tq-feedback--${tone}" role="status"><p class="tq-feedback-head"><i class="fas ${tone === 'good' ? 'fa-circle-check' : tone === 'bad' ? 'fa-circle-xmark' : 'fa-circle-info'}" aria-hidden="true"></i> ${esc(head)}</p>${tail}${expl}${again}</div>
<div class="tq-actions"><button type="button" class="tq-btn tq-btn--primary" data-tq="next">${session.pos + 1 >= session.queue.length ? 'Показать итог' : 'Дальше'} <kbd>Enter</kbd></button></div>`,
        );
        updateProgress();
        /** @type {HTMLElement | null} */ (body.querySelector('[data-tq="next"]'))?.focus();
    }

    function list(title, qis, cls) {
        if (!qis.length) return '';
        return `<section class="tq-review ${cls}"><h4>${esc(title)} <span>${qis.length}</span></h4><ol>${qis
            .map((qi) => {
                const q = session.questions[qi];
                return `<li><p class="tq-review-q">${esc(plainQuestion(q.question))}</p><p class="tq-review-a"><i class="fas fa-check" aria-hidden="true"></i> ${esc(answerText(q))}</p>${q.explanation ? `<p class="tq-review-e">${esc(q.explanation)}</p>` : ''}</li>`;
            })
            .join('')}</ol></section>`;
    }

    const reviews = (sum) =>
        [
            list('Уверенные ошибки — разберите в первую очередь', sum.confidentWrong, 'is-priority'),
            list('Ошибки', sum.wrong, ''),
            list('Без ответа', sum.skipped, ''),
            list('Угаданные ответы', sum.lucky, 'is-muted'),
        ].join('');

    /** Результат для наставника: код для переписки или файл. */
    const shareBlock = () => `<section class="tq-share" data-role="share">
    <h4>Отправьте результат наставнику</h4>
    <div class="tq-share-row">
      <input type="text" class="tq-input" data-role="student" maxlength="80" placeholder="Ваше имя" aria-label="Ваше имя" value="${esc(cfg.share.name || '')}">
      <button type="button" class="tq-btn tq-btn--primary" data-tq="copy">Скопировать код</button>
      <button type="button" class="tq-btn" data-tq="save">Сохранить файлом</button>
    </div>
    <p class="tq-note" data-role="share-note" role="status">Вставьте код в сообщение наставнику. В нём имя, ответы и время.</p>
  </section>`;

    async function share(how) {
        const field = /** @type {HTMLInputElement} */ (body.querySelector('[data-role="student"]'));
        const note = body.querySelector('[data-role="share-note"]');
        const name = field.value.trim();
        if (!name) {
            note.textContent = 'Напишите имя, чтобы наставник понял, чей это результат.';
            field.focus();
            return;
        }
        const code = cfg.share.code(name, finished.sum, finished.session);
        if (how === 'save') {
            cfg.share.save(code, name);
            note.textContent = 'Файл сохранён. Отправьте его наставнику.';
            return;
        }
        const ok = await cfg.share.copy(code);
        note.textContent = ok
            ? 'Код скопирован. Вставьте его в сообщение наставнику.'
            : 'Скопировать не получилось. Сохраните результат файлом.';
    }

    /** Итог всего теста: повтор одних ошибок его не заменяет. */
    let finished = null;

    function renderSummary(timeIsUp = false) {
        const sum = summarizeQuizSession(session, threshold);
        const pct = Math.round(sum.score * 100);
        const missed = sum.confidentWrong.length + sum.wrong.length + sum.skipped.length + sum.lucky.length;
        if (!partial) finished = { sum, session };
        // Сначала учесть попытку: от этого зависит, можно ли пройти заново.
        if (!reported) {
            reported = true;
            if (cfg.saveKey && !partial) clearQuizSession(cfg.saveKey);
            Promise.resolve(cfg.onFinish?.(sum, session, partial)).catch((e) => console.error('[training-quiz] onFinish', e));
        }
        const again = !cfg.noRestart?.();
        const calib =
            sum.sureAccuracy == null || exam
                ? ''
                : `<div class="tq-stat"><b>${Math.round(sum.sureAccuracy * 100)}%</b><span>верных среди ответов «уверен»</span></div>`;
        body.innerHTML = `<section class="tq-card tq-summary">
  <div class="tq-ring ${sum.passed ? 'is-pass' : 'is-fail'}" style="--p:${pct}" role="img" aria-label="Результат ${pct}%"><span>${pct}%</span></div>
  <h3 class="tq-summary-title">${partial ? 'Повтор закончен' : sum.passed ? 'Тест пройден' : 'Пока не пройден'}</h3>
  <p class="tq-summary-sub">${sum.firstTry} из ${sum.total} ${exam ? 'верно' : '— с первого раза и не наугад'}. Порог — ${Math.round(threshold * 100)}%.${timeIsUp ? ' Время вышло.' : ''}</p>
  <div class="tq-stats">
    <div class="tq-stat"><b>${fmtDuration(sum.durationMs)}</b><span>время</span></div>
    ${calib}
    <div class="tq-stat"><b>${missed}</b><span>${missed ? 'стоит повторить' : 'ошибок нет'}</span></div>
  </div>
  ${cfg.share && !partial ? shareBlock() : ''}
  ${!reveal ? '<p class="tq-note">Верные ответы покажет наставник.</p>' : ''}
  ${reveal ? reviews(sum) : ''}
  <div class="tq-actions tq-actions--summary">
    ${missed && reveal && cfg.onAddCards ? `<button type="button" class="tq-btn" data-tq="cards"><i class="fas fa-layer-group" aria-hidden="true"></i> В карточки повторения (${missed})</button>` : ''}
    ${missed && !exam ? '<button type="button" class="tq-btn" data-tq="missed"><i class="fas fa-crosshairs" aria-hidden="true"></i> Только ошибки</button>' : ''}
    ${again ? '<button type="button" class="tq-btn" data-tq="restart"><i class="fas fa-rotate" aria-hidden="true"></i> Пройти заново</button>' : ''}
    <button type="button" class="tq-btn tq-btn--primary" data-tq="close">Готово</button>
  </div>
</section>`;
        updateProgress();
        bar.style.width = '100%';
        /** @type {HTMLElement | null} */ (body.querySelector('[data-tq="close"]'))?.focus();
        tick();
    }

    function restart(questions, onlyMissed = false) {
        partial = partial || onlyMissed;
        session = make(questions, !onlyMissed);
        if (cfg.saveKey && !partial) clearQuizSession(cfg.saveKey);
        reported = false;
        begin();
    }

    /** Показать вопрос; в зачёте на время начало запоминается сразу. */
    function begin() {
        clearInterval(clock);
        if (minutes) {
            remember();
            clock = setInterval(tick, 1000);
            tick();
        }
        if (isSessionDone(session)) {
            if (!body.querySelector('.tq-summary')) renderSummary();
        } else renderQuestion();
    }

    function advance() {
        nextQuestion(session);
        if (isSessionDone(session)) renderSummary();
        else renderQuestion();
    }

    modal.addEventListener('click', (e) => {
        const t = e.target instanceof Element ? e.target : null;
        if (!t) return;
        if (t === modal) return; // клик по подложке не закрывает — чтобы не потерять прогресс
        const conf = t.closest('[data-conf]');
        if (conf) return submit(/** @type {Confidence} */ (conf.getAttribute('data-conf')));
        const act = t.closest('[data-tq]');
        if (!act) return;
        const a = act.getAttribute('data-tq');
        if (a === 'close') return close();
        if (a === 'next') return advance();
        if (a === 'copy' || a === 'save') return void share(a);
        if (a === 'later') {
            postponeQuestion(session);
            remember();
            return renderQuestion();
        }
        if (a === 'restart') {
            partial = false;
            return restart(cfg.questions);
        }
        if (a === 'missed') return restart(missedQuestions(session), true);
        if (a === 'cards' && cfg.onAddCards) {
            act.setAttribute('disabled', '');
            Promise.resolve(cfg.onAddCards(missedQuestions(session))).catch((err) => console.error('[training-quiz] cards', err));
        }
    });

    function onKey(e) {
        if (!document.body.contains(modal)) return offKeys();
        if (isSessionDone(session)) return;
        const tag = e.target instanceof Element ? e.target.tagName : '';
        // В поле ответа действует только Enter; список открывается своими клавишами.
        if (tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && e.key !== 'Enter')) return;
        if (session.last) {
            if (e.key === 'Enter') {
                e.preventDefault();
                advance();
            }
            return;
        }
        if (/^[1-9]$/.test(e.key)) {
            const opt = /** @type {HTMLElement | null} */ (body.querySelector(`[data-opt="${Number(e.key) - 1}"]`));
            if (opt) {
                e.preventDefault();
                opt.click();
                opt.focus();
            }
            return;
        }
        if (e.key === 'Enter' && input.read() !== null && !(e.target instanceof Element && e.target.closest('[data-conf], [data-tq], [data-move], [role="checkbox"][aria-checked="false"]'))) {
            e.preventDefault();
            submit(exam ? 'unsure' : 'sure');
        }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target instanceof Element && e.target.closest('.tq-opt')) {
            const opts = [...body.querySelectorAll('.tq-opt')];
            const i = opts.indexOf(e.target.closest('.tq-opt'));
            const n = opts[(i + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length];
            /** @type {HTMLElement} */ (n).focus();
            e.preventDefault();
        }
    }
    const offKeys = listenKeys(onKey, { phase: 'capture' });
    const offEscape = pushEscape(close, { element: modal });

    begin();
    return { close, get session() { return session; } };
}
