'use strict';

/**
 * Правила ранжирования поверх слияния списков (RRF) — по образцу упорядоченных правил
 * Meilisearch: words → typo → proximity → attribute → exactness.
 *
 *  - words: для запроса из нескольких слов результат, где нашлись ВСЕ слова, выше результата,
 *    где нашлась часть (синоним из тезауруса засчитывается как найденное слово, поэтому
 *    «сменить пароль лк» не теряет «Смену пароля в личном кабинете»);
 *  - typo: совпадение с опечаткой слабее точного; бюджет — 1 опечатка для слов от 5 букв,
 *    2 — от 9 букв; первая буква должна совпасть (опечатка в ней — самая «дорогая»);
 *  - proximity: слова запроса рядом в тексте — сильнее, чем в разных концах;
 *  - attribute: совпадение в заголовке сильнее, чем в описании;
 *  - exactness: целое слово сильнее, чем его начало (последнее слово запроса — префикс:
 *    поиск по мере набора).
 * Внутри корзины «сколько слов нашлось» порядок задаёт исходная оценка, скорректированная
 * остальными правилами, — смысловая близость и BM25 не теряются.
 */

import { normalizeTextForIndex, stemWord } from './search-normalize.js';
import { relatedUnitsForKey } from './domain-thesaurus.js';

const STOP = new Set([
    'и', 'в', 'во', 'на', 'по', 'с', 'со', 'к', 'ко', 'для', 'при', 'из', 'у', 'о', 'об', 'от',
    'до', 'за', 'как', 'что', 'это', 'или', 'а', 'но', 'же', 'бы', 'ли', 'то', 'там', 'уже', 'ни',
    'мне', 'мой', 'моя', 'мои', 'не', 'нет', 'можно', 'нужно', 'надо', 'где', 'почему', 'когда',
]);

/** Ограниченное расстояние Дамерау — Левенштейна (OSA); > max — возвращает max + 1. */
export function boundedEditDistance(a, b, max) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const n = a.length;
    const m = b.length;
    let prev2 = null;
    let prev = Array.from({ length: m + 1 }, (_, j) => j);
    for (let i = 1; i <= n; i++) {
        const cur = [i];
        let rowMin = i;
        for (let j = 1; j <= m; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
            if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                v = Math.min(v, prev2[j - 2] + 1);
            }
            cur.push(v);
            if (v < rowMin) rowMin = v;
        }
        if (rowMin > max) return max + 1;
        prev2 = prev;
        prev = cur;
    }
    return prev[m];
}

function typoBudget(len) {
    if (len >= 9) return 2;
    if (len >= 5) return 1;
    return 0;
}

/**
 * Слова запроса: стемм, признак «последнее слово — префикс», синонимы из тезауруса.
 * @param {string} query
 */
export function queryTerms(query) {
    const words = normalizeTextForIndex(String(query || ''))
        .split(/[\s\-_]+/)
        .filter((w) => w && !STOP.has(w) && (w.length >= 2 || /\d/.test(w)));
    return words.map((w, i) => {
        const stem = stemWord(w) || w;
        const units = relatedUnitsForKey(stem).map((u) => u.stems);
        return { word: w, stem, prefix: i === words.length - 1, units };
    });
}

function tokenize(text) {
    return normalizeTextForIndex(String(text || ''))
        .split(/[\s\-_]+/)
        .filter(Boolean)
        .map((w) => ({ w, s: stemWord(w) || w }));
}

/**
 * Как слово запроса совпало с токеном: 0 — нет, иначе { typo, exact }.
 * @param {{word:string, stem:string, prefix:boolean}} term
 * @param {{w:string, s:string}} tok
 */
