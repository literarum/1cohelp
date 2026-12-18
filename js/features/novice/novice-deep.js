'use strict';

/**
 * Глубокое обучение помощника на всех текстах: переписках (сотни тысяч сообщений), статьях
 * базы знаний, материалах, обращениях. Всё считается в браузере, без сети, и сохраняется в
 * Cache Storage (не в резервной копии).
 *
 * Что выучивается:
 *  1. Векторы слов: совместная встречаемость каждого слова с соседями (окно ±4, вес 1/d),
 *     положительная поточечная взаимная информация (PPMI, сглаживание контекста 0,75) и
 *     усечённое SVD — Levy, Goldberg & Dagan, 2015. «серт» оказывается рядом с «сертификат»,
 *     «рукл» — с «директор», «кэш» — с «чистка», «мчд» — с «доверенность».
 *  2. Векторы текстов — взвешенное среднее векторов слов (SIF, Arora, Liang & Ma, 2017):
 *     частые слова почти не весят. Так подсказка находится «по смыслу», даже без общих слов.
 *  3. Значимость слов вопроса — по парам «вопрос → ответ» из переписок: как часто слово
 *     вопроса (или близкое по смыслу) встречается в ответе. «подскажите», «забыл», «особо» —
 *     почти ноль, «МЧД», «тариф», «рутокен» — высоко.
 *  4. Рабочий сленг → термин базы со словоформой по общим соседям («конфу» → «конфигурацию»,
 *     «проге» → «программе») и формы обращения на «ты» → «Вы», подтверждённые корпусом
 *     («почисть» → «почистите»): для «Обработать».
 *
 * Обезличивание: сохраняются только тексты сообщений без имён, дат, авторов и названий
 * чатов; почта, телефоны, карты, СНИЛС, паспорта, ИНН, @упоминания и ссылки вырезаются.
 */

import { normalizeTextForIndex, stemWord } from '../search-normalize.js';
import { maskPersonal } from './novice-text.js';

export const DEEP_VERSION = 1;
/** Сколько текстов и пар держать в корпусе обучения (новые вытесняют старые). */
export const MAX_CORPUS_TEXTS = 600000;
export const MAX_CORPUS_PAIRS = 150000;

const URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
const MENTION_RE = /(^|[\s(])@[\w.]{3,}/g;
const NAME_AFTER_RE =
    /((?:[Мм]еня зовут|[Сс] вами|[Нн]а связи|[Кк]оллега|[Сс]пасибо)\s*,?\s+)([А-ЯЁ][а-яё]{2,15})(?![а-яё])/g;

/**
 * Обезличить текст сообщения для корпуса обучения.
 * @param {string} text
 * @returns {string} пустая строка — сообщение не годится (короткое, без слов)
 */
export function scrubText(text) {
    let s = String(text ?? '');
    if (!s) return '';
    s = s.replace(URL_RE, ' ').replace(MENTION_RE, '$1');
    s = maskPersonal(s, { inn: true }).replace(NAME_AFTER_RE, '$1{имя}');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length < 8) return '';
    const letters = s.match(/\p{L}{2,}/gu);
    if (!letters || letters.length < 2) return '';
    return s.length > 3000 ? s.slice(0, 3000) : s;
}

/**
 * Корпус обучения из разобранных чатов: все тексты сообщений и пары «сообщение → ответ на
 * него» (ответ другого участника через reply-to). Обезличено, без авторов и дат.
 * @param {Array<{messages:Array<{text:string, id?:number|null, replyTo?:number|null, fromId?:string}>}>} chats
 * @returns {{texts:string[], pairs:Array<[string,string]>}}
 */
export function corpusFromChats(chats) {
    const texts = [];
    const pairs = [];
    const seen = new Set();
    const seenPair = new Set();
    for (const c of chats || []) {
        const byId = new Map();
        for (const m of c.messages || []) if (m.id != null) byId.set(m.id, m);
        for (const m of c.messages || []) {
            const t = scrubText(m.text);
            if (!t) continue;
            if (!seen.has(t)) {
                seen.add(t);
                texts.push(t);
            }
            if (m.replyTo == null) continue;
            const p = byId.get(m.replyTo);
            if (!p || (p.fromId && p.fromId === m.fromId)) continue;
            const q = scrubText(p.text);
            if (!q) continue;
            const key = `${q}\u0001${t}`;
            if (seenPair.has(key)) continue;
            seenPair.add(key);
            pairs.push([q, t]);
        }
    }
    return { texts, pairs };
}

/**
 * Слить корпус: новые тексты — в начало, повторы убираются, объём ограничен.
 * @param {{texts?:string[], pairs?:Array<[string,string]>}|null} cur
 * @param {{texts:string[], pairs:Array<[string,string]>}} add
 */
export function mergeCorpus(cur, add) {
    const texts = [];
    const seen = new Set();
    for (const t of [...(add?.texts || []), ...(cur?.texts || [])]) {
        if (seen.has(t)) continue;
        seen.add(t);
        texts.push(t);
        if (texts.length >= MAX_CORPUS_TEXTS) break;
    }
    const pairs = [];
    const seenP = new Set();
    for (const p of [...(add?.pairs || []), ...(cur?.pairs || [])]) {
        const key = `${p[0]}\u0001${p[1]}`;
        if (seenP.has(key)) continue;
        seenP.add(key);
        pairs.push(p);
        if (pairs.length >= MAX_CORPUS_PAIRS) break;
    }
    return { version: DEEP_VERSION, texts, pairs, updatedAt: Date.now() };
}

