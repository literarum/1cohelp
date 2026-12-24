'use strict';

/**
 * Диагностика как разговор опытного специалиста: не «какая это тема», а «почему не работает».
 *
 * Держатся в уме сразу все правдоподобные причины (novice-interview-data.js — общие, граф
 * знаний — из вашей базы). Каждый ответ клиента меняет их вероятности по правилу Байеса, а
 * следующий вопрос выбирается так, чтобы лучше всего разделить оставшиеся: ожидаемое
 * уменьшение неопределённости (энтропии). Поэтому вопросы ветвятся: после «сертификат не
 * виден» спрашивают о носителе, после «отказ» — о протоколе.
 *
 * Шаг решения «не помог» — тоже ответ: причина почти исключается, и разговор продолжается.
 * Ответы, которые уже есть в заметках, не спрашиваются (но их можно поправить).
 *
 * Вероятности — для порядка, а не для точных процентов: веса заданы экспертно, поэтому на
 * экране — слова («скорее всего», «возможно»), а не проценты.
 */

import { CAUSES, INTERVIEW, SITUATIONS } from './novice-interview-data.js';
import { readCase } from './novice-case.js';

export { CAUSES, INTERVIEW, SITUATIONS };

/** «Спросить всё равно»: ответ из заметок понят неверно. */
export const REASK = '_ask';
/** Клиент не знает. */
export const SKIP = '_skip';

/** Когда вывод можно показать: ведущая причина и сколько вопросов уже разобрано. */
export const READY = Object.freeze({ p: 0.6, lead: 2.5, facts: 4 });
/** Вопрос, который уменьшает неопределённость слабее (бит), не задаётся. */
const MIN_GAIN = 0.035;
/** Пробелы в наших весах: ни одна причина не исключается ответом совсем. */
const FLOOR = 0.004;

const questionById = new Map(INTERVIEW.map((q) => [q.id, q]));

const HOWTO_RE =
    /^(?:\s*(?:вопрос|клиент\p{L}*)?\s*[:—-]?\s*)(?:как|где|что\s+(?:нужно|надо)|можно\s+ли|подскажите,?\s+как|нужна\s+инструкц|хочет\s+(?:узнать|понять),?\s+как)(?![\p{L}])/iu;

const BASE_SITUATIONS = Object.freeze({
    send: 0.6,
    sign: 0.5,
    refusal: 0.4,
    stuck: 0.35,
    receive: 0.35,
    connect: 0.3,
    start: 0.3,
    login: 0.25,
    edo: 0.15,
    fill: 0.15,
    howto: 0.12,
});

/** Отправлено, а дальше тишина; ждут входящее, а его нет. */
const SILENT_RE =
    /статус\p{L}*\s+(?:так\s+и\s+)?не\s+(?:меня|обновля)|нет\s+(?:ответа|квитанц|протокол)|(?:ответ|квитанц|протокол)\p{L}*\s+(?:так\s+и\s+)?не(?:т(?!\p{L})|\s+при)/iu;
const MISSING_RE =
    /не\s+(?:приход|пришл|пришёл|пришел|поступ)\p{L}*[^.]{0,40}(?:запрос|требован|письм|уведомлен|извещен|документ|сообщен)|(?:запрос|требован|письм|уведомлен|извещен|документ|сообщен)\p{L}*\s+не\s+(?:приход|пришл|пришёл|пришел|поступ)/iu;

const STAGE_WEIGHTS = {
    send: { send: 5, fill: 0.6, sign: 0.8 },
    sent: { stuck: 5, refusal: 1.5 },
    receive: { receive: 6 },
    connect: { connect: 5 },
    renew: { connect: 3, sign: 2 },
    install: { start: 3, sign: 1.5 },
    sign: { sign: 6 },
    login: { login: 6 },
    edo: { edo: 6 },
};
const TOPIC_SITUATION = {
    sign: 'sign',
    mchd: 'refusal',
    edo: 'edo',
    billing: 'connect',
    access: 'login',
    '1c': 'start',
    claims: 'receive',
    send: 'send',
};

