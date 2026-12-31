'use strict';

/**
 * Прямой ответ на вопрос словами самой базы.
 *
 * Подсказки показывают, какие статьи открыть; здесь помощник читает их сам и приводит нужное
 * место дословно: шаги, срок, раздел меню, определение — со ссылкой на источник. Ничего не
 * сочиняется: каждая фраза ответа есть в материале, а если подходящей нет, помощник так и говорит.
 *
 * 1. Понять вопрос: что спрашивают (как сделать, когда, где, что такое, можно ли, почему) и не
 *    продолжение ли это прошлого вопроса («а если Windows 11?»).
 * 2. Найти материалы тем же поиском, что и подсказки (advise).
 * 3. Разобрать их на фразы и оценить каждую: редкие слова вопроса, близость по смыслу (модель,
 *    которую пользователь уже загрузил в приложение), подходит ли фраза к виду вопроса (срок —
 *    к «когда», действие — к «как»).
 * 4. Собрать ответ из лучшего места и соседних фраз; найти, где ещё сказано то же и где — иначе.
 */

import { advise, neuralInput, neuralText } from './novice-knowledge.js';
import { contentStems } from './novice-graph.js';
import { passageScale, withoutBackground } from './novice-passages.js';
import { queryStemsOf } from './novice-suitability.js';
import {
    articleSteps,
    cleanStep,
    docOf,
    docText,
    pieces,
    startsWithAction,
    titleMatch,
    titleParts,
} from './novice-solution.js';

/** Граница слова для кириллицы. */
const W = '(?<![\\p{L}\\d])';
const E = '(?![\\p{L}\\d])';
const re = (s) => new RegExp(`${W}(?:${s})${E}`, 'iu');

const DATE =
    '\\d{1,2}\\.\\d{2}(?:\\.\\d{2,4})?|\\d{1,2}(?:-?го)?\\s+(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр)\\p{L}*';
const SPAN =
    '\\d+\\s*(?:-\\s*\\d+\\s*)?(?:\\p{L}+\\s+)?(?:минут|час|сут|дн|ден|недел|месяц|лет|год)\\p{L}*';

/**
 * Виды вопросов. ask — как спрашивают, fits — чем фраза-ответ отличается от остальных.
 * Порядок важен: «сколько дней» — срок, а не количество.
 */
const KINDS = [
    {
        id: 'when',
        ask: re(
            'когда|срок\\p{L}*|до\\s+какого|сколько\\s+(?:дней|времени|часов|ждать)|как\\s+долго|как\\s+скоро',
        ),
        fits: re(`${DATE}|${SPAN}|сразу|ежедневно|ежемесячно|ежеквартально|в\\s+течени[еи]`),
    },
    {
        id: 'howmany',
        ask: re('сколько|какая\\s+(?:сумма|стоимость|цена)|сколько\\s+стоит|какой\\s+размер'),
        fits: /\d/u,
    },
    {
        id: 'where',
        ask: re('где|куда|откуда|в\\s+каком\\s+(?:раздел|мест|меню)\\p{L}*|на\\s+каком\\s+сайте'),
        fits: re(
            'раздел\\p{L}*|меню|вкладк\\p{L}*|кнопк\\p{L}*|пап\\p{L}{1,3}|сайт\\p{L}*|https?|настройк\\p{L}*|журнал\\p{L}*|кабинет\\p{L}*',
        ),
    },
    {
        id: 'what',
        ask: re(
            'что\\s+(?:такое|значит|означает|это)|чем\\s+отлича\\p{L}*|расшифр\\p{L}*|для\\s+чего',
        ),
        fits: /\s[—–-]\s+(?:это\s+)?\p{Ll}|означает|это\s+\p{Ll}|называ|предназнач|служит/u,
    },
    {
        id: 'can',
        ask: re(
            '(?:можно|нужно|надо|обязательно|обязан\\p{L}*|возможно|нельзя|должен|должны)\\s+ли|можно|нельзя',
        ),
        fits: re(
            'можно|нельзя|не\\s+(?:нужно|требуется|обязательно|должн\\p{L}*|допускается)|обязательн\\p{L}*|разрешен\\p{L}*|запрещен\\p{L}*|необходимо|допускается|только',
        ),
    },
    {
        id: 'why',
        ask: re('почему|зачем|из-за\\s+чего|причин\\p{L}*|с\\s+чем\\s+связано'),
        fits: re('причин\\p{L}*|потому|так\\s+как|из-за|связан\\p{L}*|возникает|поскольку|если'),
    },
    {
        id: 'howto',
        ask: re(
            'как|каким\\s+образом|что\\s+делать|инструкци\\p{L}*|поряд\\p{L}*|решени\\p{L}*|исправить',
        ),
        fits: null,
    },
];

