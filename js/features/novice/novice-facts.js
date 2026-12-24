'use strict';

/**
 * Проверка фактов в тексте ответа по базе знаний.
 *
 * Специалист пишет клиенту «протокол из СФР придёт в течение одного рабочего дня», а в базе
 * сказано «по регламенту максимум 4 рабочих дня» — помощник должен это заметить. Как:
 *
 *  1. Утверждения. В тексте и в материалах базы ищутся количественные утверждения: сроки
 *     («в течение 6 рабочих дней», «не позднее 2 часов», «до 25 числа», «1–2 дня», «в течение
 *     суток», «на следующий рабочий день»), с числами словами и цифрами, диапазонами,
 *     рабочими/календарными днями и рабочими часами.
 *  2. Предмет. У каждого утверждения — о чём оно: стемы слов окна вокруг срока (в пределах
 *     предложения), тип документа или события (протокол, квитанция, извещение, заявка, ответ…)
 *     и ведомство (ФНС, СФР, Росстат…).
 *  3. Сопоставление. Утверждение из текста сравнивается с утверждениями базы того же типа
 *     (сроки со сроками, числа месяца с числами месяца) и о том же предмете: тот же тип
 *     документа, не другое ведомство, доля общих слов по редкости (IDF) не ниже порога.
 *  4. Вывод. Совпало — «сверено с базой»; расходится (диапазоны не пересекаются и разница
 *     существенная) — предупреждение с цитатой и источником, а если в базе одно значение —
 *     готовая замена. Ничего похожего в базе нет — молчим: помощник не выдумывает факты.
 *
 * Источники — только надёжные: статьи базы знаний, регламенты, алгоритмы, PDF, закладки,
 * памятки наставника и встроенный эталон. Обращения клиентов и переписки не используются:
 * в них сроки называют наугад.
 */

import { pluralRu as forms } from '../../utils/plural.js';
import { sentences, stems, clip, htmlToText } from './novice-text.js';

// ---------------------------------------------------------------------------
// Числа
// ---------------------------------------------------------------------------

const NUM_WORDS = [
    ['полу', 0.5],
    ['полтор', 1.5],
    ['одн|один|одно', 1],
    ['дв|пар', 2],
    ['тр[её]х|три\\b|тре', 3],
    ['четыр', 4],
    ['пят(?!надц|ьдес|идес)', 5],
    ['шест(?!надц|ьдес|идес)', 6],
    ['сем(?!надц|ьдес|идес)', 7],
    ['восьм|восем(?!надц|ьдес)', 8],
    ['девят(?!надц|ьс|ост)', 9],
    ['десят', 10],
    ['пятнадцат', 15],
    ['двадцат', 20],
    ['тридцат', 30],
    ['сорок', 40],
    ['шестидесят|шестьдесят', 60],
    ['девяност', 90],
];
const NUM_WORD_SRC =
    '(?:полутора|одн(?:ого|ой|у|им|ом|а)|один|два|двух|две|пары|три|тр[её]х|четыр(?:е|[её]х)|пят(?:ь|и)|шест(?:ь|и)|сем(?:ь|и)|восьм(?:и)|восемь|девят(?:ь|и)|десят(?:ь|и)|пятнадцат(?:ь|и)|двадцат(?:ь|и)|тридцат(?:ь|и)|сорок(?:а)?|шестьдесят|шестидесяти|девяност(?:о|а))';

function wordToNum(w) {
    const s = w.toLowerCase();
    for (const [re, n] of NUM_WORDS) if (new RegExp(`^(?:${re})`, 'u').test(s)) return n;
    return NaN;
}

function toNum(raw) {
    if (!raw) return NaN;
    const d = raw.replace(',', '.');
    if (/^\d+(?:\.\d+)?$/.test(d)) return parseFloat(d);
    return wordToNum(raw);
}

// ---------------------------------------------------------------------------
// Утверждения о сроках
// ---------------------------------------------------------------------------

const N = `(\\d+(?:[.,]\\d+)?|${NUM_WORD_SRC})`;
const UNIT =
    '(рабоч\\p{L}*\\s+|календарн\\p{L}*\\s+)?(дн(?:я|ей|ям|ями)|день|сут(?:ок|ки|кам)|час(?:а|ов|у|ом)?|минут\\p{L}*|недел\\p{L}*|месяц\\p{L}*|год(?:а|у)?|лет)';