/** Насколько вероятна каждая ситуация по заметкам и теме обращения. */
export function situationPrior(kase, topics = []) {
    // Без сведений: чаще всего звонят об отправке и подписи.
    const w = { ...BASE_SITUATIONS };
    if (!kase || kase.empty) return w;
    const add = (o, x = 1) => {
        for (const [s, v] of Object.entries(o)) w[s] += v * x;
    };
    add(STAGE_WEIGHTS[kase.stage] || {});
    if (kase.refusal) add({ refusal: 6 });
    if (SILENT_RE.test(kase.text) && !kase.refusal) add({ stuck: 5 });
    else if (kase.status && !kase.refusal) add({ stuck: 2.5 });
    if (MISSING_RE.test(kase.text)) add({ receive: 4 });
    if (kase.cert) add({ sign: 1.5 });
    if (/провер\p{L}*\s+(?:отч|форм|выгруз|деклар)|не\s+заполня/iu.test(kase.text))
        add({ fill: 4 });
    if (/завис|вылета|не\s+(?:запуска|открыва)/iu.test(kase.text)) add({ start: 3 });
    if (/заявлени\p{L}*\s+на\s+(?:подключ|измен|продл)/iu.test(kase.text)) add({ connect: 4 });
    if (HOWTO_RE.test(kase.text) && !kase.failure && !kase.refusal) add({ howto: 14 });
    for (const t of topics || [])
        if (TOPIC_SITUATION[t.id]) add({ [TOPIC_SITUATION[t.id]]: 2 * t.p });
    return w;
}

/** Ответы, которые видны из заметок. */
export function answersFromNotes(kase) {
    const out = {};
    if (!kase || kase.empty) return out;
    const t = kase.text;
    // Ошибка записана дословно: о чём она — по её тексту, а не по всем заметкам.
    const message = kase.errorText || '';
    for (const q of INTERVIEW) {
        if (!q.options) continue;
        const text = q.id === 'errkind' ? message : t;
        if (!text) continue;
        const hit = q.options.filter((o) => o.re?.test(text));
        // Подходят два разных ответа — неоднозначно, пусть ответит клиент.
        if (hit.length === 1) out[q.id] = hit[0].id;
    }
    if (kase.agency && kase.agency !== 'sfr') out.agency = kase.agency;
    if (kase.cert === 'expired') out.certdate = 'over';
    if (kase.refusal) out.symptom = 'refusal';
    else if (SILENT_RE.test(t)) out.symptom = 'silent';
    else if (kase.errorText) out.symptom = 'error';
    else if (MISSING_RE.test(t)) out.symptom = 'missing';
    else if (kase.errorMentioned) out.symptom = 'error';
    else if (kase.stage === 'sent' && !kase.failure) out.symptom = 'silent';
    if (!kase.refusal) delete out.protocol;
    // Заявление и отчёт — разные «отправки»: статус заявления не относится к отчёту.
    if (out.appstate && !/заявлени/iu.test(t)) delete out.appstate;
    return out;
}

/** Причины из вашей базы (strongCauses) — такие же версии, как общие, но с её решением. */
function ownCauses(causes) {
    return (causes || [])
        .filter((c) => c?.actions?.length)
        .slice(0, 3)
        .map((c) => ({
            id: `own:${c.id}`,
            own: true,
            source: c,
            label: c.cause || c.symptom,
            symptom: c.symptom,
            check: c.cause
                ? `Сверьте с базой: «${c.symptom}».`
                : 'Сверьте описание из базы с тем, что видит клиент.',
            fix: c.actions.slice(0, 5),
            weight: c.why?.some((w) => /код ошибки|текст ошибки/.test(w))
                ? 5
                : 1.2 * Math.min(1, c.score || 0),
        }));
}

const ownQuestion = (h) => ({
    id: h.id,
    own: true,
    ask: `Клиент видит именно это: «${h.symptom}»?`,
    short: 'Совпадает с базой',
    options: [
        { id: 'yes', label: 'Да, это оно', b: 0.04, w: { [h.id]: 0.9 } },
        { id: 'no', label: 'Нет, другое', b: 0.9, w: { [h.id]: 0.04 } },
    ],
});

/** P(ответ | причина, ситуация) по вариантам вопроса; сумма — единица. */
function likelihood(q, state) {
    const raw = q.options.map((o) => o.w[state.id] ?? o.w[`@${state.s}`] ?? o.b);
    const sum = raw.reduce((a, x) => a + x, 0) || 1;
    return raw.map((x) => Math.max(FLOOR, x / sum));
}

