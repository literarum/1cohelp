'use strict';

/**
 * Массовые проблемы: всплески похожих обращений за последние дни.
 *
 * Когда у оператора или в ФНС что-то ломается, за день приходит десяток одинаковых
 * обращений («крит — истёк срок лицензии», «статус ЕФС не меняется»). Помощник замечает
 * такой всплеск по журналу обращений и подсказывает специалисту: «похоже на массовую
 * проблему», — чтобы не искать решение с нуля для каждого клиента и вовремя передать
 * вопрос дальше.
 *
 * Метод — обнаружение всплесков по сравнению с фоном (идея из Kleinberg, «Bursty and
 * Hierarchical Structure in Streams», KDD 2002, в простом варианте): для слов и пар соседних
 * слов считается число разных клиентов за окно (2 дня) и ожидаемое по фону (28 дней) с
 * поправкой на объём обращений; всплеск — когда наблюдаемое по распределению Пуассона почти
 * невозможно (p < 10⁻⁴), не меньше 4 клиентов и втрое больше ожидаемого. Одинаковые тексты
 * (пакетная выгрузка) считаются один раз.
 */

import { ruStem } from './novice-stem.js';

const DAY = 86400000;

/** Слова, которые встречаются в любом обращении и сами по себе не проблема. */
const STOP = new Set(
    `и в во на по с со к ко для при из у о об от до за как что это или а но же бы ли то там уже
ни не нет да вот так тут где когда если чтобы чем кто его ее её их они мы вы он она оно я мне
меня нам вам вас нас был была было были будет есть ещё еще очень просто можно нужно надо
клиент клиента клиенту говорит пишет вопрос просит хочет может могут пытается пытаются
сегодня вчера завтра сейчас теперь опять снова после перед через уже ошибка ошибку ошибки
отправить отправляет отправила отправил отправили отправка отправке отчет отчёт отчеты
отчёты отчетность отчётность отчетности статус статусы запрос поступил поступило поступила
поступили поступает поступают пришел пришло пришла пришли приходит приходят действия период
том одной одном найден найдено указанное процесс`.split(/\s+/),
);

