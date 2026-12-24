'use strict';

/**
 * Предметный словарь из своей базы: устойчивые выражения и типы связей между терминами.
 *
 * Поиск по отдельным словам теряет смысл выражений: «контейнер закрытого ключа», «протокол
 * входного контроля», «подписка на оператора», «не найден плательщик» — это самостоятельные
 * понятия, а не набор слов. Здесь из текстов базы (статьи, регламенты, закладки, ответы
 * наставников) выделяются словосочетания из 2–3 слов, которые встречаются вместе намного чаще,
 * чем случайно (взаимная информация, PMI), и не реже minCount раз.
 *
 * Использование: совпадение выражения из заметок с выражением материала — отдельный сигнал
 * ранжирования (сильнее, чем совпадение тех же слов по отдельности).
 *
 * Типы связей (для словаря и подсказок): сокращение (СКЗИ — средство криптографической
 * защиты), сленг, принадлежность (ЕФС-1 — СФР), противопоставление (принят — не принят).
 * Синонимами связанные слова не считаются: «сертификат» и «контейнер» встречаются вместе, но
 * не заменяют друг друга — подмены при поиске нет.
 */

import { prepareText } from '../search-text-utils.js';
import { stripTags } from '../../utils/text.js';
import { words } from './novice-text.js';
import { runSync, runSliced } from './novice-slice.js';

const STOP = new Set(
    'и в во на не с со по для что как это к ко о об от из у за при или а но же ли бы то так уже если его ее её их все всё вы мы он она они я мне вам нас до после через без над под между который которые которых этот эта эти этого там тут здесь ещё еще очень можно нужно надо есть был была было были будет быть вот да нет также там чтобы может могут вас ваш вашей ваша наш будут сам сама'.split(
        ' ',
    ),
);
/** Предлог внутри выражения из трёх слов: «подписка на оператора», «отчёт по форме». */
const PREP_MID = new Set(['на', 'в', 'по', 'для', 'с', 'о', 'от', 'из', 'к', 'при', 'без']);

