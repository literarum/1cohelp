'use strict';

/**
 * Профиль обучения: выученное помощником на своей базе без самих данных. Один JSON-файл,
 * который другое приложение загружает, чтобы с первого дня работать как обученное и дальше
 * учиться на своей базе, а не с нуля.
 *
 * Что в файле (и только это):
 *   language   — язык предметной области: векторы основ слов (PPMI+SVD), частоты, сленг →
 *                термины, «ты» → «Вы», значимость слов вопроса. Только частые основы (в 10+
 *                текстах), без имён, номеров и идентификаторов;
 *   ranking    — веса признаков порядка выдачи (если обученный порядок прошёл проверку);
 *   topics     — сколько раз подтверждалась каждая тема (априорные частоты тем);
 *   neuralTune — дообученный слой поверх нейросетевой модели (если включён) и для какой модели;
 *   recipe     — как обучались: методы, параметры, пороги и измеренное качество; guide — что
 *                делать принимающему приложению.
 *
 * Чего нет: текстов статей, обращений и переписок, названий и адресов материалов, отметок
 * «помогло»/«не подходит» (они привязаны к чужим материалам), имён, телефонов, ИНН, ссылок.
 *
 * Как принимающее приложение пользуется профилем (всё — с проверкой на своих данных):
 *   язык — пока своя модель меньше половины словаря профиля; потом своя, а сленг и обращения
 *          из профиля дополняют её;
 *   порядок — начальная точка обучения своего; при малом числе своих примеров — веса профиля
 *          (они прошли проверку там, где учились); при достаточном — то, что лучше на своих
 *          отложенных вопросах: ручной, профиля или дообученный от профиля;
 *   темы — с весом 1/4 к своим подтверждениям;
 *   слой нейросети — только для той же модели и только если на своих парах «симптом →
 *          статья» он находит статью чаще, чем без него, и это не случайность.
 */

import { dayKey } from '../../utils/datetime.js';
import { RANK_FEATURES } from './novice-reranker.js';
import { tokens } from './novice-deep.js';
import { nameFormList, isProfane } from './novice-chat-mining.js';
import { stemWord } from '../search-normalize.js';
import { hashText } from './novice-text.js';

export const PROFILE_FORMAT = '1cohelp-learning-profile';
export const PROFILE_VERSION = 1;
/** Основа слова уходит в профиль, если встречается хотя бы в стольких текстах. */
export const PROFILE_MIN_DF = 10;
/** Слово только из переписок (в базе его нет) — порог выше: редкие фамилии клиентов и т. п. */
export const PROFILE_MIN_CHAT_ONLY_DF = 25;
/** Вес чужих подтверждений темы относительно своих. */
export const PROFILE_TOPIC_WEIGHT = 0.25;
/** Файл профиля больше этого — не профиль (защита от случайного файла). */
export const PROFILE_MAX_BYTES = 60 * 1024 * 1024;

const MAX_DIM = 1024;
const MAX_VOCAB = 200000;
const MAX_TOPIC_COUNT = 400;

// ---------------------------------------------------------------------------
// base64
// ---------------------------------------------------------------------------