/** Что спрашивают; неясный вопрос — «как быть» (обычно это описание ошибки). */
export function questionKind(q) {
    return KINDS.find((k) => k.ask.test(String(q)))?.id || 'howto';
}

const FOLLOW_RE =
    /^(?:а\s|и\s|но\s|тогда\s|ещё\s|еще\s)|(?<!\p{L})(?:это|этого|этому|этим|этот|этой|эту|тот|там|туда|его|её|ее|их|он|она|оно|они)(?!\p{L})/iu;

/**
 * Вопрос-продолжение понимается вместе с предыдущим: в «а если Windows 11?» нет предмета.
 * @param {string} q
 * @param {string} prev прошлый вопрос или заметки обращения
 */
export function withContext(q, prev) {
    const own = contentStems(q);
    const thin = own.length < 2 || (own.length <= 4 && FOLLOW_RE.test(q.trim()));
    return prev && thin ? `${prev.trim()}\n${q}` : q;
}

/** Веса: слова, смысл, вид вопроса, место материала в поиске. Подобраны на вопросах из чатов. */
const WEIGHT = Object.freeze({ lex: 0.55, sem: 0.45, fits: 0.12, rank: 0.12, title: 0.45 });
/** Вес однокоренного слова относительно точного. */
const KINDRED = 0.8;
/** Сколько материалов читать, сколько фраз из каждого и всего оценивать по смыслу. */
const READ = Object.freeze({ docs: 8, perDoc: 5, total: 28 });
/** С какой оценки ответ показывается и с какой — без оговорки. */
export const ANSWER_CUT = Object.freeze({ show: 0.5, sure: 0.9 });
/** Какая доля слов вопроса (по редкости) должна быть в ответе без оговорки. */
const DIRECT_LEX = 0.5;
/**
 * «Похоже на ответ»: сколько веса слов самого вопроса должно быть в ответе и его источнике.
 * Очень близкому по смыслу месту хватает меньшего. Без этого на обращения, ответа на которые в
 * базе нет, предлагалось место с одним общим словом. Подобрано на 340 вопросах, у части которых
 * верные материалы были спрятаны: ложных предложений стало меньше примерно в 2,5 раза.
 */
const COVER = Object.freeze({ enough: 0.4, close: 0.25, sem: 0.6 });
/** Сколько значимых слов в коротком вопросе. */
const SHORT = 4;
const MAX_CHARS = 420;

/** Имя файла, идентификатор, кусок XML — не фраза. */
const CODE_RE = /[A-Z]{2,}_[A-Z\d_]{4,}|[\da-f]{8}-[\da-f]{4}-|<\/?\p{L}[^>]*>/u;

/**
 * Фразы материала: предложение и, если оно само по себе не ответ («Необходимо:»), следующее.
 */
function unitsOf(text) {
    const list = pieces(text);
    const out = [];
    list.forEach((p, i) => {
        if (p.text.length < 12 || /\?\s*$/.test(p.text) || CODE_RE.test(p.text)) return;
        const next = list[i + 1];
        const text = p.text.replace(/:\s*\d+$/, ':');
        const open = /:$/.test(text) || text.length < 40;
        const joined = open && next && next.header === p.header ? `${text} ${next.text}` : text;
        out.push({ i, text: joined, header: p.header, span: joined === text ? 1 : 2 });
    });
    return { list, units: out };
}

/** Вопросительные слова: по ним понятно, что спрашивают, но это не предмет вопроса. */
const ASK_WORDS =
    /(?<!\p{L})(?:как(?:ой|ая|ое|ие|ого|ому|им|их|ую)?|каким\s+образом|что|чем|чего|чему|когда|где|куда|откуда|кто|кому|кого|зачем|почему|сколько|(?:сколько|несколько)\s+(?:дней|времени|часов|раз)|делать|такое|значит|означает|можно|нужно|надо|нельзя|ли|если|подскажите|скажите|пожалуйста|найти|посмотреть|долго|скоро)(?!\p{L})/giu;
/** Кто и как обратился — тоже не предмет: «Клиент спрашивает про перевыпуск» — о перевыпуске. */
const TALK_WORDS =
    /(?<!\p{L})(?:(?:клиент|абонент|пользовател)\p{L}{0,3}|(?:спрашива|спросил|интересу|говор|сообща|(?:по)?звонил|звонит(?!ь)|прос(?:ит|ят|ил)|обрати(?:л|в)|уточня)\p{L}*)(?!\p{L})/giu;
