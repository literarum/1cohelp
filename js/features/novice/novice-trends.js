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

/** Всплески, к которым относится текст заметок (все слова признака есть в тексте). */
export function burstsFor(bursts, text) {
    if (!Array.isArray(bursts) || !bursts.length) return [];
    const have = new Set(termsOf(text).map(([s]) => s));
    return bursts.filter((b) => b.terms.every((t) => have.has(t)));
}