/** Значимые слова текста: [основа, слово]. */
function termsOf(text) {
    const out = [];
    for (const m of String(text ?? '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .matchAll(/[\p{L}][\p{L}\d-]*/gu)) {
        const w = m[0];
        if (w.length < 3 || STOP.has(w)) continue;
        const s = ruStem(w);
        if (s.length >= 3) out.push([s, w]);
    }
    return out;
}

/** Признаки обращения: слова и пары соседних значимых слов. */
function featuresOf(text) {
    const t = termsOf(text);
    const out = new Map();
    for (const [s, w] of t) if (!out.has(s)) out.set(s, w);
    for (let i = 0; i + 1 < t.length; i++) {
        const key = `${t[i][0]} ${t[i + 1][0]}`;
        if (t[i][0] !== t[i + 1][0] && !out.has(key)) out.set(key, `${t[i][1]} ${t[i + 1][1]}`);
    }
    return out;
}

/** P(X ≥ k) для распределения Пуассона со средним lam. */
function poissonTail(k, lam) {
    if (lam <= 0) return k > 0 ? 0 : 1;
    let p = Math.exp(-lam);
    let cdf = p;
    for (let i = 1; i < k; i++) {
        p *= lam / i;
        cdf += p;
    }
    return Math.max(0, 1 - cdf);
}

const isoDay = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Всплески обращений к дате now.
 * @param {Array<{day:string, text:string, client?:string}>} records day — 'ГГГГ-ММ-ДД'
 * @param {{now?:number, window?:number, base?:number, minClients?:number, minRatio?:number,
 *   maxP?:number, limit?:number, isTerm?:(word:string)=>boolean}} [opts]
 *   isTerm — слово является термином базы (есть в названиях материалов): одиночное слово
 *   засчитывается всплеском только тогда («лицензии», «РПН»), а не «хотят» или «период».
 * @returns {Array<{key:string, label:string, terms:string[], count:number, expected:number,
 *   examples:string[]}>}
 */
export function detectBursts(records, opts = {}) {
    const {
        now = Date.now(),
        window = 2,
        base = 28,
        minClients = 4,
        minRatio = 3,
        maxP = 1e-4,
        limit = 4,
        isTerm = null,
    } = opts;
    const winDays = new Set();
    for (let i = 0; i < window; i++) winDays.add(isoDay(now - i * DAY));
    const baseDays = new Set();
    for (let i = window; i < window + base; i++) baseDays.add(isoDay(now - i * DAY));

    /** признак → { now:Set(клиент), base:Set(клиент|день), label, examples } */
    const stat = new Map();
    let volNow = 0;
    let volBase = 0;
    const seen = new Set();
    for (const r of Array.isArray(records) ? records : []) {
        const inNow = winDays.has(r?.day);
        if (!inNow && !baseDays.has(r?.day)) continue;
        const norm = String(r.text || '')
            .toLowerCase()
            .replace(/[^\p{L}\d]+/gu, ' ')
            .trim();
        if (!norm || seen.has(`${r.day}|${norm}`)) continue;
        seen.add(`${r.day}|${norm}`);
        if (inNow) volNow++;
        else volBase++;
        const who = r.client || norm;
        for (const [f, label] of featuresOf(r.text)) {
            let s = stat.get(f);
            if (!s)
                stat.set(f, (s = { now: new Set(), base: new Set(), labels: new Map(), ex: [] }));
            if (inNow) {
                s.now.add(who);
                s.labels.set(label, (s.labels.get(label) || 0) + 1);
                if (s.ex.length < 3) s.ex.push(String(r.text).slice(0, 160));
            } else s.base.add(`${who}|${r.day}`);
        }
    }
    if (!volNow || volBase < 20) return [];

    const found = [];
    for (const [key, s] of stat) {
        const k = s.now.size;
        if (k < minClients) continue;
        const expected = ((s.base.size + 0.5) / volBase) * volNow;
        if (k / expected < minRatio) continue;
        // Слово само по себе частое (больше 3% фоновых обращений) — не признак проблемы.
        if (!key.includes(' ') && s.base.size / volBase > 0.03) continue;
        const label = [...s.labels].sort((a, b) => b[1] - a[1])[0]?.[0] || key;
        // Без терминов базы — разговорные слова, а не проблема.
        if (isTerm) {
            const words = label.split(' ');
            if (key.includes(' ') ? !words.some(isTerm) : !isTerm(words[0])) continue;
        }
        const p = poissonTail(k, expected);
        if (p > maxP) continue;
        found.push({
            key,
            label,
            terms: key.split(' '),
            count: k,
            expected,
            p,
            who: s.now,
            examples: s.ex,
        });
    }
    // Сначала пары слов (точнее), затем по невероятности. Тот же всплеск — признак со словом
    // из уже взятого или с теми же клиентами («лицензии», «крит», «истёк срок»).
    const out = [];
    const taken = new Set();
    const groups = [];
    const overlap = (a, b) => {
        let n = 0;
        for (const x of a) if (b.has(x)) n++;
        return n / Math.min(a.size, b.size);
    };
    /** Слова признаков того же всплеска: основа → слово (для подписи фразой). */
    const words = [];
    for (const b of found.sort(
        (a, c) => c.terms.length - a.terms.length || a.p - c.p || c.count - a.count,
    )) {
        const termHit = out.findIndex((o) =>
            b.terms.some((t) => taken.has(t) && o.terms.includes(t)),
        );
        const groupHit = groups.findIndex((g) => overlap(g, b.who) >= 0.5);
        const same = termHit >= 0 ? termHit : groupHit;
        if (same >= 0) {
            // Тот же всплеск: слова признака дополняют подпись («крит истек» + «срок лицензии»).
            if (overlap(groups[same], b.who) >= 0.5)
                b.terms.forEach((t, i) => words[same].set(t, b.label.split(' ')[i] || t));
            continue;
        }
        if (b.terms.some((t) => taken.has(t))) continue;
        b.terms.forEach((t) => taken.add(t));
        groups.push(b.who);
        words.push(new Map(b.terms.map((t, i) => [t, b.label.split(' ')[i] || t])));
        out.push({
            key: b.key,
            label: b.label,
            terms: b.terms,
            count: b.count,
            expected: Math.round(b.expected * 10) / 10,
            examples: b.examples,
        });
    }
    // Подпись — слова всплеска в порядке типичного обращения (не больше четырёх подряд).
    out.forEach((o, i) => {
        const ex = termsOf(o.examples[0] || '').map(([st]) => st);
        const ordered = [...words[i]]
            .map(([st, w]) => ({ w, at: ex.indexOf(st) }))
            .filter((x) => x.at >= 0)
            .sort((a, b) => a.at - b.at);
        if (ordered.length > o.terms.length) {
            const first = ordered[0].at;
            o.label = ordered
                .filter((x) => x.at - first < 6)
                .slice(0, 4)
                .map((x) => x.w)
                .join(' ');
        }
    });
    return out.sort((a, b) => b.count - a.count).slice(0, limit);
}

/**
 * Всплески, к которым относится текст заметок: все слова признака есть в тексте; для
 * смыслового всплеска — тот же код ошибки или смысл заметок близок к его центру (vec —
 * смысловой вектор заметок, если есть).
 */
export function burstsFor(bursts, text, vec = null, sim = 0.8) {
    if (!Array.isArray(bursts) || !bursts.length) return [];
    const have = new Set(termsOf(text).map(([s]) => s));
    const low = String(text ?? '').toLowerCase();
    return bursts.filter((b) => {
        if (b.code && low.includes(b.code)) return true;
        if (b.semantic && vec && b.centroid && dot(vec, b.centroid) >= sim) return true;
        return b.terms.length > 0 && b.terms.every((t) => have.has(t));
    });
}

const dot = (a, b) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
};

