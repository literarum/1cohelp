'use strict';

/**
 * Автодополнение ответа: n-граммная языковая модель (до 4 слов контекста) с откатом
 * «stupid backoff» (Brants et al., 2007). Учится на формулировках из базы — ответах
 * оператора из переписок, шаблонах, регламентах, шагах алгоритмов — и предлагает
 * продолжение фразы серым текстом (Tab — принять), как предиктивный ввод в Mail/Notes.
 *
 * Модель маленькая и прозрачная: каждое предложение продолжения встречалось в базе;
 * если уверенности мало — подсказки нет (лучше промолчать, чем подсказать ерунду).
 */

import { fold } from '../../utils/text.js';

const ORDER = 5;
const BACKOFF = 0.4;
const KN_DISCOUNT = 0.75;
const CONTEXT_WEIGHT = 0.2;
const MAX_CONTEXTS = 180000;
const BOS = '\u0002';
const EOS = '\u0003';

const tokenize = (text) =>
    String(text ?? '').match(/[\p{L}\d]+(?:[-'][\p{L}\d]+)*|[.,!?;:…«»"()—-]/gu) || [];


/**
 * Счётчики продолжений одного контекста: как Map(слово → частота), но первые два слова — в
 * полях объекта (у большинства контекстов одно-два продолжения, а пустой Map занимает
 * вчетверо больше). С третьим словом превращается в обычный Map, порядок перебора тот же.
 */
export class SmallCounts {
    constructor() {
        this.k0 = undefined;
        this.v0 = 0;
        this.k1 = undefined;
        this.v1 = 0;
        this.m = null;
    }

    get size() {
        if (this.m) return this.m.size;
        return (this.k0 !== undefined) + (this.k1 !== undefined);
    }

    get(k) {
        if (this.m) return this.m.get(k);
        if (k === this.k0 && k !== undefined) return this.v0;
        if (k === this.k1 && k !== undefined) return this.v1;
        return undefined;
    }

    has(k) {
        return this.get(k) !== undefined;
    }

    set(k, v) {
        if (this.m) this.m.set(k, v);
        else if (this.k0 === undefined || this.k0 === k) {
            this.k0 = k;
            this.v0 = v;
        } else if (this.k1 === undefined || this.k1 === k) {
            this.k1 = k;
            this.v1 = v;
        } else {
            this.m = new Map([
                [this.k0, this.v0],
                [this.k1, this.v1],
                [k, v],
            ]);
            this.k0 = this.k1 = undefined;
        }
        return this;
    }

    *entries() {
        if (this.m) {
            yield* this.m;
            return;
        }
        if (this.k0 !== undefined) yield [this.k0, this.v0];
        if (this.k1 !== undefined) yield [this.k1, this.v1];
    }

    [Symbol.iterator]() {
        return this.entries();
    }

    *keys() {
        for (const [k] of this.entries()) yield k;
    }

    *values() {
        for (const [, v] of this.entries()) yield v;
    }
}

export class PhraseModel {
    constructor() {
        /** контекст (n-1 слов, через \u0001) → Map(следующее слово → частота) */
        this.next = new Map();
        /** слово → Map(написание → частота): для вывода «как писали» (ИНН, Вы, 1С). */
        this.surface = new Map();
        /** начало слова → самые частые слова (для дописывания текущего слова) */
        this.unigram = new Map();
        this.sentences = 0;
        /**
         * Счётчики продолжения для сглаживания Кнезера — Нея: (контекст без первого слова,
         * слово) → сколько разных слов стояло перед этой цепочкой. Ключ — `ctx\u0004w`.
         */
        this.cont = new Map();
        /** контекст → сумма счётчиков продолжения (знаменатель нижних порядков) */
        this.contTotal = new Map();
        /** контекст → число разных слов после него при подсчёте продолжений */
        this.contTypes = new Map();
        /** Сглаживание: 'sb' — stupid backoff, 'kn' — интерполированный Кнезер — Ней. */
        this.smoothing = 'sb';
    }

    /** @param {string} text */
    learn(text, weight = 1) {
        const parts = String(text ?? '')
            .split(/(?<=[.!?…])\s+|\n+/)
            .map((s) => s.trim())
            .filter((s) => s.length > 3);
        for (const sentence of parts) {
            const toks = tokenize(sentence);
            if (toks.length < 2 || toks.length > 80) continue;
            this.sentences++;
            const seq = [BOS, ...toks.map(fold), EOS];
            toks.forEach((t) => {
                const k = fold(t);
                let m = this.surface.get(k);
                if (!m) this.surface.set(k, (m = new SmallCounts()));
                m.set(t, (m.get(t) || 0) + weight);
                if (/^[\p{L}\d]/u.test(k)) this.unigram.set(k, (this.unigram.get(k) || 0) + weight);
            });
            for (let i = 1; i < seq.length; i++) {
                for (let n = 1; n < ORDER && i - n >= 0; n++) {
                    const ctx = seq.slice(i - n, i).join('\u0001');
                    let m = this.next.get(ctx);
                    if (!m) {
                        if (this.next.size >= MAX_CONTEXTS) continue;
                        this.next.set(ctx, (m = new SmallCounts()));
                    }
                    const fresh = !m.has(seq[i]);
                    m.set(seq[i], (m.get(seq[i]) || 0) + weight);
                    // Новая цепочка «u ctx w»: у «ctx w» без первого слова — ещё одно продолжение.
                    if (fresh && this.smoothing === 'kn')
                        this.countContinuation(seq.slice(i - n + 1, i), seq[i]);
                }
            }
        }
    }

    countContinuation(ctxWords, w) {
        const ctx = ctxWords.join('\u0001');
        const key = `${ctx}\u0004${w}`;
        const c = this.cont.get(key) || 0;
        if (!c && this.cont.size >= MAX_CONTEXTS * 4) return;
        this.cont.set(key, c + 1);
        this.contTotal.set(ctx, (this.contTotal.get(ctx) || 0) + 1);
        if (!c) this.contTypes.set(ctx, (this.contTypes.get(ctx) || 0) + 1);
    }

    /**
     * Интерполированный Кнезер — Ней (Chen & Goodman, 1998): у старшего порядка — частоты,
     * у младших — число разных контекстов, в которых слово продолжало цепочку. Слово,
     * которое часто встречается, но только после одного и того же («Астрал» в «Калуга
     * Астрал»), не становится продолжением для любого начала.
     */
    knDistribution(history) {
        const top = Math.min(ORDER - 1, history.length);
        // Кандидаты — слова после всех суффиксов контекста длиной ≥ 1.
        const cands = new Set();
        for (let n = top; n >= 1; n--) {
            const m = this.next.get(history.slice(-n).join('\u0001'));
            if (m) for (const w of m.keys()) cands.add(w);
        }
        const scores = new Map();
        for (const w of cands) scores.set(w, this.knProb(w, history, top));
        return scores;
    }

    /** Вероятность слова w после истории (интерполированный Кнезер — Ней). */
    knProb(w, history, top = Math.min(ORDER - 1, history.length)) {
        const base = this.contTotal.get('') || 1;
        // Словарь — все слова и знаки, которые модель встречала продолжением.
        const vocab = this.contTypes.get('') || 1;
        // Нулевой порядок: доля разных левых соседей слова, сглаженная равномерным.
        let p =
            Math.max((this.cont.get(`\u0004${w}`) || 0) - KN_DISCOUNT, 0) / base +
            ((KN_DISCOUNT * (this.contTypes.get('') || 0)) / base) * (1 / vocab);
        for (let n = 1; n <= top; n++) {
            const ctx = history.slice(-n).join('\u0001');
            let total;
            let c;
            let types;
            if (n === top) {
                const m = this.next.get(ctx);
                if (!m) continue;
                total = 0;
                for (const x of m.values()) total += x;
                c = m.get(w) || 0;
                types = m.size;
            } else {
                total = this.contTotal.get(ctx) || 0;
                if (!total) continue;
                c = this.cont.get(`${ctx}\u0004${w}`) || 0;
                types = this.contTypes.get(ctx) || 0;
            }
            p = Math.max(c - KN_DISCOUNT, 0) / total + ((KN_DISCOUNT * types) / total) * p;
        }
        return p;
    }

    /** Написание слова, как его чаще всего писали в базе. */
    display(k) {
        const m = this.surface.get(k);
        if (!m) return k;
        let best = k;
        let n = -1;
        for (const [s, c] of m) if (c > n) [best, n] = [s, c];
        return best;
    }

    /** Распределение следующего слова с откатом на более короткий контекст. */
    distribution(history, context = null) {
        const own = this.baseDistribution(history);
        if (!context?.sentences) return own;
        // Текущий контур (материалы обращения, заметки, набранный текст): если он знает этот
        // контекст хотя бы из двух слов — его продолжения получают долю CONTEXT_WEIGHT.
        const ctx = context.distribution(history);
        if (!ctx.size || !context.knows(history)) return own;
        const mixed = new Map();
        for (const [w, p] of own) mixed.set(w, (1 - CONTEXT_WEIGHT) * p);
        for (const [w, p] of ctx) mixed.set(w, (mixed.get(w) || 0) + CONTEXT_WEIGHT * p);
        return mixed;
    }

    /** Есть ли у модели контекст хотя бы из двух последних слов. */
    knows(history) {
        return history.length >= 2 && this.next.has(history.slice(-2).join('\u0001'));
    }

    baseDistribution(history) {
        if (this.smoothing === 'kn') return this.knDistribution(history);
        const scores = new Map();
        let factor = 1;
        for (let n = Math.min(ORDER - 1, history.length); n >= 1; n--) {
            const m = this.next.get(history.slice(-n).join('\u0001'));
            if (m) {
                let total = 0;
                for (const c of m.values()) total += c;
                for (const [w, c] of m) {
                    const p = (factor * c) / total;
                    if (!scores.has(w) || scores.get(w) < p) scores.set(w, p);
                }
                if (n >= 2 && total >= 3) break; // уверенный длинный контекст — короче не смотрим
            }
            factor *= BACKOFF;
        }
        return scores;
    }

    /**
     * Продолжение текста.
     * @param {string} text набранный текст (курсор в конце)
     * @param {{ maxWords?: number, minConfidence?: number }} [opts]
     * @returns {{ completion: string, confidence: number } | null}
     */
    suggest(text, opts = {}) {
        const maxWords = opts.maxWords ?? 6;
        const minConfidence = opts.minConfidence ?? 0.34;
        const context = opts.context || null;
        const src = String(text ?? '');
        if (!this.sentences || !src.trim()) return null;
        // Последнее предложение — контекст; незаконченное слово — дописать.
        const tail = src.split(/(?<=[.!?…])\s+|\n/).pop() || '';
        const partialMatch = /([\p{L}\d]+)$/u.exec(tail);
        const partial = partialMatch && !/\s$/.test(src) ? partialMatch[1] : '';
        const done = partial ? tail.slice(0, tail.length - partial.length) : tail;
        const history = [BOS, ...tokenize(done).map(fold)];
        let out = '';
        let confidence = 1;
        let words = 0;
        if (partial) {
            const p = fold(partial);
            const dist = this.distribution(history, context);
            let best = null;
            for (const [w, s] of dist)
                if (w.startsWith(p) && w !== p && (!best || s > best[1])) best = [w, s];
            if (!best && p.length >= 3) {
                // Нет в контексте — самое частое слово с таким началом.
                let n = 0;
                for (const [w, c] of this.unigram)
                    if (w.startsWith(p) && w !== p && c > n) [best, n] = [[w, 0.5], c];
                if (best && n < 3) best = null;
            }
            if (!best && !this.unigram.has(p)) return null;
            if (best) {
                const shown = this.display(best[0]);
                out = shown.slice(partial.length);
                if (shown.slice(0, partial.length).toLowerCase() !== partial.toLowerCase())
                    out = best[0].slice(p.length);
                confidence = Math.min(1, best[1] * 1.6);
                history.push(best[0]);
                words++;
            } else {
                // Слово уже дописано («Если останутся») — продолжаем со следующего.
                history.push(p);
            }
        }
        while (words < maxWords) {
            const dist = this.distribution(history, context);
            let best = null;
            let total = 0;
            for (const [w, s] of dist) {
                total += s;
                if (!best || s > best[1]) best = [w, s];
            }
            if (!best || best[0] === EOS || best[0] === BOS) break;
            const share = total ? best[1] / total : 0;
            const nextConfidence = confidence * Math.max(share, best[1]);
            if (nextConfidence < minConfidence) break;
            confidence = nextConfidence;
            const w = this.display(best[0]);
            // Прямая кавычка открывает или закрывает — видно по числу кавычек до неё
            // в этом же предложении (непарная кавычка выше по тексту не мешает).
            const before = tail + out;
            const inQuotes = (before.match(/"/g) || []).length % 2 === 1;
            const isPunct = /^[.,!?;:…»)]$/.test(w) || (w === '"' && inQuotes);
            const prevIsOpen = /[«(]$/.test(before) || (inQuotes && before.endsWith('"'));
            const glue = isPunct || prevIsOpen || (!out && /\s$/.test(src));
            out += glue ? w : ` ${w}`;
            history.push(best[0]);
            words++;
            if (/^[.!?…]$/.test(w)) break;
        }
        if (!out.trim()) return null;
        return { completion: out, confidence };
    }

    get size() {
        return this.next.size;
    }
}