// ---------------------------------------------------------------------------
// Хранение (Cache Storage: не база приложения, не попадает в резервные копии)
// ---------------------------------------------------------------------------

/**
 * Где хранятся корпус и модель: имя кэша и адреса записей. Адреса строит основной поток
 * (в фоновом потоке location — адрес самого потока).
 * @typedef {{name:string, corpusUrl:string, metaUrl:string, modelUrl:string}} DeepStore
 */

/** Прочитать запись { key, data } из Cache Storage (null — нет или недоступно). */
export async function cacheRead(name, url) {
    if (typeof caches === 'undefined') return null;
    try {
        const res = await (await caches.open(name)).match(url);
        return res ? await res.json() : null;
    } catch {
        return null;
    }
}
/** Записать { key, data } в Cache Storage. */
export async function cacheWrite(name, url, key, data) {
    if (typeof caches === 'undefined') return false;
    const body = JSON.stringify({ key, data });
    await (
        await caches.open(name)
    ).put(url, new Response(body, { headers: { 'content-type': 'application/json' } }));
    return true;
}
/** Удалить записи из Cache Storage. */
export async function cacheRemove(name, urls) {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(name);
    for (const url of urls) await cache.delete(url);
}

/**
 * Добавить тексты переписок в корпус обучения (слияние с сохранённым, повторы убираются).
 * @param {DeepStore} store
 * @param {{texts:string[], pairs:Array<[string,string]>}} add
 * @returns {Promise<{texts:number, pairs:number, updatedAt:number}|null>}
 */
export async function addToCorpus(store, add) {
    if (!store || typeof caches === 'undefined') return null;
    const cur = (await cacheRead(store.name, store.corpusUrl))?.data || null;
    const merged = mergeCorpus(cur, add);
    const meta = {
        texts: merged.texts.length,
        pairs: merged.pairs.length,
        updatedAt: merged.updatedAt,
    };
    await cacheWrite(store.name, store.corpusUrl, 'corpus', merged);
    await cacheWrite(store.name, store.metaUrl, 'corpus-meta', meta);
    return meta;
}

/**
 * Полное обучение: корпус переписок из хранилища + тексты базы и обращений. Результат
 * сохраняется в хранилище с описанием входных данных (meta) — по нему видно, устарела ли модель.
 * @param {{store?:DeepStore|null, chat?:string[], base?:string[], pairs?:Array<[string,string]>, meta?:object}} input
 */
export async function trainFromStore(input, opts = {}) {
    const corpus = input.store
        ? (await cacheRead(input.store.name, input.store.corpusUrl))?.data
        : null;
    const chat = [...(corpus?.texts || []), ...(input.chat || [])];
    const pairs = [...(corpus?.pairs || []), ...(input.pairs || [])];
    const model = await trainDeep({ chat, base: input.base || [], pairs }, opts);
    model.meta = { ...(input.meta || {}), corpusTexts: corpus?.texts?.length || 0 };
    if (input.store) await cacheWrite(input.store.name, input.store.modelUrl, model.meta, model);
    return model;
}

// ---------------------------------------------------------------------------
// Токены
// ---------------------------------------------------------------------------

const stemMemo = new Map();
function stem(w) {
    let s = stemMemo.get(w);
    if (s === undefined) {
        s = stemWord(w);
        if (stemMemo.size > 400000) stemMemo.clear();
        stemMemo.set(w, s);
    }
    return s;
}
/** Слова текста (нижний регистр, «ё» → «е») и их основы. */
export function tokens(text) {
    const norm = normalizeTextForIndex(String(text ?? '').slice(0, 6000));
    const words = norm ? norm.split(/[\s\-_]+/).filter(Boolean) : [];
    return { words, stems: words.map(stem) };
}
/** Слово для векторов: не число и не номер/идентификатор (три цифры подряд и больше). */
const usable = (s) => !!s && s.length >= 2 && !/^\d+$/.test(s) && !/\d{3,}/.test(s);

// ---------------------------------------------------------------------------
// Обучение
// ---------------------------------------------------------------------------

const EMPTY = 0xffffffff;

/** Хеш-таблица пар (i,j) → вес с открытой адресацией; растёт при заполнении на 60 %. */
class PairTable {
    constructor(bits = 20) {
        this.alloc(bits);
    }
    alloc(bits) {
        this.bits = bits;
        this.size = 1 << bits;
        this.mask = this.size - 1;
        this.keys = new Uint32Array(this.size).fill(EMPTY);
        this.vals = new Float32Array(this.size);
        this.used = 0;
    }
    add(i, j, w) {
        const key = ((i << 16) | j) >>> 0;
        let h = Math.imul(key, 0x9e3779b1) >>> (32 - this.bits);
        const { keys, mask } = this;
        for (;;) {
            const k = keys[h];
            if (k === key) {
                this.vals[h] += w;
                return;
            }
            if (k === EMPTY) {
                keys[h] = key;
                this.vals[h] = w;
                if (++this.used > this.size * 0.6) this.grow();
                return;
            }
            h = (h + 1) & mask;
        }
    }
    grow() {
        const { keys, vals, size } = this;
        this.alloc(this.bits + 1);
        for (let h = 0; h < size; h++) {
            const k = keys[h];
            if (k !== EMPTY) this.add(k >>> 16, k & 0xffff, vals[h]);
        }
    }
}

/** Детерминированный генератор (одинаковые данные — одинаковая модель). */
function rng(seed = 12345) {
    let s = seed >>> 0;
    const u = () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
    return () => {
        let a = 0;
        while (a === 0) a = u();
        return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * u());
    };
}

