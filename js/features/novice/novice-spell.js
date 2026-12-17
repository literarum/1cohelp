'use strict';

/**
 * Орфография для режима новичка: опечатки в ответе клиенту («пожаоуйста», «сертфиикат»,
 * «бухглатерию», «тчо»).
 *
 * Два словаря:
 *  1. общий русский словарь Hunspell (vendor/hunspell-ru, BSD-3, А. Лебедев): основы и правила
 *     окончаний — проверяется любая словоформа («проконсультируют», «секунд»);
 *  2. словарь базы (встроенные знания + своя база): рабочие слова, которых нет в общем словаре
 *     («автонастройка», «токен», «перевыпуск»), и частоты — для выбора лучшего исправления.
 *
 * Исправления — слова на расстоянии одной правки (лишняя, пропущенная, заменённая буква,
 * две соседние буквы переставлены) плюс повтор слога («отзывывов»). Уверенным считается
 * исправление, у которого нет равного соперника: только такие «Обработать» применяет само,
 * остальные показываются подсказкой.
 */

const ALPHABET = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';

/** Соседние клавиши русской раскладки — замена на соседнюю букву дешевле. */
const ROWS = ['йцукенгшщзхъ', 'фывапролджэ', 'ячсмитьбю'];
const NEAR = new Map();
ROWS.forEach((row, r) => {
    for (let i = 0; i < row.length; i++) {
        const set = new Set();
        for (const [dr, di] of [
            [0, -1],
            [0, 1],
            [-1, 0],
            [-1, 1],
            [1, 0],
            [1, -1],
        ]) {
            const ch = ROWS[r + dr]?.[i + di];
            if (ch) set.add(ch);
        }
        NEAR.set(row[i], set);
    }
});

/** Разбор .aff: правила окончаний SFX (флаг, отбрасываемое, добавляемое, условие). */
export function parseAff(text) {
    const rules = new Map();
    for (const line of String(text || '').split('\n')) {
        const p = line.trim().split(/\s+/);
        if (p[0] !== 'SFX' || p.length < 5) continue;
        const [, flag, strip, add, cond] = p;
        const a = add === '0' ? '' : add.split('/')[0];
        let arr = rules.get(a);
        if (!arr) rules.set(a, (arr = []));
        arr.push({
            flag,
            strip: strip === '0' ? '' : strip,
            cond: cond === '.' ? null : new RegExp(`${cond}$`, 'u'),
        });
    }
    return rules;
}

/** Разбор .dic: основа → флаги. */
export function parseDic(text) {
    const dic = new Map();
    const lines = String(text || '').split('\n');
    for (let i = 1; i < lines.length; i++) {
        const l = lines[i].trim();
        if (!l) continue;
        const slash = l.indexOf('/');
        const w = slash < 0 ? l : l.slice(0, slash);
        const f = slash < 0 ? '' : l.slice(slash + 1);
        dic.set(w, (dic.get(w) || '') + f);
    }
    return dic;
}

export class Speller {
    /**
     * @param {{ aff?: string, dic?: string, rules?: Map, stems?: Map,
     *           lexicon?: Iterable<[string, number]> }} src
     */
    constructor(src = {}) {
        this.rules = src.rules || parseAff(src.aff);
        this.stems = src.stems || parseDic(src.dic);
        this.maxAdd = 0;
        for (const a of this.rules.keys()) this.maxAdd = Math.max(this.maxAdd, a.length);
        /** Рабочие слова базы: слово → частота. */
        this.freq = new Map();
        /** Начала рабочих слов (для словоформ: «автонастройк» → «автонастройку»). */
        this.prefixes = new Set();
        for (const [w, n] of src.lexicon || []) this.addWord(w, n);
        this.cache = new Map();
    }

    get ready() {
        return this.stems.size > 0;
    }

    addWord(word, n = 1) {
        const w = String(word || '').toLowerCase();
        if (w.length < 2) return;
        this.freq.set(w, (this.freq.get(w) || 0) + n);
        if (w.length >= 6) this.prefixes.add(w.slice(0, -2));
    }