const unit = (v) => {
    let n = 0;
    for (let i = 0; i < v.length; i++) n += v[i] * v[i];
    n = Math.sqrt(n);
    if (!n) return v;
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
    return out;
};

/** Обращения окна и фона без повторов одного текста за день. */
function splitRecords(records, now, window, base) {
    const winDays = new Set();
    for (let i = 0; i < window; i++) winDays.add(isoDay(now - i * DAY));
    const baseDays = new Set();
    for (let i = window; i < window + base; i++) baseDays.add(isoDay(now - i * DAY));
    const inWin = [];
    const inBase = [];
    const seen = new Set();
    for (const r of Array.isArray(records) ? records : []) {
        const w = winDays.has(r?.day);
        if (!w && !baseDays.has(r?.day)) continue;
        const norm = String(r.text || '')
            .toLowerCase()
            .replace(/[^\p{L}\d]+/gu, ' ')
            .trim();
        if (!norm || seen.has(`${r.day}|${norm}`)) continue;
        seen.add(`${r.day}|${norm}`);
        (w ? inWin : inBase).push({ day: r.day, text: String(r.text), who: r.client || norm });
    }
    return { inWin, inBase };
}

/**
 * Смысловые всплески: обращения об одном и том же, написанные разными словами
 * («не уходит отчёт в СФР», «ЕФС-1 висит без ответа», «сфр не принимает»), которые
 * поиск по общим словам не собирает в одну группу.
 *
 * Обращения окна группируются «по лидеру»: обращение входит в группу, если его смысловой
 * вектор (глубокая модель) близок к среднему вектору группы (косинус ≥ sim) или у них один
 * и тот же код ошибки. Фон — сколько обращений прошлых 28 дней так же близки к группе
 * (с поправкой на объём обращений, чтобы рост в отчётный период не принимался за сбой);
 * дальше — тот же критерий Пуассона, что и для слов. Это гипотеза (hypothesis: true):
 * смысловое сходство может ошибаться, поэтому группа подтверждается материалами базы
 * (confirm) и показывается с примерами обращений, по которым специалист проверит её сам.
 *
 * @param {Array<{day:string, text:string, client?:string}>} records
 * @param {{embed:(text:string)=>Float32Array|null, now?:number, window?:number, base?:number,
 *   minClients?:number, minRatio?:number, maxP?:number, sim?:number, limit?:number,
 *   sample?:number, codesOf?:(text:string)=>Iterable<string>,
 *   confirm?:(centroid:Float32Array)=>string|null, skip?:(text:string)=>boolean}} opts
 *   confirm — название материала базы об этой проблеме или null; skip — обращение уже
 *   входит в найденный по словам всплеск.
 */