/** Ортонормировать столбцы Y (n×p, по строкам): Cholesky-QR дважды (быстро и устойчиво). */
function orthonormalize(Y, n, p) {
    for (let pass = 0; pass < 2; pass++) {
        const G = new Float64Array(p * p);
        for (let i = 0; i < n; i++) {
            const o = i * p;
            for (let a = 0; a < p; a++) {
                const ya = Y[o + a];
                if (ya === 0) continue;
                const g = a * p;
                for (let b = a; b < p; b++) G[g + b] += ya * Y[o + b];
            }
        }
        let tr = 0;
        for (let a = 0; a < p; a++) tr += G[a * p + a];
        const eps = (tr / p) * 1e-10 + 1e-300;
        // R: верхнетреугольная, G = RᵀR
        const R = new Float64Array(p * p);
        for (let a = 0; a < p; a++) {
            for (let b = a; b < p; b++) {
                let s = G[a * p + b];
                for (let c = 0; c < a; c++) s -= R[c * p + a] * R[c * p + b];
                if (a === b) R[a * p + a] = Math.sqrt(Math.max(s, eps));
                else R[a * p + b] = s / R[a * p + a];
            }
        }
        // Y ← Y R⁻¹ (по строкам: прямая подстановка)
        const row = new Float64Array(p);
        for (let i = 0; i < n; i++) {
            const o = i * p;
            for (let b = 0; b < p; b++) {
                let s = Y[o + b];
                for (let c = 0; c < b; c++) s -= row[c] * R[c * p + b];
                row[b] = s / R[b * p + b];
            }
            for (let b = 0; b < p; b++) Y[o + b] = row[b];
        }
    }
}

/** Собственные векторы симметричной матрицы (Якоби). Возвращает {values, vectors(по столбцам)}. */
function jacobiEigen(A, p) {
    const G = Float64Array.from(A);
    const E = new Float64Array(p * p);
    for (let i = 0; i < p; i++) E[i * p + i] = 1;
    for (let sweep = 0; sweep < 40; sweep++) {
        let off = 0;
        for (let a = 0; a < p; a++) for (let b = a + 1; b < p; b++) off += G[a * p + b] ** 2;
        if (off < 1e-18) break;
        for (let a = 0; a < p; a++)
            for (let b = a + 1; b < p; b++) {
                const apq = G[a * p + b];
                if (Math.abs(apq) < 1e-14) continue;
                const th = (G[b * p + b] - G[a * p + a]) / (2 * apq);
                const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
                const c = 1 / Math.sqrt(t * t + 1);
                const s = t * c;
                for (let k = 0; k < p; k++) {
                    const x = G[k * p + a];
                    const y = G[k * p + b];
                    G[k * p + a] = c * x - s * y;
                    G[k * p + b] = s * x + c * y;
                }
                for (let k = 0; k < p; k++) {
                    const x = G[a * p + k];
                    const y = G[b * p + k];
                    G[a * p + k] = c * x - s * y;
                    G[b * p + k] = s * x + c * y;
                }
                for (let k = 0; k < p; k++) {
                    const x = E[k * p + a];
                    const y = E[k * p + b];
                    E[k * p + a] = c * x - s * y;
                    E[k * p + b] = s * x + c * y;
                }
            }
    }
    const values = new Float64Array(p);
    for (let i = 0; i < p; i++) values[i] = G[i * p + i];
    return { values, vectors: E };
}

const VERB_END_RE =
    /(?:ть|ться|тся|ся|сь|ет|ит|ут|ют|ат|ят|ем|им|ете|ите|ал|ала|али|ало|ил|ила|или|ило|ел|ела|ели|ул|ула|ули)$/;
/** Местоимения и частые слова на -й/-и/-ь, у которых «+те» — другое слово («мой» → «мойте»). */
const NOT_IMPERATIVE = new Set(
    `мой твой свой какой такой другой любой никакой некий этой той всей моей твоей своей ней ей чей
    сей мои твои свои эти те все они кои свои мы вы ли бы же уж и или ни при о об до по из
    гости дни пути сети кости части новости кровати дети люди хоть путь есть суть ведь лишь пусть
    теперь опять связь сеть часть роль цель речь ночь дочь мать даль жаль шесть пять семь восемь
    девять десять души`.split(/\s+/),
);

/**
 * Обучить модель на корпусе.
 * @param {{chat?:string[], base?:string[], pairs?:Array<[string,string]>}} input
 *        chat — переписки и обращения (живой язык), base — статьи базы и материалы (термины),
 *        pairs — «вопрос → ответ» для значимости слов
 * @param {{dim?:number, window?:number, minCount?:number, maxVocab?:number,
 *          onProgress?:(p:{step:string, done:number, total:number, detail?:string})=>void,
 *          tick?:()=>Promise<void>|void}} [opts]
 */