/** «от 1 до 3 дней», «1-2 дня», «1–2 рабочих дня», «двух-трёх часов». */
const RANGE_RE = new RegExp(
    `(?<![\\p{L}\\d])(?:от\\s+)?${N}\\s*(?:-|–|—|до)\\s*${N}(?:\\s*\\(\\d+\\))?\\s+${UNIT}(?![\\p{L}])`,
    'giu',
);
/** «6 рабочих дней», «шести (6) рабочих дней», «48 часов». */
const SINGLE_RE = new RegExp(
    `(?<![\\p{L}\\d.,])${N}(?:-?(?:х|ти|и|ми|ого|ух))?(?:\\s*\\(\\d+\\))?\\s+${UNIT}(?![\\p{L}])`,
    'giu',
);
/** Без числа — «в течение суток», «в течение рабочего дня», «в течение часа». */
const IMPLICIT_RE =
    /(?<![\p{L}])(в течени[ея]|за|через|не позднее|не позже|не более|максимум|до)\s+(рабочего\s+|календарного\s+|одних\s+)?(дня|суток|часа|недели|месяца|года)(?![\p{L}])/giu;
/** «на следующий рабочий день», «в тот же день». */
const NEXT_DAY_RE =
    /(?<![\p{L}])(на\s+следующий\s+(?:рабочий\s+)?день|не позднее\s+следующего\s+(?:рабочего\s+)?дня|в\s+тот\s+же\s+день|в\s+день\s+(?:отправки|обращения|получения))(?![\p{L}])/giu;
/** «до 25 числа», «не позднее 28-го числа», «до 15-го». */
const DOM_RE =
    /(?<![\p{L}])(?:до|не позднее|не позже|по)\s+(\d{1,2})(?:-?(?:го|ое|е))?\s+(?:числа)(?![\p{L}])/giu;

function unitOf(u) {
    const s = u.toLowerCase();
    if (/^мин/.test(s)) return 'minute';
    if (/^час/.test(s)) return 'hour';
    if (/^(дн|день|сут)/.test(s)) return /^сут/.test(s) ? 'day24' : 'day';
    if (/^недел/.test(s)) return 'week';
    if (/^месяц/.test(s)) return 'month';
    return 'year';
}

/**
 * Длительность в часах. Рабочие единицы считаются отдельно (рабочий день = 8 рабочих часов),
 * чтобы «8 рабочих часов» и «1 рабочий день» совпадали.
 */
function toHours(n, unit, biz) {
    switch (unit) {
        case 'minute':
            return n / 60;
        case 'hour':
            return n;
        case 'day':
            return biz ? n * 8 : n * 24;
        case 'day24':
            return n * 24;
        case 'week':
            return biz ? n * 40 : n * 168;
        case 'month':
            return n * 720;
        default:
            return n * 8760;
    }
}

/**
 * Сколько календарных часов может занять срок в рабочих часах (8 рабочих часов = 1 рабочий
 * день): не меньше самих часов и не больше рабочих дней × 7/5 плюс 10 дней на праздники
 * (новогодние каникулы). Внутри этих границ ответ зависит от календаря — пересчёта «на глаз»
 * нет.
 */
const bizCalendarRange = (lo, hi) => [lo, (Math.ceil((hi / 8) * 1.4) + 10) * 24];

function claimOf(m, lo, hi, unit, bizWord, index) {
    const biz = !!bizWord && /^рабоч/i.test(bizWord);
    const cal = !!bizWord && /^календ/i.test(bizWord);
    const u = unitOf(unit);
    return {
        type: 'duration',
        raw: m.trim(),
        index,
        lo: toHours(lo, u, biz),
        hi: toHours(hi, u, biz),
        biz,
        cal,
        unit: u,
        n: hi,
        n0: lo,
        bizWord: biz ? 'рабоч' : cal ? 'календ' : '',
    };
}

/**
 * Количественные утверждения в тексте: сроки и числа месяца.
 * @param {string} text
 * @returns {Array<{type:'duration'|'dom', raw:string, index:number, lo:number, hi:number,
 *   biz?:boolean, unit?:string, n?:number}>}
 */
