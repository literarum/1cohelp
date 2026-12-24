'use strict';

/**
 * Семантический поисковый движок (офлайн, без нейросетей и внешних сервисов).
 *
 * Что делает сверх обычного поиска по подстроке:
 *  1. BM25F: редкие слова весят больше частых, заголовок — больше описания, длинные тексты не доминируют.
 *  2. Расширение запроса «по смыслу» тремя слоями:
 *       • предметный тезаурус (domain-thesaurus.js): синонимы, жаргон, транслит, устойчивые фразы;
 *       • слабые связи по теме (подпись → токен, КриптоПро);
 *       • ассоциации, ВЫУЧЕННЫЕ на текстах самого пользователя (PPMI по совместной встречаемости
 *         слов в записях): если в его базе «Рутокен» постоянно встречается рядом с «драйвер»,
 *         запрос «рутокен» найдёт и записи про драйвер.
 *  3. Словоформы (стемминг), начало слова («сертиф»), опечатки (Дамерау — Левенштейн),
 *     неверная раскладка («cthnbabrfn»).
 *  4. Фразы в кавычках "…", исключения -слово, бонус за близость слов друг к другу.
 *  5. Объяснение результата («подпись ≈ сертификат», «по контексту: драйвер») и подсказка
 *     «Возможно, вы искали …» при опечатке.
 *
 * Это честная классическая семантика (словарь + статистика корпуса), а не языковая модель:
 * она не «понимает» смысл вне словаря и текстов пользователя, зато быстрая, объяснимая и работает офлайн.
 */

import { prepareText, editDistance, fixKeyboardLayout } from './search-text-utils.js';
import {
    isThesaurusKey,
    relatedUnitsForKey,
    weakUnitsForKey,
    thesaurusMaxPhraseLen,
} from './domain-thesaurus.js';
import { stemWord, normalizeTextForIndex } from './search-normalize.js';
import {
    phoneDigitVariants,
    normalizePhoneQuery,
    transliterateLatinQuery,
} from './search-query-rewrite.js';

const K1 = 1.2;
const B = 0.55;
/**
 * Мягкий режим (match: 'some'): вес документа с частью слов запроса = SOFT_BASE + SOFT_SPAN × доля
 * совпавших слов; со всеми словами — полный. Подобрано на базе пользователя: точность по фрагментам
 * не падает, а статья без одного редкого слова запроса («УОПП») больше не теряется.
 */
const SOFT_BASE = 0.2;
const SOFT_SPAN = 0.5;

const W = {
    exact: 1,
    morph: 0.9,
    prefix: 0.8,
    synonym: 0.62,
    context: 0.5,
    typo: 0.5,
    topic: 0.3,
};

/** Слова, которые сами по себе ничего не ищут (но «не»/«нет»/«без» сохраняются как отрицание). */
const QUERY_STOP = new Set([
    'и', 'в', 'во', 'на', 'по', 'с', 'со', 'к', 'ко', 'для', 'при', 'из', 'у', 'о', 'об', 'от',
    'до', 'за', 'как', 'что', 'это', 'или', 'а', 'но', 'же', 'бы', 'ли', 'то', 'там', 'уже', 'ни',
]);
const NEGATIONS = new Set(['не', 'нет', 'без']);

const KIND_LABEL = {
    synonym: 'синоним',
    context: 'по контексту',
    typo: 'исправлена опечатка',
    topic: 'по теме',
    layout: 'исправлена раскладка',
    prefix: 'начало слова',
};