export async function trainDeep(input, opts = {}) {
    const started = Date.now();
    const dim = opts.dim ?? 100;
    const win = opts.window ?? 4;
    const minCount = opts.minCount ?? 5;
    const maxVocab = Math.min(opts.maxVocab ?? 60000, 65535);
    const progress = opts.onProgress || (() => {});
    const tick = opts.tick || (() => {});
    const chat = input.chat || [];
    const base = input.base || [];
    const all = chat.length + base.length;

    // 1. Токены, словарь основ, частоты словоформ, документная частота.
    progress({ step: 'tokens', done: 0, total: all });
    const vocab = new Map(); // основа → {n, id}
    const surface = new Map(); // словоформа → число
    const baseSurface = new Map(); // словоформа → число в статьях базы
    const chatDf = new Map();
    const baseDf = new Map();
    const seqs = new Array(all);
    let tokenCount = 0;
    let idx = 0;
    for (const [list, df] of [
        [chat, chatDf],
        [base, baseDf],
    ]) {
        for (const text of list) {
            const { words, stems } = tokens(text);
            const seq = new Array(stems.length);
            const docSeen = new Set();
            for (let i = 0; i < stems.length; i++) {
                const s = stems[i];
                if (!usable(s)) {
                    seq[i] = null;
                    continue;
                }
                let v = vocab.get(s);
                if (!v) vocab.set(s, (v = { s, n: 0, id: -1 }));
                v.n++;
                seq[i] = v;
                const w = words[i];
                surface.set(w, (surface.get(w) || 0) + 1);
                if (df === baseDf) baseSurface.set(w, (baseSurface.get(w) || 0) + 1);
                if (!docSeen.has(s)) {
                    docSeen.add(s);
                    df.set(s, (df.get(s) || 0) + 1);
                }
            }
            tokenCount += stems.length;
            seqs[idx++] = seq;
            if (idx % 5000 === 0) {
                progress({ step: 'tokens', done: idx, total: all });
                await tick();
            }
        }
    }
    const words = [...vocab.values()]
        .filter((v) => v.n >= minCount)
        .sort((a, b) => b.n - a.n || (a.s < b.s ? -1 : 1))
        .slice(0, maxVocab);
    words.forEach((v, i) => (v.id = i));
    const V = words.length;
    progress({ step: 'tokens', done: all, total: all, detail: `${tokenCount} слов, ${V} основ` });
    if (V < 50) throw new Error('Слишком мало текста для глубокого обучения');

    // 2. Совместная встречаемость.
    const table = new PairTable(V > 5000 ? 22 : 18);
    for (let t = 0; t < seqs.length; t++) {
        const seq = seqs[t];
        const ids = new Int32Array(seq.length);
        for (let i = 0; i < seq.length; i++) ids[i] = seq[i] && seq[i].id >= 0 ? seq[i].id : -1;
        for (let i = 0; i < ids.length; i++) {
            const a = ids[i];
            if (a < 0) continue;
            for (let d = 1; d <= win && i + d < ids.length; d++) {
                const b = ids[i + d];
                if (b < 0 || b === a) continue;
                const w = 1 / d;
                table.add(a, b, w);
                table.add(b, a, w);
            }
        }
        seqs[t] = null;
        if (t % 5000 === 0) {
            progress({ step: 'pairs', done: t, total: all });
            await tick();
        }
    }
    progress({ step: 'pairs', done: all, total: all, detail: `${table.used} пар слов` });

    // 3. PPMI → разреженная матрица (CSR).
    const rowSum = new Float64Array(V);
    const colSum = new Float64Array(V);
    for (let h = 0; h < table.size; h++) {
        const k = table.keys[h];
        if (k === EMPTY) continue;
        rowSum[k >>> 16] += table.vals[h];
        colSum[k & 0xffff] += table.vals[h];
    }
    const colA = new Float64Array(V);
    let totA = 0;
    for (let j = 0; j < V; j++) {
        colA[j] = Math.pow(colSum[j], 0.75);
        totA += colA[j];
    }
    const cnt = new Int32Array(V + 1);
    for (let h = 0; h < table.size; h++) {
        const k = table.keys[h];
        if (k === EMPTY) continue;
        const i = k >>> 16;
        const j = k & 0xffff;
        if (table.vals[h] * totA > rowSum[i] * colA[j]) cnt[i + 1]++;
    }
    for (let i = 0; i < V; i++) cnt[i + 1] += cnt[i];
    const nnz = cnt[V];
    const ci = new Int32Array(nnz);
    const cv = new Float32Array(nnz);
    const pos = cnt.slice(0, V);
    for (let h = 0; h < table.size; h++) {
        const k = table.keys[h];
        if (k === EMPTY) continue;
        const i = k >>> 16;
        const j = k & 0xffff;
        const pmi = Math.log((table.vals[h] * totA) / (rowSum[i] * colA[j]));
        if (pmi <= 0) continue;
        const p = pos[i]++;
        ci[p] = j;
        cv[p] = pmi;
    }
    table.keys = null;
    table.vals = null;
    progress({ step: 'svd', done: 0, total: 7, detail: `${nnz} связей` });
    await tick();

    // 4. Усечённое SVD (рандомизированное, Halko et al. 2011): 2 степенные итерации.
    const K = Math.min(dim, V - 1);
    const P = Math.min(K + 20, V);
    const mulA = (X, out) => {
        out.fill(0);
        for (let i = 0; i < V; i++) {
            const o = i * P;
            for (let q = cnt[i]; q < cnt[i + 1]; q++) {
                const x = ci[q] * P;
                const v = cv[q];
                for (let c = 0; c < P; c++) out[o + c] += v * X[x + c];
            }
        }
    };
    const mulAT = (X, out) => {
        out.fill(0);
        for (let i = 0; i < V; i++) {
            const x = i * P;
            for (let q = cnt[i]; q < cnt[i + 1]; q++) {
                const o = ci[q] * P;
                const v = cv[q];
                for (let c = 0; c < P; c++) out[o + c] += v * X[x + c];
            }
        }
    };
    const gauss = rng(12345);
    const Om = new Float64Array(V * P);
    for (let i = 0; i < Om.length; i++) Om[i] = gauss();
    const Y = new Float64Array(V * P);
    const Z = Om;
    let stepN = 0;
    const svdStep = async () => {
        progress({ step: 'svd', done: ++stepN, total: 7 });
        await tick();
    };
    mulA(Om, Y);
    orthonormalize(Y, V, P);
    await svdStep();
    for (let it = 0; it < 2; it++) {
        mulAT(Y, Z);
        orthonormalize(Z, V, P);
        await svdStep();
        mulA(Z, Y);
        orthonormalize(Y, V, P);
        await svdStep();
    }
    mulAT(Y, Z); // Z = AᵀQ = Bᵀ
    const G = new Float64Array(P * P);
    for (let i = 0; i < V; i++) {
        const o = i * P;
        for (let a = 0; a < P; a++) {
            const za = Z[o + a];
            if (za === 0) continue;
            for (let b = a; b < P; b++) G[a * P + b] += za * Z[o + b];
        }
    }
    for (let a = 0; a < P; a++) for (let b = 0; b < a; b++) G[a * P + b] = G[b * P + a];
    const { values, vectors } = jacobiEigen(G, P);
    const order = [...Array(P).keys()].sort((a, b) => values[b] - values[a]).slice(0, K);
    const vec = new Float32Array(V * K);
    for (let c = 0; c < K; c++) {
        const e = order[c];
        const sv = Math.sqrt(Math.sqrt(Math.max(0, values[e]))); // S^0.5, S = sqrt(λ)
        for (let i = 0; i < V; i++) {
            let s = 0;
            const o = i * P;
            for (let a = 0; a < P; a++) s += Y[o + a] * vectors[a * P + e];
            vec[i * K + c] = s * sv;
        }
    }
    for (let i = 0; i < V; i++) {
        let n = 0;
        for (let c = 0; c < K; c++) n += vec[i * K + c] ** 2;
        n = Math.sqrt(n) || 1;
        for (let c = 0; c < K; c++) vec[i * K + c] /= n;
    }
    await svdStep();

    const model = {
        version: DEEP_VERSION,
        dim: K,
        vocab: words.map((w) => w.s),
        counts: words.map((w) => w.n),
        vectors: encodeVectors(vec, V, K),
        chatN: chat.length,
        chatDf: words.map((w) => chatDf.get(w.s) || 0),
        baseN: base.length,
        baseDf: words.map((w) => baseDf.get(w.s) || 0),
        salience: null,
        jargon: [],
        imperatives: [],
        stats: {
            texts: all,
            chatTexts: chat.length,
            baseTexts: base.length,
            pairs: (input.pairs || []).length,
            tokens: tokenCount,
            stems: vocab.size,
            vocab: V,
            links: nnz,
            ms: 0,
            trainedAt: 0,
        },
        examples: [],
    };
    const emb = reviveDeep(model);

    // 5. Значимость слов вопроса по парам «вопрос → ответ».
    progress({ step: 'salience', done: 0, total: (input.pairs || []).length });
    model.salience = await learnSalience(input.pairs || [], emb, progress, tick);

    // 6. Сленг → термины базы (словоформы) и обращение на «Вы».
    progress({ step: 'jargon', done: 0, total: 1 });
    await tick();
    model.jargon = learnJargon(emb, [...chat, ...base], surface, baseDf, base.length, baseSurface);
    model.imperatives = learnImperatives(surface);
    model.examples = exampleNeighbours(emb, baseDf, base.length, chat.length);
    model.stats.ms = Date.now() - started;
    model.stats.trainedAt = Date.now();
    progress({ step: 'done', done: 1, total: 1 });
    return model;
}