export function extractQuantities(text) {
    const s = String(text ?? '');
    const out = [];
    const taken = [];
    const free = (a, b) => !taken.some(([x, y]) => a < y && b > x);
    const push = (c, len) => {
        if (!free(c.index, c.index + len)) return;
        taken.push([c.index, c.index + len]);
        out.push(c);
    };
    for (const m of s.matchAll(RANGE_RE)) {
        const a = toNum(m[1]);
        const b = toNum(m[2]);
        if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) continue;
        push(claimOf(m[0], a, b, m[4], m[3], m.index), m[0].length);
    }
    for (const m of s.matchAll(SINGLE_RE)) {
        const n = toNum(m[1]);
        if (!Number.isFinite(n) || n <= 0 || n > 400) continue;
        // «2 года» в «отчёт за 2 года», «за 3 месяца» — период, а не срок; периоды
        // ищутся только у часов и дней (в базе сроки реакции — именно они).
        const unit = unitOf(m[3]);
        if ((unit === 'year' || unit === 'month') && /за\s*$/i.test(s.slice(0, m.index))) continue;
        // «в 22 году», «с 23 года», «17.10.23 года» — год (дата), а не срок в годах.
        if (
            unit === 'year' &&
            (/году$/iu.test(m[3]) ||
                n >= 15 ||
                /(?:\d[./]\s*|(?:^|[^\p{L}])(?:в|с|до|от|по)\s+)$/iu.test(s.slice(0, m.index)))
        )
            continue;
        push(claimOf(m[0], n, n, m[3], m[2], m.index), m[0].length);
    }
    for (const m of s.matchAll(IMPLICIT_RE)) {
        push(claimOf(m[0], 1, 1, m[3], m[2], m.index), m[0].length);
    }
    for (const m of s.matchAll(NEXT_DAY_RE)) {
        const same = /тот же|в день/i.test(m[1]);
        const c = claimOf(m[0], same ? 0 : 1, same ? 1 : 1, 'день', 'рабочий', m.index);
        c.lo = same ? 0 : 8;
        c.hi = 8;
        push(c, m[0].length);
    }
    for (const m of s.matchAll(DOM_RE)) {
        const d = +m[1];
        if (d < 1 || d > 31) continue;
        push({ type: 'dom', raw: m[0].trim(), index: m.index, lo: d, hi: d, n: d }, m[0].length);
    }
    return out.sort((a, b) => a.index - b.index);
}

// ---------------------------------------------------------------------------
// Предмет утверждения
// ---------------------------------------------------------------------------

/** Типы документов и событий, о сроках которых говорят в поддержке. */
const ANCHOR_WORDS =
    'протокол квитанция извещение подтверждение уведомление требование ответ заявка заявление сертификат выписка справка отчет отчетность декларация решение письмо запрос проверка лицензия ключ подпись регистрация перерегистрация выпуск перевыпуск продление обработка возврат возмещение документ сообщение обратная связь доставка загрузка активация блокировка рассмотрение установка смена изменение тариф оплата счет акт';
/** Ведомства: у утверждений о разных ведомствах сроки разные — их не сравниваем. */
const AGENCIES = [
    ['fns', /(?<![\p{L}])(?:фнс|ифнс|налогов\p{L}*|инспекц\p{L}*|нало[гж]\p{L}*)(?![\p{L}])/iu],
    // СФР по направлениям: бывш. ПФР (ЕФС-1, кадровые сведения) и бывш. ФСС (СЭДО, больничные)
    // — разные отчёты, каналы и сроки. «СФР» без направления совместим с обоими.
    ['pfr', /(?<![\p{L}])(?:пфр|пенсионн\p{L}*|ефс-?1|сзв\p{L}*|дсв-?3|стд-?р)(?![\p{L}])/iu],
    ['fss', /(?<![\p{L}])(?:фсс|сэдо|элн|больничн\p{L}*|пособи\p{L}*|соцстрах\p{L}*)(?![\p{L}])/iu],
    ['sfr', /(?<![\p{L}])(?:сфр|соцфонд\p{L}*|социальн\p{L}* фонд\p{L}*|фонд\p{L}*)(?![\p{L}])/iu],
    ['stat', /(?<![\p{L}])(?:росстат\p{L}*|статистик\p{L}*|госстат\p{L}*)(?![\p{L}])/iu],
    ['rar', /(?<![\p{L}])(?:фсрар|росалкогол\p{L}*|алкогол\p{L}*|егаис)(?![\p{L}])/iu],
    ['rpn', /(?<![\p{L}])(?:рпн|росприроднадзор\p{L}*)(?![\p{L}])/iu],
    ['cb', /(?<![\p{L}])(?:цб|центробанк\p{L}*|банк\p{L}* росси\p{L}*)(?![\p{L}])/iu],
    ['fts', /(?<![\p{L}])(?:фтс|таможн\p{L}*)(?![\p{L}])/iu],
];

