/**
 * Вопросы тестов: типы, проверка ответа, текст верного ответа и код результата.
 * Без импортов и без DOM: этот же файл целиком встраивается в самостоятельную страницу теста
 * (training-quiz-export.js), поэтому ответ проверяется одинаково в приложении и вне его.
 *
 * Типы (нет поля type — один верный, как во всех прежних тестах):
 *   single { options, correctIndex }   один верный ответ
 *   multi  { options, correct: [i] }   несколько верных
 *   text   { answers: [строка] }       ответ пишет ученик, подходит любой из вариантов
 *   order  { options }                 расставить по порядку (options — верный порядок)
 *   match  { pairs: [[слева, справа]] } соединить пары
 */

export const QUESTION_TYPES = Object.freeze({
    single: 'Один ответ',
    multi: 'Несколько ответов',
    text: 'Свой ответ',
    order: 'По порядку',
    match: 'Пары',
});

const MAX_TEXT = 2000;
const MAX_ITEMS = 12;
const MAX_IMAGE = 3_000_000;
const IMAGE_RE = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i;

export const typeOf = (q) =>
    q && Object.prototype.hasOwnProperty.call(QUESTION_TYPES, q.type) ? q.type : 'single';

const line = (x, max = MAX_TEXT) =>
    String(x ?? '')
        .trim()
        .slice(0, max);
const lines = (x) =>
    (Array.isArray(x) ? x : [])
        .map((v) => line(v))
        .filter(Boolean)
        .slice(0, MAX_ITEMS);

/** Вопрос из файла или базы → проверенный вопрос; null — вопрос не дописан. */
export function normalizeQuestion(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = typeOf(raw);
    const question = line(raw.question);
    if (!question) return null;
    const out = { question };
    if (type === 'single' || type === 'multi') {
        const all = (Array.isArray(raw.options) ? raw.options : []).map((v) => line(v));
        const kept = all.map((v, i) => [v, i]).filter(([v]) => v);
        out.options = kept.map(([v]) => v).slice(0, MAX_ITEMS);
        if (out.options.length < 2) return null;
        if (type === 'single') {
            const i = Math.floor(Number(raw.correctIndex));
            // −1 — верный вариант ещё не отмечен; угадывать его нельзя.
            if (i < 0) return null;
            out.correctIndex = Math.max(
                0,
                Math.min(out.options.length - 1, Number.isFinite(i) ? i : 0),
            );
        } else {
            const right = new Set((Array.isArray(raw.correct) ? raw.correct : []).map(Number));
            out.correct = kept
                .slice(0, MAX_ITEMS)
                .map(([, i], at) => (right.has(i) ? at : -1))
                .filter((i) => i >= 0);
            if (!out.correct.length) return null;
        }
    } else if (type === 'text') {
        out.answers = lines(raw.answers);
        if (!out.answers.length) return null;
    } else if (type === 'order') {
        out.options = lines(raw.options);
        if (out.options.length < 2) return null;
    } else {
        out.pairs = (Array.isArray(raw.pairs) ? raw.pairs : [])
            .map((p) => [line(p?.[0]), line(p?.[1])])
            .filter(([a, b]) => a && b)
            .slice(0, MAX_ITEMS);
        if (out.pairs.length < 2) return null;
    }
    if (type !== 'single') out.type = type;
    const explanation = line(raw.explanation);
    if (explanation) out.explanation = explanation;
    if (/^[\w-]{4,40}$/.test(String(raw.id || ''))) out.id = String(raw.id);
    if (typeof raw.image === 'string' && raw.image.length < MAX_IMAGE && IMAGE_RE.test(raw.image))
        out.image = raw.image;
    return out;
}

/** Короткий отпечаток строки (djb2). */
export function hash(text) {
    let x = 5381;
    for (let i = 0; i < text.length; i++) x = ((x * 33) ^ text.charCodeAt(i)) >>> 0;
    return x.toString(36);
}

/** Чем вопрос узнаётся в результатах: свой id переживает правку текста. */
export const questionKey = (q) =>
    q.id || hash(JSON.stringify([q.question, q.options || q.answers || q.pairs]));