/** Векторы → Int8 с масштабом на строку (в 4 раза меньше, точность косинуса ~0,999). */
function encodeVectors(vec, V, K) {
    const q = new Int8Array(V * K);
    const scale = new Float32Array(V);
    for (let i = 0; i < V; i++) {
        let m = 0;
        for (let c = 0; c < K; c++) m = Math.max(m, Math.abs(vec[i * K + c]));
        scale[i] = m / 127 || 1;
        for (let c = 0; c < K; c++) q[i * K + c] = Math.round(vec[i * K + c] / scale[i]);
    }
    return {
        q: toBase64(new Uint8Array(q.buffer)),
        scale: Array.from(scale, (x) => +x.toPrecision(6)),
    };
}
function decodeVectors(enc, V, K) {
    const bytes = fromBase64(enc.q);
    const q = new Int8Array(bytes.buffer, bytes.byteOffset, V * K);
    const vec = new Float32Array(V * K);
    for (let i = 0; i < V; i++) {
        const s = enc.scale[i];
        let n = 0;
        for (let c = 0; c < K; c++) {
            const x = q[i * K + c] * s;
            vec[i * K + c] = x;
            n += x * x;
        }
        n = Math.sqrt(n) || 1;
        for (let c = 0; c < K; c++) vec[i * K + c] /= n;
    }
    return vec;
}
function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
function fromBase64(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/**
 * Значимость слова вопроса: доля пар, где оно (или слово с косинусом ≥ 0,75) есть в ответе,
 * сглаженная к средней (A0 = 8 наблюдений).
 */
async function learnSalience(pairs, emb, progress, tick) {
    const qc = new Map();
    const hit = new Map();
    const close = new Map();
    const isClose = (a, b) => {
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        let v = close.get(key);
        if (v === undefined) {
            v = emb.stemCos(a, b) >= 0.75;
            if (close.size < 2e6) close.set(key, v);
        }
        return v;
    };
    let used = 0;
    for (let n = 0; n < pairs.length; n++) {
        const [q, a] = pairs[n];
        const Q = new Set(tokens(String(q).slice(0, 1500)).stems.filter(usable));
        const A = new Set(tokens(String(a).slice(0, 1500)).stems.filter(usable));
        if (!Q.size || A.size < 2) continue;
        used++;
        for (const s of Q) {
            qc.set(s, (qc.get(s) || 0) + 1);
            let h = A.has(s);
            if (!h && emb.has(s))
                for (const b of A)
                    if (isClose(s, b)) {
                        h = true;
                        break;
                    }
            if (h) hit.set(s, (hit.get(s) || 0) + 1);
        }
        if (n % 2000 === 0) {
            progress({ step: 'salience', done: n, total: pairs.length });
            await tick();
        }
    }
    let tq = 0;
    let th = 0;
    for (const [s, c] of qc) {
        tq += c;
        th += hit.get(s) || 0;
    }
    const p0 = tq ? th / tq : 0.08;
    const A0 = 8;
    const list = [];
    for (const [s, c] of qc)
        if (c >= 3) list.push([s, +(((hit.get(s) || 0) + A0 * p0) / (c + A0)).toFixed(4), c]);
    return { p0: +p0.toFixed(4), pairs: used, list };
}

const commonPrefix = (a, b) => {
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    return p;
};

/**
 * Сленг → термин базы: основа, частая в переписках и редкая в базе, с близким вектором и общим
 * началом с термином базы; словоформа термина выбирается по общим соседям слева и справа
 * («заводят доверку» ~ «заводят доверенность»).
 */
function learnJargon(emb, texts, surface, baseDf, baseN, baseSurface) {
    if (!baseN) return [];
    const kb = [];
    for (let i = 0; i < emb.size; i++) if ((baseDf.get(emb.vocab[i]) || 0) >= 3) kb.push(i);
    const pairs = new Map();
    for (let i = 0; i < emb.size; i++) {
        const s = emb.vocab[i];
        if (emb.counts[i] < 30 || s.length < 3 || /\d|[a-z]/.test(s)) continue;
        if ((baseDf.get(s) || 0) > 2) continue;
        let best = null;
        for (const j of kb) {
            const t = emb.vocab[j];
            if (t === s || t.length < s.length + 2 || /[a-z]/.test(t)) continue;
            const pre = commonPrefix(s, t);
            if (pre < 3 || (pre < 4 && !t.startsWith(s))) continue;
            const d = emb.cosIdx(i, j);
            if (d < 0.6) continue;
            const sc = d + 0.03 * Math.min(pre, 6);
            if (!best || sc > best.sc) best = { t, sc, d };
        }
        if (best) pairs.set(s, best.t);
    }
    if (!pairs.size) return [];
    // Словоформы пар и их соседи.
    const need = new Set([...pairs.keys(), ...pairs.values()]);
    const formsOf = new Map();
    for (const [w, n] of surface) {
        if (n < 5) continue;
        const s = stem(w);
        if (!need.has(s)) continue;
        if (!formsOf.has(s)) formsOf.set(s, []);
        formsOf.get(s).push(w);
    }
    const watch = new Set([...formsOf.values()].flat());
    const L = new Map();
    const R = new Map();
    const bump = (M, w, c) => {
        let m = M.get(w);
        if (!m) M.set(w, (m = new Map()));
        m.set(c, (m.get(c) || 0) + 1);
    };
    for (const t of texts) {
        const ws = String(t)
            .toLowerCase()
            .replace(/ё/g, 'е')
            .match(/[а-я]+/g);
        if (!ws) continue;
        for (let i = 0; i < ws.length; i++) {
            if (!watch.has(ws[i])) continue;
            if (i > 0) bump(L, ws[i], ws[i - 1]);
            if (i + 1 < ws.length) bump(R, ws[i], ws[i + 1]);
        }
    }
    const cos = (a, b) => {
        if (!a || !b) return 0;
        let d = 0;
        let na = 0;
        let nb = 0;
        for (const v of a.values()) na += v * v;
        for (const v of b.values()) nb += v * v;
        const [sm, bg] = a.size < b.size ? [a, b] : [b, a];
        for (const [k, v] of sm) d += v * (bg.get(k) || 0);
        return na && nb ? d / Math.sqrt(na * nb) : 0;
    };
    const out = [];
    for (const [a, b] of pairs) {
        // Форма термина — настоящее слово базы (встречается в статьях).
        const targets = (formsOf.get(b) || []).filter(
            (w) => !VERB_END_RE.test(w) && (baseSurface.get(w) || 0) >= 3,
        );
        for (const sw of formsOf.get(a) || []) {
            // Только изменяемые формы сленга («конфу», «проге»): у голого сокращения («бух»,
            // «декл») падеж не виден — их берёт встроенный словарь. Слово, которое есть в
            // статьях базы, — обычное слово, а не сленг.
            if (VERB_END_RE.test(sw) || sw === stem(sw) || (surface.get(sw) || 0) < 10) continue;
            if ((baseSurface.get(sw) || 0) > 0) continue;
            const scored = targets
                .map((tw) => [
                    tw,
                    0.6 * cos(L.get(sw), L.get(tw)) + 0.4 * cos(R.get(sw), R.get(tw)),
                ])
                .sort((x, y) => y[1] - x[1]);
            const [best, second] = scored;
            if (!best || best[1] < 0.6) continue;
            if (second && best[1] - second[1] < 0.08) continue;
            out.push([sw, best[0], +best[1].toFixed(2), surface.get(sw) || 0]);
        }
    }
    return out.sort((x, y) => y[3] - x[3]).slice(0, 2000);
}

/**
 * Обращение «ты» → «Вы» по корпусу: «почисть» → «почистите», «скопируй» → «скопируйте»,
 * «откроешь» → «откроете» — только если обе формы встречаются в текстах.
 */
function learnImperatives(surface) {
    const out = [];
    const has = (w) => (surface.get(w) || 0) >= 3;
    for (const [w, n] of surface) {
        if (n < 3 || w.length < 3 || NOT_IMPERATIVE.has(w) || !/^[а-я]+$/.test(w)) continue;
        // «шли», «нашли» — прошедшее время, а не просьба.
        if (/ли$/.test(w)) continue;
        let to = '';
        if (/[йи]$/.test(w) && has(`${w}те`)) to = `${w}те`;
        else if (/ь$/.test(w)) {
            if (has(`${w}те`)) to = `${w}те`;
            // «почисть» → «почистите», только если есть и «почисти» (у «хоть» нет «хоти»).
            else if (has(`${w.slice(0, -1)}ите`) && has(`${w.slice(0, -1)}и`))
                to = `${w.slice(0, -1)}ите`;
        } else if (/ешь$/.test(w) && has(`${w.slice(0, -3)}ете`)) to = `${w.slice(0, -3)}ете`;
        else if (/ишь$/.test(w) && has(`${w.slice(0, -3)}ите`)) to = `${w.slice(0, -3)}ите`;
        if (to && (surface.get(to) || 0) >= Math.max(3, n * 0.1)) out.push([w, to]);
    }
    return out.sort((a, b) => (surface.get(b[0]) || 0) - (surface.get(a[0]) || 0)).slice(0, 3000);
}

/** Служебные и самые общие слова — не годятся в примеры выученных связей. */
const STOP_WORDS =
    `нет есть там тут как так вот это этот эта эти все всё весь уже ещё ещё был была были будет
    можно нужно надо потом если только тоже также очень просто вообще когда где куда почему зачем
    чтобы что кто какой какая какие который которая которые его её их ему ей им они она оно мы вы
    меня мне мной тебя тебе вас вам нас нам себя свой своя свои для при без под над про через после перед между около
    или либо даже ведь вдруг здесь сейчас сегодня вчера завтра раз два три один одна одно другой
    другая другие такой такая такие тогда теперь снова опять никаких ничего нигде вопрос ситуация
    случае делать сделать сказать говорит хочет может могут знаю вижу смотреть клиент клиента`
        .split(/\s+/)
        .filter(Boolean);
let stopStems = null;
const isStop = (s) => {
    if (!stopStems) stopStems = new Set(STOP_WORDS.map((w) => stem(w.replace(/ё/g, 'е'))));
    return stopStems.has(s);
};

/** Примеры выученных связей для вкладки «Обучение»: частые термины базы и их соседи. */
function exampleNeighbours(emb, baseDf, baseN, chatN) {
    const picks = [];
    for (let i = 0; i < emb.size && picks.length < 12; i++) {
        const s = emb.vocab[i];
        if (s.length < 3 || /^\d|[a-z]/.test(s) || isStop(s)) continue;
        // Термин базы: есть в 10+ статьях, но не в каждой пятой (служебные слова отпадают).
        const bd = baseDf.get(s) || 0;
        const share = baseN ? bd / baseN : 0;
        if (bd < 10 || share > 0.2 || (chatN && emb.chatDfOf(s) < 30)) continue;
        const nb = emb
            .neighbours(s, 12)
            .filter((x) => x.cos >= 0.5 && x.word.length >= 3 && !isStop(x.word));
        if (nb.length >= 3) picks.push({ word: s, near: nb.slice(0, 5).map((x) => x.word) });
    }
    return picks;
}

// ---------------------------------------------------------------------------
// Использование модели
// ---------------------------------------------------------------------------

/**
 * Подготовить модель к работе.
 * @param {ReturnType<typeof trainDeep> extends Promise<infer M> ? M : never} model
 */
const SUBWORD_MIN = 5;
const SUBWORD_WEIGHT = 0.3;
const SUBWORD_SIM = 0.45;

/** Буквенные n-граммы (3–4) основы с границами слова, как в fastText. */
function ngramsOf(s) {
    const w = `<${s}>`;
    const out = new Set();
    for (let n = 3; n <= 4; n++) for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n));
    return out;
}