function matchToken(term, tok) {
    if (tok.w === term.word || tok.s === term.stem) return { typo: 0, exact: true };
    if (term.stem.length >= 3 && tok.s.startsWith(term.stem)) return { typo: 0, exact: false };
    if (term.prefix && term.word.length >= 2 && tok.w.startsWith(term.word)) return { typo: 0, exact: false };
    const budget = typoBudget(term.stem.length);
    if (budget && tok.s[0] === term.stem[0]) {
        const cut = tok.s.slice(0, term.stem.length + budget);
        const d = Math.min(
            boundedEditDistance(term.stem, tok.s, budget),
            boundedEditDistance(term.stem, cut.slice(0, term.stem.length), budget),
        );
        if (d <= budget) return { typo: d, exact: false };
    }
    return null;
}

/**
 * Насколько текст результата отвечает словам запроса.
 * @param {ReturnType<typeof queryTerms>} terms
 * @param {string} title
 * @param {string} body
 */
export function evaluateRules(terms, title, body) {
    const tTok = tokenize(title);
    const bTok = tokenize(body);
    const all = [...tTok, ...bTok];
    const stemsSet = new Set(all.map((t) => t.s));
    let words = 0;
    let typos = 0;
    let inTitle = 0;
    let exact = 0;
    const positions = [];
    for (const term of terms) {
        let best = null;
        let bestPos = -1;
        for (let i = 0; i < all.length; i++) {
            const m = matchToken(term, all[i]);
            if (!m) continue;
            if (!best || m.typo < best.typo || (m.typo === best.typo && m.exact && !best.exact)) {
                best = m;
                bestPos = i;
                if (m.typo === 0 && m.exact) break;
            }
        }
        if (!best) {
            // синоним из тезауруса (в том числе фраза: «лк» → «личный кабинет»)
            const syn = term.units.find((stems) =>
                stems.every((st) => stemsSet.has(st) || [...stemsSet].some((x) => x.startsWith(st))),
            );
            if (syn) {
                words++;
                const pos = all.findIndex((t) => t.s.startsWith(syn[0]));
                if (pos >= 0) positions.push(pos);
                if (pos >= 0 && pos < tTok.length) inTitle++;
            }
            continue;
        }
        words++;
        typos += best.typo;
        if (best.exact) exact++;
        positions.push(bestPos);
        if (bestPos < tTok.length) inTitle++;
    }
    let proximity = 0;
    if (positions.length >= 2) {
        const sorted = positions.slice().sort((a, b) => a - b);
        const span = sorted[sorted.length - 1] - sorted[0] + 1;
        proximity = (positions.length - 1) / Math.max(positions.length - 1, span - 1);
    } else if (positions.length === 1) {
        proximity = 1;
    }
    return { words, typos, inTitle, exact, proximity };
}

/**
 * Переупорядочивает результаты по правилам. Возвращает новый массив.
 * @template {{ title?: string, description?: string, score?: number }} T
 * @param {T[]} results уже отсортированные по слиянию
 * @param {string} query
 * @returns {T[]}
 */
export function applyRankingRules(results, query) {
    const terms = queryTerms(query);
    if (!terms.length || !Array.isArray(results) || results.length < 2) return results;
    const n = terms.length;
    const rows = results.map((r, i) => {
        const ev = evaluateRules(terms, r.title || '', r.description || '');
        const base = Number(r.score) || 0;
        const adj =
            base *
            (1 +
                0.25 * (ev.inTitle / n) +
                0.12 * ev.proximity * (ev.words >= 2 ? 1 : 0) +
                0.1 * (ev.exact / n) -
                0.08 * ev.typos);
        return { r, i, ev, adj };
    });
    rows.sort((a, b) => {
        if (n >= 2 && a.ev.words !== b.ev.words) {
            // корзины «все слова / часть слов»: строго только если у одного найдены ВСЕ слова
            const aAll = a.ev.words === n;
            const bAll = b.ev.words === n;
            if (aAll !== bAll) return aAll ? -1 : 1;
        }
        if (b.adj !== a.adj) return b.adj - a.adj;
        return a.i - b.i;
    });
    return rows.map((x) => x.r);
}
