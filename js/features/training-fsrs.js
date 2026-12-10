'use strict';

/**
 * FSRS-6 (Free Spaced Repetition Scheduler) — чистые функции без DOM и БД.
 *
 * Модель памяти DSR: у карточки есть стабильность S (через сколько дней вероятность
 * вспомнить упадёт до 90 %), сложность D (1..10) и извлекаемость R (вероятность вспомнить
 * сейчас). После каждой оценки S и D пересчитываются, а следующий показ назначается так,
 * чтобы в момент показа R равнялась желаемой удерживаемости (по умолчанию 90 %).
 *
 * Формулы и 21 параметр по умолчанию сверены с эталонной реализацией py-fsrs (scheduler.py)
 * и описанием алгоритма в wiki open-spaced-repetition/awesome-fsrs («The Algorithm», FSRS-6).
 * Оценки: 1 — Заново, 2 — Сложно, 3 — Хорошо, 4 — Легко.
 */

export const FSRS6_DEFAULT_W = Object.freeze([
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);

export const S_MIN = 0.001;
export const MAX_INTERVAL_DAYS = 36500;
export const DEFAULT_RETENTION = 0.9;
const DAY_MS = 86400000;

/** @typedef {1|2|3|4} FsrsRating */
/** @typedef {{ stability: number, difficulty: number }} FsrsMemory */

/** @param {string} grade */
export function gradeToRating(grade) {
    switch (grade) {
        case 'again':
            return 1;
        case 'hard':
            return 2;
        case 'easy':
            return 4;
        default:
            return 3;
    }
}

/** @param {readonly number[]} w */
export function decayOf(w = FSRS6_DEFAULT_W) {
    return -w[20];
}

/** FACTOR = 0.9^(1/DECAY) − 1: при t = S извлекаемость ровно 90 %. */
export function factorOf(w = FSRS6_DEFAULT_W) {
    return Math.pow(0.9, 1 / decayOf(w)) - 1;
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Кривая забывания: R(t, S) = (1 + FACTOR·t/S)^DECAY.
 * @param {number} elapsedDays
 * @param {number} stability
 */
export function forgettingCurve(elapsedDays, stability, w = FSRS6_DEFAULT_W) {
    const t = Math.max(0, Number(elapsedDays) || 0);
    const s = Math.max(S_MIN, Number(stability) || S_MIN);
    return Math.pow(1 + (factorOf(w) * t) / s, decayOf(w));
}

/**
 * Интервал до показа, при котором R опустится до желаемой удерживаемости r.
 * I = S/FACTOR · (r^(1/DECAY) − 1), округление, не меньше 1 дня.
 */
export function nextIntervalDays(
    stability,
    desiredRetention = DEFAULT_RETENTION,
    maxInterval = MAX_INTERVAL_DAYS,
    w = FSRS6_DEFAULT_W,
) {
    const r = clamp(Number(desiredRetention) || DEFAULT_RETENTION, 0.7, 0.99);
    const ivl = (stability / factorOf(w)) * (Math.pow(r, 1 / decayOf(w)) - 1);
    return clamp(Math.round(ivl), 1, maxInterval);
}

/** @param {FsrsRating} rating */
export function initialStability(rating, w = FSRS6_DEFAULT_W) {
    return Math.max(S_MIN, w[rating - 1]);
}

/**
 * D0(G) = w4 − e^(w5·(G−1)) + 1.
 * @param {FsrsRating} rating
 * @param {boolean} [doClamp]
 */
export function initialDifficulty(rating, doClamp = true, w = FSRS6_DEFAULT_W) {
    const d = w[4] - Math.exp(w[5] * (rating - 1)) + 1;
    return doClamp ? clamp(d, 1, 10) : d;
}

/**
 * Сложность после оценки: линейное затухание к 10 и возврат к среднему (D0(Легко)).
 * @param {number} difficulty
 * @param {FsrsRating} rating
 */
export function nextDifficulty(difficulty, rating, w = FSRS6_DEFAULT_W) {
    const delta = -w[6] * (rating - 3);
    const damped = difficulty + ((10 - difficulty) * delta) / 9;
    const reverted = w[7] * initialDifficulty(4, false, w) + (1 - w[7]) * damped;
    return clamp(reverted, 1, 10);
}

/** Стабильность после успешного вспоминания (Сложно/Хорошо/Легко). */
export function nextRecallStability(difficulty, stability, retrievability, rating, w = FSRS6_DEFAULT_W) {
    const hard = rating === 2 ? w[15] : 1;
    const easy = rating === 4 ? w[16] : 1;
    return (
        stability *
        (1 +
            Math.exp(w[8]) *
                (11 - difficulty) *
                Math.pow(stability, -w[9]) *
                (Math.exp((1 - retrievability) * w[10]) - 1) *
                hard *
                easy)
    );
}

/** Стабильность после забывания («Заново»): не может вырасти выше прежней. */
export function nextForgetStability(difficulty, stability, retrievability, w = FSRS6_DEFAULT_W) {
    const longTerm =
        w[11] *
        Math.pow(difficulty, -w[12]) *
        (Math.pow(stability + 1, w[13]) - 1) *
        Math.exp((1 - retrievability) * w[14]);
    const shortTerm = stability / Math.exp(w[17] * w[18]);
    return Math.min(longTerm, shortTerm);
}

/** Повтор в тот же день: краткосрочная стабильность; «Хорошо»/«Легко» её не уменьшают. */
export function nextShortTermStability(stability, rating, w = FSRS6_DEFAULT_W) {
    let inc = Math.exp(w[17] * (rating - 3 + w[18])) * Math.pow(stability, -w[19]);
    if (rating >= 3) inc = Math.max(inc, 1);
    return stability * inc;
}

/**
 * Новое состояние памяти после оценки.
 * @param {FsrsMemory | null} memory null — карточка видится впервые
 * @param {FsrsRating} rating
 * @param {number} elapsedDays дни с прошлого показа (дробные)
 * @returns {FsrsMemory}
 */
export function fsrsStep(memory, rating, elapsedDays, w = FSRS6_DEFAULT_W) {
    if (!memory) {
        return { stability: initialStability(rating, w), difficulty: initialDifficulty(rating, true, w) };
    }
    const { stability: s, difficulty: d } = memory;
    let stability;
    if (elapsedDays < 1) {
        stability = nextShortTermStability(s, rating, w);
    } else {
        const r = forgettingCurve(elapsedDays, s, w);
        stability =
            rating === 1 ? nextForgetStability(d, s, r, w) : nextRecallStability(d, s, r, rating, w);
    }
    return { stability: Math.max(S_MIN, stability), difficulty: nextDifficulty(d, rating, w) };
}

/**
 * Состояние памяти карточки. Карточки, накопленные под SM-2, переводятся без потери истории:
 * интервал SM-2 был рассчитан примерно на 90 % удержания → S ≈ интервал; лёгкость (ease)
 * 2,5 соответствует средней сложности 5, минимальная 1,3 — сложности 10.
 * @param {object} card
 * @returns {FsrsMemory | null}
 */
export function memoryOf(card) {
    if (!card || typeof card !== 'object') return null;
    const s = Number(card.stability);
    const d = Number(card.difficulty);
    if (Number.isFinite(s) && s > 0 && Number.isFinite(d)) {
        return { stability: s, difficulty: clamp(d, 1, 10) };
    }
    const reviewed = Boolean(card.lastReviewedAt) || Number(card.repetitions) > 0;
    if (!reviewed) return null;
    const ef = Number(card.easeFactor);
    const difficulty = Number.isFinite(ef) ? clamp(5 - ((ef - 2.5) * 5) / 1.2, 1, 10) : 5;
    const ivl = Number(card.intervalDays);
    const stability =
        Number(card.repetitions) > 0 && Number.isFinite(ivl) && ivl > 0 ? ivl : initialStability(1);
    return { stability, difficulty };
}

/**
 * Вероятность вспомнить карточку сейчас (0..1) либо null для новой.
 * @param {object} card
 * @param {number} now
 */
export function retrievabilityOf(card, now) {
    const mem = memoryOf(card);
    if (!mem) return null;
    const last = toMs(card.lastReviewedAt);
    if (!Number.isFinite(last)) {
        // Нет даты прошлого показа: оцениваем по сроку — в срок R ≈ целевой.
        const due = Number(card.dueAt);
        if (!Number.isFinite(due)) return DEFAULT_RETENTION;
        const overdue = Math.max(0, (now - due) / DAY_MS);
        return forgettingCurve(mem.stability + overdue, mem.stability);
    }
    return forgettingCurve(Math.max(0, (now - last) / DAY_MS), mem.stability);
}

/** @param {unknown} v */
export function toMs(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && v) return Date.parse(v);
    return NaN;
}

/**
 * Детерминированный «разброс» интервала (как fuzz в py-fsrs): карточки, выученные в один день,
 * не сваливаются в один и тот же день повторения. Зерно — id карточки и номер повторения,
 * поэтому подсказка на кнопке и фактический срок совпадают.
 */
const FUZZ_RANGES = [
    { start: 2.5, end: 7, factor: 0.15 },
    { start: 7, end: 20, factor: 0.1 },
    { start: 20, end: Infinity, factor: 0.05 },
];

export function fuzzRange(intervalDays, maxInterval = MAX_INTERVAL_DAYS) {
    let delta = 1;
    for (const r of FUZZ_RANGES) {
        delta += r.factor * Math.max(Math.min(intervalDays, r.end) - r.start, 0);
    }
    let lo = Math.max(2, Math.round(intervalDays - delta));
    const hi = Math.min(Math.round(intervalDays + delta), maxInterval);
    lo = Math.min(lo, hi);
    return { lo, hi };
}

function hash01(seed) {
    let h = 0x811c9dc5;
    const s = String(seed);
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
    return (h >>> 0) / 4294967296;
}

export function fuzzInterval(intervalDays, seed, maxInterval = MAX_INTERVAL_DAYS) {
    if (intervalDays < 2.5 || seed == null) return intervalDays;
    const { lo, hi } = fuzzRange(intervalDays, maxInterval);
    return Math.floor(hash01(seed) * (hi - lo + 1)) + lo;
}

/**
 * Желаемая удерживаемость из пользовательского множителя интервала (обратная совместимость):
 * множитель k к интервалу FSRS эквивалентен r = (1 + k·FACTOR)^DECAY; k = 1 → 90 %.
 * @param {number} scale
 */
export function retentionFromScale(scale, w = FSRS6_DEFAULT_W) {
    const k = Number(scale);
    if (!Number.isFinite(k) || k <= 0) return DEFAULT_RETENTION;
    return clamp(Math.pow(1 + k * factorOf(w), decayOf(w)), 0.7, 0.99);
}

/** Обратное: во сколько раз интервал при удерживаемости r длиннее интервала при 90 %. */
export function scaleFromRetention(retention, w = FSRS6_DEFAULT_W) {
    const r = clamp(Number(retention) || DEFAULT_RETENTION, 0.7, 0.99);
    return (Math.pow(r, 1 / decayOf(w)) - 1) / factorOf(w);
}