/** СФР без направления совместим с бывш. ПФР и бывш. ФСС; ПФР и ФСС между собой — нет. */
const SFR_CHANNELS = new Set(['pfr', 'fss']);
function sameAgencies(a, b) {
    for (const x of a)
        for (const y of b)
            if (
                x === y ||
                (x === 'sfr' && SFR_CHANNELS.has(y)) ||
                (y === 'sfr' && SFR_CHANNELS.has(x))
            )
                return true;
    return false;
}

/** Слова, которые не говорят о предмете: служебные, единицы, «срок», «течение». */
const NOISE_WORDS =
    'в течение течении не позднее позже более менее максимум минимум до от за через после со дня день дня дней сутки суток час часа часов минута минут неделя недели месяц месяца год года лет рабочий рабочих рабочего календарный календарных календарного срок сроки срока сроков регламент регламенту регламентированный регламентированным регламентированные согласно обычно как правило примерно около порядка приходит придет приходят поступает поступит поступают формируется направляется направляет будет может должен должна должны ожидать подождать ожидайте нужно необходимо клиент клиенту клиента вам вас ваш вашей наш мы вы он она они это этот эта для или и а но что чтобы если так также уже еще ещё только всего один одного два двух три трех пять шести шесть десяти следующий следующего тот же числа число';

let anchorStems = null;
let noiseStems = null;
const stemSet = (text) => new Set(stems(text));
function vocab() {
    if (!anchorStems) {
        anchorStems = stemSet(ANCHOR_WORDS);
        noiseStems = stemSet(NOISE_WORDS);
    }
}

/** Окно предложения вокруг срока: предмет обычно рядом, а не в другом конце абзаца. */
function windowAround(sentence, q, span = 9) {
    const before = sentence.slice(0, q.at).split(/\s+/).filter(Boolean).slice(-span);
    const after = sentence
        .slice(q.at + q.raw.length)
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, Math.round(span * 0.7));
    return `${before.join(' ')} ${after.join(' ')}`;
}

/** Границы части предложения: запятые, тире, скобки, маркеры списка, «и/а/но» между частями. */
const CLAUSE_BREAK_RE = /[,;:()•*–—]|\s-\s|\s(?:и|а|но|однако|затем|после чего)\s/giu;

function clauseAround(sentence, q) {
    let from = 0;
    let to = sentence.length;
    for (const m of sentence.matchAll(CLAUSE_BREAK_RE)) {
        const end = m.index + m[0].length;
        if (end <= q.at) from = end;
        else if (m.index >= q.at + q.raw.length) {
            to = m.index;
            break;
        }
    }
    return { text: sentence.slice(from, to), at: q.at - from };
}

const contentStems = (text) =>
    stems(text).filter((s) => s.length > 2 && !noiseStems.has(s) && !/^\d+$/.test(s));

function subjectOf(sentence, q) {
    vocab();
    // Сначала — своя часть предложения («1 рабочий день на принятие запроса» не про ответ
    // из второй части); если в ней нет типа документа — окно пошире.
    const clause = clauseAround(sentence, q);
    let core = contentStems(windowAround(clause.text, { at: clause.at, raw: q.raw }));
    const wide = contentStems(windowAround(sentence, q));
    if (!core.some((s) => anchorStems.has(s))) core = wide;
    const agencies = new Set();
    for (const [id, re] of AGENCIES) if (re.test(sentence)) agencies.add(id);
    // Направление СФР названо — общий «СФР» лишний (иначе ПФР и ФСС сравнивались бы).
    if (agencies.has('pfr') || agencies.has('fss')) agencies.delete('sfr');
    return {
        // Своя часть предложения — по ней сравнивается утверждение из текста.
        stems: new Set(core),
        anchors: new Set(core.filter((s) => anchorStems.has(s))),
        // Вся окрестность — у фактов базы: «Подтверждение даты отправки — не позднее 2 часов».
        wide: new Set(wide),
        wideAnchors: new Set(wide.filter((s) => anchorStems.has(s))),
        agencies,
    };
}