/** «Ответ» и « ответ. », «ё» и «е», «1 000,50» и «1000.5» — одно и то же. */
export function normalizeAnswer(value) {
    const s = String(value ?? '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[«»"“”„'`]/g, '')
        .replace(/[–—−]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[.,;:!?]+$/, '')
        .trim();
    // Ведущие нули — часть кода («01»), поэтому такие записи числами не считаются.
    return /^-?(0|[1-9][\d ]*)([.,]\d+)?$/.test(s)
        ? String(Number(s.replace(/ /g, '').replace(',', '.')))
        : s;
}

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Верен ли ответ. response: single — номер варианта, multi — номера, text — строка,
 * order — номера пунктов в порядке ученика, match — для каждой левой части номер правой.
 */
export function gradeAnswer(q, response) {
    switch (typeOf(q)) {
        case 'multi':
            return (
                Array.isArray(response) &&
                sameList(
                    [...new Set(response)].sort((a, b) => a - b),
                    [...q.correct].sort((a, b) => a - b),
                )
            );
        case 'text': {
            const given = normalizeAnswer(response);
            return !!given && q.answers.some((a) => normalizeAnswer(a) === given);
        }
        case 'order':
            return (
                Array.isArray(response) &&
                sameList(
                    response.map((i) => q.options[i]),
                    q.options,
                )
            );
        case 'match':
            return (
                Array.isArray(response) &&
                q.pairs.every(([, right], i) => q.pairs[response[i]]?.[1] === right)
            );
        default:
            return response === q.correctIndex;
    }
}

const numbered = (list) => list.map((x, i) => `${i + 1}. ${x}`).join('\n');

/** Верный ответ словами. */
export function answerText(q) {
    switch (typeOf(q)) {
        case 'multi':
            return q.correct.map((i) => q.options[i]).join('; ');
        case 'text':
            return q.answers[0];
        case 'order':
            return numbered(q.options);
        case 'match':
            return q.pairs.map(([a, b]) => `${a} — ${b}`).join('\n');
        default:
            return q.options?.[q.correctIndex] ?? '';
    }
}

/** Ответ ученика словами; пустая строка — ответа не было. */
export function responseText(q, response) {
    if (response === null || response === undefined) return '';
    switch (typeOf(q)) {
        case 'multi':
            return (Array.isArray(response) ? response : [])
                .map((i) => q.options[i])
                .filter(Boolean)
                .join('; ');
        case 'text':
            return String(response);
        case 'order':
            return numbered(
                (Array.isArray(response) ? response : []).map((i) => q.options[i]).filter(Boolean),
            );
        case 'match':
            return q.pairs.map(([a], i) => `${a} — ${q.pairs[response?.[i]]?.[1] ?? '…'}`).join('\n');
        default:
            return q.options?.[response] ?? '';
    }
}

// ---------------------------------------------------------------------------
// Правила теста
// ---------------------------------------------------------------------------
export const DEFAULT_RULES = Object.freeze({
    /** practice — разбор после каждого ответа; exam — без подсказок, итог в конце */
    mode: 'practice',
    /** сколько процентов верных нужно */
    threshold: 80,
    /** минут на весь тест, 0 — без ограничения */
    minutes: 0,
    /** сколько случайных вопросов показать, 0 — все */
    take: 0,
    shuffle: true,
    /** сколько раз можно пройти, 0 — сколько угодно */
    attempts: 0,
    /** показать верные ответы в итоге (для зачёта) */
    showAnswers: true,
});

const whole = (x, min, max, or) => {
    const n = Math.round(Number(x));
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : or;
};

export function normalizeRules(raw) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const d = DEFAULT_RULES;
    return {
        mode: o.mode === 'exam' ? 'exam' : 'practice',
        threshold: whole(o.threshold ?? d.threshold, 10, 100, d.threshold),
        minutes: whole(o.minutes ?? 0, 0, 600, 0),
        take: whole(o.take ?? 0, 0, 500, 0),
        shuffle: o.shuffle !== false,
        attempts: whole(o.attempts ?? 0, 0, 50, 0),
        showAnswers: o.showAnswers !== false,
    };
}

export const isDefaultRules = (rules) =>
    Object.keys(DEFAULT_RULES).every((k) => rules[k] === DEFAULT_RULES[k]);

// ---------------------------------------------------------------------------
// Код результата: ученик копирует строку, наставник вставляет её в журнал
// ---------------------------------------------------------------------------
const CODE_PREFIX = 'COP1.';
const CONFIDENCE = ['sure', 'unsure', 'guess'];

/** Запись о прохождении. session и sum — из training-quiz-session.js. */
/** Номер зависит только от самой попытки: отправленный дважды результат не задвоится. */
export function buildResult({ pack, session, sum, student }) {
    const now = session.finishedAt || Date.now();
    const ask = session.asked || session.questions.map((_, i) => i);
    return {
        id: `res-${hash(`${pack.id}|${session.startedAt}|${JSON.stringify(session.results)}`)}${now.toString(36)}`,
        packId: pack.sourceId || pack.id,
        title: pack.title,
        student: line(student, 80),
        at: new Date(now).toISOString(),
        ms: sum.durationMs,
        score: Math.round(sum.score * 100),
        passed: sum.passed,
        mode: pack.rules?.mode === 'exam' ? 'exam' : 'practice',
        answers: ask.map((qi) => {
            const r = session.results[qi];
            const given = r ? r.firstResponse : null;
            return {
                q: questionKey(session.questions[qi]),
                ok: !!r?.firstCorrect && r.firstConfidence !== 'guess',
                sure: r ? r.firstConfidence : null,
                given: typeof given === 'string' ? given.slice(0, 200) : (given ?? null),
            };
        }),
    };
}

const toBase64Url = (text) => {
    let bin = '';
    for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromBase64Url = (text) =>
    new TextDecoder('utf-8', { fatal: true }).decode(
        Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
    );

export function encodeResult(r) {
    const body = toBase64Url(
        JSON.stringify([
            r.id,
            r.packId,
            r.title,
            r.student,
            r.at,
            r.ms,
            r.score,
            r.passed ? 1 : 0,
            r.mode === 'exam' ? 1 : 0,
            r.answers.map((a) => [a.q, a.ok ? 1 : 0, CONFIDENCE.indexOf(a.sure), a.given]),
        ]),
    );
    return `${CODE_PREFIX}${body}.${hash(body)}`;
}

/** Проверенная запись результата (из кода, файла или базы) или null. */
export function normalizeResult(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = line(raw.id, 80);
    const student = line(raw.student, 80);
    const at = new Date(raw.at);
    if (!/^res-[\w-]+$/.test(id) || !student || Number.isNaN(at.getTime())) return null;
    const index = (x) => Number.isInteger(x) && x >= 0 && x < MAX_ITEMS;
    return {
        id,
        packId: line(raw.packId, 120),
        title: line(raw.title, 500) || 'Тест',
        student,
        at: at.toISOString(),
        ms: Math.max(0, Number(raw.ms) || 0),
        score: whole(raw.score, 0, 100, 0),
        passed: !!raw.passed,
        mode: raw.mode === 'exam' ? 'exam' : 'practice',
        answers: (Array.isArray(raw.answers) ? raw.answers : [])
            .slice(0, 500)
            .filter((a) => a && a.q)
            .map((a) => ({
                q: line(a.q, 40),
                ok: !!a.ok,
                sure: CONFIDENCE.includes(a.sure) ? a.sure : null,
                given:
                    typeof a.given === 'string'
                        ? a.given.slice(0, 200)
                        : Array.isArray(a.given)
                          ? a.given.filter(index).slice(0, MAX_ITEMS)
                          : index(a.given)
                            ? a.given
                            : null,
            })),
    };
}

/**
 * Найти коды результатов в любом тексте: мессенджеры добавляют имя, время и переносы строк.
 * @returns {{ results: object[], damaged: number }}
 */
export function decodeResults(text) {
    const results = [];
    let damaged = 0;
    for (const part of String(text || '')
        .split(CODE_PREFIX)
        .slice(1)) {
        const m = /^([\w\s-]+?)\s*\.\s*([a-z0-9]{1,7})/.exec(part);
        const body = m?.[1].replace(/\s+/g, '');
        let r = null;
        if (body && hash(body) === m[2]) {
            try {
                const a = JSON.parse(fromBase64Url(body));
                r = normalizeResult({
                    id: a[0],
                    packId: a[1],
                    title: a[2],
                    student: a[3],
                    at: a[4],
                    ms: a[5],
                    score: a[6],
                    passed: a[7],
                    mode: a[8] ? 'exam' : 'practice',
                    answers: a[9].map(([q, ok, sure, given]) => ({
                        q,
                        ok,
                        sure: CONFIDENCE[sure],
                        given,
                    })),
                });
            } catch {
                r = null;
            }
        }
        if (r) results.push(r);
        else damaged += 1;
    }
    return { results, damaged };
}