    /** Словоформа есть в общем словаре (по основе и правилам окончаний). */
    inDictionary(word) {
        const variants = new Set([word, word.replace(/ё/g, 'е')]);
        for (const w of variants) {
            if (this.stems.has(w)) return true;
            const cap = w[0].toUpperCase() + w.slice(1);
            if (this.stems.has(cap)) return true;
            for (let n = 0; n <= Math.min(this.maxAdd, w.length - 1); n++) {
                const rs = this.rules.get(n ? w.slice(-n) : '');
                if (!rs) continue;
                const base = n ? w.slice(0, -n) : w;
                for (const r of rs) {
                    const stem = base + r.strip;
                    const f = this.stems.get(stem);
                    if (f && f.includes(r.flag) && (!r.cond || r.cond.test(stem))) return true;
                }
            }
        }
        return false;
    }

    /** Слово написано правильно (общий словарь, словарь базы или его словоформа). */
    known(word) {
        const w = String(word || '').toLowerCase();
        if (!w) return true;
        const hit = this.cache.get(w);
        if (hit !== undefined) return hit;
        let ok = this.freq.has(w) || this.inDictionary(w);
        // Словоформа рабочего слова («автонастройку» от «автонастройка») — но не опечатка в нём:
        // «отчетнось» тоже начинается с «отчетнос», а от «отчетность» её отделяет одна буква.
        if (
            !ok &&
            w.length >= 6 &&
            (this.prefixes.has(w.slice(0, -1)) ||
                this.prefixes.has(w.slice(0, -2)) ||
                this.prefixes.has(w.slice(0, -3)))
        )
            ok = !this.nearWorkWord(w);
        if (this.cache.size > 20000) this.cache.clear();
        this.cache.set(w, ok);
        return ok;
    }

    /** Есть частое рабочее слово на расстоянии одной правки (вставка, замена, перестановка). */
    nearWorkWord(w) {
        for (const c of this.edits(w).keys()) {
            // «отправкам» / «отправка» — другое окончание, а не опечатка.
            if (c.startsWith(w) || w.startsWith(c) || c.slice(0, -1) === w.slice(0, -1)) continue;
            if ((this.freq.get(c) || 0) >= 3) return true;
        }
        return false;
    }

    /** Варианты на расстоянии одной правки, с ценой правки. */
    edits(word) {
        const out = new Map();
        // Первую букву ошибаются редко: «виндус» — не «индус», «извените» — не «звените».
        const put = (w, cost, kind, at = 1) => {
            if (!w || w === word) return;
            if (at === 0) cost += 0.5;
            const prev = out.get(w);
            if (!prev || prev.cost > cost) out.set(w, { cost, kind });
        };
        const n = word.length;
        for (let i = 0; i <= n; i++) {
            const a = word.slice(0, i);
            const b = word.slice(i);
            // Лишняя буква («пожаолуйста»): удвоение дешевле.
            if (b)
                put(
                    a + b.slice(1),
                    b[0] === a[a.length - 1] || b[0] === b[1] ? 0.3 : 0.5,
                    b[0] === a[a.length - 1] || b[0] === b[1] ? 'double' : 'del',
                    i,
                );
            // Переставлены соседние буквы («тчо», «бухглатерию»).
            if (b.length > 1) put(a + b[1] + b[0] + b.slice(2), 0.3, 'swap', i);
            // Буква уехала на две позиции («подтервждение»).
            if (b.length > 2) {
                put(a + b[1] + b[2] + b[0] + b.slice(3), 0.5, 'move', i);
                put(a + b[2] + b[0] + b[1] + b.slice(3), 0.5, 'move', i);
            }
            for (const ch of ALPHABET) {
                // Пропущенная буква («сертфикат»).
                put(a + ch + b, 0.6, 'ins', i);
                // Заменённая буква: соседняя клавиша — частая опечатка.
                if (b && ch !== b[0])
                    put(a + ch + b.slice(1), NEAR.get(b[0])?.has(ch) ? 0.6 : 0.9, 'sub', i);
            }
        }
        // Повтор слога («отзывывов», «заяявления»).
        const rep = word.replace(/(\p{L}{1,3})\1/gu, '$1');
        if (rep !== word) put(rep, 0.4, 'repeat');
        return out;
    }