function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
function fromBase64(str) {
    const bin = atob(String(str || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}
const floatsToBase64 = (f) => toBase64(new Uint8Array(f.buffer, f.byteOffset, f.byteLength));
function floatsFromBase64(str, n) {
    const bytes = fromBase64(str);
    if (bytes.length !== n * 4) return null;
    const out = new Float32Array(n);
    new Uint8Array(out.buffer).set(bytes);
    return out.every(Number.isFinite) ? out : null;
}

// ---------------------------------------------------------------------------
// Приватность словаря
// ---------------------------------------------------------------------------

let nameStemSet = null;
/** Основы имён (все формы: «Юля, Юли, Юлей» → основы) — в профиль не попадают. */
export function nameStems() {
    if (!nameStemSet) {
        nameStemSet = new Set();
        for (const f of nameFormList()) {
            const w = f.toLowerCase().replace(/ё/g, 'е');
            nameStemSet.add(w);
            nameStemSet.add(stemWord(w));
        }
    }
    return nameStemSet;
}

/**
 * Основы имён собственных из общего словаря (Hunspell: «Шишкина», «Миша», «Ростов»), у которых
 * нет одноимённого нарицательного слова («Роза» — «роза» остаётся).
 * @param {Map<string,string>} dic основа словаря → флаги (Speller.stems)
 */
export function properNameStems(dic) {
    const out = new Set();
    if (!dic) return out;
    const common = new Set();
    const cands = [];
    for (const w of dic.keys()) {
        const norm = w.toLowerCase().replace(/ё/g, 'е');
        if (!/^[А-ЯЁ]/.test(w)) {
            if (/^[а-я]+$/.test(norm)) common.add(stemWord(norm));
            continue;
        }
        // Сокращения («ИНН», «НДС», «ФСБ») — не имена.
        if (w === w.toUpperCase() || dic.has(w.toLowerCase())) continue;
        if (norm.length < 4 || !/^[а-я]+$/.test(norm)) continue;
        cands.push(norm);
    }
    for (const norm of cands) {
        const st = stemWord(norm);
        if (st.length >= 4 && !common.has(st)) out.add(st);
    }
    return out;
}

/** Основа не годится для чужих глаз: имя, номер, идентификатор, не слово. */
export function privateStem(s, names = nameStems()) {
    s = String(s || '');
    if (s.length < 2 || s.length > 40) return true;
    if (names.has(s)) return true;
    // Номера и идентификаторы: три цифры подряд и больше, смесь цифр с латиницей.
    if (/\d{3,}/.test(s) || /\d[a-z]|[a-z]\d/.test(s)) return true;
    // Только буквы (и цифры, как в «6ндфл», «1с»).
    return !/^[a-zа-я0-9]+$/.test(s);
}

/** Слово (или фраза) состоит только из основ, вошедших в профиль. */
function wordsKept(text, kept) {
    const st = tokens(text).stems;
    return st.length > 0 && st.every((s) => kept.has(s));
}

/**
 * Язык предметной области для профиля: модель глубокого обучения (как её сохраняет
 * novice-deep.js), из которой оставлены частые основы без имён и номеров — строки векторов,
 * частоты и всё, что ссылается на слова (сленг, «ты» → «Вы», значимость, примеры).
 * @param {object} model сохранённая модель (trainDeep)
 * @returns {null|{model:object, kept:number, dropped:number}}
 */
export function filterLanguage(model, opts = {}) {
    if (!model || !Array.isArray(model.vocab) || !model.vectors?.q) return null;
    const minDf = opts.minDf ?? PROFILE_MIN_DF;
    const minChatOnly = opts.minChatOnlyDf ?? PROFILE_MIN_CHAT_ONLY_DF;
    const names = opts.names || nameStems();
    // Имя собственное из общего словаря уходит, если оно не встречается повсюду («Москва» в
    // сотнях статей — география, а не человек).
    const proper = opts.properNames || null;
    const properMax = opts.properMaxDf ?? 200;
    const V = model.vocab.length;
    const K = model.dim;
    const bytes = fromBase64(model.vectors.q);
    if (bytes.length !== V * K) return null;
    const slangStems = new Set();
    for (const x of model.jargon || []) for (const st of tokens(x[0]).stems) slangStems.add(st);
    const keep = [];
    for (let i = 0; i < V; i++) {
        const s = model.vocab[i];
        const cd = model.chatDf?.[i] || 0;
        const bd = model.baseDf?.[i] || 0;
        if (cd + bd < minDf) continue;
        if (privateStem(s, names) || isProfane(s)) continue;
        if (proper?.has(s) && cd + bd < properMax) continue;
        // Слово только из переписок — в профиль лишь как сленг с выученным термином базы:
        // среди разговорных слов переписок попадаются прозвища и фамилии, которых нет ни в
        // каком списке имён.
        if (!bd && (cd < minChatOnly || !slangStems.has(s))) continue;
        keep.push(i);
    }
    const q = new Uint8Array(keep.length * K);
    keep.forEach((i, r) => q.set(bytes.subarray(i * K, i * K + K), r * K));
    const kept = new Set(keep.map((i) => model.vocab[i]));
    const pick = (arr) => keep.map((i) => arr?.[i] || 0);
    const jargon = (model.jargon || []).filter(
        (x) => wordsKept(x[0], kept) && wordsKept(x[1], kept),
    );
    // «ты» → «Вы» — формы глаголов (обе встречались 3+ раз), а не имена: только без номеров и
    // брани.
    const plain = (w) =>
        tokens(w).stems.every((st) => !privateStem(st, names) && !proper?.has(st)) && !isProfane(w);
    const imperatives = (model.imperatives || []).filter(([a, b]) => plain(a) && plain(b));
    const examples = (model.examples || [])
        .filter((x) => kept.has(x.word))
        .map((x) => ({ word: x.word, near: (x.near || []).filter((w) => kept.has(w)) }))
        .filter((x) => x.near.length >= 2);
    const salience = model.salience
        ? {
              ...model.salience,
              list: (model.salience.list || []).filter((x) => kept.has(x[0])),
          }
        : null;
    const stats = { ...(model.stats || {}) };
    stats.vocab = keep.length;
    return {
        kept: keep.length,
        dropped: V - keep.length,
        model: {
            version: model.version,
            dim: K,
            vocab: keep.map((i) => model.vocab[i]),
            counts: pick(model.counts),
            vectors: { q: toBase64(q), scale: keep.map((i) => model.vectors.scale[i]) },
            chatN: model.chatN || 0,
            chatDf: pick(model.chatDf),
            baseN: model.baseN || 0,
            baseDf: pick(model.baseDf),
            salience,
            jargon,
            imperatives,
            stats,
            examples,
        },
    };
}

// ---------------------------------------------------------------------------
// Слой нейросети
// ---------------------------------------------------------------------------

/** Какой нейросетевой модели принадлежит слой: имя, словарь, размер вектора. */
export const neuralModelKey = (info) =>
    info ? `${info.name || ''}|${info.vocab || 0}|${info.hidden || 0}` : '';

function packAdapter(ad, info, tune) {
    if (!ad?.A || !ad?.B) return null;
    return {
        model: {
            key: neuralModelKey(info),
            name: info?.name || '',
            vocab: info?.vocab || 0,
            hidden: info?.hidden || ad.d,
        },
        d: ad.d,
        r: ad.r,
        A: floatsToBase64(ad.A),
        B: floatsToBase64(ad.B),
        quality: tune
            ? { pairs: tune.pairs || 0, before: tune.before || 0, after: tune.after || 0 }
            : null,
    };
}

/** Слой из профиля для этой модели; null — модели разные или слоя нет. */
export function adapterFor(profile, info) {
    const t = profile?.neuralTune;
    if (!t || !info || t.model?.key !== neuralModelKey(info)) return null;
    return t.adapter || null;
}

// ---------------------------------------------------------------------------
// Сборка
// ---------------------------------------------------------------------------

const GUIDE = [
    'Профиль — выученное другим приложением на его базе, без самих данных: тексты, адреса и отметки остаются у владельца.',
    'Язык (векторы основ слов, сленг, обращение на «Вы») помогает понимать формулировки обращений, пока своя модель меньше. Своя модель обучается по-прежнему и со временем заменяет язык профиля; сленг из профиля дополняет её.',
    'Порядок выдачи из профиля — стартовые веса признаков. Когда своих примеров станет достаточно (60+ вопросов), веса дообучаются на них и проверяются на отложенных вопросах: берётся лучший вариант — ручной, профиля или дообученный.',
    'Частоты тем профиля учитываются с весом 1/4: подтверждения своих обращений важнее.',
    'Слой нейросети подходит только к той же модели и включается, лишь если на своих парах «симптом → статья» находит статью чаще, чем без него.',
    'Качество профиля измерено на базе, где он учился (раздел recipe.quality); на другой базе его польза проверяется на своих данных автоматически.',
];

/**
 * Собрать профиль.
 * @param {{ deepModel?:object, languageOptions?:object, ranker?:object,
 *   topics?:Record<string,number>,
 *   neural?:{info?:object, adapter?:object, tune?:object}, counts?:object,
 *   appVersion?:string, now?:number }} src
 */
export function buildProfile(src = {}) {
    const now = src.now ?? Date.now();
    const lang = src.deepModel ? filterLanguage(src.deepModel, src.languageOptions) : null;
    const r = src.ranker;
    const ranking =
        // Веса профиля без дообучения на своих вопросах — не своё знание, дальше не передаются.
        r?.used && r.w && (!r.fromProfile || r.report?.learned)
            ? {
                  features: [...RANK_FEATURES],
                  w: Object.fromEntries(RANK_FEATURES.map((f) => [f, +(r.w[f] || 0)])),
                  quality: rankerQuality(r.report),
              }
            : null;
    const topics = {};
    for (const [t, n] of Object.entries(src.topics || {}))
        if (/^[\w-]{1,40}$/.test(t) && Number.isFinite(n) && n > 0)
            topics[t] = Math.min(MAX_TOPIC_COUNT, Math.round(n));
    const adapter =
        src.neural?.adapter && !src.neural.adapter.fromProfile
            ? packAdapter(src.neural.adapter, src.neural.info, src.neural.tune)
            : null;
    const profile = {
        format: PROFILE_FORMAT,
        version: PROFILE_VERSION,
        id: '',
        meta: {
            appVersion: src.appVersion || '',
            createdAt: dayKey(now),
            counts: countsOnly(src.counts),
        },
        language: lang ? { model: lang.model, kept: lang.kept, dropped: lang.dropped } : null,
        ranking,
        topics,
        neuralTune: adapter,
        recipe: recipe(src, lang, ranking, adapter),
        guide: GUIDE,
    };
    profile.id = hashText(
        JSON.stringify([
            profile.meta,
            lang?.kept,
            lang?.model.stats?.trainedAt,
            ranking?.w,
            topics,
            adapter?.A?.slice(0, 64),
        ]),
    );
    return profile;
}

const countsOnly = (c = {}) =>
    Object.fromEntries(
        Object.entries(c)
            .filter(([, v]) => Number.isFinite(v))
            .map(([key, v]) => [key, Math.round(v)]),
    );

function rankerQuality(report) {
    if (!report) return null;
    const pick = (x) =>
        x ? { p1: +(x.p1 || 0).toFixed(3), ndcg5: +(x.ndcg5 || 0).toFixed(3) } : null;
    return {
        queries: report.queries || 0,
        manual: pick(report.base?.test),
        learned: pick(report.learned?.test),
    };
}

function recipe(src, lang, ranking, adapter) {
    const st = lang?.model.stats || {};
    return {
        language: {
            method: 'PPMI + усечённое SVD по совместной встречаемости основ слов, векторы текста — SIF',
            dim: lang?.model.dim || 0,
            texts: st.texts || 0,
            vocab: lang?.kept || 0,
            filter: {
                minDf: PROFILE_MIN_DF,
                minChatOnlyDf: PROFILE_MIN_CHAT_ONLY_DF,
                excluded: 'имена, номера и идентификаторы, редкие слова',
            },
        },
        ranking: {
            method: 'попарная логистическая регрессия, неотрицательные веса; проверка 70/15/15 по отпечатку вопроса',
            minQuestions: 60,
            features: [...RANK_FEATURES],
            used: !!ranking,
        },
        neuralTune: {
            method: 'низкоранговый слой f(v) = норм(v + A·B·v), контрастное обучение (InfoNCE) на парах «симптом ошибки → статья»; знаковый критерий на отложенной пятой части',
            rank: adapter?.r || 32,
            strength: 0.5,
            minPairs: 40,
            used: !!adapter,
        },
        thresholds: {
            topicMin: 0.25,
            causeStepMin: 0.65,
            chatCauseMin: 0.9,
            titleCoverageMin: 0.5,
            howtoCoverageMin: 0.67,
        },
        quality: {
            ranking: ranking?.quality || null,
            neuralTune: adapter?.quality || null,
            topicsConfirmed: Object.values(src.topics || {}).reduce((a, b) => a + (b || 0), 0),
        },
    };
}

// ---------------------------------------------------------------------------
// Чтение и проверка
// ---------------------------------------------------------------------------

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

function checkLanguage(l) {
    const m = l?.model;
    if (!m || !Array.isArray(m.vocab) || !isNum(m.dim)) return 'нет словаря';
    const V = m.vocab.length;
    const K = m.dim;
    if (!V || V > MAX_VOCAB || K < 2 || K > MAX_DIM) return 'неверный размер словаря';
    if (!m.vocab.every((s) => typeof s === 'string' && s.length <= 40)) return 'неверные слова';
    for (const f of ['counts', 'chatDf', 'baseDf'])
        if (!Array.isArray(m[f]) || m[f].length !== V || !m[f].every(isNum))
            return `неверное поле ${f}`;
    if (!m.vectors || !Array.isArray(m.vectors.scale) || m.vectors.scale.length !== V)
        return 'неверные векторы';
    if (!m.vectors.scale.every(isNum)) return 'неверные векторы';
    let bytes;
    try {
        bytes = fromBase64(m.vectors.q);
    } catch {
        return 'векторы повреждены';
    }
    if (bytes.length !== V * K) return 'векторы повреждены';
    if (!Array.isArray(m.jargon || []) || !Array.isArray(m.imperatives || []))
        return 'неверный сленг';
    return '';
}

function checkAdapter(t) {
    if (!t.model?.key || !isNum(t.d) || !isNum(t.r)) return 'нет описания модели';
    if (t.d < 2 || t.d > 4096 || t.r < 1 || t.r > t.d) return 'неверный размер слоя';
    let A;
    let B;
    try {
        A = floatsFromBase64(t.A, t.d * t.r);
        B = floatsFromBase64(t.B, t.r * t.d);
    } catch {
        return 'слой повреждён';
    }
    if (!A || !B) return 'слой повреждён';
    t.adapter = { d: t.d, r: t.r, A, B, fromProfile: true };
    return '';
}

/**
 * Прочитать и проверить профиль. Неверная часть отбрасывается (с причиной в warnings),
 * остальное работает; неверный формат — ошибка.
 * @param {string|object} input текст файла или разобранный JSON
 * @returns {{ok:true, profile:object, warnings:string[]} | {ok:false, error:string}}
 */
export function readProfile(input) {
    let p = input;
    if (typeof input === 'string') {
        if (input.length > PROFILE_MAX_BYTES) return { ok: false, error: 'файл слишком большой' };
        try {
            p = JSON.parse(input);
        } catch {
            return { ok: false, error: 'это не JSON' };
        }
    }
    if (!p || typeof p !== 'object' || p.format !== PROFILE_FORMAT)
        return { ok: false, error: 'это не профиль обучения' };
    if (p.version !== PROFILE_VERSION)
        return {
            ok: false,
            error: `версия профиля ${p.version} не поддерживается (нужна ${PROFILE_VERSION})`,
        };
    const warnings = [];
    const out = {
        format: PROFILE_FORMAT,
        version: PROFILE_VERSION,
        id: typeof p.id === 'string' ? p.id.slice(0, 64) : '',
        meta: {
            appVersion: String(p.meta?.appVersion || '').slice(0, 20),
            createdAt: String(p.meta?.createdAt || '').slice(0, 10),
            counts: countsOnly(
                p.meta?.counts && typeof p.meta.counts === 'object' ? p.meta.counts : {},
            ),
        },
        language: null,
        ranking: null,
        topics: {},
        neuralTune: null,
        recipe: p.recipe && typeof p.recipe === 'object' ? p.recipe : null,
        guide: Array.isArray(p.guide) ? p.guide.map(String) : [],
    };
    if (p.language) {
        const why = checkLanguage(p.language);
        if (why) warnings.push(`язык не загружен: ${why}`);
        else
            out.language = {
                model: p.language.model,
                kept: p.language.model.vocab.length,
                dropped: isNum(p.language.dropped) ? p.language.dropped : 0,
            };
    }
    if (p.ranking) {
        const w = p.ranking.w;
        const same =
            Array.isArray(p.ranking.features) &&
            p.ranking.features.length === RANK_FEATURES.length &&
            RANK_FEATURES.every((f) => p.ranking.features.includes(f));
        if (!same) warnings.push('порядок выдачи не загружен: другой набор признаков');
        else if (!w || !RANK_FEATURES.every((f) => isNum(w[f]) && w[f] >= 0 && w[f] < 1000))
            warnings.push('порядок выдачи не загружен: неверные веса');
        else
            out.ranking = {
                features: [...RANK_FEATURES],
                w: Object.fromEntries(RANK_FEATURES.map((f) => [f, w[f]])),
                quality: p.ranking.quality || null,
            };
    }
    if (p.topics && typeof p.topics === 'object')
        for (const [t, n] of Object.entries(p.topics))
            if (/^[\w-]{1,40}$/.test(t) && isNum(n) && n > 0)
                out.topics[t] = Math.min(MAX_TOPIC_COUNT, Math.round(n));
    if (p.neuralTune) {
        const t = { ...p.neuralTune };
        const why = checkAdapter(t);
        if (why) warnings.push(`слой нейросети не загружен: ${why}`);
        else out.neuralTune = t;
    }
    if (!out.language && !out.ranking && !Object.keys(out.topics).length && !out.neuralTune)
        return { ok: false, error: 'в профиле нет ни одной годной части' };
    if (!out.id) out.id = hashText(JSON.stringify([out.meta, out.language?.kept, out.ranking?.w]));
    return { ok: true, profile: out, warnings };
}

/** Профиль для хранения (слой — снова base64; проверенный объект не сериализуется сам). */
export function serializeProfile(p) {
    if (!p) return null;
    const { neuralTune, ...rest } = p;
    if (!neuralTune) return { ...rest, neuralTune: null };
    const t = { ...neuralTune };
    delete t.adapter;
    return { ...rest, neuralTune: t };
}

// ---------------------------------------------------------------------------
// Применение
// ---------------------------------------------------------------------------

/** Темы: свои подтверждения + четверть чужих. */
export function blendTopics(own, imported, weight = PROFILE_TOPIC_WEIGHT) {
    if (!imported || !Object.keys(imported).length) return own || null;
    const out = { ...(own || {}) };
    for (const [t, n] of Object.entries(imported)) out[t] = (out[t] || 0) + n * weight;
    return out;
}

/**
 * Своя модель языка с дополнением из профиля: сленг и обращения, которых у неё нет. Своё
 * важнее — при расхождении остаётся своё.
 * @param {object} deep ожившая модель (reviveDeep)
 * @param {object} lang профиль.language.model
 */
export function mergeLanguage(deep, lang) {
    if (!deep || !lang) return deep;
    const slang = new Set(deep.jargon.map((x) => x[0]));
    const imp = new Set(deep.imperatives.map((x) => x[0]));
    const jargon = [...deep.jargon, ...(lang.jargon || []).filter((x) => !slang.has(x[0]))];
    const imperatives = [
        ...deep.imperatives,
        ...(lang.imperatives || []).filter((x) => !imp.has(x[0])),
    ];
    return { ...deep, jargon, imperatives, fromProfile: 'merged' };
}

/**
 * Какой язык работает: профиль, пока своя модель меньше половины его словаря (или её нет), —
 * со сленгом своей; иначе своя, дополненная сленгом профиля.
 * @param {object|null} own ожившая своя модель
 * @param {object|null} profileDeep ожившая модель профиля
 */
export function chooseLanguage(own, profileDeep) {
    if (!profileDeep) return own || null;
    if (!own || own.size < profileDeep.size * 0.5) {
        const base = { ...profileDeep, fromProfile: 'language' };
        if (!own) return base;
        const merged = mergeLanguage(own, profileDeep);
        return { ...base, jargon: merged.jargon, imperatives: merged.imperatives };
    }
    return mergeLanguage(own, profileDeep);
}

/** Строки для вкладки «Обучение»: что в профиле и что из него работает. */
export function profileSummary(p) {
    if (!p) return [];
    const rows = [];
    const c = p.meta?.counts || {};
    rows.push([
        'Откуда',
        [
            p.meta?.appVersion ? `версия ${p.meta.appVersion}` : '',
            p.meta?.createdAt || '',
            c.materials ? `${c.materials.toLocaleString('ru-RU')} материалов` : '',
            c.texts ? `${c.texts.toLocaleString('ru-RU')} текстов в обучении` : '',
        ]
            .filter(Boolean)
            .join(', ') || '—',
    ]);
    rows.push([
        'Язык',
        p.language
            ? `${p.language.kept.toLocaleString('ru-RU')} основ слов, ${(p.language.model.jargon || []).length} пар «сленг → термин»`
            : 'нет',
    ]);
    rows.push(['Порядок выдачи', p.ranking ? 'обученные веса' : 'нет']);
    const nt = Object.values(p.topics || {}).reduce((a, b) => a + b, 0);
    rows.push(['Темы', nt ? `${nt} подтверждений` : 'нет']);
    rows.push([
        'Слой нейросети',
        p.neuralTune ? `для модели «${p.neuralTune.model?.name || '?'}»` : 'нет',
    ]);
    return rows;
}
