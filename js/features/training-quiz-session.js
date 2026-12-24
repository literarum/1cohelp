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
 */

import { activateModalFocus, deactivateModalFocus } from '../ui/modals-manager.js';
import { isReducedMotion } from '../utils/motion-pref.js';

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

/**
 * @param {Array<{ question: string, options: string[], correctIndex: number, explanation?: string }>} questions
 * @param {{ shuffle?: boolean, rng?: () => number, now?: number }} [opts]
 */
export function createQuizSession(questions, { shuffle = true, rng = Math.random, now = Date.now() } = {}) {
    const list = (questions || []).filter((q) => q && Array.isArray(q.options) && q.options.length >= 2);
    const order = shuffle ? shuffledIndices(list.length, rng) : list.map((_, i) => i);
    return {
        questions: list,
        /** порядок вариантов для каждого вопроса: display → исходный индекс */
        optionOrder: list.map((q) => (shuffle ? shuffledIndices(q.options.length, rng) : q.options.map((_, i) => i))),
        queue: order,
        pos: 0,
        /** @type {Record<number, { attempts: number, firstCorrect: boolean, firstConfidence: Confidence, finalCorrect: boolean }>} */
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
 * @param {number} displayIdx индекс варианта в перемешанном порядке
 * @param {Confidence} confidence
 */
export function answerQuestion(s, displayIdx, confidence = 'unsure') {
    const qi = currentQuestionIndex(s);
    if (qi < 0) return null;
    const q = s.questions[qi];
    const order = s.optionOrder[qi];
    const chosen = order[displayIdx];
    const correct = chosen === q.correctIndex;
    const prev = s.results[qi];
    const r = prev || { attempts: 0, firstCorrect: correct, firstConfidence: confidence, finalCorrect: false };
    r.attempts += 1;
    r.finalCorrect = correct;
    s.results[qi] = r;
    // ошибка или угаданный ответ — вопрос вернётся в конец очереди (не больше MAX_ATTEMPTS раз)
    const requeue = (!correct || confidence === 'guess') && r.attempts < MAX_ATTEMPTS && !(correct && prev);
    if (requeue) s.queue.push(qi);
    s.last = { qi, chosen, correct, confidence, requeued: requeue, correctDisplayIdx: order.indexOf(q.correctIndex) };
    return s.last;
}

export function nextQuestion(s, now = Date.now()) {
    s.pos += 1;
    s.last = null;
    if (isSessionDone(s) && !s.finishedAt) s.finishedAt = now;
}

/**
 * Итог: оценка по первой попытке (честная мера знания), списки для разбора.
 * @param {ReturnType<typeof createQuizSession>} s
 * @param {number} [threshold]
 */
export function summarizeQuizSession(s, threshold = PASS_THRESHOLD) {
    const total = s.questions.length;
    let firstTry = 0;
    const confidentWrong = [];
    const wrong = [];
    const lucky = [];
    let sureCount = 0;
    let sureCorrect = 0;
    for (let qi = 0; qi < total; qi++) {
        const r = s.results[qi];
        if (!r) continue;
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
        /** точность уверенных ответов — «калибровка»: насколько можно доверять своему «знаю» */
        sureAccuracy: sureCount ? sureCorrect / sureCount : null,
        durationMs: Math.max(0, (s.finishedAt || Date.now()) - s.startedAt),
    };
}

/** Вопросы, которые стоит повторить (уверенные ошибки первыми). */
export function missedQuestions(s) {
    const sum = summarizeQuizSession(s);
    return [...sum.confidentWrong, ...sum.wrong, ...sum.lucky].map((qi) => s.questions[qi]);
}

// ---------------------------------------------------------------------------
// Незаконченный тест: место и ответы хранятся в браузере, сами вопросы — нет.
// ---------------------------------------------------------------------------
const SAVE_PREFIX = 'trainingQuiz.v1.';

/** Отпечаток вопросов: изменённый тест нельзя продолжать со старыми ответами. */
function signature(questions) {
    let x = 5381;
    const text = JSON.stringify(questions.map((q) => [q.question, q.options, q.correctIndex]));
    for (let i = 0; i < text.length; i++) x = ((x * 33) ^ text.charCodeAt(i)) >>> 0;
    return `${questions.length}.${x.toString(36)}`;
}

export function saveQuizSession(key, s, now = Date.now()) {
    const { optionOrder, queue, results } = s;
    const pos = s.pos + (s.last ? 1 : 0);
    try {
        localStorage.setItem(
            SAVE_PREFIX + key,
            JSON.stringify({ sig: signature(s.questions), optionOrder, queue, results, pos, spent: now - s.startedAt }),
        );
    } catch {
        // хранилище недоступно или заполнено — тест продолжается без запоминания места
    }
}

export function clearQuizSession(key) {
    try {
        localStorage.removeItem(SAVE_PREFIX + key);
    } catch {
        /* хранилище недоступно */
    }
}

/** Продолжить с того же места; null, если нечего продолжать или вопросы изменились. */
export function restoreQuizSession(key, questions, now = Date.now()) {
    try {
        const raw = JSON.parse(localStorage.getItem(SAVE_PREFIX + key) || 'null');
        const fresh = createQuizSession(questions, { shuffle: false, now });
        if (!raw || raw.sig !== signature(fresh.questions) || !(raw.pos > 0)) return null;
        return {
            ...fresh,
            optionOrder: raw.optionOrder,
            queue: raw.queue,
            results: raw.results,
            pos: raw.pos,
            startedAt: now - (Number(raw.spent) || 0),
        };
    } catch {
        return null;
    }
}

/** Сколько вопросов уже отвечено в незаконченном тесте (0 — не начат). */
export const answeredInSaved = (key, questions) =>
    Object.keys(restoreQuizSession(key, questions)?.results || {}).length;

// ---------------------------------------------------------------------------
// Интерфейс
// ---------------------------------------------------------------------------
const MODAL_ID = 'trainingQuizSessionModal';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function fmtDuration(ms) {
    const sec = Math.round(ms / 1000);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m ? `${m} мин ${s} с` : `${s} с`;
}

/**
 * Открыть тренажёр.
 * @param {{
 *   title: string,
 *   subtitle?: string,
 *   questions: Array<{ question: string, options: string[], correctIndex: number, explanation?: string }>,
 *   threshold?: number,
 *   saveKey?: string, // запоминать место: закрытый тест продолжится с того же вопроса
 *   onFinish?: (summary: ReturnType<typeof summarizeQuizSession>, session: ReturnType<typeof createQuizSession>, partial: boolean) => void | Promise<void>, // partial — повтор одних ошибок: за весь тест не считается
 *   onClose?: () => void,
 *   onAddCards?: (missed: Array<{ question: string, options: string[], correctIndex: number, explanation?: string }>) => void | Promise<void>,
 * }} cfg
 */
export function openQuizSession(cfg) {
    const threshold = cfg.threshold ?? PASS_THRESHOLD;
    let session =
        (cfg.saveKey && restoreQuizSession(cfg.saveKey, cfg.questions)) || createQuizSession(cfg.questions);
    let partial = false;
    const remember = () => cfg.saveKey && !partial && saveQuizSession(cfg.saveKey, session);
    if (!session.questions.length) return null;
    let selected = -1;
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
        document.removeEventListener('keydown', onKey, true);
        deactivateModalFocus(modal);
        modal.remove();
        if (!document.querySelector('[role="dialog"][aria-modal="true"]:not(.hidden)')) document.body.classList.remove('overflow-hidden', 'modal-open');
        prevFocus?.focus?.();
        cfg.onClose?.();
    }

    function updateProgress() {
        const total = session.questions.length;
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

    function renderQuestion() {
        selected = -1;
        const qi = currentQuestionIndex(session);
        const q = session.questions[qi];
        const order = session.optionOrder[qi];
        const isRepeat = (session.results[qi]?.attempts || 0) > 0;
        body.innerHTML = `<section class="tq-card" aria-live="polite">
  ${isRepeat ? '<p class="tq-chip tq-chip--repeat"><i class="fas fa-rotate-left" aria-hidden="true"></i> Повтор вопроса</p>' : ''}
  <h3 class="tq-question" id="tqQ">${esc(plainQuestion(q.question))}</h3>
  <div class="tq-options" role="radiogroup" aria-labelledby="tqQ">
    ${order.map((orig, di) => `<button type="button" role="radio" aria-checked="false" class="tq-opt" data-opt="${di}"><kbd>${di + 1}</kbd><span>${esc(q.options[orig])}</span></button>`).join('')}
  </div>
  <div class="tq-confidence" data-role="conf" hidden>
    <p class="tq-confidence-label">Насколько вы уверены?</p>
    <div class="tq-confidence-btns">
      <button type="button" class="tq-btn tq-btn--primary" data-conf="sure">Уверен <kbd>Enter</kbd></button>
      <button type="button" class="tq-btn" data-conf="unsure">Сомневаюсь</button>
      <button type="button" class="tq-btn" data-conf="guess">Наугад</button>
    </div>
  </div>
</section>`;
        updateProgress();
        body.querySelector('.tq-opt')?.focus();
    }

    function select(di) {
        selected = di;
        body.querySelectorAll('.tq-opt').forEach((b) => b.setAttribute('aria-checked', String(Number(b.getAttribute('data-opt')) === di)));
        const conf = body.querySelector('[data-role="conf"]');
        if (conf) conf.hidden = false;
    }

    function submit(confidence) {
        if (selected < 0 || session.last) return;
        const res = answerQuestion(session, selected, confidence);
        remember();
        const q = session.questions[res.qi];
        body.querySelectorAll('.tq-opt').forEach((b) => {
            const di = Number(b.getAttribute('data-opt'));
            b.disabled = true;
            if (di === res.correctDisplayIdx) b.classList.add('is-correct');
            else if (di === selected) b.classList.add('is-wrong');
        });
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
        const right = q.options[q.correctIndex];
        const expl = q.explanation ? `<p class="tq-expl">${esc(q.explanation)}</p>` : '';
        const tail = !res.correct ? `<p class="tq-right">Правильный ответ: <b>${esc(right)}</b></p>` : '';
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
                return `<li><p class="tq-review-q">${esc(plainQuestion(q.question))}</p><p class="tq-review-a"><i class="fas fa-check" aria-hidden="true"></i> ${esc(q.options[q.correctIndex])}</p>${q.explanation ? `<p class="tq-review-e">${esc(q.explanation)}</p>` : ''}</li>`;
            })
            .join('')}</ol></section>`;
    }

    function renderSummary() {
        const sum = summarizeQuizSession(session, threshold);
        const pct = Math.round(sum.score * 100);
        const missed = sum.confidentWrong.length + sum.wrong.length + sum.lucky.length;
        const calib =
            sum.sureAccuracy == null
                ? ''
                : `<div class="tq-stat"><b>${Math.round(sum.sureAccuracy * 100)}%</b><span>верных среди ответов «уверен»</span></div>`;
        body.innerHTML = `<section class="tq-card tq-summary">
  <div class="tq-ring ${sum.passed ? 'is-pass' : 'is-fail'}" style="--p:${pct}" role="img" aria-label="Результат ${pct}%"><span>${pct}%</span></div>
  <h3 class="tq-summary-title">${partial ? 'Повтор закончен' : sum.passed ? 'Тест пройден' : 'Пока не пройден'}</h3>
  <p class="tq-summary-sub">${sum.firstTry} из ${sum.total} — с первого раза и не наугад. Порог — ${Math.round(threshold * 100)}%.</p>
  <div class="tq-stats">
    <div class="tq-stat"><b>${fmtDuration(sum.durationMs)}</b><span>время</span></div>
    ${calib}
    <div class="tq-stat"><b>${missed}</b><span>${missed ? 'стоит повторить' : 'ошибок нет'}</span></div>
  </div>
  ${list('Уверенные ошибки — разберите в первую очередь', sum.confidentWrong, 'is-priority')}
  ${list('Ошибки', sum.wrong, '')}
  ${list('Угаданные ответы', sum.lucky, 'is-muted')}
  <div class="tq-actions tq-actions--summary">
    ${missed && cfg.onAddCards ? `<button type="button" class="tq-btn" data-tq="cards"><i class="fas fa-layer-group" aria-hidden="true"></i> В карточки повторения (${missed})</button>` : ''}
    ${missed ? '<button type="button" class="tq-btn" data-tq="missed"><i class="fas fa-crosshairs" aria-hidden="true"></i> Только ошибки</button>' : ''}
    <button type="button" class="tq-btn" data-tq="restart"><i class="fas fa-rotate" aria-hidden="true"></i> Пройти заново</button>
    <button type="button" class="tq-btn tq-btn--primary" data-tq="close">Готово</button>
  </div>
</section>`;
        updateProgress();
        bar.style.width = '100%';
        /** @type {HTMLElement | null} */ (body.querySelector('.tq-btn--primary'))?.focus();
        if (!reported) {
            reported = true;
            if (cfg.saveKey && !partial) clearQuizSession(cfg.saveKey);
            Promise.resolve(cfg.onFinish?.(sum, session, partial)).catch((e) => console.error('[training-quiz] onFinish', e));
        }
    }

    function restart(questions, onlyMissed = false) {
        partial = partial || onlyMissed;
        session = createQuizSession(questions);
        if (cfg.saveKey && !partial) clearQuizSession(cfg.saveKey);
        reported = false;
        renderQuestion();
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
        const opt = t.closest('[data-opt]');
        if (opt && !session.last) return select(Number(opt.getAttribute('data-opt')));
        const conf = t.closest('[data-conf]');
        if (conf) return submit(/** @type {Confidence} */ (conf.getAttribute('data-conf')));
        const act = t.closest('[data-tq]');
        if (!act) return;
        const a = act.getAttribute('data-tq');
        if (a === 'close') return close();
        if (a === 'next') return advance();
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
        if (!document.body.contains(modal)) return document.removeEventListener('keydown', onKey, true);
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            return close();
        }
        const tag = e.target instanceof Element ? e.target.tagName : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (isSessionDone(session)) return;
        if (session.last) {
            if (e.key === 'Enter') {
                e.preventDefault();
                advance();
            }
            return;
        }
        if (/^[1-9]$/.test(e.key)) {
            const di = Number(e.key) - 1;
            const qi = currentQuestionIndex(session);
            if (di < session.optionOrder[qi].length) {
                e.preventDefault();
                select(di);
                /** @type {HTMLElement | null} */ (body.querySelector(`[data-opt="${di}"]`))?.focus();
            }
            return;
        }
        if (e.key === 'Enter' && selected >= 0 && !(e.target instanceof Element && e.target.closest('[data-conf], [data-tq]'))) {
            e.preventDefault();
            submit('sure');
        }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target instanceof Element && e.target.closest('.tq-opt')) {
            const opts = [...body.querySelectorAll('.tq-opt')];
            const i = opts.indexOf(e.target.closest('.tq-opt'));
            const n = opts[(i + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length];
            /** @type {HTMLElement} */ (n).focus();
            e.preventDefault();
        }
    }
    document.addEventListener('keydown', onKey, true);

    if (isSessionDone(session)) renderSummary();
    else renderQuestion();
    return { close, get session() { return session; } };
}
