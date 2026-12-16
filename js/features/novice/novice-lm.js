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

const ORDER = 5;
const BACKOFF = 0.4;
const MAX_CONTEXTS = 180000;
const BOS = '\u0002';
const EOS = '\u0003';

const tokenize = (text) =>
    String(text ?? '').match(/[\p{L}\d]+(?:[-'][\p{L}\d]+)*|[.,!?;:…«»"()—-]/gu) || [];

const norm = (t) => t.toLowerCase().replace(/ё/g, 'е');

export class PhraseModel {
    constructor() {
        /** контекст (n-1 слов, через \u0001) → Map(следующее слово → частота) */
        this.next = new Map();
        /** слово → Map(написание → частота): для вывода «как писали» (ИНН, Вы, 1С). */
        this.surface = new Map();
        /** начало слова → самые частые слова (для дописывания текущего слова) */
        this.unigram = new Map();
        this.sentences = 0;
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
            const seq = [BOS, ...toks.map(norm), EOS];
            toks.forEach((t) => {
                const k = norm(t);
                let m = this.surface.get(k);
                if (!m) this.surface.set(k, (m = new Map()));
                m.set(t, (m.get(t) || 0) + weight);
                if (/^[\p{L}\d]/u.test(k)) this.unigram.set(k, (this.unigram.get(k) || 0) + weight);
            });
            for (let i = 1; i < seq.length; i++) {
                for (let n = 1; n < ORDER && i - n >= 0; n++) {
                    const ctx = seq.slice(i - n, i).join('\u0001');
                    let m = this.next.get(ctx);
                    if (!m) {
                        if (this.next.size >= MAX_CONTEXTS) continue;
                        this.next.set(ctx, (m = new Map()));
                    }
                    m.set(seq[i], (m.get(seq[i]) || 0) + weight);
                }
            }
        }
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
    distribution(history) {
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
        const src = String(text ?? '');
        if (!this.sentences || !src.trim()) return null;
        // Последнее предложение — контекст; незаконченное слово — дописать.
        const tail = src.split(/(?<=[.!?…])\s+|\n/).pop() || '';
        const partialMatch = /([\p{L}\d]+)$/u.exec(tail);
        const partial = partialMatch && !/\s$/.test(src) ? partialMatch[1] : '';
        const done = partial ? tail.slice(0, tail.length - partial.length) : tail;
        const history = [BOS, ...tokenize(done).map(norm)];
        let out = '';
        let confidence = 1;
        let words = 0;
        if (partial) {
            const p = norm(partial);
            const dist = this.distribution(history);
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
            const dist = this.distribution(history);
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
            const isPunct = /^[.,!?;:…»)]$/.test(w);
            const prevIsOpen = /[«(]$/.test(out) || (!out && /[«(]$/.test(src));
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