/** Предмет вопроса; если кроме вопросительных слов ничего нет — весь вопрос. */
const subjectOf = (q) => {
    const s = String(q)
        .replace(/сколько\s+(?:дней|времени|часов)/giu, 'срок')
        .replace(ASK_WORDS, ' ')
        .replace(TALK_WORDS, ' ');
    return contentStems(s).length ? s : String(q);
};

/** Одно и то же слово в разных частях речи: «перевыпустить» — «перевыпуск». */
export function kindred(a, b) {
    if (a === b) return true;
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    return n >= 5 && n >= 0.6 * Math.max(a.length, b.length);
}
const within = (set, st) => {
    if (set.has(st)) return 1;
    if (st.length > 4) for (const x of set) if (kindred(st, x)) return KINDRED;
    return 0;
};

/** Доля веса слов вопроса, найденных во фразе; слова из названия и заголовка — вполсилы. */
function lexical(want, total, unit, around) {
    if (!total) return 0;
    const have = new Set(contentStems(unit));
    let s = 0;
    for (const [st, w] of want)
        s += w * Math.max(within(have, st), WEIGHT.title * within(around, st));
    return s / total;
}

/** Указание действия в середине фразы: «Для запроса справки перейдите …, нажмите …». */
const DO_RE = /(?<!\p{L})\p{L}{3,}(?:ите|йте|ьте)(?!\p{L})/iu;

/** Реплика из переписки, а не ответ. */
const ECHO_RE = /^(?:подскажите|коллеги|добрый\s+день|здравствуйте|всем\s+привет)(?!\p{L})/iu;

/** Фраза-определение: предмет вопроса в её начале, затем «— …», «это …», «означает …». */
function defines(text, want) {
    const m = String(text).match(
        /^([^.!?:]{2,50}?)(?:\s[—–-]\s(?!(?:в|во|на|при|если|для|когда|пере\p{L}+|нужно|необходимо)\s)|\s(?:это|означает|называ\p{L}*|предназнач\p{L}*|служит)\s)/u,
    );
    return !!m && contentStems(m[1]).some((s) => within(new Set(want.keys()), s));
}

const jaccard = (a, b) => {
    const x = new Set(contentStems(a));
    const y = new Set(contentStems(b));
    let n = 0;
    for (const s of x) if (y.has(s)) n++;
    return n / (x.size + y.size - n || 1);
};
/** Сроки и количества фразы — для сверки источников. */
const figures = (t) =>
    (String(t).match(new RegExp(`${W}(?:${DATE}|${SPAN})`, 'giu')) || []).map((s) =>
        s
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .replace(/(\d+ \p{L}{2})\p{L}*$/u, '$1'),
    );

const sourceOf = (m) => ({
    key: m.key,
    kind: m.kind,
    title: titleParts(m.title).core || m.title,
    article: titleParts(m.title).article,
    href: m.href || '',
    url: m.url || '',
    date: m.date || '',
    old: titleParts(m.title).old,
});

/**
 * @typedef {{ kind:string, asked:string, level:'sure'|'maybe'|'none', score:number,
 *   lead:string, steps:string[], more:number, source:object|null,
 *   also:object[], differs:{text:string, source:object}|null, near:object[] }} Answer
 */

/**
 * Ответить на вопрос по знаниям помощника.
 * @param {object} k знания (buildKnowledge)
 * @param {string} question
 * @param {{ prev?:string, learning?:object, info?:object,
 *   embed?:(texts:string[], kind:'query'|'passage')=>Promise<Float32Array[]> }} [o]
 *   embed — модель смысла, если она загружена; без неё ответ ищется по словам
 * @returns {Promise<Answer>}
 */