/**
 * Векторы для незнакомых слов по буквенным n-граммам (идея fastText без переобучения):
 * словарные слова с наибольшей долей общих n-грамм (Жаккар ≥ SUBWORD_SIM), до трёх.
 * Индекс n-грамм строится при первом незнакомом слове; ответы запоминаются.
 * @returns {(s:string)=>Array<{i:number, sim:number}>}
 */
export function subwordFallback(vocab, counts, id) {
    let index = null;
    const sizes = [];
    const memo = new Map();
    const build = () => {
        index = new Map();
        vocab.forEach((w, i) => {
            if (!usable(w) || w.length < 4 || (counts?.[i] || 0) < 3) {
                sizes[i] = 0;
                return;
            }
            const g = ngramsOf(w);
            sizes[i] = g.size;
            for (const x of g) {
                let list = index.get(x);
                if (!list) index.set(x, (list = []));
                list.push(i);
            }
        });
    };
    return (s) => {
        if (id.has(s)) return [];
        let hit = memo.get(s);
        if (hit) return hit;
        if (!index) build();
        const g = ngramsOf(s);
        const common = new Map();
        for (const x of g) {
            const list = index.get(x);
            // Слишком частая n-грамма (окончание, приставка) почти ничего не говорит.
            if (!list || list.length > 3000) continue;
            for (const i of list) common.set(i, (common.get(i) || 0) + 1);
        }
        const best = [];
        for (const [i, c] of common) {
            const sim = c / (g.size + sizes[i] - c);
            if (sim >= SUBWORD_SIM) best.push({ i, sim });
        }
        best.sort((a, b) => b.sim - a.sim || (counts?.[b.i] || 0) - (counts?.[a.i] || 0));
        hit = best.slice(0, 3);
        if (memo.size > 20000) memo.clear();
        memo.set(s, hit);
        return hit;
    };
}