    /**
     * Проверка слова.
     * @returns {{ ok: boolean, suggestions: Array<{word:string, cost:number}>, confident: boolean }}
     */
    check(word) {
        const w = String(word || '');
        const low = w.toLowerCase();
        if (!this.ready || low.length < 4 || !/^[а-яё]+$/u.test(low) || this.known(low))
            return { ok: true, suggestions: [], confident: false };
        const cands = [];
        for (const [c, e] of this.edits(low)) {
            // Кандидат — только настоящее слово (общий словарь или словарь базы), без догадок
            // по началу слова.
            if (e.cost >= 1 || !(this.freq.has(c) || this.inDictionary(c))) continue;
            const f = this.freq.get(c) || 0;
            // Частое рабочее слово — вероятнее; общий словарь без частоты — нейтрально.
            cands.push({
                word: c,
                cost: e.cost - Math.min(0.5, Math.log10(1 + f) / 6),
                freq: f,
                kind: e.kind,
            });
        }
        cands.sort((a, b) => a.cost - b.cost || b.freq - a.freq);
        const best = cands[0];
        const second = cands[1];
        const confident = Boolean(
            best &&
            (low.length >= 5 || best.cost <= 0.3) &&
            best.cost <= 0.9 &&
            // Перестановка, сдвиг или повтор букв — явная опечатка; пропуск, лишняя или
            // заменённая буква — только если исправленное слово встречается в базе
            // («нейронку» не превращается в «нейрону»).
            (/^(swap|move|repeat|double)$/.test(best.kind) || best.freq >= 3) &&
            (!second || second.cost - best.cost >= 0.25 || best.freq >= 10 * (second.freq + 1)),
        );
        const fix = (c) => (w[0] !== low[0] ? c[0].toUpperCase() + c.slice(1) : c);
        return {
            ok: false,
            suggestions: cands.slice(0, 3).map((c) => ({ word: fix(c.word), cost: c.cost })),
            confident,
        };
    }
}

/**
 * Добавить рабочие слова базы. Частая опечатка («пожалуйсто») словом не становится: если
 * словарь уверенно исправляет её на слово, которое в базе встречается в 10 раз чаще, — пропуск.
 * @param {Speller} speller
 * @param {Iterable<[string, number]>} words
 * @returns {number} сколько слов добавлено
 */
export function addWorkWords(speller, words) {
    if (!speller?.ready) return 0;
    const list = [...(words || [])].filter(([w]) => w && !speller.freq.has(String(w)));
    const incoming = new Map(list.map(([w, n]) => [String(w).toLowerCase(), n]));
    let added = 0;
    for (const [w0, n] of list) {
        const w = String(w0).toLowerCase();
        if (!speller.inDictionary(w)) {
            const c = speller.check(w);
            const best = c.suggestions?.[0]?.word;
            const bestFreq = (best && (speller.freq.get(best) || incoming.get(best))) || 0;
            if (!c.ok && c.confident && best && bestFreq >= 10 * n) continue;
        }
        speller.addWord(w, n);
        added++;
    }
    if (added) speller.cache.clear();
    return added;
}

let loading = null;

/**
 * Загрузить словарь (один раз; файл кэшируется service worker при первом использовании).
 * @param {Iterable<[string, number]>} [lexicon] рабочие слова базы
 * @returns {Promise<Speller|null>}
 */
export function loadSpeller(lexicon = []) {
    if (!loading)
        loading = (async () => {
            try {
                const base = new URL('../../../vendor/hunspell-ru/', import.meta.url);
                const [aff, dic] = await Promise.all(
                    ['index.aff', 'index.dic'].map(async (f) => {
                        const r = await fetch(new URL(f, base));
                        if (!r.ok) throw new Error(`${f}: ${r.status}`);
                        return r.text();
                    }),
                );
                return new Speller({ aff, dic, lexicon });
            } catch (err) {
                console.warn('[novice-spell] словарь не загружен:', err);
                loading = null;
                return null;
            }
        })();
    return loading;
}