const CHUNK_RE = /[.,;:!?()[\]{}\n\r«»"“”„—–|/\\]+/u;

const stemOf = (w) => prepareText(w).stems[0] || w;

/**
 * Выучить устойчивые выражения.
 * @param {string[]} texts
 * @param {{minCount?:number, maxTerms?:number, maxTexts?:number, minPmi?:number}} [opts]
 * @returns {Map<string, {surface:string, count:number, score:number, n:number}>} ключ — основы
 *   слов через пробел
 */
export function learnTerms(texts, opts = {}) {
    return runSync(termSteps(texts, opts));
}

/** То же частями: между частями управление отдаётся браузеру (yieldFn). */
export function learnTermsAsync(texts, opts = {}, yieldFn = null) {
    return yieldFn ? runSliced(termSteps(texts, opts), yieldFn) : Promise.resolve(learnTerms(texts, opts));
}

function* termSteps(texts, opts) {
    const minCount = opts.minCount ?? 3;
    const maxTerms = opts.maxTerms ?? 4000;
    const maxTexts = opts.maxTexts ?? 40000;
    const minPmi = opts.minPmi ?? 2.2;
    const uni = new Map();
    const bi = new Map();
    const tri = new Map();
    const surface = new Map();
    const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    const seeSurface = (k, s) => {
        let m = surface.get(k);
        if (!m) surface.set(k, (m = new Map()));
        if (m.size < 8 || m.has(s)) m.set(s, (m.get(s) || 0) + 1);
    };
    let N = 0;
    let t = 0;
    for (const text of texts) {
        if (t++ >= maxTexts) break;
        yield;
        for (const chunk of String(text || '').split(CHUNK_RE)) {
            const w = words(chunk);
            if (w.length < 2) continue;
            const st = w.map((x) => (STOP.has(x) ? null : stemOf(x)));
            for (let i = 0; i < w.length; i++) {
                if (!st[i] || /^\d+$/.test(w[i])) continue;
                N++;
                bump(uni, st[i]);
                const a = st[i];
                const b = st[i + 1];
                // Двухсловное: два содержательных слова или «не» + слово.
                if (b && !/^\d+$/.test(w[i + 1])) {
                    const k = `${a} ${b}`;
                    bump(bi, k);
                    seeSurface(k, `${w[i]} ${w[i + 1]}`);
                }
                // Трёхсловное: слово — (слово или предлог) — слово.
                const mid = st[i + 1] || (PREP_MID.has(w[i + 1]) ? w[i + 1] : null);
                const c = st[i + 2];
                if (mid && c && !/^\d+$/.test(w[i + 2])) {
                    const k = `${a} ${mid} ${c}`;
                    bump(tri, k);
                    seeSurface(k, `${w[i]} ${w[i + 1]} ${w[i + 2]}`);
                }
            }
            // «не найден плательщик», «не удалось расшифровать»: отрицание — часть выражения.
            for (let i = 0; i + 2 < w.length; i++) {
                if (w[i] !== 'не' || !st[i + 1] || !st[i + 2]) continue;
                const k = `не ${st[i + 1]} ${st[i + 2]}`;
                bump(tri, k);
                seeSurface(k, `не ${w[i + 1]} ${w[i + 2]}`);
            }
        }
    }
    if (!N) return new Map();
    const pmi = (c, parts) => {
        let denom = 1;
        for (const p of parts) denom *= (uni.get(p) || c) / N;
        return Math.log(c / N / denom);
    };
    const out = [];
    let step = 0;
    for (const [k, c] of bi) {
        if (++step % 2000 === 0) yield;
        if (c < minCount) continue;
        const [a, b] = k.split(' ');
        const p = pmi(c, [a, b]);
        if (p >= minPmi) out.push({ k, c, score: c * p, n: 2 });
    }
    for (const [k, c] of tri) {
        if (++step % 2000 === 0) yield;
        if (c < minCount) continue;
        const parts = k.split(' ');
        const content = parts.filter((x) => x !== 'не' && !PREP_MID.has(x));
        const p = pmi(c, content);
        // Связность: выражение из трёх — не случайное продолжение двухсловного.
        const ab = bi.get(`${parts[0]} ${parts[1]}`) || c;
        const bc = bi.get(`${parts[1]} ${parts[2]}`) || c;
        if (p >= minPmi && c / Math.min(ab, bc) >= 0.4) out.push({ k, c, score: c * p * 1.2, n: 3 });
    }
    out.sort((x, y) => y.score - x.score);
    const terms = new Map();
    for (const x of out.slice(0, maxTerms)) {
        const surf = [...(surface.get(x.k) || new Map())].sort((a, b) => b[1] - a[1])[0]?.[0] || x.k;
        terms.set(x.k, { surface: surf, count: x.c, score: Math.round(x.score * 10) / 10, n: x.n });
    }
    return terms;
}

/**
 * Выражения словаря, которые есть в тексте.
 * @param {string} text
 * @param {Map<string, object>} terms
 * @returns {Set<string>}
 */
export function termsIn(text, terms) {
    const found = new Set();
    if (!terms?.size) return found;
    for (const chunk of String(text || '').split(CHUNK_RE)) {
        const w = words(chunk);
        if (w.length < 2) continue;
        const st = w.map((x) => (STOP.has(x) ? null : stemOf(x)));
        for (let i = 0; i < w.length; i++) {
            const a = st[i];
            if (!a && w[i] !== 'не') continue;
            if (a && st[i + 1]) {
                const k = `${a} ${st[i + 1]}`;
                if (terms.has(k)) found.add(k);
            }
            const mid = st[i + 1] || (PREP_MID.has(w[i + 1]) ? w[i + 1] : null);
            if (a && mid && st[i + 2]) {
                const k = `${a} ${mid} ${st[i + 2]}`;
                if (terms.has(k)) found.add(k);
            }
            if (w[i] === 'не' && st[i + 1] && st[i + 2]) {
                const k = `не ${st[i + 1]} ${st[i + 2]}`;
                if (terms.has(k)) found.add(k);
            }
        }
    }
    return found;
}

/**
 * Индекс выражений по материалам: выражение → ключи материалов, где оно есть.
 * @param {Array<{key:string, title?:string, text?:string}>} materials
 * @param {Map<string, object>} terms
 */
export function termIndex(materials, terms) {
    return runSync(termIndexSteps(materials, terms));
}

/** То же частями (yieldFn — отдать управление браузеру). */
export function termIndexAsync(materials, terms, yieldFn = null) {
    return yieldFn ? runSliced(termIndexSteps(materials, terms), yieldFn) : Promise.resolve(termIndex(materials, terms));
}

function* termIndexSteps(materials, terms) {
    const byTerm = new Map();
    for (const m of materials) {
        yield;
        for (const t of termsIn(`${m.title || ''}\n${m.text || ''}`, terms)) {
            let set = byTerm.get(t);
            if (!set) byTerm.set(t, (set = new Set()));
            set.add(m.key);
        }
    }
    return { byTerm, N: materials.length };
}

/**
 * Обновить индекс выражений для изменившихся материалов при том же словаре.
 * @param {{byTerm:Map<string,Set<string>>, N:number}} index
 * @param {{removed:Iterable<string>, changed:Array<object>}} diff removed — ключи убранных и
 *   изменённых материалов, changed — новые и изменённые материалы
 */
export function updateTermIndex(index, terms, { removed, changed }, total) {
    const gone = new Set(removed);
    if (gone.size)
        for (const [t, set] of index.byTerm) {
            for (const key of gone) set.delete(key);
            if (!set.size) index.byTerm.delete(t);
        }
    const more = termIndex(changed, terms);
    for (const [t, set] of more.byTerm) {
        const was = index.byTerm.get(t);
        if (was) for (const key of set) was.add(key);
        else index.byTerm.set(t, set);
    }
    index.N = total;
    return index;
}

/**
 * Совпадение выражений заметок с материалами: доля веса выражений заметок, которые есть в
 * материале (вес — редкость выражения в базе).
 * @returns {Map<string, number>} ключ материала → 0…1
 */
export function termMatches(query, terms, index) {
    const out = new Map();
    if (!index) return out;
    const q = [...termsIn(query, terms)].filter((t) => index.byTerm.has(t));
    if (!q.length) return out;
    const w = (t) => Math.log(1 + index.N / index.byTerm.get(t).size);
    const total = q.reduce((a, t) => a + w(t), 0);
    for (const t of q) for (const key of index.byTerm.get(t)) out.set(key, (out.get(key) || 0) + w(t) / total);
    return out;
}

/** Подписи типов связей (словарь базы во вкладке «Обучение»). */
export const RELATION_LABELS = Object.freeze({
    synonym: 'Одно и то же',
    abbr: 'Сокращения',
    slang: 'Рабочий сленг',
    belongs: 'Документ и ведомство',
    history: 'Прежние названия',
    part: 'Что к чему относится',
    sequence: 'Что за чем идёт',
    cause: 'Проблема и причина',
    opposite: 'Не путать: противоположное',
});

/** Прежние названия ведомств и форм — чтобы старые материалы читались верно. */
const HISTORY = [
    ['ПФР', 'СФР (отчётность, ЕФС-1)', /(?<![\p{L}])пфр(?![\p{L}])/iu],
    ['ФСС', 'СФР (СЭДО, больничные)', /(?<![\p{L}\d-])фсс(?![\p{L}])/iu],
    ['СЗВ-М, СЗВ-ТД, СЗВ-СТАЖ', 'ЕФС-1', /(?<![\p{L}])сзв(?![\p{L}])/iu],
    ['4-ФСС', 'ЕФС-1, раздел 2', /(?<![\p{L}\d])4[-\s]?фсс(?![\p{L}])/iu],
];

/** Операции, порядок которых виден по шагам алгоритмов. */
const OPERATIONS = [
    ['установка', /(?<![\p{L}])(?:установ|устанавл)\p{L}*/iu],
    ['настройка', /(?<![\p{L}])настро\p{L}*/iu],
    ['обновление', /(?<![\p{L}])обнов\p{L}*/iu],
    ['заполнение', /(?<![\p{L}])(?:заполн|укажит|указат)\p{L}*/iu],
    ['проверка', /(?<![\p{L}])(?:провер|убедит)\p{L}*/iu],
    ['подписание', /(?<![\p{L}])подпи(?:ш|сыв|сан|сат)\p{L}*/iu],
    ['отправка', /(?<![\p{L}])(?:отправ|направ(?:ьт|ит|лен))\p{L}*/iu],
    ['получение', /(?<![\p{L}])(?:получит|получен|загруз)\p{L}*/iu],
];
const PART_HEADS =
    /^(?:контейнер|носител|карточк|вкладк|раздел|сертификат|журнал|настройк|шаблон|протокол|квитанци|статус|справочник|драйвер|лицензи|номер|код|дата|срок)/iu;

const plainText = (m) => stripTags(m?.text);

/**
 * Типизированные связи терминов — словарь базы. У каждой связи — тип, вес (сколько раз
 * встретилась), подтверждение из материалов и, где нужно, условие применимости. Связанные слова
 * при поиске друг друга не подменяют: «сертификат» и «контейнер» часто рядом, но это не синонимы.
 * @param {{abbreviations?:Map<string,string>, senses?:Map<string,Array<object>>, slang?:object,
 *   docs?:Array<{label:string, agency:string}>, terms?:Map<string,object>,
 *   materials?:Array<{title?:string, text?:string, kind?:string}>,
 *   procedures?:string[][], graph?:{nodes:Array<object>}}} src
 * @returns {Array<{type:string, a:string, b:string, weight:number, evidence?:string,
 *   when?:string}>}
 */
export function termRelations({ abbreviations, senses, slang, docs, terms, materials, procedures, graph }) {
    const out = [];
    const long = new Map();
    for (const [a, b] of abbreviations || []) {
        if (senses?.has?.(a)) continue;
        out.push({ type: 'abbr', a, b, weight: 1 });
        long.set(b, [...(long.get(b) || []), a]);
    }
    // Многозначное сокращение: каждое значение — со словами, при которых оно верно.
    for (const [a, list] of senses || [])
        for (const x of list)
            out.push({
                type: 'abbr',
                a,
                b: x.expansion,
                weight: x.evidenceCount || 1,
                when: (x.contextTerms || [])
                    .filter((w) => w.length > 3 && !STOP.has(w))
                    .slice(0, 4)
                    .join(', '),
            });
    // Формы одного слова («серт», «серта», «сертом») — одна строка словаря.
    const bySlang = new Map();
    for (const [a, b] of Object.entries(slang || {})) {
        const key = b.split(' ').map(stemOf).join(' ');
        const was = bySlang.get(key);
        if (was && was.a.slice(0, 3) === a.slice(0, 3)) {
            if (a.length < was.a.length) Object.assign(was, { a, b });
        } else {
            const row = { type: 'slang', a, b, weight: 1 };
            if (!was) bySlang.set(key, row);
            out.push(row);
        }
    }
    // Разные сокращения одного понятия — единственные настоящие синонимы, которые видны по базе.
    for (const [b, list] of long)
        if (list.length > 1) out.push({ type: 'synonym', a: list.join(', '), b, weight: list.length });
    for (const d of docs || []) out.push({ type: 'belongs', a: d.label, b: d.agency, weight: 1 });
    if (materials?.length)
        for (const [a, b, re] of HISTORY) {
            const n = materials.reduce((x, m) => x + (re.test(`${m.title || ''} ${m.text || ''}`) ? 1 : 0), 0);
            if (n) out.push({ type: 'history', a, b, weight: n });
        }
    for (const [k, v] of terms || []) {
        if (k.startsWith('не ')) {
            const twin = terms.get(k.slice(3));
            if (twin) out.push({ type: 'opposite', a: twin.surface, b: v.surface, weight: Math.min(v.count, twin.count) });
            continue;
        }
        const w = String(v.surface || '').split(' ');
        if (w.length === 3 && PART_HEADS.test(w[0]) && !PREP_MID.has(w[1]) && stemOf(w[0]) !== stemOf(w[1]))
            out.push({ type: 'part', a: w[0], b: w.slice(1).join(' '), weight: v.count });
    }
    const next = new Map();
    for (const steps of procedures || []) {
        const ops = [];
        for (const s of steps) {
            // Шаг начинается с действия: берётся первое названное в нём.
            let best = null;
            for (const [op, re] of OPERATIONS) {
                const at = String(s || '').search(re);
                if (at >= 0 && (!best || at < best.at)) best = { op, at };
            }
            if (best && ops.at(-1) !== best.op) ops.push(best.op);
        }
        for (let i = 1; i < ops.length; i++) {
            const key = `${ops[i - 1]}\u0001${ops[i]}`;
            next.set(key, (next.get(key) || 0) + 1);
        }
    }
    for (const [key, n] of next) {
        const [a, b] = key.split('\u0001');
        // Порядок устойчив, если обратный встречается заметно реже.
        if (n >= 3 && n >= 2 * (next.get(`${b}\u0001${a}`) || 0)) out.push({ type: 'sequence', a, b, weight: n });
    }
    const causes = new Map();
    for (const n of graph?.nodes || []) {
        // Симптом, в который причина уже вошла целиком, связи не показывает.
        if (!n.cause || n.symptom.includes(n.cause) || n.cause.includes(n.symptom)) continue;
        const key = `${n.symptom}\u0001${n.cause}`.toLowerCase();
        const was = causes.get(key);
        if (was) was.weight++;
        else
            causes.set(key, {
                type: 'cause',
                a: n.symptom,
                b: n.cause,
                weight: 1,
                ...(n.src?.title ? { evidence: n.src.title } : {}),
            });
    }
    out.push(...causes.values());
    return out;
}

/**
 * Фрагмент материала, подтверждающий связь: предложение, где есть обе стороны.
 * @returns {string}
 */
export function relationEvidence(rel, materials) {
    if (rel.evidence) return rel.evidence;
    const norm = (x) => String(x).toLowerCase().split(/[\s,()]+/).filter((w) => w.length > 2)[0] || '';
    const a = norm(rel.a);
    const b = norm(rel.b);
    if (!a || !b) return '';
    const low = (m) => plainText(m).toLowerCase();
    for (const m of materials || []) {
        const t = low(m);
        if (!t.includes(a) || !t.includes(b)) continue;
        for (const s of plainText(m).split(/(?<=[.!?])\s+|\n+/u)) {
            const l = s.toLowerCase();
            if (s.length < 240 && l.includes(a) && l.includes(b)) return s.trim();
        }
    }
    return '';
}