/**
 * Утверждения текста с предметом.
 * @returns {Array<ReturnType<typeof extractQuantities>[number] & {sentence:string,
 *   subject:{stems:Set<string>, anchors:Set<string>, agencies:Set<string>}}>}
 */
export function extractClaims(text) {
    const out = [];
    let offset = 0;
    const src = String(text ?? '');
    for (const sentence of sentences(src)) {
        const at = src.indexOf(sentence, offset);
        if (at >= 0) offset = at + sentence.length;
        for (const q of extractQuantities(sentence)) {
            const claim = { ...q, at: q.index, sentence };
            claim.subject = subjectOf(sentence, claim);
            claim.index = (at >= 0 ? at : 0) + q.index;
            out.push(claim);
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Факты базы
// ---------------------------------------------------------------------------

/** Виды материалов, которым можно верить как источнику фактов. */
const TRUSTED_KINDS = new Set([
    'kb',
    'reglament',
    'algorithm',
    'step',
    'pdf',
    'bookmark',
    'tip',
    'notice',
    'mentor',
    'quiz',
    'instruction',
    'training',
    'extLink',
    'link',
]);
const KIND_TRUST = { kb: 1, reglament: 1, pdf: 0.95, algorithm: 0.9, step: 0.9, mentor: 0.9 };

/**
 * Индекс фактов из материалов базы.
 * @param {Iterable<{key?:string, title?:string, text?:string, kind?:string, builtIn?:boolean}>} materials
 */
export class FactIndex {
    constructor(materials = []) {
        /** @type {Array<any>} */
        this.facts = [];
        const df = new Map();
        for (const m of materials) {
            if (!m || !m.text || !TRUSTED_KINDS.has(m.kind)) continue;
            const text = /<[a-z/]/i.test(m.text) ? htmlToText(m.text) : String(m.text);
            if (!/\d|течени|суток|позднее|числа/i.test(text)) continue;
            for (const c of extractClaims(text)) {
                if (!c.subject.wideAnchors.size) continue;
                const fact = {
                    ...c,
                    key: m.key,
                    title: m.title || '',
                    kind: m.kind || '',
                    builtIn: !!m.builtIn,
                    trust: KIND_TRUST[m.kind] || 0.8,
                };
                this.facts.push(fact);
                for (const s of c.subject.wide) df.set(s, (df.get(s) || 0) + 1);
            }
        }
        const n = this.facts.length || 1;
        this.idf = (s) => Math.log(1 + n / (1 + (df.get(s) || 0)));
    }

    get size() {
        return this.facts.length;
    }

    /** Насколько факт о том же, что и утверждение (0…1), или 0, если о другом. */
    similarity(claim, fact) {
        const a = claim.subject;
        const b = fact.subject;
        if (claim.type !== fact.type) return 0;
        // Разные ведомства — разные сроки.
        if (a.agencies.size && b.agencies.size && !sameAgencies(a.agencies, b.agencies)) return 0;
        // Тот же тип документа или события обязателен.
        const sharedAnchor = [...a.anchors].some((s) => b.wideAnchors.has(s));
        if (!sharedAnchor) return 0;
        let shared = 0;
        let total = 0;
        let common = 0;
        for (const s of a.stems) {
            const w = this.idf(s) * (anchorStems.has(s) ? 1.5 : 1);
            total += w;
            if (b.stems.has(s)) {
                shared += w;
                common++;
            } else if (b.wide.has(s)) {
                shared += w * 0.8;
                common++;
            }
        }
        if (!total) return 0;
        // Одного общего слова («ответ», «заявка») мало: «15 минут на ответ» — не про срок
        // ответа на требование. Нужно второе общее слово или то же ведомство.
        const sameAgency = sameAgencies(a.agencies, b.agencies);
        if (common < 2 && !sameAgency) return 0;
        let sim = shared / total;
        // Ведомство названо в тексте, но не в факте — факт мог быть о другом.
        if (a.agencies.size && !b.agencies.size) sim *= 0.75;
        return sim;
    }

    /**
     * Похожие факты по утверждению, лучшие первыми.
     * @returns {Array<{fact:any, sim:number}>}
     */
    match(claim, { min = 0.42, limit = 3 } = {}) {
        vocab();
        const hits = [];
        for (const f of this.facts) {
            const sim = this.similarity(claim, f);
            if (sim >= min) hits.push({ fact: f, sim: sim * f.trust });
        }
        hits.sort((x, y) => y.sim - x.sim);
        // Один источник — одна цитата.
        const seen = new Set();
        return hits
            .filter((h) => {
                const k = `${h.fact.key}|${h.fact.raw}`;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
            })
            .slice(0, limit);
    }
}

// ---------------------------------------------------------------------------
// Сравнение
// ---------------------------------------------------------------------------

/**
 * Совпадают ли значения: true — диапазоны пересекаются или это тот же срок в других единицах
 * («месяц» и «30 дней», «31 день»),
 * false — расходятся, null — напрямую не сравнить: другой тип, или один срок в рабочих днях,
 * а другой в календарных и ответ зависит от календаря (выходные, праздники).
 */
export function sameValue(a, b) {
    if (a.type !== b.type) return null;
    if (a.type !== 'dom' && a.biz !== b.biz) {
        const [w, c] = a.biz ? [a, b] : [b, a];
        const [r1, r2] = bizCalendarRange(w.lo, w.hi);
        // Вне любых возможных границ — расхождение («1 рабочий день» и «30 дней»).
        return c.lo <= r2 && r1 <= c.hi ? null : false;
    }
    if (a.lo <= b.hi && b.lo <= a.hi) return true;
    if (a.type === 'dom') return false;
    // «5 дней» и «6 дней» — разные сроки. Допуск — только между разными единицами, где само
    // значение приблизительно: месяц — 28–31 день, год — 365 дней.
    const loose = (x) => x.unit === 'month' || x.unit === 'year';
    if (a.unit === b.unit || !(loose(a) || loose(b))) return false;
    const ratio = Math.max(a.hi, b.hi) / Math.max(1e-6, Math.min(a.hi, b.hi));
    return ratio < 1.08;
}

/** «4 рабочих дня» из факта — для замены в тексте. */
function valuePhrase(f) {
    return f.raw.replace(
        /^(?:в течени[ея]|не позднее|не позже|не более|максимум|до|за|через)\s+/i,
        '',
    );
}

/**
 * Проверка текста по базе.
 * @param {string} text
 * @param {FactIndex|null} index
 * @returns {Array<{claim:any, verdict:'conflict'|'agree'|'disputed'|'units', facts:Array<{text:string,
 *   value:string, title:string, key:string, kind:string, sim:number}>, replace?:string}>}
 */
export function checkFacts(text, index) {
    if (!index || !index.size) return [];
    const out = [];
    for (const claim of extractClaims(text)) {
        if (!claim.subject.anchors.size) continue;
        const hits = index.match(claim);
        if (!hits.length) continue;
        const agree = hits.filter((h) => sameValue(claim, h.fact) === true);
        const conflict = hits.filter((h) => sameValue(claim, h.fact) === false);
        const units = hits.filter((h) => sameValue(claim, h.fact) === null);
        const best = hits[0];
        const near = (list) => list.filter((h) => h.sim >= best.sim * 0.85);
        const cite = (list) =>
            list.slice(0, 2).map((h) => ({
                text: clip(h.fact.sentence, 260),
                value: valuePhrase(h.fact),
                title: h.fact.title,
                key: h.fact.key,
                kind: h.fact.kind,
                sim: Math.round(h.sim * 100) / 100,
            }));
        const pub = publicClaim(claim);
        if (near(agree).length) {
            // Близкие источники говорят разное — не прячем противоречие за согласием одного.
            const against = near(conflict);
            if (against.length) {
                out.push({
                    claim: pub,
                    verdict: 'disputed',
                    facts: cite([agree[0], against[0]]),
                    strong: false,
                });
                continue;
            }
            out.push({ claim: pub, verdict: 'agree', facts: cite(agree) });
            continue;
        }
        // Ближайший источник — в других единицах (рабочие и календарные дни), и ответ зависит
        // от календаря: не пересчитываем «на глаз», а просим сверить.
        if (units[0] === best) {
            out.push({ claim: pub, verdict: 'units', facts: cite(units), strong: false });
            continue;
        }
        if (!conflict.length) continue;
        // Все расходящиеся факты называют одно значение — его можно подставить.
        const close = conflict.filter((h) => h.sim >= conflict[0].sim * 0.8);
        const values = new Set(close.map((h) => `${h.fact.lo}|${h.fact.hi}|${h.fact.biz}`));
        const result = {
            claim: pub,
            verdict: 'conflict',
            facts: cite(conflict),
            confidence: Math.round(conflict[0].sim * 100) / 100,
            // Уверенно о том же — «расходится с базой»; похоже, но не наверняка — «сверьте».
            strong: conflict[0].sim >= 0.62,
        };
        if (values.size === 1 && conflict[0].fact.type === claim.type)
            result.replace = replacement(claim, conflict[0].fact);
        out.push(result);
    }
    return out;
}

const LEAD_RE = /^(?:в течени[ея]|не позднее|не позже|не более|максимум|до|за|через)\s+/i;
/** Перед сроком стоит предлог, требующий родительного падежа («в течение 4 рабочих дней»). */
const GEN_BEFORE_RE =
    /(?:течени[еяи]|позднее|позже|более|менее|до|от|около|свыше|максимум|минимум)\s*$/i;

const UNIT_FORMS = {
    nom: {
        minute: ['минута', 'минуты', 'минут'],
        hour: ['час', 'часа', 'часов'],
        day: ['день', 'дня', 'дней'],
        day24: ['сутки', 'суток', 'суток'],
        week: ['неделя', 'недели', 'недель'],
        month: ['месяц', 'месяца', 'месяцев'],
        year: ['год', 'года', 'лет'],
    },
    gen: {
        minute: ['минуты', 'минут', 'минут'],
        hour: ['часа', 'часов', 'часов'],
        day: ['дня', 'дней', 'дней'],
        day24: ['суток', 'суток', 'суток'],
        week: ['недели', 'недель', 'недель'],
        month: ['месяца', 'месяцев', 'месяцев'],
        year: ['года', 'лет', 'лет'],
    },
};

/**
 * Срок словами в нужном падеже: formatDuration(4, 'day', 'рабоч', 'gen') → «4 рабочих дней».
 * @param {number} n
 * @param {string} unit minute|hour|day|day24|week|month|year
 * @param {''|'рабоч'|'календ'} kind
 * @param {'nom'|'gen'} kase
 */
export function formatDuration(n, unit, kind = '', kase = 'nom') {
    const f = UNIT_FORMS[kase][unit] || UNIT_FORMS[kase].day;
    const noun = forms(n, ...f);
    const one = forms(n, 1, 2, 3) === 1;
    let adj = '';
    if (kind) {
        const biz = kind === 'рабоч';
        const base = biz ? 'рабоч' : 'календарн';
        const pl = biz ? 'их' : 'ых';
        if (kase === 'gen')
            adj = one ? `${base}${unit === 'week' ? 'ей' : biz ? 'его' : 'ого'}` : `${base}${pl}`;
        else if (one) adj = `${base}${unit === 'week' ? 'ая' : biz ? 'ий' : 'ый'}`;
        else adj = `${base}${pl}`;
    }
    return [String(n).replace('.', ','), adj, noun].filter(Boolean).join(' ');
}

/** Значение факта для замены — в падеже исходного выражения в тексте. */
function replacement(claim, fact) {
    if (fact.type === 'dom') return claim.raw.replace(/\d{1,2}/, String(fact.n));
    const lead = claim.raw.match(LEAD_RE);
    const before = claim.sentence.slice(0, claim.at);
    const kase = lead || GEN_BEFORE_RE.test(before) ? 'gen' : 'nom';
    const value =
        fact.lo !== fact.hi
            ? `${formatDuration(fact.n0 ?? fact.n, fact.unit, '', kase).split(' ')[0]}–${formatDuration(fact.n, fact.unit, fact.bizWord, kase)}`
            : formatDuration(fact.n, fact.unit, fact.bizWord, kase);
    return lead ? `${lead[0]}${value}` : value;
}

function publicClaim(c) {
    return { raw: c.raw, index: c.index, sentence: c.sentence, type: c.type };
}

/** Индекс фактов из знаний помощника (строится один раз и кешируется на объекте знаний). */
export function factIndexOf(k) {
    if (!k) return null;
    if (!k.facts) {
        const list = [];
        for (const m of k.byKey?.values?.() || []) if (m && m.title !== undefined) list.push(m);
        k.facts = new FactIndex(list);
    }
    return k.facts;
}