export function detectSemanticBursts(records, opts = {}) {
    const {
        embed,
        now = Date.now(),
        window = 2,
        base = 28,
        minClients = 4,
        minRatio = 3,
        maxP = 1e-4,
        sim = 0.8,
        limit = 3,
        sample = 4000,
        codesOf = null,
        confirm = null,
        skip = null,
    } = opts;
    if (typeof embed !== 'function') return [];
    const { inWin, inBase } = splitRecords(records, now, window, base);
    if (!inWin.length || inBase.length < 20) return [];
    const codes = (text) => (codesOf ? new Set(codesOf(text)) : new Set());

    /** Группы: сумма векторов, клиенты, коды, тексты. */
    const groups = [];
    for (const r of inWin) {
        if (skip?.(r.text)) continue;
        const v = embed(r.text);
        const cs = codes(r.text);
        if (!v && !cs.size) continue;
        let best = -1;
        let bestSim = sim;
        for (let g = 0; g < groups.length; g++) {
            const G = groups[g];
            if ([...cs].some((c) => G.codes.has(c))) {
                best = g;
                break;
            }
            if (!v || !G.n) continue;
            const s = dot(v, G.centroid);
            if (s >= bestSim) {
                bestSim = s;
                best = g;
            }
        }
        if (best < 0) {
            groups.push({
                sum: v ? Float32Array.from(v) : null,
                centroid: v ? Float32Array.from(v) : null,
                n: v ? 1 : 0,
                codes: cs,
                who: new Set([r.who]),
                texts: [r.text],
            });
            continue;
        }
        const G = groups[best];
        G.who.add(r.who);
        G.texts.push(r.text);
        for (const c of cs) G.codes.add(c);
        if (v) {
            if (!G.sum) G.sum = new Float32Array(v.length);
            for (let i = 0; i < v.length; i++) G.sum[i] += v[i];
            G.n++;
            G.centroid = unit(G.sum);
        }
    }
    const candidates = groups.filter((G) => G.who.size >= minClients);
    if (!candidates.length) return [];

    // Фон: равномерная выборка прошлых обращений (векторы считаются один раз).
    const step = Math.max(1, Math.ceil(inBase.length / sample));
    const bg = [];
    for (let i = 0; i < inBase.length; i += step) {
        const r = inBase[i];
        bg.push({ v: embed(r.text), cs: codes(r.text), key: `${r.who}|${r.day}` });
    }
    const scale = inBase.length / bg.length;

    const found = [];
    for (const G of candidates) {
        // Группа без общего смысла и без общего кода — случайное совпадение.
        const coded = [...G.codes].find((c) => G.texts.every((t) => codes(t).has(c))) || null;
        if (!coded && G.n < minClients) continue;
        const near = new Set();
        for (const b of bg) {
            if (coded ? b.cs.has(coded) : b.v && G.centroid && dot(b.v, G.centroid) >= sim)
                near.add(b.key);
        }
        const k = G.who.size;
        const expected = ((near.size * scale + 0.5) / inBase.length) * inWin.length;
        if (k / expected < minRatio) continue;
        const p = poissonTail(k, expected);
        if (p > maxP) continue;
        found.push({ G, k, expected, p, coded });
    }

    return found
        .sort((a, b) => a.p - b.p || b.k - a.k)
        .slice(0, limit)
        .map(({ G, k, expected, coded }) => {
            const { label, terms } = groupLabel(G.texts);
            const material = G.centroid && confirm ? confirm(G.centroid) : null;
            return {
                key: `sem:${coded || terms.join(' ') || label}`,
                label: coded ? `ошибка ${coded}${label ? ` (${label})` : ''}` : label,
                terms,
                code: coded,
                count: k,
                expected: Math.round(expected * 10) / 10,
                examples: G.texts.slice(0, 3).map((t) => t.slice(0, 160)),
                semantic: true,
                hypothesis: true,
                confirmed: material || null,
                centroid: G.centroid,
            };
        });
}

/** Подпись группы — самые общие слова её обращений; terms — основы, общие большинству. */
function groupLabel(texts) {
    const df = new Map();
    const word = new Map();
    for (const t of texts) {
        const seen = new Set();
        for (const [s, w] of termsOf(t)) {
            if (seen.has(s)) continue;
            seen.add(s);
            df.set(s, (df.get(s) || 0) + 1);
            if (!word.has(s)) word.set(s, w);
        }
    }
    const top = [...df].sort((a, b) => b[1] - a[1]);
    const terms = top
        .filter(([, n]) => n / texts.length >= 0.6)
        .slice(0, 2)
        .map(([s]) => s);
    const first = termsOf(texts[0]).map(([s]) => s);
    const label = top
        .slice(0, 3)
        .filter(([, n]) => n >= 2)
        .sort((a, b) => first.indexOf(a[0]) - first.indexOf(b[0]))
        .map(([s]) => word.get(s))
        .join(' ');
    return { label: label || String(texts[0]).slice(0, 60), terms };
}

/**
 * Свежесть журнала обращений: когда он пополнялся последний раз. Если журнал давно не
 * загружали, отсутствие всплесков ничего не говорит о сегодняшнем дне — об этом надо сказать.
 * @returns {{lastDay:string|null, days:number|null}}
 */
export function trendFreshness(records, now = Date.now()) {
    let last = '';
    for (const r of Array.isArray(records) ? records : [])
        if (typeof r?.day === 'string' && r.day > last) last = r.day;
    if (!last) return { lastDay: null, days: null };
    const [y, m, d] = last.split('-').map(Number);
    const t = new Date(y, m - 1, d).getTime();
    const today = new Date(now);
    const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    return { lastDay: last, days: Math.max(0, Math.round((t0 - t) / DAY)) };
}