const normalize = (list) => {
    const sum = list.reduce((a, x) => a + x.p, 0) || 1;
    for (const x of list) x.p /= sum;
    return list;
};

function marginal(states, field = 'id') {
    const m = new Map();
    for (const x of states) m.set(x[field], (m.get(x[field]) || 0) + x.p);
    return m;
}

const entropy = (values) => {
    let h = 0;
    for (const p of values) if (p > 1e-12) h -= p * Math.log2(p);
    return h;
};

/** Ожидаемое уменьшение неопределённости причины от ответа на вопрос, бит. */
function gainOf(q, states, h0) {
    const lik = states.map((x) => likelihood(q, x));
    let rest = 0;
    q.options.forEach((_, i) => {
        const m = new Map();
        let pa = 0;
        states.forEach((x, j) => {
            const v = x.p * lik[j][i];
            pa += v;
            m.set(x.id, (m.get(x.id) || 0) + v);
        });
        if (pa > 0) rest += pa * entropy([...m.values()].map((v) => v / pa));
    });
    return h0 - rest;
}

/** Какие две вероятные причины вопрос разделяет лучше всего — «почему спрашиваю». */
function separates(q, causes, states) {
    if (!q.options) return null;
    const dist = (id) => {
        const own = states.filter((x) => x.id === id);
        const sum = own.reduce((a, x) => a + x.p, 0) || 1;
        const out = q.options.map(() => 0);
        for (const x of own) likelihood(q, x).forEach((v, i) => (out[i] += (v * x.p) / sum));
        return out;
    };
    const top = causes.slice(0, 6).map((c) => ({ c, d: dist(c.id) }));
    let best = null;
    for (let i = 0; i < top.length; i++)
        for (let j = i + 1; j < top.length; j++) {
            const tv = top[i].d.reduce((a, v, n) => a + Math.abs(v - top[j].d[n]), 0) / 2;
            const v = tv * Math.sqrt(top[i].c.p * top[j].c.p);
            if (tv > 0.15 && (!best || v > best.v)) best = { v, a: top[i].c, b: top[j].c };
        }
    return best ? [best.a, best.b] : null;
}

/** Уместен ли вопрос: не спрашиваем о том, чего в этой ситуации не бывает. */
function fits(q, c) {
    const { kase, given, sit, answered } = c;
    const p = (...ids) => ids.reduce((a, id) => a + (sit.get(id) || 0), 0);
    switch (q.id) {
        case 'errtext':
            return (
                !kase.errorText &&
                !kase.refusal &&
                kase.cert !== 'expired' &&
                (given.symptom === 'error' || (!given.symptom && kase.hardFailure))
            );
        case 'protext':
            return !kase.errorText && (kase.refusal || given.symptom === 'refusal');
        case 'docname':
            return (
                !kase.doc && answered >= 1 && p('send', 'refusal', 'stuck', 'receive', 'fill') > 0.6
            );
        case 'agency':
            return p('send', 'refusal', 'stuck', 'receive', 'fill') > 0.5;
        case 'step':
            return (
                p('send', 'sign', 'fill', 'start', 'refusal') > 0.5 && given.symptom !== 'refusal'
            );
        case 'errkind':
            return given.symptom === 'error';
        case 'protocol':
            return p('refusal') > 0.4;
        case 'scopedoc':
            return p('send', 'sign', 'refusal') > 0.5;
        case 'mchd':
            return given.signer === 'proxy';
        case 'signer':
            return p('send', 'sign', 'refusal') > 0.5 && given.agency !== 'fss';
        case 'exchange':
        case 'stage':
            return p('stuck', 'receive') > 0.4;
        case 'sentwhen':
            return p('stuck', 'connect') > 0.4 && given.appstate !== 'draft';
        case 'secondapp':
        case 'howknow':
        case 'place':
            return p('receive') > 0.4;
        case 'sedosub':
            return p('receive') > 0.4 && ['fss', undefined].includes(given.agency);
        case 'appstate':
            return p('connect') > 0.3;
        case 'loginmsg':
        case 'browser2':
            return p('login') > 0.35;
        case 'partnerop':
        case 'invitestate':
        case 'edostatus':
            return p('edo') > 0.35;
        case 'otherbase':
            return p('start', 'fill') > 0.4;
        case 'sentbefore':
            return p('send', 'refusal') > 0.4 && given.since !== 'never';
        case 'precheck':
            return p('send', 'refusal', 'fill') > 0.4;
        case 'certseen':
        case 'certdate':
        case 'cspver':
            return p('send', 'sign', 'refusal', 'login') > 0.35;
        case 'token':
            return p('send', 'sign', 'refusal', 'login') > 0.35 && given.certdate !== 'over';
        default:
            return true;
    }
}