export function reviveDeep(model) {
    if (!model || model.version !== DEEP_VERSION || !Array.isArray(model.vocab)) return null;
    const V = model.vocab.length;
    const K = model.dim;
    const vec =
        model.vectors instanceof Float32Array ? model.vectors : decodeVectors(model.vectors, V, K);
    const id = new Map(model.vocab.map((s, i) => [s, i]));
    const total = model.counts.reduce((a, b) => a + b, 0) || 1;
    const sif = Float32Array.from(model.counts, (n) => 1e-3 / (1e-3 + n / total));
    const sal = new Map((model.salience?.list || []).map(([s, v, c]) => [s, { v, c }]));
    const chatDf = new Map();
    model.vocab.forEach((s, i) => chatDf.set(s, model.chatDf?.[i] || 0));
    const cosIdx = (i, j) => {
        let d = 0;
        const a = i * K;
        const b = j * K;
        for (let c = 0; c < K; c++) d += vec[a + c] * vec[b + c];
        return d;
    };
    const oov = subwordFallback(model.vocab, model.counts, id);
    /** Вектор текста (SIF): null — ни одного знакомого слова. */
    const embedStems = (stems) => {
        const counts = new Map();
        const unknown = new Map();
        for (const s of stems) {
            const i = id.get(s);
            if (i !== undefined) counts.set(i, (counts.get(i) || 0) + 1);
            else if (usable(s) && s.length >= SUBWORD_MIN)
                unknown.set(s, (unknown.get(s) || 0) + 1);
        }
        // Незнакомое слово (опечатка, редкая форма, новый термин) — по словарным словам,
        // близким по буквенным n-граммам: «сертефикат» → «сертификат».
        const near = [];
        for (const s of unknown.keys()) for (const x of oov(s)) near.push(x);
        if (!counts.size && !near.length) return null;
        const out = new Float32Array(K);
        for (const [i, c] of counts) {
            const w = sif[i] * Math.min(2, 1 + Math.log(c) * 0.5);
            const o = i * K;
            for (let k = 0; k < K; k++) out[k] += w * vec[o + k];
        }
        for (const { i, sim } of near) {
            const w = sif[i] * sim * SUBWORD_WEIGHT;
            const o = i * K;
            for (let k = 0; k < K; k++) out[k] += w * vec[o + k];
        }
        let n = 0;
        for (let k = 0; k < K; k++) n += out[k] * out[k];
        n = Math.sqrt(n);
        if (!n) return null;
        for (let k = 0; k < K; k++) out[k] /= n;
        return out;
    };
    return {
        version: model.version,
        size: V,
        dim: K,
        vocab: model.vocab,
        counts: model.counts,
        stats: model.stats || {},
        examples: model.examples || [],
        jargon: model.jargon || [],
        imperatives: model.imperatives || [],
        chatN: model.chatN || 0,
        has: (s) => id.has(s),
        cosIdx,
        stemCos: (a, b) => {
            const i = id.get(a);
            const j = id.get(b);
            return i === undefined || j === undefined ? 0 : cosIdx(i, j);
        },
        embedStems,
        embed: (text) => embedStems(tokens(text).stems),
        cos: (a, b) => {
            if (!a || !b) return 0;
            let d = 0;
            for (let k = 0; k < K; k++) d += a[k] * b[k];
            return d;
        },
        neighbours(s, n = 8) {
            const i = id.get(s);
            if (i === undefined) return [];
            const best = [];
            for (let j = 0; j < V; j++) {
                if (j === i) continue;
                const c = cosIdx(i, j);
                if (best.length < n || c > best[best.length - 1].cos) {
                    best.push({ word: model.vocab[j], cos: c });
                    best.sort((a, b) => b.cos - a.cos);
                    if (best.length > n) best.pop();
                }
            }
            return best.map((x) => ({ word: x.word, cos: +x.cos.toFixed(3) }));
        },
        /** Значимость слова вопроса (null — не встречалось в парах). */
        salience: (s) => {
            const v = sal.get(s);
            return v && v.c >= 5 ? v.v : null;
        },
        salienceBase: model.salience?.p0 || 0.08,
        chatShare: (s) => (model.chatN ? (chatDf.get(s) || 0) / model.chatN : 0),
        chatDfOf: (s) => chatDf.get(s) || 0,
    };
}

/**
 * Вес слова запроса для поиска по материалам: слово переписок, которого почти нет в базе
 * («подскажите», «забыл», «особо»), весит мало; термин базы и слово, которое переходит из
 * вопроса в ответ, — полный вес.
 * @param {ReturnType<typeof reviveDeep>} deep
 * @param {(s:string)=>number} baseShare доля материалов базы со словом
 */
export function termWeigher(deep, baseShare, ratio = 0.3) {
    const cache = new Map();
    return (s) => {
        let w = cache.get(s);
        if (w !== undefined) return w;
        const dm = baseShare(s);
        const dc = deep.chatShare(s);
        const d = dc > 0 && dm < dc * ratio ? Math.max(0.02, dm / (dc * ratio)) : 1;
        const sv = deep.salience(s);
        const sn = sv !== null ? Math.min(1.3, sv / deep.salienceBase / 2) : d < 1 ? d : 1;
        w = Math.max(0.05, Math.max(d, sn));
        cache.set(s, w);
        return w;
    };
}