export async function answerQuestion(k, question, o = {}) {
    const asked = withContext(String(question || '').trim(), o.prev || '');
    const kind = questionKind(question);
    const text = neuralText(asked);
    const bg = k.neural?.mat?.bg;
    let qv = null;
    if (o.embed && k.neural?.mat) {
        const [vec] = await o.embed([neuralInput(text, o.info)], 'query');
        qv = vec || null;
    }
    const a = advise(k, {
        notes: asked,
        learning: o.learning,
        ...(qv ? { neuralQuery: { text, vec: qv } } : {}),
    });
    const none = { kind, asked, level: 'none', score: 0, lead: '', steps: [], more: 0 };
    const pool = [];
    const seenDocs = new Set();
    for (const m of [...a.materials, ...a.materials.flatMap((x) => x.sections || [])]) {
        const full = k.byKey.get(m.key);
        const doc = docOf(m.key);
        if (!full || seenDocs.has(doc) || m.kind === 'link' || m.kind === 'quiz') continue;
        seenDocs.add(doc);
        pool.push({ ...full, score: m.score });
    }
    // Подсказки строже: к вопросу читаем и то, что они отсеяли, — годность решит сама фраза.
    const found = k.materials.search((k.expand || String)(asked), { limit: 12, match: 'some' });
    for (const { id } of found.hits) {
        const m = k.byKey.get(id);
        if (pool.length >= READ.docs || !m || seenDocs.has(docOf(id))) continue;
        if (m.kind === 'link' || m.kind === 'quiz') continue;
        seenDocs.add(docOf(id));
        pool.push({ ...m, score: 0 });
    }
    for (const m of a.memos || [])
        if (!seenDocs.has(docOf(m.key))) pool.push({ ...(k.byKey.get(m.key) || m), score: 0 });
    const near = (a.materials.length ? a.materials : pool).slice(0, 3).map(sourceOf);
    if (!pool.length) return { ...none, source: null, also: [], differs: null, near };

    const idf = (s) => k.materials.idf(s) || 0;
    const subject = subjectOf(asked);
    const known = k.materials.df;
    // Слово, которого в базе нет вовсе, весит как самое редкое: ответ «не про то» не пройдёт.
    // Но сначала ищется однокоренное: «выпускается» в базе может быть «выпуском».
    const want = new Map();
    const unknown = new Set();
    for (const { st, w } of queryStemsOf((k.expand || String)(subject), k.materials)) {
        if (known?.get(st)) want.set(st, w);
        else {
            let kin = '';
            if (st.length > 4)
                for (const x of known?.keys() || [])
                    if (kindred(st, x) && (!kin || known.get(x) > known.get(kin))) kin = x;
            if (!kin) unknown.add(st);
            want.set(st, kin ? idf(kin) : w);
        }
    }
    const total = [...want.values()].reduce((x, y) => x + y, 0);
    const fits = KINDS.find((x) => x.id === kind).fits;
    const lead = pool[0].score || 1;

    const cands = [];
    pool.slice(0, READ.docs).forEach((m, rank) => {
        const full = docText(k.byKey, m.key);
        const { list, units } = unitsOf(full);
        const title = `${m.title}`;
        // Пересказ самого вопроса («Клиент отправил заявление…») — не ответ на него.
        const fresh = units.filter((u) => !ECHO_RE.test(u.text) && jaccard(u.text, asked) < 0.6);
        const scored = fresh.map((u) => {
            const around = new Set(contentStems(`${title} ${u.header}`));
            const lex = lexical(want, total, k.expand ? k.expand(u.text) : u.text, around);
            const ok =
                kind === 'what'
                    ? defines(u.text, want)
                    : fits
                      ? fits.test(u.text)
                      : startsWithAction(u.text) || DO_RE.test(u.text);
            const prior = (m.score || 0) / lead;
            return { ...u, m, rank, list, full, lex, ok, prior, sem: 0 };
        });
        scored.sort((x, y) => y.lex + (y.ok ? 0.2 : 0) - x.lex - (x.ok ? 0.2 : 0));
        cands.push(...scored.slice(0, READ.perDoc));
    });
    if (!cands.length) return { ...none, source: null, also: [], differs: null, near };
    if (qv) {
        const top = cands
            .sort((x, y) => y.lex + y.prior * 0.3 - x.lex - x.prior * 0.3)
            .slice(0, READ.total);
        const vecs = await o.embed(
            top.map((c) => `${titleParts(c.m.title).core}\n${c.text}`),
            'passage',
        );
        const q = bg ? withoutBackground(qv, bg.query, bg.dirs) : qv;
        const lo = k.neural.mat.cut?.q90 ?? 0.5;
        top.forEach((c, i) => {
            const v = bg?.mean ? withoutBackground(vecs[i], bg.mean, bg.dirs) : vecs[i];
            let dot = 0;
            for (let j = 0; j < v.length; j++) dot += v[j] * q[j];
            // У модели, загруженной из файлов, своя шкала: 90-й процентиль случайных пар базы.
            c.sem = bg ? passageScale(dot) : Math.max(0, (dot - lo) / Math.max(0.05, 1 - lo));
        });
    }
    for (const c of cands)
        c.score =
            (qv ? WEIGHT.lex * c.lex + WEIGHT.sem * c.sem : c.lex) +
            (c.ok ? (kind === 'what' || kind === 'howto' ? 2 : 1) * WEIGHT.fits : 0) +
            WEIGHT.rank * c.prior;
    cands.sort((x, y) => y.score - x.score);
    const best = cands[0];
    const source = sourceOf(best.m);

    // Как сделать — шаги из того же материала; остальное — лучшее место и соседние фразы.
    let steps = [];
    let more = 0;
    let said = cleanStep(best.text, MAX_CHARS);
    if (kind === 'howto') {
        const got = articleSteps(best.full, asked, { max: 8, expand: k.expand });
        const onTopic =
            titleMatch(asked, best.m.title, { expand: k.expand, idf }).cov >= 0.34 ||
            got.steps.some((s) => jaccard(s, best.text) > 0.5);
        if (got.steps.length > 1 && onTopic) ({ steps, more } = got);
        if (steps.some((s) => jaccard(s, said) > 0.6)) said = '';
    }
    if (!steps.length) {
        for (
            let i = best.i + best.span;
            i < best.list.length && said.length < MAX_CHARS * 0.7;
            i++
        ) {
            const p = best.list[i];
            const c = cands.find((x) => x.m === best.m && x.i === i);
            const goes = p.num !== null && best.list[i - 1].num !== null;
            if (p.header !== best.header || !(goes || (c && c.score >= 0.75 * best.score))) break;
            said += ` ${cleanStep(p.text, 200)}`;
        }
    }

    const also = [];
    let differs = null;
    const mine = figures(best.text);
    for (const c of cands) {
        if (docOf(c.m.key) === docOf(best.m.key) || c.score < 0.7 * best.score) continue;
        if (also.some((x) => docOf(x.key) === docOf(c.m.key))) continue;
        const same = jaccard(c.text, best.text);
        const other = figures(c.text);
        if (
            !differs &&
            same >= 0.4 &&
            mine.length &&
            other.length &&
            !other.some((f) => mine.includes(f))
        )
            differs = { text: cleanStep(c.text, 220), source: sourceOf(c.m) };
        else if (also.length < 3) also.push({ ...sourceOf(c.m), same: same >= 0.4 });
    }
    // Без оговорки — только если фраза отвечает на сам вопрос (срок на «когда», определение на
    // «что такое») и большая часть его слов действительно в ней или в названии материала.
    // Главные слова вопроса (самые редкие) обязаны быть все: «регистрационный номер СФР» — не
    // «номер СНИЛС на сайте СФР».
    const about = new Set(
        contentStems(
            (k.expand || String)(
                `${best.m.title} ${best.header} ${said || best.text} ${steps.join(' ')}`,
            ),
        ),
    );
    const own = new Set(contentStems(subject));
    const main = [...want]
        .filter(([s]) => own.has(s))
        .sort((x, y) => y[1] - x[1])
        .slice(0, 3);
    const direct =
        (best.ok || steps.length > 1) &&
        best.lex >= DIRECT_LEX &&
        main.every(([s]) => within(about, s));
    // Короткий вопрос со словом, которого нет ни в одном материале («Газпром»), — не по базе.
    const stray = own.size <= SHORT && [...own].some((s) => unknown.has(s));
    // «Когда» без срока и «что такое» без определения — не ответ, даже если слова те же.
    const beside = (kind === 'when' || kind === 'what' || kind === 'howmany') && !best.ok;
    let covered = 0;
    let ownWeight = 0;
    for (const [st, w] of want) {
        if (!own.has(st)) continue;
        ownWeight += w;
        covered += w * within(about, st);
    }
    const cover = ownWeight ? covered / ownWeight : 0;
    const apart = cover < COVER.enough && !(best.sem >= COVER.sem && cover >= COVER.close);
    const level =
        best.score >= ANSWER_CUT.sure && direct
            ? 'sure'
            : best.score >= ANSWER_CUT.show && !stray && !beside && !apart
              ? 'maybe'
              : 'none';
    return {
        kind,
        asked,
        level,
        score: best.score,
        lead: said,
        steps,
        more,
        source,
        also,
        differs,
        // Место, которое не дотянуло до ответа, всё равно стоит открыть первым.
        near: [source, ...near.filter((x) => docOf(x.key) !== docOf(source.key))].slice(0, 3),
    };
}