const isAnswer = (v) => v && v !== SKIP && v !== REASK;

/**
 * Состояние разговора по заметкам и ответам.
 * @param {{notes?:string, kase?:object, answers?:Record<string,string>,
 *   topics?:Array<{id:string,p:number}>, causes?:Array<object>,
 *   confirmed?:Record<string,number>}} ctx answers — ответы клиента и итоги шагов
 *   (`fix:<причина>` → 'yes' | 'no'); causes — причины из графа знаний; confirmed — сколько раз
 *   причина подтвердилась раньше.
 */
export function interview(ctx = {}) {
    const kase = ctx.kase || readCase(ctx.notes || '');
    const answers = ctx.answers || {};
    const known = answersFromNotes(kase);
    for (const id of Object.keys(answers)) delete known[id];
    const given = { ...known };
    for (const [id, v] of Object.entries(answers)) if (isAnswer(v)) given[id] = v;

    // Гипотезы: пара «ситуация, причина» с начальной вероятностью.
    const own = ownCauses(ctx.causes);
    const prior = situationPrior(kase, ctx.topics);
    const states = [];
    for (const [s, sw] of Object.entries(prior)) {
        const list = Object.entries(CAUSES).filter(([, c]) => c.sc[s]);
        const total = list.reduce((a, [, c]) => a + c.sc[s], 0);
        for (const [id, c] of list) {
            // Подтверждённое у ваших клиентов раньше — немного вероятнее.
            const seen = 1 + 0.35 * Math.log2(1 + (ctx.confirmed?.[id] || 0));
            states.push({ id, s, p: (sw * c.sc[s] * seen) / total });
        }
    }
    normalize(states);
    // Причина из базы делит вероятность ситуаций в той же пропорции, что и общие.
    const sits0 = marginal(states, 's');
    for (const h of own)
        for (const [s, p] of sits0)
            if (s !== 'howto') states.push({ id: h.id, s, p: 0.16 * h.weight * p });
    normalize(states);

    const questions = [...INTERVIEW, ...own.map(ownQuestion)];
    let answered = 0;
    for (const q of questions) {
        const i = q.options?.findIndex((o) => o.id === given[q.id]) ?? -1;
        if (i < 0) continue;
        answered += 1;
        for (const x of states) x.p *= likelihood(q, x)[i];
        normalize(states);
    }
    let solved = null;
    for (const [key, v] of Object.entries(answers)) {
        if (!key.startsWith('fix:')) continue;
        const id = key.slice(4);
        if (v === 'yes') solved = id;
        if (v === 'no') for (const x of states) if (x.id === id) x.p *= 0.001;
    }
    normalize(states);

    const meta = new Map(own.map((h) => [h.id, h]));
    const causes = [...marginal(states)]
        .map(([id, p]) => {
            const c = CAUSES[id] || meta.get(id);
            return {
                id,
                p,
                label: c.label,
                check: c.check,
                fix: c.fix,
                own: !!c.own,
                source: c.source || null,
                failed: answers[`fix:${id}`] === 'no',
            };
        })
        .sort((a, b) => b.p - a.p);
    const sit = marginal(states, 's');
    const situations = [...sit]
        .map(([id, p]) => ({ id, p, label: SITUATIONS[id] }))
        .sort((a, b) => b.p - a.p);

    // Следующий вопрос.
    const c = { kase, given, sit, answered };
    const open = questions.filter(
        (q) => !(q.id in answers && answers[q.id] !== REASK) && !given[q.id],
    );
    const h0 = entropy([...marginal(states).values()]);
    const scored = open
        .filter((q) => q.options && fits(q, c))
        .map((q) => ({ q, gain: gainOf(q, states, h0) }))
        .filter((x) => x.gain >= MIN_GAIN || answers[x.q.id] === REASK)
        .sort((a, b) => b.gain - a.gain);
    const text = open.find((q) => q.kind === 'text' && fits(q, c));
    const has = (id) => open.find((q) => q.id === id && !(id in answers));
    let next = null;
    if (!solved) {
        const reask = open.find((q) => answers[q.id] === REASK);
        const vague = !given.symptom && !kase.stage && has('symptom');
        if (reask) next = reask;
        // Сначала — что вообще происходит, затем дословный текст: по нему находится решение.
        else if (vague) next = vague;
        else if (text) next = text;
        else next = scored[0]?.q || null;
        // Что уже пробовали — до советов, чтобы не советовать это снова.
        if (next && !text && answered >= 3 && has('tried') && situations[0].id !== 'howto')
            next = has('tried');
    }
    const best = causes[0];
    const second = causes[1];
    const asked = Object.keys(answers).filter((k) => !k.startsWith('fix:') && answers[k] !== REASK);
    const enough = answered + (kase.errorText ? 1 : 0) >= READY.facts;
    const ready =
        !!solved ||
        !next ||
        (enough && best.p >= READY.p && best.p >= READY.lead * (second?.p || 0));
    return {
        kase,
        known,
        given,
        situations,
        causes,
        next,
        gain: scored.find((x) => x.q === next)?.gain ?? null,
        why: next ? separates(next, causes, states) : null,
        /** Сколько ещё вопросов сейчас осмысленны (верхняя оценка). */
        left: scored.length + (text ? 1 : 0),
        asked: asked.length,
        answered,
        ready,
        solved: solved ? causes.find((x) => x.id === solved) || null : null,
        /** Известно хоть что-то о происходящем: список версий не случаен. */
        informed: answered > 0 || !!kase.errorText || situations[0].p >= 0.3,
        /** Причин, среди которых всё ещё идёт выбор. */
        spread: 2 ** h0,
    };
}