// ---------------------------------------------------------------------------
// Вспомогательное
// ---------------------------------------------------------------------------
function fnv(str, h = 0x811c9dc5) {
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

function normField(f) {
    if (typeof f === 'string') return { text: f, weight: 1 };
    return { text: String((f && f.text) || ''), weight: (f && f.weight) || 1 };
}

const isNumeric = (s) => /^\d+$/.test(s);

// ---------------------------------------------------------------------------
// Списки документов основы (posting lists)
// ---------------------------------------------------------------------------
/**
 * Документы одной основы: номера по возрастанию и веса. Основная часть лежит в общих для
 * всего индекса типизированных массивах (Int32Array номеров, Float64Array весов — веса те же
 * числа, что были в Map), только что добавленные документы — в небольшом «хвосте» из обычных
 * массивов до следующего уплотнения. Map(номер → вес) на каждое слово занимал в 3–4 раза больше
 * памяти. Чтение — как у Map: size, get, has и перебор пар [номер, вес] по возрастанию номера.
 */
export class Posting {
    constructor(store) {
        /** Общие массивы индекса { ids: Int32Array, w: Float64Array }. */
        this.s = store;
        this.o = 0;
        this.n = 0;
        this.ti = null;
        this.tw = null;
    }

    get size() {
        return this.n + (this.ti ? this.ti.length : 0);
    }

    /** Номер документа по порядку k (0 ≤ k < size). */
    idAt(k) {
        return k < this.n ? this.s.ids[this.o + k] : this.ti[k - this.n];
    }

    /** Вес по порядку k. */
    wAt(k) {
        return k < this.n ? this.s.w[this.o + k] : this.tw[k - this.n];
    }

    /** Первый порядок k ≥ from, где номер документа ≥ di (номера возрастают). */
    seek(di, from = 0) {
        let lo = from;
        let hi = this.size;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (this.idAt(mid) < di) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    get(di) {
        const k = this.seek(di);
        return k < this.size && this.idAt(k) === di ? this.wAt(k) : undefined;
    }

    has(di) {
        return this.get(di) !== undefined;
    }

    /** Новый документ — с номером больше всех прежних (индекс только дописывается). */
    push(di, v) {
        if (!this.ti) {
            this.ti = [];
            this.tw = [];
        }
        this.ti.push(di);
        this.tw.push(v);
    }

    /**
     * Убрать документ и (или) вписать другой вес под тем же номером: список этого слова
     * переписывается в «хвост», остальные списки не трогаются.
     */
    set(di, v) {
        const ti = [];
        const tw = [];
        let put = v === undefined;
        for (let k = 0, n = this.size; k < n; k++) {
            const id = this.idAt(k);
            if (!put && id >= di) {
                ti.push(di);
                tw.push(v);
                put = true;
            }
            if (id === di) continue;
            ti.push(id);
            tw.push(this.wAt(k));
        }
        if (!put) {
            ti.push(di);
            tw.push(v);
        }
        this.n = 0;
        this.ti = ti;
        this.tw = tw;
    }

    *[Symbol.iterator]() {
        for (let k = 0, n = this.size; k < n; k++) yield [this.idAt(k), this.wAt(k)];
    }

    *keys() {
        for (let k = 0, n = this.size; k < n; k++) yield this.idAt(k);
    }
}

// ---------------------------------------------------------------------------
// Разбор запроса
// ---------------------------------------------------------------------------
/**
 * @param {string} query
 * @returns {{ words: string[], phrases: string[][], excludes: string[] }}
 */
export function parseQuery(query) {
    let q = typeof query === 'string' ? query : '';
    const phrases = [];
    q = q.replace(/["«“]([^"»”]+)["»”]/g, (_, inner) => {
        const st = prepareText(inner).stems.filter(Boolean);
        if (st.length) phrases.push(st);
        return ' ' + inner + ' ';
    });
    const excludes = [];
    q = q.replace(/(^|\s)-([\p{L}\d][\p{L}\d-]*)/gu, (_, sp, w) => {
        const st = prepareText(w).stems.filter(Boolean);
        for (const s of st) excludes.push(s);
        return sp;
    });
    const norm = normalizeTextForIndex(q);
    const words = norm ? norm.split(/[\s\-_]+/).filter(Boolean) : [];
    return { words, phrases, excludes };
}

// ---------------------------------------------------------------------------
// Индекс
// ---------------------------------------------------------------------------
export class SemanticIndex {
    /**
     * @param {Array<{id:any, fields:Array<string|{text:string,weight?:number}>}>} docs
     * @param {{ learn?: boolean, maxLearnDocs?: number, conflate?: (word:string)=>string }} [opts]
     *   conflate — морфология: слова с одним классом (например, одна основа Snowball:
     *   «внешних» и «внешней») находят друг друга чуть ниже точного совпадения.
     */
    constructor(docs, opts = {}) {
        this.opts = { learn: true, maxLearnDocs: 4000, ...opts };
        this.conflate = typeof opts.conflate === 'function' ? opts.conflate : null;
        /** Класс словоформ → основы индекса этого класса. */
        this.morph = new Map();
        this.docs = [];
        this.df = new Map();
        /** stem → Posting (номера документов → взвешенная частота) */
        this.post = new Map();
        /** Общие массивы списков документов и число записей в «хвостах» до уплотнения. */
        this._store = { ids: new Int32Array(0), w: new Float64Array(0) };
        this._tail = 0;
        /** stem → слово для показа */
        this.display = new Map();
        this.totalLen = 0;
        this.assocBuilt = false;
        this.assoc = new Map();
        this._vocab = null;
        this._byLen = null;
        this.N = 0;
        this.avgLen = 1;
        if (docs.length) for (const _ of this._indexDocs(docs));
    }

    /**
     * Собрать индекс по частям, отдавая управление браузеру (ввод не ждёт сборки большого
     * индекса). yieldFn — пауза между частями; по умолчанию части по ~10 мс.
     * @param {Array<{id:any, fields:Array<string|{text:string,weight?:number}>}>} docs
     * @param {object} [opts] как у конструктора
     * @param {() => Promise<void>} [yieldFn]
     */
    static async build(docs, opts = {}, yieldFn = null, sliceMs = 10) {
        const index = new SemanticIndex([], opts);
        if (!yieldFn) {
            for (const _ of index._indexDocs(docs));
            return index;
        }
        let t = performance.now();
        for (const _ of index._indexDocs(docs)) {
            if (performance.now() - t > sliceMs) {
                await yieldFn();
                t = performance.now();
            }
        }
        return index;
    }

    /** Разбор документа: основы полей и взвешенные частоты. */
    _readDoc(d) {
        const fields = (d.fields || []).map(normField);
        // Телефоны в любом виде («+7 (912) 345-67-89») — ещё и сплошными цифрами.
        const digits = [];
        for (const f of fields) for (const v of phoneDigitVariants(f.text)) digits.push(v);
        if (digits.length) fields.push({ text: [...new Set(digits)].join(' '), weight: 1 });
        const prepFields = [];
        const tf = new Map();
        let len = 0;
        for (const f of fields) {
            const p = prepareText(f.text);
            const stems = p.stems;
            // Нормализованный текст поля не хранится: поиск идёт по основам, а копия
            // текста каждого документа удваивала память индекса.
            prepFields.push({ stems, w: f.weight });
            len += stems.length;
            for (let i = 0; i < stems.length; i++) {
                const st = stems[i];
                if (!st || st.length < 1) continue;
                if (this.conflate && st.length >= 3) {
                    const cls = this.conflate(p.words[i]);
                    if (cls && cls.length >= 3) {
                        let set = this.morph.get(cls);
                        if (!set) this.morph.set(cls, (set = new Set()));
                        set.add(st);
                    }
                }
                tf.set(st, (tf.get(st) || 0) + f.weight);
                if (!this.display.has(st)) this.display.set(st, p.words[i]);
            }
        }
        return {
            doc: { id: d.id, fields: prepFields, len: Math.max(1, len), tfKeys: [...tf.keys()] },
            tf,
        };
    }

    /**
     * Правка одного документа без пересборки индекса: переписываются списки только его слов.
     * Числа (df, средняя длина, веса) — те же, что после полной сборки.
     * @returns {boolean} false — такого документа нет
     */
    replaceDoc(d) {
        const di = this.docs.findIndex((x) => x.id === d.id);
        if (di < 0) return false;
        const { doc, tf } = this._readDoc(d);
        this._swapDoc(di, doc, tf);
        this._resetDerived();
        return true;
    }

    /** Удаление документа: на его место встаёт последний, номера остальных не меняются. */
    removeDoc(id) {
        const di = this.docs.findIndex((x) => x.id === id);
        if (di < 0) return false;
        const last = this.docs.length - 1;
        const moved = this.docs[last];
        const tf = new Map(moved.tfKeys.map((st) => [st, this.post.get(st).get(last)]));
        this._swapDoc(last, null, new Map());
        if (di !== last) this._swapDoc(di, moved, tf);
        this.docs.length = last;
        this.N = last;
        this.avgLen = last ? this.totalLen / last : 1;
        this._resetDerived();
        return true;
    }

    /** Документ di заменяется другим (или пустым местом). */
    _swapDoc(di, doc, tf) {
        const old = this.docs[di];
        const touch = (st, v) => {
            let p = this.post.get(st);
            if (!p) this.post.set(st, (p = new Posting(this._store)));
            const before = p.ti ? p.ti.length : 0;
            p.set(di, v);
            this._tail += p.ti.length - before;
            if (p.size) this.df.set(st, p.size);
            else {
                this.post.delete(st);
                this.df.delete(st);
                this.display.delete(st);
                for (const set of this.morph.values()) set.delete(st);
            }
        };
        for (const st of old.tfKeys) if (!tf.has(st)) touch(st, undefined);
        for (const [st, v] of tf) touch(st, v);
        this.totalLen += (doc?.len || 0) - old.len;
        this.docs[di] = doc || { id: undefined, fields: [], len: 0, tfKeys: [] };
        this.avgLen = this.N ? this.totalLen / this.N : 1;
    }

    /** Производные словари пересчитаются по запросу. */
    _resetDerived() {
        this._vocab = null;
        this._byLen = null;
        this.assocBuilt = false;
        this._assocGen = null;
        this.assoc = new Map();
    }

    /** Добавление документов; генератор отдаёт управление после каждого документа. */
    *_indexDocs(docs) {
        for (let di = this.docs.length, k = 0; k < docs.length; di++, k++) {
            const { doc, tf } = this._readDoc(docs[k]);
            for (const [st, v] of tf) {
                let m = this.post.get(st);
                if (!m) {
                    m = new Posting(this._store);
                    this.post.set(st, m);
                }
                m.push(di, v);
                this._tail++;
                this.df.set(st, (this.df.get(st) || 0) + 1);
            }
            // Основы документа — массивом (частоты уже в post): Map на каждый документ занимал
            // втрое больше памяти, а читаются только сами основы.
            this.docs.push(doc);
            this.totalLen += doc.len;
            this.N = this.docs.length;
            this.avgLen = this.N ? this.totalLen / this.N : 1;
            yield;
        }
        // Уплотнение: когда хвосты выросли на четверть общих массивов (первая сборка — сразу),
        // всё переписывается в новые общие массивы. Дописывание пары документов не копирует
        // весь индекс.
        if (this._tail && this._tail >= this._store.ids.length * 0.25) yield* this._compactSteps();
    }

    /** Переписать все списки документов в общие типизированные массивы (по частям). */
    *_compactSteps() {
        let total = 0;
        for (const p of this.post.values()) total += p.size;
        const store = { ids: new Int32Array(total), w: new Float64Array(total) };
        let at = 0;
        let step = 0;
        for (const p of this.post.values()) {
            const n = p.size;
            if (p.n) {
                store.ids.set(p.s.ids.subarray(p.o, p.o + p.n), at);
                store.w.set(p.s.w.subarray(p.o, p.o + p.n), at);
            }
            if (p.ti) {
                store.ids.set(p.ti, at + p.n);
                store.w.set(p.tw, at + p.n);
            }
            p.s = store;
            p.o = at;
            p.n = n;
            p.ti = null;
            p.tw = null;
            at += n;
            step += n;
            if (step >= 20000) {
                step = 0;
                yield;
            }
        }
        this._store = store;
        this._tail = 0;
    }

    idf(stem) {
        const df = this.df.get(stem) || 0;
        if (!df) return 0;
        return Math.log(1 + (this.N - df + 0.5) / (df + 0.5));
    }

    get vocab() {
        if (!this._vocab) this._vocab = Array.from(this.post.keys()).sort();
        return this._vocab;
    }

    get byLen() {
        if (!this._byLen) {
            this._byLen = new Map();
            for (const s of this.post.keys()) {
                const l = s.length;
                if (!this._byLen.has(l)) this._byLen.set(l, []);
                this._byLen.get(l).push(s);
            }
        }
        return this._byLen;
    }

    /** Слова словаря, начинающиеся с префикса (бинарный поиск по отсортированному словарю). */
    prefixStems(prefix, limit = 12) {
        const v = this.vocab;
        let lo = 0;
        let hi = v.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (v[mid] < prefix) lo = mid + 1;
            else hi = mid;
        }
        const out = [];
        for (let i = lo; i < v.length && v[i].startsWith(prefix) && out.length < limit * 3; i++) {
            if (v[i] !== prefix) out.push(v[i]);
        }
        out.sort((a, b) => (this.df.get(b) || 0) - (this.df.get(a) || 0));
        return out.slice(0, limit);
    }

    /** Ближайшие по написанию слова словаря (≤ maxDist правок). */
    fuzzyStems(stem, maxDist) {
        const out = [];
        for (let l = stem.length - maxDist; l <= stem.length + maxDist; l++) {
            const bucket = this.byLen.get(l);
            if (!bucket) continue;
            for (const s of bucket) {
                if (s === stem || isNumeric(s)) continue;
                const d = editDistance(stem, s, maxDist);
                if (d <= maxDist) out.push({ s, d });
            }
        }
        out.sort((a, b) => a.d - b.d || (this.df.get(b.s) || 0) - (this.df.get(a.s) || 0));
        return out.slice(0, 4);
    }

    // ---------------------------------------------------------------------
    // Выученные ассоциации (PPMI по совместной встречаемости в записях)
    // ---------------------------------------------------------------------
    ensureAssoc() {
        if (this.assocBuilt) return;
        const g = (this._assocGen ||= this._assocSteps());
        while (!g.next().done);
    }

    /**
     * То же частями по ~sliceMs с отдачей управления (yieldFn) между частями: на большой базе
     * подсчёт занимает сотни миллисекунд, и при ленивом построении он ложился на первый поиск.
     * Синхронный вызов во время построения доделывает его тем же генератором.
     */
    async ensureAssocAsync(yieldFn, sliceMs = 10) {
        if (this.assocBuilt) return;
        const g = (this._assocGen ||= this._assocSteps());
        const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        let t = now();
        while (!this.assocBuilt) {
            if (g.next().done) break;
            if (now() - t > sliceMs) {
                await yieldFn();
                t = now();
            }
        }
    }

    *_assocSteps() {
        const done = () => {
            this.assocBuilt = true;
            this._assocGen = null;
        };
        if (!this.opts.learn || this.N < 6 || this.N > this.opts.maxLearnDocs) return done();
        const maxDf = Math.max(3, Math.floor(this.N * 0.35));
        const ids = new Map();
        const names = [];
        const idOf = (st) => {
            let v = ids.get(st);
            if (v === undefined) {
                v = names.length;
                ids.set(st, v);
                names.push(st);
            }
            return v;
        };
        const pair = new Map();
        for (const d of this.docs) {
            yield;
            const cand = [];
            for (const st of d.tfKeys) {
                const df = this.df.get(st) || 0;
                if (df < 2 || df > maxDf || st.length < 3 || isNumeric(st)) continue;
                cand.push(st);
            }
            if (cand.length < 2) continue;
            cand.sort((a, b) => this.idf(b) - this.idf(a));
            const top = cand.slice(0, 28).map(idOf);
            for (let i = 0; i < top.length; i++) {
                for (let j = i + 1; j < top.length; j++) {
                    const a = Math.min(top[i], top[j]);
                    const b = Math.max(top[i], top[j]);
                    const k = a * 1048576 + b;
                    pair.set(k, (pair.get(k) || 0) + 1);
                }
            }
        }
        const nb = new Map();
        const add = (a, b, v) => {
            let l = nb.get(a);
            if (!l) {
                l = [];
                nb.set(a, l);
            }
            l.push({ s: b, v });
        };
        let step = 0;
        for (const [k, c] of pair) {
            if (++step % 4000 === 0) yield;
            if (c < 2) continue;
            const ia = Math.floor(k / 1048576);
            const ib = k % 1048576;
            const sa = names[ia];
            const sb = names[ib];
            const pmi = Math.log((c * this.N) / ((this.df.get(sa) || 1) * (this.df.get(sb) || 1)));
            if (pmi < 1) continue;
            const v = pmi * (c / (c + 1.5));
            add(sa, sb, v);
            add(sb, sa, v);
        }
        const assoc = new Map();
        for (const [st, l] of nb) {
            if (++step % 2000 === 0) yield;
            l.sort((x, y) => y.v - x.v);
            assoc.set(st, l.slice(0, 6));
        }
        this.assoc = assoc;
        done();
    }

    /** Выученные соседи слова: [{ s, v }] (v ≈ 1…6). */
    neighbors(stem) {
        this.ensureAssoc();
        return this.assoc.get(stem) || [];
    }

    // ---------------------------------------------------------------------
    // Сегментация и кандидаты
    // ---------------------------------------------------------------------
    segment(words) {
        const stems = [];
        const disp = [];
        for (const w of words) {
            if (QUERY_STOP.has(w)) continue;
            const st = stemWord(w);
            if (!st) continue;
            stems.push(st);
            disp.push(w);
        }
        // если остались одни служебные слова — ищем по ним же
        if (!stems.length) {
            for (const w of words) {
                const st = stemWord(w);
                if (st) {
                    stems.push(st);
                    disp.push(w);
                }
            }
        }
        const terms = [];
        const maxLen = thesaurusMaxPhraseLen();
        let i = 0;
        while (i < stems.length) {
            let took = 0;
            for (let len = Math.min(maxLen, stems.length - i); len >= 2; len--) {
                const key = stems.slice(i, i + len).join(' ');
                if (isThesaurusKey(key)) {
                    terms.push({ key, stems: stems.slice(i, i + len), words: disp.slice(i, i + len) });
                    took = len;
                    break;
                }
            }
            if (!took) {
                if (NEGATIONS.has(stems[i]) && i + 1 < stems.length) {
                    terms.push({
                        key: stems[i] + ' ' + stems[i + 1],
                        stems: [stems[i], stems[i + 1]],
                        words: [disp[i], disp[i + 1]],
                        negation: true,
                    });
                    took = 2;
                } else if (NEGATIONS.has(stems[i]) && stems.length > 1) {
                    took = 1; // одинокая частица «не» — шум
                    i += took;
                    continue;
                } else {
                    terms.push({ key: stems[i], stems: [stems[i]], words: [disp[i]] });
                    took = 1;
                }
            }
            i += took;
        }
        return terms;
    }

    /** Единицы, которыми может быть «закрыт» термин запроса. */
    candidates(term, strict = false) {
        const units = [];
        const seen = new Set();
        const present = (stems) => stems.every((s) => this.post.has(s));
        const push = (stems, weight, kind, label) => {
            const key = stems.join(' ');
            if (seen.has(key) || !present(stems)) return;
            seen.add(key);
            units.push({ stems, weight, kind, label: label || stems.map((s) => this.display.get(s) || s).join(' ') });
        };
        const single = term.stems.length === 1;
        // точное совпадение
        push(term.stems, W.exact, 'exact');
        if (term.negation) push([term.stems[1]], 0.7, 'exact');
        const mainStem = term.negation ? term.stems[1] : term.stems[0];
        // другие формы того же слова («внешних» → «внешней»)
        // Только когда точной формы в базе нет или она единична: иначе формы частых слов
        // добавляют шум (проверено на реальной базе знаний).
        if (
            this.conflate &&
            (single || term.negation) &&
            (this.df.get(mainStem) || 0) <= (this.opts.morphMaxDf ?? 2)
        ) {
            const word = term.negation ? term.words[1] : term.words[0];
            const cls = word ? this.conflate(word) : '';
            for (const st of this.morph.get(cls) || []) push([st], W.morph, 'morph');
        }
        // начало слова
        if (single && mainStem.length >= 3) {
            for (const p of this.prefixStems(mainStem, 10)) push([p], W.prefix, 'prefix');
        }
        // синонимы тезауруса
        const syn = strict ? W.synonym * (typeof strict === 'number' ? strict : 1) : W.synonym;
        for (const u of relatedUnitsForKey(term.key)) push(u.stems, syn, 'synonym');
        for (const u of weakUnitsForKey(term.key)) push(u.stems, W.topic, 'topic');
        // выученные ассоциации (в строгом режиме подсказок — нет: на малой базе это шум)
        if (!strict && (single || term.negation)) {
            for (const n of this.neighbors(mainStem)) {
                push([n.s], Math.min(W.context, 0.18 + n.v * 0.07), 'context');
            }
        }
        // опечатки: только если точного совпадения нет
        const hasExact = units.some((u) => u.kind === 'exact');
        if (!hasExact && mainStem.length >= (strict ? 6 : 4) && !isNumeric(mainStem)) {
            const maxD = mainStem.length >= 8 ? 2 : 1;
            for (const f of this.fuzzyStems(mainStem, maxD)) {
                push([f.s], W.typo - 0.08 * (f.d - 1), 'typo');
            }
        }
        return units;
    }

    // ---------------------------------------------------------------------
    // Поиск
    // ---------------------------------------------------------------------
    /** Редкость самого термина запроса; если его нет в базе — медианная редкость слова базы. */
    _termIdf(term) {
        const known = term.stems.filter((st) => this.post.has(st));
        if (known.length === term.stems.length)
            return known.reduce((a, st) => a + this.idf(st), 0) / known.length;
        if (this._medianIdf === undefined || this._medianIdfN !== this.N) {
            const v = [...this.post.keys()].map((st) => this.idf(st)).sort((a, b) => a - b);
            this._medianIdf = v.length ? v[v.length >> 1] : 1;
            this._medianIdfN = this.N;
        }
        return this._medianIdf;
    }

    _unitDocs(unit, idfCap = Infinity) {
        // документы, где есть все слова единицы; значение — оценка (вес × idf × насыщение tf)
        const out = new Map();
        const stems = unit.stems;
        let first = this.post.get(stems[0]);
        if (!first) return out;
        let anchor = first;
        let anchorStem = stems[0];
        for (const st of stems) {
            const p = this.post.get(st);
            if (!p) return out;
            if (p.size < anchor.size) {
                anchor = p;
                anchorStem = st;
            }
        }
        const idfAvg = Math.min(idfCap, stems.reduce((a, s) => a + this.idf(s), 0) / stems.length);
        // Пересечение списков: номера в каждом идут по возрастанию, поэтому у остальных слов
        // курсор только движется вперёд (бинарным поиском от текущего места).
        const others = [];
        for (const st of stems) {
            const p = this.post.get(st);
            if (p !== anchor && !others.includes(p)) others.push(p);
        }
        const cur = new Array(others.length).fill(0);
        for (let ka = 0, na = anchor.size; ka < na; ka++) {
            const di = anchor.idAt(ka);
            let tfMin = anchor.wAt(ka);
            let ok = true;
            for (let j = 0; j < others.length; j++) {
                const p = others[j];
                const k = p.seek(di, cur[j]);
                cur[j] = k;
                if (k >= p.size || p.idAt(k) !== di) {
                    ok = false;
                    break;
                }
                const v = p.wAt(k);
                if (v < tfMin) tfMin = v;
            }
            if (!ok) continue;
            const dl = this.docs[di].len;
            const tfn = tfMin / (1 - B + (B * dl) / this.avgLen);
            const sat = (tfn * (K1 + 1)) / (tfn + K1);
            out.set(di, unit.weight * idfAvg * sat);
        }
        void anchorStem;
        return out;
    }

    /**
     * @param {string} query
     * @param {{ limit?: number, boost?: (id:any)=>number, allowLayout?: boolean, strict?: boolean|number }} [opts]
     *   strict — подсказки: без замен «по контексту», опечатки — только в длинных словах; число — множитель веса синонимов
     * @returns {{ hits: Array<{id:any, index:number, score:number, why:string[], kinds:string[], exact:boolean}>, soft: boolean, suggestion: string|null, terms: number }}
     */
    search(query, opts = {}) {
        const limit = opts.limit || 100;
        const phone = normalizePhoneQuery(query);
        if (phone) query = phone;
        const parsed = parseQuery(query);
        const res = this._searchParsed(parsed, opts, '');
        let hits = res.hits;
        let suggestion = this.suggest(query, parsed);
        // неверная раскладка: пробуем исправленный запрос, если исходный почти ничего не дал
        if (opts.allowLayout !== false) {
            const fixed = fixKeyboardLayout(String(query || ''));
            if (fixed && (!hits.length || res.weak)) {
                const p2 = parseQuery(fixed);
                const r2 = this._searchParsed(p2, opts, 'layout');
                if (r2.hits.length > hits.length || (r2.hits[0] && (!hits[0] || r2.hits[0].score > hits[0].score))) {
                    hits = r2.hits;
                    suggestion = null;
                }
            }
            // транслит: «kriptopro» → «криптопро», «rutoken» → «рутокен»
            const tr = transliterateLatinQuery(String(query || ''));
            if (tr && (!hits.length || res.weak)) {
                const r3 = this._searchParsed(parseQuery(tr), opts, 'translit');
                if (r3.hits.length && (!hits.length || r3.hits[0].score > hits[0].score)) {
                    hits = r3.hits;
                    suggestion = null;
                }
            }
        }
        if (opts.boost) {
            for (const h of hits) {
                const m = opts.boost(h.id);
                if (m && m > 0) h.score *= m;
            }
            hits.sort((a, b) => b.score - a.score || a.index - b.index);
        }
        return { hits: hits.slice(0, limit), soft: res.soft, suggestion, terms: res.terms };
    }

    _searchParsed(parsed, opts, tag) {
        const terms = this.segment(parsed.words);
        const phraseOnly = !terms.length && parsed.phrases.length;
        const usePhrases = parsed.phrases;
        if (!terms.length && !phraseOnly) return { hits: [], soft: false, weak: true, terms: 0 };

        // термины фраз добавляются как обязательные
        const allTerms = terms.slice();
        for (const ph of usePhrases) {
            if (ph.length) allTerms.push({ key: ph.join(' '), stems: ph, words: ph, phrase: true });
        }

        // по каждому термину: карта doc → { s, kind, label, unit }
        const perTerm = [];
        // opts.strict — подсказки по свободному тексту: без слабых замен, и замена весит не больше
        // исходного слова (иначе отсутствующее в базе слово «находит» редкое чужое).
        const strict = opts.strict ? (typeof opts.strict === 'number' ? opts.strict : true) : false;
        for (const t of allTerms) {
            const units = this.candidates(t, strict);
            const own = strict ? this._termIdf(t) : Infinity;
            const m = new Map();
            for (const u of units) {
                const docs = this._unitDocs(u, u.kind === 'exact' ? Infinity : own);
                for (const [di, s] of docs) {
                    const cur = m.get(di);
                    if (!cur) m.set(di, { s, kind: u.kind, label: u.label, unit: u, second: 0 });
                    else if (s > cur.s) {
                        cur.second = Math.max(cur.second, cur.s);
                        cur.s = s;
                        cur.kind = u.kind;
                        cur.label = u.label;
                        cur.unit = u;
                    } else cur.second = Math.max(cur.second, s);
                }
            }
            perTerm.push({ term: t, m, units });
        }

        const n = perTerm.length;
        // opts.weights — важность слов запроса (основа → множитель): «подскажите» почти ничего не
        // весит, «МЧД» — полный вес. Доля совпавшего в мягком режиме тоже считается по весу.
        const tw = perTerm.map(({ term }) => {
            if (!opts.weights) return 1;
            const ws = term.stems.map((s) => opts.weights.get(s) ?? 1);
            return ws.length ? (term.phrase ? Math.max(...ws) : ws.reduce((a, b) => a + b, 0) / ws.length) : 1;
        });
        const totalW = tw.reduce((a, b) => a + b, 0) || 1;
        const run = (mode) => {
            const acc = new Map();
            for (let ti = 0; ti < n; ti++) {
                for (const [di, v] of perTerm[ti].m) {
                    let a = acc.get(di);
                    if (!a) {
                        a = { score: 0, matched: 0, mw: 0, per: new Array(n).fill(null) };
                        acc.set(di, a);
                    }
                    a.score += tw[ti] * (v.s + 0.15 * v.second);
                    a.matched++;
                    a.mw += tw[ti];
                    a.per[ti] = v;
                }
            }
            // minShould — доля слов запроса, которые должны найтись (по умолчанию половина).
            const share = opts.minShould > 0 && opts.minShould < 1 ? opts.minShould : 0.5;
            const need = mode === 'all' ? n : Math.max(1, Math.ceil(n * share));
            const out = [];
            for (const [di, a] of acc) {
                if (opts.weights && mode !== 'all') {
                    if (a.mw < totalW * share - 1e-9) continue;
                } else if (a.matched < need) continue;
                // Мягкий режим подсказок: все слова — полный вес, часть — меньше по доле слов.
                const frac = opts.weights ? a.mw / totalW : a.matched / n;
                const k =
                    mode === 'all' || (opts.match === 'some' && a.matched === n)
                        ? 1
                        : opts.match === 'some'
                          ? SOFT_BASE + SOFT_SPAN * frac
                          : 0.6;
                out.push({ di, a, score: a.score * k });
            }
            return out;
        };
        // match: 'some' — ранжирование по числу и весу совпавших слов без отсечения документов,
        // где нет редкого слова запроса (подсказки по свободному тексту заметок).
        let scored = opts.match === 'some' && n > 1 ? run('some') : run('all');
        let soft = false;
        if (!scored.length && n > 1) {
            scored = run('some');
            soft = scored.length > 0;
        }

        // исключения
        if (parsed.excludes.length) {
            scored = scored.filter((x) => {
                const d = this.docs[x.di];
                return !parsed.excludes.some((e) => d.tfKeys.includes(e));
            });
        }
        // фразы в кавычках: слова подряд в одном поле
        if (usePhrases.length) {
            scored = scored.filter((x) => usePhrases.every((ph) => this._hasPhrase(this.docs[x.di], ph)));
        }

        // близость и точность заголовка
        const top = scored.sort((a, b) => b.score - a.score).slice(0, 300);
        const qStems = terms.flatMap((t) => t.stems);
        for (const x of top) {
            const d = this.docs[x.di];
            if (terms.length > 1) x.score += this._proximityBonus(d, perTerm, x);
            const f0 = d.fields[0];
            if (f0 && qStems.length && f0.stems.length) {
                const set = new Set(f0.stems);
                if (qStems.every((s) => set.has(s))) {
                    x.score *= f0.stems.length <= qStems.length + 1 ? 1.5 : 1.15;
                }
            }
        }
        top.sort((a, b) => b.score - a.score || a.di - b.di);

        const hits = top.map((x) => {
            const why = [];
            const kinds = new Set();
            let allExact = true;
            for (let ti = 0; ti < n; ti++) {
                const v = x.a.per[ti];
                if (!v) continue;
                kinds.add(v.kind);
                if (v.kind !== 'exact' && v.kind !== 'morph') {
                    allExact = false;
                    const label = KIND_LABEL[v.kind];
                    const src = perTerm[ti].term.words.join(' ');
                    if (v.kind === 'prefix') continue;
                    why.push(
                        v.kind === 'typo'
                            ? `${label}: «${src}» → «${v.label}»`
                            : `${label}: «${src}» → «${v.label}»`,
                    );
                }
            }
            if (tag === 'layout') why.unshift(KIND_LABEL.layout);
            return {
                id: this.docs[x.di].id,
                index: x.di,
                score: x.score,
                why: why.slice(0, 3),
                kinds: Array.from(kinds),
                exact: allExact && !soft,
            };
        });
        const weak = !hits.length || hits.every((h) => !h.exact);
        return { hits, soft, weak, terms: n };
    }

    _hasPhrase(doc, phraseStems) {
        for (const f of doc.fields) {
            const s = f.stems;
            if (s.length < phraseStems.length) continue;
            outer: for (let i = 0; i + phraseStems.length <= s.length; i++) {
                for (let j = 0; j < phraseStems.length; j++) if (s[i + j] !== phraseStems[j]) continue outer;
                return true;
            }
        }
        return false;
    }

    _proximityBonus(doc, perTerm, x) {
        let bonus = 0;
        for (let ti = 0; ti + 1 < perTerm.length; ti++) {
            const va = x.a.per[ti];
            const vb = x.a.per[ti + 1];
            if (!va || !vb) continue;
            const sa = new Set(va.unit.stems);
            const sb = new Set(vb.unit.stems);
            const w = Math.min(va.s, vb.s);
            let best = 0;
            for (const f of doc.fields) {
                const s = f.stems;
                let lastA = -100;
                for (let i = 0; i < s.length; i++) {
                    if (sa.has(s[i])) lastA = i;
                    if (sb.has(s[i]) && lastA >= 0) {
                        const dist = i - lastA;
                        if (dist === 1) best = Math.max(best, 0.35);
                        else if (dist > 0 && dist <= 4) best = Math.max(best, 0.15);
                    }
                    if (sb.has(s[i])) {
                        // обратный порядок рядом тоже считается
                        for (let k = Math.max(0, i - 4); k < i; k++) {
                            if (sa.has(s[k])) best = Math.max(best, i - k === 1 ? 0.25 : 0.1);
                        }
                    }
                }
            }
            bonus += best * w;
        }
        return bonus;
    }

    /**
     * Подсказка «Возможно, вы искали …»: заменяет слова запроса, которых нет в базе,
     * ближайшими по написанию словами базы. null — подсказка не нужна.
     */
    suggest(query, parsedArg) {
        const parsed = parsedArg || parseQuery(query);
        if (!parsed.words.length || !this.N) return null;
        let changed = false;
        const out = [];
        for (const w of parsed.words) {
            const st = stemWord(w);
            if (
                QUERY_STOP.has(w) ||
                NEGATIONS.has(w) ||
                !st ||
                w.length < 4 ||
                isNumeric(w) ||
                this.post.has(st) ||
                this.prefixStems(st, 1).length ||
                isThesaurusKey(st)
            ) {
                out.push(w);
                continue;
            }
            const maxD = st.length >= 8 ? 2 : 1;
            const f = this.fuzzyStems(st, maxD)[0];
            if (f) {
                out.push(this.display.get(f.s) || f.s);
                changed = true;
            } else out.push(w);
        }
        return changed ? out.join(' ') : null;
    }

    get size() {
        return this.N;
    }
}

// ---------------------------------------------------------------------------
// Кэш индексов по содержимому
// ---------------------------------------------------------------------------
const cache = new Map();
const CACHE_LIMIT = 8;

/** Подпись содержимого: меняется при любом изменении текстов/порядка записей. */
export function docsSignature(docs) {
    let h = 0x811c9dc5 ^ docs.length;
    for (const d of docs) {
        h = fnv(String(d.id), h);
        for (const f of d.fields || []) {
            const t = typeof f === 'string' ? f : (f && f.text) || '';
            h = fnv(t, h);
            h = fnv('|', h);
        }
        h = fnv('#', h);
    }
    return h;
}

/**
 * Индекс с кэшем: пока тексты не изменились, повторные запросы не перестраивают индекс.
 * @param {string} key имя корпуса ('bookmarks', 'favorites', 'global'…)
 */
export function getSemanticIndex(key, docs, opts) {
    const sig = docsSignature(docs);
    const hit = cache.get(key);
    if (hit && hit.sig === sig) return hit.index;
    const index = new SemanticIndex(docs, opts);
    cache.delete(key);
    cache.set(key, { sig, index });
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return index;
}

export function clearSemanticCache(key) {
    if (key) cache.delete(key);
    else cache.clear();
}