/** Вопрос по id — и общий, и о причине из базы. */
export function interviewQuestion(id, causes = []) {
    if (questionById.has(id)) return questionById.get(id);
    const h = ownCauses(causes).find((x) => x.id === id);
    return h ? ownQuestion(h) : null;
}

/** Слова ответов — в поиск по базе: «Носитель: компьютер не видит» → «не видит токен». */
export function interviewTerms(answers = {}) {
    const out = [];
    for (const [id, v] of Object.entries(answers)) {
        const t = questionById.get(id)?.options?.find((o) => o.id === v)?.terms;
        if (t) out.push(t);
    }
    return out.join('. ');
}

/** Насколько причина вероятна — словами. */
export function likelyWord(p, lead = 1) {
    if (p >= READY.p && lead >= READY.lead) return 'скорее всего';
    if (p >= 0.25) return 'вероятно';
    if (p >= 0.08) return 'возможно';
    return 'маловероятно';
}

/** Итог разговора для заметок и передачи дальше. */
export function interviewSummary(iv, answers = {}, causes = []) {
    const lines = [];
    const best = iv.solved || iv.causes[0];
    lines.push(
        iv.solved
            ? `Диагностика: решено — ${best.label}.`
            : `Диагностика: ${likelyWord(best.p, best.p / (iv.causes[1]?.p || 1e-9))} — ${best.label}.`,
    );
    for (const [id, v] of Object.entries(answers)) {
        if (!isAnswer(v) || id.startsWith('fix:')) continue;
        const q = interviewQuestion(id, causes);
        const o = q?.options?.find((x) => x.id === v);
        if (o) lines.push(`— ${q.short}: ${o.label.toLowerCase()}`);
    }
    const failed = iv.causes.filter((c) => c.failed);
    if (failed.length) lines.push(`— Не помогло: ${failed.map((c) => c.label).join('; ')}`);
    const unknown = Object.entries(answers)
        .filter(([, v]) => v === SKIP)
        .map(([id]) => interviewQuestion(id, causes)?.short)
        .filter(Boolean);
    if (unknown.length) lines.push(`— Клиент не знает: ${unknown.join(', ')}`);
    return lines.join('\n');
}
