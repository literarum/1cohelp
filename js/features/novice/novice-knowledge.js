'use strict';

/**
 * База знаний помощника — вся база приложения в одном месте:
 *   материалы: главный алгоритм и алгоритмы разделов (по шагам), регламенты, закладки и заметки,
 *              ссылки 1С, внешние ресурсы, быстрые фразы, учебные материалы;
 *   случаи:    обращения клиентов (аналитика), архив заметок «Информация по обращению»,
 *              реплики клиентов из загруженных переписок вместе с ответом оператора;
 *   язык:      ответы оператора, примеры из алгоритмов, шаблоны — для «Обработать» и автодополнения.
 *
 * Из этого строятся:
 *   • семантические индексы (BM25F + тезаурус + выученные связи слов, semantic-engine.js);
 *   • модель тем обращений (novice-diagnosis.js);
 *   • база формулировок (PhraseBank) и языковая модель автодополнения (PhraseModel).
 * Сборка идёт кусками с паузами (интерфейс не замирает) и повторяется, только когда данные
 * изменились (версии хранилищ, запись в соседней вкладке, новые переписки).
 */

import { slicer, yieldToMain } from '../../utils/yield.js';
import { callWorker } from '../../services/background.js';
import { dayKey as isoDay } from '../../utils/datetime.js';
import { pluralRu as plural } from '../../utils/plural.js';
import { SemanticIndex } from '../semantic-engine.js';
import { LEARN_VERSIONS } from './novice-versions.js';
import { prepareText } from '../search-text-utils.js';
import { buildAppLinkHref } from '../app-links.js';
import {
    TopicModel,
    strongCauses,
    missingFacts,
    diagnose,
    articleQuestions,
    confidenceLabel,
    caseChecklist,
    askKnown,
    answerSearchText,
} from './novice-diagnosis.js';
import { answerText, normalizeQuestion } from '../training-quiz-core.js';
import { caseSummary } from './novice-case.js';
import { applyFailures, buildFailures, failuresFor } from './novice-failures.js';
import { applyAttempts, focusText, readAttempts } from './novice-negation.js';
import { caseFacets, codesOf, materialFacets, warmFacets } from './novice-facets.js';
import { contextSummary, readContext } from './novice-context.js';
import {
    learnTermsAsync,
    termIndexAsync,
    termMatches,
    updateTermIndex,
} from './novice-terminology.js';
import { runSync, runSliced } from './novice-slice.js';
import { RANK_FEATURES, fitRanker } from './novice-reranker.js';
import { interview, interviewTerms } from './novice-interview.js';
import { solutionOf } from './novice-chunking.js';
import { buildRelated } from './novice-related.js';
import { applicability, contextSignature } from './novice-applicability.js';
import { PhraseBank, BUILTIN_PHRASES } from './novice-rewrite.js';
import {
    ANSWER,
    SURE,
    LEAD,
    leadChance,
    answerChance,
    queryStemShare,
    queryStemsOf,
    relevanceChance,
    selectSuitable,
    suitability,
    titleCoverage,
    unknownError,
} from './novice-suitability.js';
import { PhraseModel } from './novice-lm.js';
import {
    clip,
    contentKey,
    hashText,
    htmlToText,
    sentences,
    stems,
    maskPersonal,
} from './novice-text.js';
import { classifyText, INTENT_LABELS } from '../client-analytics-text.js';
import {
    abbreviationStats,
    expandSlang,
    spellOutSlang,
    learnAbbreviations,
    learnAbbreviationSenses,
} from './novice-slang.js';
import { isProfane } from './novice-chat-mining.js';
import {
    appealDislikes,
    dislikedHere,
    dislikePenalty,
    feedbackBoost,
    isRejected,
    rerank,
} from './novice-feedback.js';
import { buildPhoneBook, routeCall } from './novice-routing.js';
import { chunkPdfPages, ensurePdfTexts } from './novice-pdf.js';
import { KB_ID, isTocText, mineSpeechTable } from './novice-kb.js';
import { ruStem } from './novice-stem.js';
import { assocVotes, buildAssoc, urlKey } from './novice-assoc.js';
import { linkReplacements, materialValidity } from './novice-validity.js';
import { burstsFor, courseText, detectBursts, detectSemanticBursts, trendFreshness } from './novice-trends.js';
import { bestPassage } from './novice-passage.js';
import { termWeigher } from './novice-deep.js';
import {
    buildGraphAsync,
    collectFactsAsync,
    errorCodes,
    isAction,
    queryGraph,
} from './novice-graph.js';
import { calibrate } from './novice-neural.js';
import {
    backgroundOf,
    meanVector,
    PASSAGE_SCALE,
    passageScale,
    passageScores,
    passageSet,
    splitPassages,
    withoutBackground,
} from './novice-passages.js';
import { adapt, adaptAllAsync, checkAdapter, trainAdapter } from './novice-adapter.js';
import { adapterFor, blendTopics } from './novice-profile.js';
import { docText, pickSolution, titleParts } from './novice-solution.js';
import { recurringProblemsAsync } from './novice-chat-meaning.js';
import { IVF_MIN, buildIvf, ivfCandidates, topIndices } from './novice-ivf.js';
import { fold } from '../../utils/text.js';

/**
 * Кэш дорогих этапов сборки по отпечатку их входных данных. Знания пересобираются при любом
 * изменении базы, а модель тем на реальной базе учится 2–3 секунды: когда изменились ссылки,
 * «Чёрный список» или избранное, модель тем, сокращения и индекс обращений те же.
 */
const stageCache = new Map();
function fingerprint(parts) {
    let h = 0x811c9dc5;
    let n = 0;
    for (const p of parts) {
        const str = String(p ?? '');
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
        }
        h ^= 0x1f;
        h = Math.imul(h, 0x01000193);
        n += str.length;
    }
    return `${(h >>> 0).toString(36)}:${n}:${parts.length}`;
}
/** Номер набора встроенных знаний (разные наборы — разные модели тем). */
const starterIds = new WeakMap();
let starterSeq = 0;
function starterId(starter) {
    if (!starter) return 'none';
    if (!starterIds.has(starter)) starterIds.set(starter, `s${++starterSeq}`);
    return starterIds.get(starter);
}
/**
 * Время этапов последней сборки: этап → { ms, cached }. cached — взят из кэша (данные этапа
 * не менялись). Показывает, что пересобиралось и сколько это стоило.
 */
export const stageTimings = new Map();

/** Идущие фоновые обучения порядка выдачи: ключ данных → обещание результата. */
const rankerJobs = new Map();

/** Как этап обошёлся без полного пересчёта: этап → { reused, made } или { incremental }. */
const stageReuse = new Map();

async function cachedStage(name, key, make, cache = stageCache, timings = stageTimings) {
    const hit = cache.get(name);
    if (hit && hit.key === key) {
        timings.set(name, { ms: 0, cached: true });
        return hit.value;
    }
    stageReuse.delete(name);
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const value = await make(hit?.value);
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    timings.set(name, {
        ms: Math.round(t1 - t0),
        cached: false,
        ...(stageReuse.get(name) || {}),
    });
    cache.set(name, { key, value });
    return value;
}

/**
 * Память по элементам между сборками (инкрементальная пересборка): этап → (отпечаток элемента →
 * результат). Изменилась одна закладка — пересчитывается только она, остальное берётся из
 * прошлой сборки. Хранится только то, что понадобилось в последней сборке этапа (удалённое
 * забывается). У отдельной сборки (эталонный набор) — своя память.
 */
const memoStores = new WeakMap();
function itemMemo(cache, name) {
    let all = memoStores.get(cache);
    if (!all) memoStores.set(cache, (all = new Map()));
    const prev = all.get(name) || new Map();
    const next = new Map();
    all.set(name, next);
    let reused = 0;
    let made = 0;
    return {
        get(key, make) {
            if (next.has(key)) return next.get(key);
            let v;
            if (prev.has(key)) {
                v = prev.get(key);
                reused++;
            } else {
                v = make();
                made++;
            }
            next.set(key, v);
            return v;
        },
        /** Заменить сохранённое значение (например, ссылкой на итоговый массив сборки). */
        put(key, v) {
            if (next.has(key)) next.set(key, v);
        },
        /** Записать итог в замеры этапа stage. */
        report(stage = name) {
            const r = stageReuse.get(stage) || { reused: 0, made: 0 };
            stageReuse.set(stage, { ...r, reused: r.reused + reused, made: r.made + made });
        },
    };
}

/** Отпечаток каждого элемента списка (для сравнения наборов между сборками). */
function itemPrints(list, partsOf) {
    const out = new Map();
    for (const x of list) {
        const p = fingerprint(partsOf(x));
        out.set(p, (out.get(p) || 0) + 1);
    }
    return out;
}

/**
 * Разница наборов: что добавилось и что ушло (с кратностью). Списки элементов — по отпечаткам.
 * @returns {{ added: string[], removed: string[] }}
 */
function printsDiff(before, after) {
    const added = [];
    const removed = [];
    for (const [p, n] of after) for (let i = before.get(p) || 0; i < n; i++) added.push(p);
    for (const [p, n] of before) for (let i = after.get(p) || 0; i < n; i++) removed.push(p);
    return { added, removed };
}

/** Отпечатки материалов с кратностью — для сравнения наборов. */
function sigCounts(sigs) {
    const out = new Map();
    for (const p of sigs.values()) out.set(p, (out.get(p) || 0) + 1);
    return out;
}

const materialKinds = (list) => new Map(list.map((m) => [m.key, m.kind]));

/** Что изменилось в материалах; смена вида — удаление и добавление. */
function materialsDiff(before, after, kinds, list) {
    const byKey = new Map(list.map((m) => [m.key, m]));
    const added = [];
    const changed = [];
    const removed = [];
    for (const [key, sig] of before) {
        const m = byKey.get(key);
        if (!m) removed.push(key);
        else if (after.get(key) !== sig) {
            if (m.kind === kinds.get(key)) changed.push(m);
            else {
                removed.push(key);
                added.push(m);
            }
        }
    }
    for (const m of byKey.values()) if (!before.has(m.key)) added.push(m);
    return { added, changed, removed, size: added.length + changed.length + removed.length };
}

/** Доля изменённого, при которой дообучение уступает полному обучению (калибровка и т. п.). */
const INCREMENTAL_SHARE = 0.1;

/**
 * Словари базы (сокращения, устойчивые выражения) и отбор ответов держатся на статистике тысяч
 * текстов: одна правка их не меняет. Пока изменилось не больше этой доли от последнего полного
 * расчёта, остаются прежние; на маленькой базе расчёт быстрый и всегда полный.
 */
const SETTLED = Object.freeze({ share: 0.01, min: 500 });

/**
 * Близки ли наборы отпечатков: изменилось не больше доли SETTLED.share.
 * @param {Map<string, number>|undefined} base при последнем полном расчёте
 * @param {Map<string, number>} now
 */
export function settled(base, now) {
    if (!base || base.size < SETTLED.min) return false;
    const { added, removed } = printsDiff(base, now);
    return Math.max(added.length, removed.length) <= base.size * SETTLED.share;
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Сохранённые между запусками модели (deps.persist): ключ — отпечаток входных данных и версия
 * кода обучения (novice-versions.js), так что модель обучается заново, только если изменилась
 * база или сам алгоритм, а не при каждом обновлении приложения.
 */
async function persistedGet(deps, name, key) {
    try {
        const saved = await deps.persist?.get(name);
        return saved && saved.key === key ? saved.data : null;
    } catch {
        return null;
    }
}
/** Последнее сохранённое значение, на каких бы данных оно ни было получено. */
async function persistedAny(deps, name) {
    try {
        return (await deps.persist?.get(name))?.data || null;
    } catch {
        return null;
    }
}

/**
 * Порядок выдачи обучен на почти тех же данных: те же ссылки наставника, материалов и
 * обращений больше или меньше не более чем на 5 %.
 */
export function closeBasis(was, now, share = 0.05) {
    if (!was || !now || was.assoc !== now.assoc) return false;
    // Загружен или убран профиль обучения — порядок обучается заново.
    if ((was.profile || '') !== (now.profile || '')) return false;
    const near = (a, b) => Math.abs(a - b) <= Math.max(2, a * share);
    return near(was.materials, now.materials) && near(was.cases, now.cases);
}

function persistLater(deps, name, key, makeData) {
    if (!deps.persist?.set) return;
    // После сборки, в свободное время: сериализация не задерживает первые подсказки.
    setTimeout(async () => {
        try {
            await deps.persist.set(name, key, await makeData());
        } catch {
            /* не удалось — обучим в следующий раз */
        }
    }, deps.persistDelayMs ?? 1500);
}

/** Сколько последних дней журнала обращений держать для поиска массовых проблем. */
const TREND_DAYS = 40;

/** Вес голосов похожих прошлых вопросов относительно лучшего совпадения по словам. */
const ASSOC_WEIGHT = 1.2;
/**
 * Строгий поиск подсказок (semantic-engine, opts.strict): без выученных замен «по контексту»,
 * опечатки — только в длинных словах, и замена весит не больше исходного слова. Иначе на
 * небольшой базе слово, которого в ней нет («снилсу»), «находило» редкое чужое («регномеру»),
 * «не получается» — «получателем». По ручной разметке 100 реальных запросов: с базой знаний
 * точность первой подсказки 45 → 49 %, доля полезного в первых трёх 38 → 43 %.
 */
const STRICT_SEARCH = true;
/** Подсказка показывается, если её балл не ниже этой доли от лучшей. */
const SHOW_RATIO = 0.55;
/** Наименьшая доля значимых слов обращения в записи из переписки (памятка, ответ, случай). */
const TALK_SHARE = 0.33;
/** Длина записи (разных основ слов), с которой требование растёт. */
const TALK_LENGTH = 30;
/**
 * Первая подсказка после 👎 должна быть не слабее этой доли лучшего балла до отказа:
 * иначе на место отвергнутой попадал бы случайный хвост поиска.
 */
const REPLACE_RATIO = 0.2;

/**
 * Индексы подсказок: точные основы плюс другие формы слова (класс Snowball) чуть ниже —
 * «внешних компоненты» находит «Ошибка установки внешней компоненты».
 */
const INDEX_OPTS = Object.freeze({ conflate: ruStem });

export const SOURCE_STORES = Object.freeze([
    'algorithms',
    'reglaments',
    'bookmarks',
    'links',
    'extLinks',
    'preferences',
    'trainingUserCurriculum',
    'mentorQuizPackages',
    'clientAnalyticsRecords',
    'appealArchive',
    'bookmarkFolders',
    'favorites',
    'blacklistedClients',
    'pdfFiles',
]);

const MAX_CASES = 8000;
const MAX_ARCHIVE = 3000;
const MAX_FIELD = 5000;

export const KIND_LABELS = Object.freeze({
    step: 'Шаг алгоритма',
    algorithm: 'Алгоритм',
    reglament: 'Регламент',
    bookmark: 'Закладка',
    link: 'Ссылка 1С',
    extLink: 'Ресурс',
    snippet: 'Быстрая фраза',
    training: 'Обучение',
    appeal: 'Обращение',
    archive: 'Прошлое обращение',
    dialog: 'Ответ из переписки',
    colleague: 'Совет коллеги',
    quiz: 'Кейс из теста',
    tip: 'Памятка из рабочего чата',
    notice: 'Объявление из чата',
    pdf: 'PDF-документ',
    kb: 'База знаний',
});

/** Важность вида материала в подсказках (инструкции выше справочных ссылок). */
const KIND_WEIGHT = {
    quiz: 1.05,
    step: 1.15,
    algorithm: 1.05,
    reglament: 1.1,
    bookmark: 1,
    training: 0.95,
    link: 0.85,
    extLink: 0.8,
    snippet: 0.9,
    tip: 0.95,
    notice: 0.9,
    pdf: 0.95,
    kb: 1.05,
};

/** Длинный текст → части не длиннее max по границам строк и пробелов, без потери хвоста. */
function textPieces(text, max) {
    const out = [];
    let cur = '';
    for (const line of String(text ?? '').split(/\n+/)) {
        let rest = line.trim();
        while (rest) {
            const room = max - cur.length - (cur ? 1 : 0);
            if (rest.length <= room) {
                cur = cur ? `${cur}\n${rest}` : rest;
                break;
            }
            if (cur && rest.length <= max) {
                out.push(cur);
                cur = '';
                continue;
            }
            const cut = rest.lastIndexOf(' ', max);
            const at = cut > max * 0.5 ? cut : max;
            if (cur) out.push(cur);
            out.push(rest.slice(0, at).trim());
            cur = '';
            rest = rest.slice(at).trim();
        }
    }
    if (cur) out.push(cur);
    return out;
}

/**
 * Материал с длинным текстом (регламент, закладка, учебный шаг) → части по MAX_FIELD знаков.
 * Раньше всё после 5000 знаков обрезалось и в поиск не попадало. Первая часть сохраняет ключ
 * материала (оценки 👍/👎 не теряются), остальные — «ключ#2», «ключ#3».
 */
function pushParts(materials, m, onSplit) {
    const flat = (t) => String(t).replace(/\s+/g, ' ').trim();
    if (String(m.text || '').length <= MAX_FIELD) {
        materials.push({ ...m, text: flat(m.text || '') });
        return;
    }
    const parts = textPieces(m.text, MAX_FIELD);
    onSplit?.(parts.length);
    parts.forEach((text, n) => {
        const part = {
            ...m,
            title: `${m.title} (ч. ${n + 1}/${parts.length})`,
            text: flat(text),
            ...(n ? { key: `${m.key}#${n + 1}` } : {}),
        };
        if (n) delete part.insert;
        materials.push(part);
    });
}

/**
 * Заголовок памятки: первая содержательная фраза без хештегов, приветствия и номера пункта;
 * если она слишком короткая («1.», «Добрый день!») — берётся начало текста.
 */
function memoTitle(text) {
    const body = String(text)
        .replace(/(?:^|\s)#[\p{L}\d_]+/gu, ' ')
        .replace(/^[\s⚠️❗️❗✅❌💊]+/u, '')
        .replace(/^(?:добрый (?:день|вечер)|доброе утро|здравствуйте)[!.,]?\s*/iu, '')
        .replace(/^\d{1,3}[.)]\s*/, '')
        // Черта «________» и начало нумерованного списка — не часть заголовка.
        .replace(/[_=]{3,}|-{4,}/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    const first = body.split(/(?<=[.!?])\s+|\n|\s+(?=\d{1,2}[.)]\s)/)[0] || body;
    return clip(first.length >= 25 ? first : body, 110);
}

/** Встроенные знания приложения (js/data/novice-starter.js); нет файла — работаем без них. */
async function loadStarter() {
    try {
        return (await import('../../data/novice-starter.js')).NOVICE_STARTER || null;
    } catch (e) {
        console.warn('[novice] встроенные знания недоступны:', e);
        return null;
    }
}

/** Встроенные знания — в общие источники (с пометкой builtIn и своими ключами). */
function mergeStarter(src, st) {
    const counts = src.counts;
    (st.memos || []).forEach((t, i) => {
        if (!t?.text) return;
        src.materials.push({
            key: `st:memo:${i}`,
            kind: t.notice ? 'notice' : 'tip',
            title: memoTitle(t.text),
            text: t.text,
            date: t.date || '',
            boost: 1.1,
            builtIn: true,
        });
    });
    (st.advice || []).forEach((p, i) => {
        if (!p?.q || !p?.a) return;
        src.cases.push({
            key: `st:qa:${i}`,
            kind: 'colleague',
            mentor: true,
            title: clip(p.q, 140),
            text: p.q,
            answer: p.a,
            date: p.date || '',
            builtIn: true,
        });
    });
    for (const p of st.phrases || [])
        src.language.push({ text: p, source: 'Эталон наставника', weight: 2.5 });
    const speech = (src.speech ||= { rules: [], banned: [] });
    const seenRules = new Set(speech.rules.map((r) => r.toLowerCase()));
    for (const r of st.speech?.rules || [])
        if (!seenRules.has(r.toLowerCase())) {
            seenRules.add(r.toLowerCase());
            speech.rules.push(r);
        }
    const banned = new Map(speech.banned.map((b) => [fold(b.phrase), { ...b }]));
    for (const b of st.speech?.banned || []) {
        const key = fold(b.phrase);
        const prev = banned.get(key);
        if (prev) prev.count += b.count || 1;
        else banned.set(key, { ...b });
    }
    speech.banned = [...banned.values()].sort((a, b) => b.count - a.count);
    counts.builtInPhrases = (st.phrases || []).length;
    counts.builtInAdvice = (st.advice || []).length;
    counts.builtInMemos = (st.memos || []).length;
    counts.builtInAppeals = st.stats?.appeals || 0;
    counts.speechRules = speech.rules.length;
    counts.bannedWords = speech.banned.length;
}

/** Памятка или объявление из рабочего чата. */
const isMemoKind = (m) => m.kind === 'tip' || m.kind === 'notice';

const MONTHS_GEN = [
    'января',
    'февраля',
    'марта',
    'апреля',
    'мая',
    'июня',
    'июля',
    'августа',
    'сентября',
    'октября',
    'ноября',
    'декабря',
];
const TODAY_RE = /сегодня,?\s+(\d{1,2})\s+([а-яё]+)\s+(\d{4})/iu;

/**
 * Сколько дней назад опубликовано объявление из рабочего чата (null — не объявление или даты нет).
 * «Сегодня 27 ноября 2025 года …» в тексте точнее даты сообщения: её берём первой.
 */
export function noticeAgeDays(m, now = Date.now()) {
    if (m?.kind !== 'notice') return null;
    let t = NaN;
    const said = TODAY_RE.exec(String(m.text || ''));
    const month = said ? MONTHS_GEN.indexOf(said[2].toLowerCase()) : -1;
    if (month >= 0) t = Date.UTC(+said[3], month, +said[1]);
    if (!Number.isFinite(t) && m.date) t = Date.parse(m.date);
    if (!Number.isFinite(t)) return null;
    return Math.max(0, Math.floor((now - t) / 86400000));
}

/** Объявления живут недолго: старое опускается ниже в подсказках (памятки и статьи — нет). */
export const NOTICE_STALE_DAYS = 180;
const NOTICE_EXPIRED_DAYS = 365;
function freshness(m) {
    // Срок назван в самом объявлении — он важнее возраста.
    if (m.kind === 'notice' && m.validity?.status === 'actual') return 1;
    if (m.kind === 'notice' && m.validity?.status === 'historical') return 0.25;
    const age = noticeAgeDays(m);
    if (age == null || age <= 60) return 1;
    if (age <= NOTICE_STALE_DAYS) return 0.7;
    return age <= NOTICE_EXPIRED_DAYS ? 0.45 : 0.25;
}

function stepText(step) {
    if (!step || typeof step !== 'object') return '';
    const ex = step.example;
    const example =
        typeof ex === 'string'
            ? ex
            : ex && typeof ex === 'object'
              ? [ex.intro, ...(ex.list || [])].filter(Boolean).join('\n')
              : '';
    return [
        step.title,
        step.description,
        example,
        step.additionalInfoText,
        step.additionalInfoBottomText,
    ]
        .filter((x) => typeof x === 'string' && x)
        .join('\n');
}

const INN_RE = /(?<!\d)(?:\d{12}|\d{10})(?!\d)/g;

function dateOf(r) {
    return r?.appealDate || r?.uploadedAt || '';
}

function innsOf(r) {
    const out = new Set();
    for (const x of [r?.inn, ...(Array.isArray(r?.inns) ? r.inns : [])]) {
        const d = String(x || '').replace(/\D/g, '');
        if (d.length === 10 || d.length === 12) out.add(d);
    }
    return out;
}

/**
 * Текст обращения без реквизитов. Пусто — если вопроса нет (запись из одного ИНН)
 * или текст похож на склейку нескольких обращений (нумерованный список).
 */
export function appealText(r) {
    let t = String(r?.question || '').trim();
    if (!t) {
        const ctx = String(r?.contextSnippet || '').trim();
        if (ctx.length <= 400) t = ctx;
    }
    // Склейка нескольких обращений из нумерованного списка («12. … 13. …») — не вопрос.
    if ((t.match(/(?:^|\s)\d{1,3}[.)]\s/g) || []).length >= 2) return '';
    t = maskPersonal(t, { inn: true })
        .replace(/\{(?:ИНН|почта|телефон|карта|СНИЛС|паспорт)\}/gu, ' ')
        .replace(/(?<!\p{L})(?:ИНН|КПП|ОГРН)\s*:?\s*(?:отсутствует)?(?!\p{L})/giu, ' ')
        .replace(/[\s,;:–-]+$/u, '')
        .replace(/^\s*\d{1,3}[.)]\s+/, '')
        .replace(/\s+/g, ' ')
        .trim();

    const words = t.match(/\p{L}{2,}/gu) || [];
    return words.length >= 2 ? clip(t, 1500) : '';
}

function exampleText(step) {
    const ex = step?.example;
    if (typeof ex === 'string') return ex;
    if (ex && typeof ex === 'object')
        return [ex.intro, ...(ex.list || [])].filter(Boolean).join('\n');
    return '';
}

/**
 * Загрузка всех источников.
 * @param {{ getAll:(s:string)=>Promise<any[]>, getOne:(s:string,k:any)=>Promise<any> }} deps
 */
export async function collectSources(deps) {
    const materials = [];
    const cases = [];
    const language = [];
    const counts = {};
    const bump = (k, n = 1) => (counts[k] = (counts[k] || 0) + n);
    // Длинный материал разбит на части (раньше хвост обрезался) — для паспорта полноты.
    const splitField = (n) => {
        bump('splitMaterials');
        bump('splitParts', n);
    };
    const safe = async (fn) => {
        try {
            return (await fn()) || [];
        } catch {
            return [];
        }
    };

    // Алгоритмы: документ на алгоритм и на каждый шаг (точнее находит нужное место).
    const container = await safe(() => deps.getOne('algorithms', 'all'));
    const data = container?.data || {};
    const addAlgorithm = (alg, section, isMain) => {
        if (!alg || typeof alg !== 'object') return;
        const id = isMain ? 'main' : alg.id;
        if (!id) return;
        const steps = Array.isArray(alg.steps) ? alg.steps : [];
        const baseRef = isMain
            ? { type: 'main', section: 'main', id: 'main' }
            : { type: 'algorithm', section, id };
        const title = alg.title || (isMain ? 'Главный алгоритм' : 'Алгоритм');
        materials.push({
            key: `alg:${section}:${id}`,
            kind: 'algorithm',
            title,
            // Названия шагов — через « · »: clip() сводит переводы строк в пробел, и без
            // разделителя «Приветствие Уточнение ИНН» читалось как одна фраза.
            text: clip(
                [
                    alg.description,
                    steps
                        .map((s) => String(s?.title || '').trim())
                        .filter(Boolean)
                        .join(' · '),
                ]
                    .filter(Boolean)
                    .join(' — '),
                MAX_FIELD,
            ),
            href: buildAppLinkHref(baseRef),
        });
        bump('algorithms');
        steps.forEach((s, i) => {
            const text = stepText(s);
            if (!text.trim()) return;
            pushParts(
                materials,
                {
                    key: `step:${section}:${id}:${i}`,
                    kind: 'step',
                    title: `${title} — шаг ${i + 1}${s?.title ? `: ${s.title}` : ''}`,
                    text: text,
                    href: buildAppLinkHref({ ...baseRef, stepIndex: i }),
                },
                splitField,
            );
            bump('steps');
            const ex = exampleText(s);
            if (ex) language.push({ text: ex, source: `Пример из «${title}»`, weight: 1.2 });
        });
    };
    if (data.main) addAlgorithm(data.main, 'main', true);
    for (const k of Object.keys(data)) {
        if (k === 'main' || !Array.isArray(data[k])) continue;
        for (const a of data[k]) addAlgorithm(a, a?.section || k, false);
    }
    await yieldToMain();

    for (const r of await safe(() => deps.getAll('reglaments'))) {
        // Содержимое регламента может быть разметкой редактора — в знания идёт текст.
        const text = htmlToText(r.content || r.contentHtml || '');
        if (!text) continue;
        pushParts(
            materials,
            {
                key: `reg:${r.id}`,
                kind: 'reglament',
                title: r.title || 'Регламент',
                text: text,
                href: buildAppLinkHref({ type: 'reglament', section: 'reglaments', id: r.id }),
            },
            splitField,
        );
        language.push({
            text: clip(text, 1500),
            source: `Регламент «${r.title || ''}»`,
            weight: 0.35,
        });
        bump('reglaments');
    }
    // Папки закладок: «Инструкции клиентам» — готовые тексты для клиента (их можно вставить
    // в ответ, и они учат «Обработать»); «Временные…» и «Другое» — ниже в подсказках.
    const folders = new Map(
        (await safe(() => deps.getAll('bookmarkFolders'))).map((f) => [f.id, String(f.name || '')]),
    );
    // Избранное — то, что сам пользователь считает важным.
    const favorites = new Set(
        (await safe(() => deps.getAll('favorites'))).map(
            (f) => `${f.itemType}:${f.originalItemId}`,
        ),
    );
    for (const b of await safe(() => deps.getAll('bookmarks'))) {
        const text = b.description || htmlToText(b.descriptionHtml || '');
        if (!text && !b.url && !b.title) continue;
        const folder = folders.get(b.folder) || '';
        const forClient = /клиент/i.test(folder);
        const fav = favorites.has(`bookmark_note:${b.id}`) || favorites.has(`bookmark:${b.id}`);
        pushParts(
            materials,
            {
                key: `bm:${b.id}`,
                kind: 'bookmark',
                title: b.title || 'Закладка',
                folder,
                text: [text, b.url].filter(Boolean).join('\n'),
                href: buildAppLinkHref({
                    type: b.url ? 'bookmark' : 'bookmark_note',
                    section: 'bookmarks',
                    id: b.id,
                }),
                boost: (fav ? 1.15 : 1) * (/временн|друго/i.test(folder) ? 0.85 : 1),
                ...(forClient && text ? { insert: text } : {}),
                ...(/^https?:\/\//i.test(String(b.url || '')) ? { url: String(b.url) } : {}),
            },
            splitField,
        );
        if (forClient && text) {
            language.push({
                text: clip(text, 3000),
                source: `Инструкция клиенту «${b.title || ''}»`,
                weight: 1.5,
            });
            bump('clientTexts');
        }
        if (fav) bump('favorites');
        bump('bookmarks');
    }
    for (const l of await safe(() => deps.getAll('links'))) {
        materials.push({
            key: `link:${l.id}`,
            kind: 'link',
            title: l.title || 'Ссылка 1С',
            text: clip([l.description, l.link].filter(Boolean).join('\n'), 1500),
            href: buildAppLinkHref({ type: 'link', section: 'links', id: l.id }),
            ...(/^https?:\/\//i.test(String(l.link || '')) ? { url: String(l.link) } : {}),
        });
        bump('links');
    }
    for (const l of await safe(() => deps.getAll('extLinks'))) {
        materials.push({
            key: `ext:${l.id}`,
            kind: 'extLink',
            title: l.title || 'Ресурс',
            text: clip([l.description, l.url].filter(Boolean).join('\n'), 1500),
            href: buildAppLinkHref({ type: 'extLink', section: 'extLinks', id: l.id }),
            ...(/^https?:\/\//i.test(String(l.url || '')) ? { url: String(l.url) } : {}),
        });
        bump('extLinks');
    }
    await yieldToMain();

    const snippets = await safe(
        async () => (await deps.getOne('preferences', 'notesSnippets'))?.items,
    );
    for (const s of Array.isArray(snippets) ? snippets : []) {
        if (!s?.text) continue;
        materials.push({
            key: `snip:${s.key}`,
            kind: 'snippet',
            title: s.title || `/${s.key}`,
            text: s.text,
            insert: s.text,
        });
        language.push({ text: s.text, source: 'Быстрая фраза', weight: 1 });
        bump('snippets');
    }
    for (const c of await safe(() => deps.getAll('trainingUserCurriculum'))) {
        for (const st of Array.isArray(c.steps) ? c.steps : []) {
            const text = htmlToText(st.bodyHtml || '');
            if (!text) continue;
            pushParts(
                materials,
                {
                    key: `tr:${c.id}:${st.id}`,
                    kind: 'training',
                    title: `${c.title || 'Обучение'}: ${st.title || ''}`,
                    text: text,
                },
                splitField,
            );
            bump('training');
        }
    }
    const seenQuiz = new Set();
    const addQuiz = (q, key, source) => {
        const ready = normalizeQuestion(q);
        if (!ready) return;
        const right = answerText(ready).replace(/\n/g, '; ');
        // Один и тот же вопрос бывает в тесте наставника и в учебном курсе — берём один раз.
        const norm = `${q.question}|${right}`
            .toLowerCase()
            .replace(/^\s*\d+[.)]\s*/, '')
            .replace(/[^\p{L}\d]+/gu, '');
        if (seenQuiz.has(norm)) return;
        seenQuiz.add(norm);
        materials.push({
            key,
            kind: 'quiz',
            title: String(q.question).replace(/^\s*\d+[.)]\s*/, ''),
            text: `Правильно: ${right}`,
            source,
        });
        bump('quiz');
    };
    for (const c of await safe(() => deps.getAll('trainingUserCurriculum'))) {
        for (const st of Array.isArray(c.steps) ? c.steps : [])
            (Array.isArray(st.quiz) ? st.quiz : []).forEach((q, i) =>
                addQuiz(q, `trq:${c.id}:${st.id}:${i}`, c.title || 'Обучение'),
            );
    }
    for (const p of await safe(() => deps.getAll('mentorQuizPackages'))) {
        // Ответы зачёта, который прислал наставник, помощник не подсказывает.
        if (p.received && p.rules?.mode === 'exam' && !p.rules.showAnswers) continue;
        (Array.isArray(p.questions) ? p.questions : []).forEach((q, i) =>
            addQuiz(q, `mqq:${p.id}:${i}`, p.title || 'Тест наставника'),
        );
        const text = htmlToText(p.instructionsHtml || '');
        if (!text) continue;
        pushParts(
            materials,
            {
                key: `mq:${p.id}`,
                kind: 'training',
                title: p.title || 'Задание наставника',
                text: text,
            },
            splitField,
        );
        bump('training');
    }
    await yieldToMain();

    // Случаи: обращения клиентов. Чистка: без ИНН/почты/телефонов в тексте, без записей,
    // где вместо вопроса только реквизиты; одинаковые вопросы — один случай с частотой.
    const records = (await safe(() => deps.getAll('clientAnalyticsRecords')))
        .filter(Boolean)
        .sort((a, b) => String(dateOf(b)).localeCompare(String(dateOf(a))));
    /** ИНН → { total, items } — история обращений клиента (хранятся 30 последних). */
    const clients = new Map();
    const addClient = (inn, item) => {
        let h = clients.get(inn);
        if (!h) clients.set(inn, (h = { total: 0, items: [] }));
        h.total++;
        if (h.items.length < 30) h.items.push(item);
    };
    const byText = new Map();
    let skipped = 0;
    /** Обращения последних дней (от самой свежей даты) — для поиска массовых проблем. */
    const trendRecords = [];
    const lastDay = Date.parse(String(dateOf(records[0]) || '').slice(0, 10)) || 0;
    const tick = slicer();
    for (const r of records) {
        await tick();
        const text = appealText(r);
        const date = String(dateOf(r) || '').slice(0, 10);
        if (text && lastDay && lastDay - Date.parse(date) <= TREND_DAYS * 86400000) {
            const inn = innsOf(r).values().next().value;
            trendRecords.push({ day: date, text, ...(inn ? { client: inn } : {}) });
        }
        for (const inn of innsOf(r)) addClient(inn, { date, text: text || '', id: r.id });
        if (!text) {
            skipped++;
            continue;
        }
        const norm = text
            .toLowerCase()
            .replace(/[^\p{L}\d]+/gu, ' ')
            .trim();
        const prev = byText.get(norm);
        if (prev) {
            prev.count++;
            continue;
        }
        if (byText.size >= MAX_CASES) {
            bump('lostAppeals');
            continue;
        }
        const c = {
            key: `ca:${r.id}`,
            kind: 'appeal',
            title: clip(text, 140),
            text,
            date,
            count: 1,
            href: buildAppLinkHref({
                type: 'clientAnalyticsRecord',
                section: 'clientAnalytics',
                id: r.id,
            }),
        };
        byText.set(norm, c);
        cases.push(c);
    }
    bump('appeals', byText.size);
    if (skipped) bump('appealsSkipped', skipped);
    bump('clients', clients.size);
    const archiveAll = (await safe(() => deps.getAll('appealArchive')))
        .filter((a) => a?.notes)
        .sort((a, b) => String(b.archivedAt || '').localeCompare(String(a.archivedAt || '')));
    if (archiveAll.length > MAX_ARCHIVE) bump('lostArchive', archiveAll.length - MAX_ARCHIVE);
    const archive = archiveAll.slice(0, MAX_ARCHIVE);
    for (const a of archive) {
        for (const inn of String(a.notes).match(INN_RE) || [])
            addClient(inn, {
                date: String(a.archivedAt || '').slice(0, 10),
                text: clip(maskPersonal(a.notes), 200),
            });
        cases.push({
            key: `ar:${a.id}`,
            kind: 'archive',
            title: clip(a.notes, 140),
            text: clip(a.notes, 2000),
            date: String(a.archivedAt || '').slice(0, 10),
        });
    }
    bump('archive', archive.length);
    await yieldToMain();

    const dialogs = await safe(async () => await deps.getOne('preferences', 'noviceDialogs'));
    const pairs = Array.isArray(dialogs?.pairs) ? dialogs.pairs : [];
    // Не поместилось в хранилище переписок при загрузке (лимиты) — паспорт полноты.
    for (const [from, to] of [
        ['pairs', 'lostPairs'],
        ['replies', 'lostReplies'],
        ['tips', 'lostTips'],
        ['facts', 'lostFacts'],
    ])
        if (dialogs?.dropped?.[from] > 0) bump(to, dialogs.dropped[from]);
    let colleague = 0;
    /** Вопросы, на которые наставник ответил ссылкой, — для ассоциаций (в конце сборки). */
    const refPairs = [];
    // Ключ пары — от её текста, а не от позиции: новая переписка добавляется в начало списка,
    // и по номеру 👍/👎 и «помогло» доставались бы чужим ответам.
    const usedKeys = new Set();
    const stableKey = (prefix, text) => {
        let key = `${prefix}:${contentKey(text)}`;
        for (let n = 2; usedKeys.has(key); n++) key = `${prefix}:${contentKey(text)}.${n}`;
        usedKeys.add(key);
        return key;
    };
    // Десятки тысяч пар: ключи от текста считаются частями (иначе — четверть секунды без
    // ответа интерфейса).
    for (const p of pairs) {
        await tick();
        // Вопрос коллеги в рабочем чате — «Совет коллеги», а не ответ клиенту.
        const staff = p.src === 'staff' || p.src === 'mentor';
        if (staff) colleague++;
        if (Array.isArray(p.refs) && p.refs.length)
            refPairs.push({
                q: p.q,
                refs: p.refs,
                w: p.src === 'mentor' || p.src === 'thread' ? 1 : 0.7,
            });
        cases.push({
            key: stableKey('dlg', `${p.q}\u0001${p.a}`),
            kind: staff ? 'colleague' : 'dialog',
            mentor: p.src === 'mentor',
            title: clip(p.q, 140),
            text: p.q,
            answer: p.a,
            // Исход совета в переписке: «помогло» / «не помогло» (novice-outcome.js).
            ...(typeof p.ok === 'boolean' ? { ok: p.ok } : {}),
            ...(p.guess ? { guess: true } : {}),
            date: isoDay(p.date),
        });
    }
    bump('dialogPairs', pairs.length - colleague);
    bump('confirmedAdvice', pairs.filter((p) => p.ok === true).length);
    bump('failedAdvice', pairs.filter((p) => p.ok === false).length);
    bump('colleaguePairs', colleague);
    const replies = Array.isArray(dialogs?.replies) ? dialogs.replies : [];
    for (const r of replies) language.push({ text: r, source: 'Ответ из переписки', weight: 2 });
    bump('replies', replies.length);
    // Памятки и объявления из рабочих чатов — материалы (с датой: могут устареть).
    const tips = Array.isArray(dialogs?.tips) ? dialogs.tips : [];
    for (const t of tips) {
        await tick();
        const text = String(t?.text || '');
        if (!text) continue;
        materials.push({
            key: stableKey('tip', text),
            kind: t.notice ? 'notice' : 'tip',
            title: memoTitle(text),
            text,
            date: isoDay(t.date),
            boost: t.mentor ? 1.1 : 1,
        });
    }
    bump('tips', tips.length);
    const speech = {
        // Сначала отметки наставника (❌), затем короткие правила: их проще запомнить.
        rules: (Array.isArray(dialogs?.rules) ? dialogs.rules : [])
            .filter(Boolean)
            .map((r, i) => ({ r, i, mark: /❌|✅/.test(r) ? 0 : 1 }))
            .sort((a, b) => a.mark - b.mark || a.r.length - b.r.length || a.i - b.i)
            .map((x) => x.r),
        banned: (Array.isArray(dialogs?.banned) ? dialogs.banned : []).filter((b) => b?.phrase),
    };
    bump('speechRules', speech.rules.length);
    bump('bannedWords', speech.banned.length);
    for (const p of BUILTIN_PHRASES) language.push({ text: p, source: 'Типовая фраза', weight: 1 });

    // Чёрный список: только факт и ссылка на карточку (сами заметки — в разделе).
    const blacklist = new Map();
    for (const b of await safe(() => deps.getAll('blacklistedClients'))) {
        const inn = String(b?.inn || '').replace(/\D/g, '');
        if (inn.length !== 10 && inn.length !== 12) continue;
        blacklist.set(inn, {
            name: String(b.organizationName || '').slice(0, 120),
            href: buildAppLinkHref({
                type: 'blacklistedClient',
                section: 'blacklistedClients',
                id: b.id,
            }),
        });
    }
    if (blacklist.size) bump('blacklist', blacklist.size);

    // Прикреплённые PDF: фрагменты текста (страница → абзацы) со ссылкой на карточку, к которой
    // приложен документ. Один и тот же файл у нескольких закладок — один набор фрагментов.
    const parentHref = new Map(
        materials.map((m) => [
            m.key.replace(/^bm:/, 'bookmark:').replace(/^reg:/, 'reglament:'),
            m,
        ]),
    );
    const seenPdf = new Set();
    /** Таблицы замен речевого стандарта из документов: слово → { better, doc }. */
    const docSpeech = [];
    const pdfTexts = await safe(() => ensurePdfTexts(deps, deps.onPdfProgress));
    const ps = pdfTexts.stats;
    if (ps) {
        if (ps.failed) bump('pdfFailed', ps.failed);
        if (ps.empty) bump('pdfEmpty', ps.empty);
        if (ps.tooBig) bump('pdfTooBig', ps.tooBig);
        if (ps.cutPages) bump('pdfCutPages', ps.cutPages);
    }
    for (const doc of pdfTexts) {
        for (const x of mineSpeechTable(doc.pages.join('\n')))
            docSpeech.push({ ...x, doc: doc.title });
        if (seenPdf.has(doc.hash)) continue;
        seenPdf.add(doc.hash);
        const parent = parentHref.get(`${doc.parentType}:${doc.parentId}`);
        const parts = chunkPdfPages(doc.pages);
        if (parts.dropped) bump('pdfCutChunks', parts.dropped);
        parts.forEach((part, n) => {
            materials.push({
                key: `pdf:${doc.id}:${n}`,
                kind: 'pdf',
                title: `${doc.title} — стр. ${part.page}`,
                text: part.text,
                ...(parent?.href ? { href: parent.href } : {}),
                ...(parent ? { source: parent.title } : {}),
                boost: parent?.boost || 1,
            });
        });
        language.push({
            text: clip(doc.pages.join('\n'), 3000),
            source: `Документ «${doc.title}»`,
            weight: 0.3,
        });
        bump('pdfDocs');
        bump('pdfChunks', parts.length);
    }

    // Импортированная база знаний (выгрузки с решениями ошибок, инструкции): статья — материал,
    // длинная статья — фрагменты по ~900 знаков.
    const kb = await safe(async () => await deps.getOne('preferences', KB_ID));
    const kbArticles = Array.isArray(kb?.articles) ? kb.articles : [];
    for (const s of Array.isArray(kb?.sources) ? kb.sources : []) {
        if (s?.duplicates > 0) bump('kbDuplicates', s.duplicates);
        if (s?.dropped > 0) bump('lostKb', s.dropped);
    }
    const kbTitles = new Set(
        kbArticles.map((a) =>
            String(a?.title || '')
                .split(' — ')[0]
                .toLowerCase(),
        ),
    );
    const kbKeys = new Set();
    kbArticles.forEach((a) => {
        if (!a?.text) return;
        const parts = a.text.length > 1500 ? chunkPdfPages([a.text]) : [{ text: a.text }];
        // Ключ по id статьи (выгрузка Confluence) — оценки 👍/👎 переживают повторный импорт.
        const id = a.id
            ? String(a.id)
                  .replace(/[^\w#.-]/g, '')
                  .slice(0, 40)
            : '';
        const url = /^https?:\/\//.test(String(a.url || '')) ? String(a.url) : '';
        // Без id — ключ от названия, файла и ссылки (не от позиции в списке: после повторного
        // импорта или удаления статьи 👍/👎 оставались бы на чужих статьях). Совпадение — плюс
        // хеш текста.
        let base = id || `h${hashText(`${a.title}\u0001${a.src || ''}\u0001${url}`)}`;
        if (kbKeys.has(base)) base = `${base}.${contentKey(a.text)}`;
        kbKeys.add(base);
        const toc = isTocText(a.text, kbTitles);
        const validity = materialValidity(a, deps.now || Date.now());
        parts.forEach((part, n) => {
            materials.push({
                key: `kb:${base}:${n}`,
                kind: 'kb',
                title: parts.length > 1 ? `${a.title} (${n + 1}/${parts.length})` : a.title,
                text: part.text,
                source: a.path || a.src,
                ...(url ? { url } : {}),
                // Версия статьи (повторная загрузка выгрузки): когда изменилась и что было.
                ...(a.changedAt && Array.isArray(a.history) && a.history.length
                    ? {
                          changedAt: a.changedAt,
                          version: a.history.length + 1,
                          previous: a.history[0],
                      }
                    : {}),
                // Действует ли статья — только по её собственным словам.
                validity,
                // Оглавление раздела — ниже настоящих инструкций.
                ...(toc ? { boost: 0.55 } : {}),
            });
        });
        for (const x of mineSpeechTable(a.text)) docSpeech.push({ ...x, doc: a.src || a.title });
        bump('kbArticles');
    });
    if (docSpeech.length) {
        const known = new Set(speech.banned.map((b) => String(b.phrase).toLowerCase()));
        for (const x of docSpeech) {
            const k = x.phrase.toLowerCase();
            if (known.has(k)) continue;
            known.add(k);
            speech.banned.push({ phrase: x.phrase, better: x.better, doc: x.doc, count: 1 });
        }
        bump('docSpeech', docSpeech.length);
    }

    // Ассоциации «вопрос коллеги → статья или закладка из ответа наставника».
    const byUrl = new Map();
    for (const m of materials) {
        const u = urlKey(m.url);
        // Статья базы знаний — её первый фрагмент (разделы одной страницы делят адрес).
        if (u && (!byUrl.has(u) || (/:0$/.test(m.key) && !/:0$/.test(byUrl.get(u)))))
            byUrl.set(u, m.key);
    }
    const assoc = [];
    for (const p of refPairs) {
        const items = new Set(p.refs.map((r) => byUrl.get(urlKey(r))).filter(Boolean));
        for (const item of items) assoc.push({ q: p.q, item, w: p.w });
    }
    bump('assoc', assoc.length);

    // Номера поддержек из выученных переписок (хранятся только локально, в noviceDialogs).
    const phones = (Array.isArray(dialogs?.phones) ? dialogs.phones : []).filter(
        (x) => x?.route && x?.phone,
    );

    // Знания из одиночных сообщений переписок: «если …, то …», «ошибка из-за …», «помогло …».
    const chatFacts = (Array.isArray(dialogs?.facts) ? dialogs.facts : []).filter(
        (f) =>
            f?.symptom &&
            !isProfane(`${f.symptom} ${f.cause || ''} ${(f.actions || []).join(' ')}`),
    );
    bump('chatFacts', chatFacts.length);

    // Регламенты, заметки и объявления тоже могут сказать о себе «действует до …».
    for (const m of materials)
        if (!m.validity && ['reglament', 'bookmark', 'notice'].includes(m.kind))
            m.validity = materialValidity(m, deps.now || Date.now());
    linkReplacements(materials);

    return {
        materials,
        cases,
        chatFacts,
        language,
        counts,
        clients,
        blacklist,
        speech,
        phones,
        assoc,
        trendRecords,
    };
}

/**
 * Разговорные слова вопросов в чате и заметок («подскажите», «понимаю», «тут», «можем»): в
 * инструкциях их почти нет, поэтому по редкости они казались бы самыми важными и вытесняли
 * слова по делу. Проверено на вопросах из рабочих чатов со ссылкой на статью базы знаний.
 */
const CHAT_WORDS =
    `подскажите подсказать подскажи пожалуйста коллеги коллега добрый доброе добрый день
утро вечер здравствуйте здрасте привет всем спасибо благодарю понимаю понял поняла правильно
понимаете можем можно могу может могут нужно надо необходимо тут там здесь вот это этот эта эти
этого этой такой такая такое такие так как какой какая какие каким что чтобы чем почему зачем
где когда куда кто кого кому если или либо ещё еще уже опять снова сейчас вчера сегодня завтра
раньше потом теперь делать сделать делаем делают помогаем помочь помогите хочет хотят хочу
хотел хотела звонит звонил звонила позвонил позвонила клиент клиенту клиента клиентка говорит говорят сказал сказала пишет пишут спрашивает просит просят вопрос вопросы
никак никто ничего ничем всё все весь вся всего очень просто прям совсем вообще кстати вроде
типа короче ладно ок окей нет да был была было были будет будут есть нету нет ли же бы ведь
прикол ситуация случай момент подходит получается получилось выходит знаю знает знаете помню
помнишь подсказка срочный срочно тупой глупый честно наверное видимо кажется походу никогда
всегда иногда больше меньше лучше хуже первый второй один одна два две него нее неё ему ей
его ее её им их они мы вы он она оно я меня мне нам вам нас вас проблема проблемы проблему найти
нашел нашла нашли пробовал пробовали пробовала обычно обычное обычный отдельно отдельными
договориться захотелось потенциальный потенциальному интересует интересуется уточнить уточните`
        .split(/\s+/)
        .filter(Boolean);
let chatStems = null;
const isChatWord = (stem) => {
    if (!chatStems) chatStems = new Set(CHAT_WORDS.flatMap((w) => prepareText(w).stems));
    return chatStems.has(stem);
};

/**
 * Самые информативные слова текста (по редкости в индексе), с упором на конец заметок.
 * Разговорные слова пропускаются; слова из названий материалов (термины базы) весомее.
 */
export function keyQuery(index, text, k = 6) {
    const { words, stems } = prepareText(focusText(text, 700));
    const seen = new Set();
    const scored = [];
    for (let i = 0; i < stems.length; i++) {
        const s = stems[i];
        if (!s || s.length < 3 || /^\d+$/.test(s) || seen.has(s) || !index.post?.has(s)) continue;
        seen.add(s);
        if (isChatWord(s)) continue;
        const recency = 0.6 + 0.4 * (i / Math.max(1, stems.length - 1));
        const term = index.titleStems?.has(s) ? 1.5 : 1;
        scored.push([words[i], index.idf(s) * recency * term]);
    }
    return scored
        .sort((a, b) => b[1] - a[1])
        .slice(0, k)
        .map(([w]) => w)
        .join(' ');
}

/** Латинские буквы-двойники внутри русских слов («Cведения» с латинской C) → кириллица. */
const HOMO = {
    a: 'а',
    c: 'с',
    e: 'е',
    o: 'о',
    p: 'р',
    x: 'х',
    y: 'у',
    k: 'к',
    m: 'м',
    t: 'т',
    b: 'в',
    h: 'н',
};
/**
 * Слово из одних «двойников» и кириллицы, где есть и те и другие буквы. Первая латинская буква
 * в таком слове стоит после одних кириллических (и наоборот) — это и проверяют опережающие
 * проверки; разбирать каждое слово текста не нужно.
 */
const MIXED_WORD_RE =
    /(?<!\p{L})(?=[а-яё]*[acepoxykmtbh])(?=[acepoxykmtbh]*[а-яё])[а-яёacepoxykmtbh]+(?!\p{L})/giu;
export function fixHomoglyphs(text) {
    const s = String(text ?? '');
    return s.replace(MIXED_WORD_RE, (w) =>
        w.replace(/[acepoxykmtbh]/gi, (ch) => {
            const r = HOMO[ch.toLowerCase()];
            return ch === ch.toLowerCase() ? r : r.toUpperCase();
        }),
    );
}

/** Нормализованная фраза для точного совпадения названия: слова через пробел. */
const phraseOf = (t) =>
    ` ${fold(fixHomoglyphs(String(t ?? '')))
        .replace(/[^\p{L}\d]+/gu, ' ')
        .trim()} `;

/**
 * Словарь рабочих слов для орфографии: встроенный (по эталонной базе) и слова вашей базы,
 * которые много раз пишутся строчными в разных текстах (названия, имена — с заглавной —
 * не попадают). Частоты — для выбора исправления.
 * @returns {Array<[string, number]>}
 */
export function workLexicon(texts, builtin = []) {
    return runSync(lexiconSteps(texts, builtin));
}

function* lexiconSteps(texts, builtin) {
    const freq = new Map();
    const docs = new Map();
    for (const t of texts) {
        yield;
        const seen = new Set();
        for (const m of String(t || '').matchAll(/(?<![\p{L}\d-])[а-яё]{3,30}(?![\p{L}\d])/gu)) {
            const w = m[0];
            freq.set(w, (freq.get(w) || 0) + 1);
            seen.add(w);
        }
        for (const w of seen) docs.set(w, (docs.get(w) || 0) + 1);
    }
    const out = new Map(Array.isArray(builtin) ? builtin : []);
    for (const [w, n] of freq) if (n >= 3 && (docs.get(w) || 0) >= 3 && !out.has(w)) out.set(w, n);
    return [...out];
}

/**
 * Полная сборка знаний.
 * @param {{ getAll, getOne }} deps
 * @param {(stage:string)=>void} [onProgress]
 */
export async function buildKnowledge(deps, onProgress = () => {}) {
    // Отдельная сборка (эталонный набор «Проверить движок») не трогает кэш рабочих знаний.
    const cache = deps.isolated ? new Map() : stageCache;
    // Замеры этапов этой сборки (раздел «Версии и свежесть»).
    const timings = new Map();
    const buildStart = nowMs();
    const stage = (name, key, make) => cachedStage(name, key, make, cache, timings);
    onProgress('Читаю базу…');
    const src = await collectSources(deps);
    // Встроенные знания (эталон наставника и модель тем по эталонной базе): помощник умеет
    // всё сразу и на пустой базе. deps.starter === false — без них (сборка самого файла).
    const starter = deps.starter === false ? null : deps.starter || (await loadStarter());
    if (starter) mergeStarter(src, starter);
    onProgress('Учу сокращения и сленг…');
    await yieldToMain();
    const abbrInput = [
        ...src.cases.filter((c) => !c.builtIn).map((c) => c.text),
        ...src.materials.filter((m) => !m.builtIn).map((m) => `${m.title}\n${m.text}`),
    ];
    const abbrInputKey = fingerprint([LEARN_VERSIONS.abbr, ...abbrInput]);
    const { learned, senses } = await stage('abbr', abbrInputKey, async (prev) => {
        const base = itemPrints(abbrInput, (t) => [t]);
        if (prev && settled(prev.base, base)) {
            stageReuse.set('abbr', { settled: true });
            return prev;
        }
        // Статистика слов — одна на сокращения и их значения, считается частями.
        const stats = await abbreviationStats(abbrInput, {}, yieldToMain);
        const saved = await persistedGet(deps, 'abbr', abbrInputKey);
        let learned;
        if (Array.isArray(saved)) learned = new Map(saved);
        else {
            const made = (learned = learnAbbreviations(abbrInput, { stats }));
            persistLater(deps, 'abbr', abbrInputKey, () => [...made]);
        }
        // Многозначные сокращения: значение выбирается по словам текста (novice-slang.js).
        return { learned, senses: learnAbbreviationSenses(abbrInput, { stats }), base };
    });
    // Свои сокращения важнее встроенных.
    const abbreviations = new Map([
        ...(Array.isArray(starter?.abbreviations) ? starter.abbreviations : []),
        ...learned,
    ]);
    // Один и тот же текст раскрывается в нескольких индексах и в модели тем — запоминаем.
    const expanded = new Map();
    const expand = (t) => {
        const key = String(t ?? '');
        let v = expanded.get(key);
        if (v === undefined) {
            v = expandSlang(fixHomoglyphs(key), abbreviations, senses);
            expanded.set(key, v);
        }
        return v;
    };
    onProgress('Индексирую материалы…');
    await yieldToMain();
    // Отпечаток словаря сокращений: от него зависит раскрытие текста в индексах и модели.
    const abbrKey = fingerprint([
        ...[...abbreviations].map(([a, b]) => `${a}=${b}`),
        ...[...senses].map(([a, v]) => `${a}~${v.map((x) => x.expansion).join('/')}`),
    ]);
    // Индексы материалов не пересобираются, пока не изменились сами материалы (новые обращения,
    // отметки и правки клиентов их не затрагивают).
    const materialsKey = fingerprint([
        abbrKey,
        ...src.materials.flatMap((m) => [m.key, m.kind, m.title, m.text]),
    ]);
    // Отпечаток каждого материала: по нему видно, что добавилось или изменилось.
    const materialSig = (m) => fingerprint([m.kind, m.title, m.text]);
    const materialSigs = new Map(src.materials.map((m) => [m.key, materialSig(m)]));
    const { quiz, memos, materials, titlePhrases } = await stage(
        'materials',
        materialsKey,
        async (prev) => {
            const docOf = (m) => ({
                id: m.key,
                fields: [{ text: expand(m.title), weight: 3 }, expand(m.text)],
            });
            const addTitle = (value, m) => {
                if (m.kind === 'quiz' || isMemoKind(m) || !m.title) return;
                for (const s of prepareText(expand(m.title)).stems)
                    value.materials.titleStems.add(s);
                const base = String(m.title)
                    .replace(/\s+\((?:\d+\/\d+|ч\. \d+)\)/g, '')
                    .trim();
                for (const t of new Set([base, ...base.split(' — ').slice(1)])) {
                    const ph = phraseOf(t);
                    if (
                        ph.trim().split(' ').length >= 3 &&
                        ph.length >= 18 &&
                        !value.titlePhrases.has(ph)
                    )
                        value.titlePhrases.set(ph, m.key);
                }
            };
            // Малая правка базы при том же словаре сокращений: новые материалы дописываются в
            // прошлые индексы, изменённые и удалённые заменяются на месте; остальные не
            // переиндексируются.
            const diff =
                prev?.abbrKey === abbrKey && prev.sigs && materialSigs.size === src.materials.length
                    ? materialsDiff(prev.sigs, materialSigs, prev.kinds, src.materials)
                    : null;
            if (diff && diff.size <= Math.max(20, prev.sigs.size * INCREMENTAL_SHARE)) {
                const indexOf = (kind) =>
                    kind === 'quiz'
                        ? prev.quiz
                        : isMemoKind({ kind })
                          ? prev.memos
                          : prev.materials;
                for (const key of diff.removed) indexOf(prev.kinds.get(key)).removeDoc(key);
                for (const m of diff.changed) indexOf(m.kind).replaceDoc(docOf(m));
                for (const index of [prev.quiz, prev.memos, prev.materials]) {
                    const docs = diff.added.filter((m) => indexOf(m.kind) === index).map(docOf);
                    if (!docs.length) continue;
                    for (const _ of index._indexDocs(docs));
                    index._resetDerived();
                }
                // Слова и фразы названий собираются заново: ушедшее название могло быть и у другого.
                const renewed = diff.removed.length || diff.changed.length;
                if (renewed) {
                    prev.titlePhrases.clear();
                    prev.materials.titleStems.clear();
                }
                for (const m of renewed ? src.materials : diff.added) addTitle(prev, m);
                prev.sigs = materialSigs;
                prev.kinds = materialKinds(src.materials);
                stageReuse.set('materials', { incremental: diff.size });
                return prev;
            }
            // Все три индекса собираются частями, тексты для них раскрываются тоже частями
            // (раскрытие сленга тысяч статей и памяток — секунда работы).
            const tick = slicer();
            const docsOf = async (pred) => {
                const out = [];
                for (const m of src.materials) {
                    if (!pred(m)) continue;
                    await tick();
                    out.push(docOf(m));
                }
                return out;
            };
            // Кейсы из тестов — отдельный индекс: их много и они короткие, в общем индексе они
            // искажали бы редкость слов и вытесняли инструкции.
            const quiz = await SemanticIndex.build(
                await docsOf((m) => m.kind === 'quiz'),
                { ...INDEX_OPTS, learn: false },
                yieldToMain,
            );
            // Памятки из рабочих чатов — тоже отдельно: их сотни, и в общем списке они вытесняли бы
            // закладки и регламенты (проверено на реальной базе: hit@1 материалов падал с 7 до 1 из 21).
            const memos = await SemanticIndex.build(
                await docsOf(isMemoKind),
                { ...INDEX_OPTS, learn: false },
                yieldToMain,
            );
            // Самый большой индекс (с базой знаний — тысячи статей).
            const materials = await SemanticIndex.build(
                await docsOf((m) => m.kind !== 'quiz' && !isMemoKind(m)),
                INDEX_OPTS,
                yieldToMain,
            );
            // Слова названий материалов — термины базы: в запросе они весомее (keyQuery).
            // Названия из 3+ слов — для точного совпадения, когда в заметку вставлен текст ошибки.
            materials.titleStems = new Set();
            const value = {
                quiz,
                memos,
                materials,
                titlePhrases: new Map(),
                abbrKey,
                sigs: materialSigs,
                kinds: materialKinds(src.materials),
            };
            for (const m of src.materials) addTitle(value, m);
            return value;
        },
    );
    // Глубокая модель (novice-deep.js, обучена на всех переписках и базе): смысловые векторы
    // материалов для поиска «по смыслу» и веса слов запроса.
    const deep = deps.deep || null;
    // С какого числа векторов смысловой поиск идёт по группам (novice-ivf.js); deps.ivfMin —
    // для проверок на небольших базах.
    const ivfMin = deps.ivfMin ?? IVF_MIN;
    let dense = null;
    if (deep) {
        onProgress('Считаю смысл материалов…');
        dense = await stage(
            'dense',
            `${materialsKey}|${deep.stats?.trainedAt || 0}|${deep.size}|${ivfMin}`,
            (prev) => {
                // Векторы материала зависят от его текста, модели и словаря сокращений.
                const memo = itemMemo(cache, 'dense');
                const deepId = `${deep.stats?.trainedAt || 0}|${deep.size}|${abbrKey}`;
                const memoOf = (m, make) =>
                    memo.get(`${deepId}|${m.key}|${materialSigs.get(m.key)}`, make);
                return buildDense(materials, src.materials, deep, expand, memoOf, {
                    prev: prev?.ivf,
                    min: ivfMin,
                }).finally(() => memo.report('dense'));
            },
        );
    }
    // Вес слова в ассоциациях — его редкость в материалах (неизвестное базе слово — редкое).
    const maxIdf = Math.log(1 + (materials.N + 0.5) / 1.5);
    const assocWeight = (w) => materials.idf(prepareText(w).stems[0] || '') || maxIdf;
    const assoc = buildAssoc(
        (src.assoc || []).map((e) => ({ ...e, q: expand(e.q) })),
        assocWeight,
    );
    // Массовые проблемы: всплески обращений за последние дни. Одиночное слово — только
    // термин базы (есть в названиях материалов).
    const isTerm = (w) => materials.titleStems.has(prepareText(w).stems[0] || '');
    const bursts = detectBursts(src.trendRecords || [], {
        // Пока материалов почти нет, терминов базы не знаем — без этого фильтра.
        isTerm: materials.titleStems.size >= 30 ? isTerm : null,
        ...(deps.now ? { now: deps.now } : {}),
    });
    // Смысловые всплески: те же жалобы разными словами (гипотеза, подтверждается материалом
    // базы). Обращения, уже вошедшие в найденный по словам всплеск, не учитываются.
    if (deep && bursts.length < 4) {
        const confirm = dense?.keys?.length
            ? (c) => {
                  let best = 0.8;
                  let at = -1;
                  const K = dense.K;
                  for (let i = 0; i < dense.keys.length; i++) {
                      let d = 0;
                      for (let j = 0; j < K; j++) d += c[j] * dense.b[i * K + j];
                      if (d > best) {
                          best = d;
                          at = i;
                      }
                  }
                  return at < 0
                      ? null
                      : src.materials.find((m) => m.key === dense.keys[at])?.title || null;
              }
            : null;
        bursts.push(
            ...detectSemanticBursts(src.trendRecords || [], {
                embed: (t) => deep.embed(t),
                codesOf: errorCodes,
                confirm,
                skip: (t) => burstsFor(bursts, t).length > 0,
                limit: 4 - bursts.length,
                ...(deps.now ? { now: deps.now } : {}),
            }),
        );
    }
    const freshness = trendFreshness(src.trendRecords || [], deps.now || Date.now());
    await yieldToMain();
    onProgress('Индексирую обращения и переписки…');
    const casesKey = fingerprint([abbrKey, ...src.cases.flatMap((c) => [c.key, c.text])]);
    const cases = await stage('cases', casesKey, async () => {
        // Десятки тысяч обращений и реплик раскрываются частями (иначе — секунда без ответа).
        const tick = slicer();
        const docs = [];
        for (const c of src.cases) {
            await tick();
            docs.push({ id: c.key, fields: [{ text: expand(c.text), weight: 1 }] });
        }
        return SemanticIndex.build(docs, { ...INDEX_OPTS, learn: false }, yieldToMain);
    });
    // Ответы из переписок со смысловыми векторами вопроса и ответа: подсказывается только
    // ответ по сути (без ругани, болтовни и ответов «не о том»).
    let answers = null;
    if (deep) {
        onProgress('Отбираю полезные ответы из переписок…');
        const answersPrint = fingerprint(src.cases.map((c) => c.answer || ''));
        answers = await stage(
            'answers',
            `${casesKey}|${answersPrint}|${deep.stats?.trainedAt || 0}|${materialsKey}|${ivfMin}`,
            (prev) => {
                // Переписки и модель те же, база почти не изменилась — отбор ответов прежний.
                const from = `${casesKey}|${answersPrint}|${deep.stats?.trainedAt || 0}|${ivfMin}`;
                const base = sigCounts(materialSigs);
                if (prev?.from === from && settled(prev.base, base)) {
                    stageReuse.set('answers', { settled: true });
                    return prev;
                }
                // Векторы вопроса и ответа зависят только от текста и модели; пригодность ответа
                // (сверка с материалами) считается заново.
                const memo = itemMemo(cache, 'answers');
                const deepId = `${deep.stats?.trainedAt || 0}|${deep.size}`;
                const keyOf = (t) => `${deepId}|${t}`;
                const embed = (t) => rawVector(memo.get(keyOf(t), () => deep.embed(t)));
                return buildAnswers(
                    src.cases,
                    deep,
                    materials,
                    embed,
                    (t, ref) => memo.put(keyOf(t), ref),
                    { prev: prev?.ivf, min: ivfMin },
                )
                    .then((res) => Object.assign(res, { from, base }))
                    .finally(() => memo.report('answers'));
            },
        );
    }
    // Граф «ошибка → причина → что делать»: статьи, алгоритмы, регламенты, разборы и ответы из
    // переписок, смысловые выжимки чатов (novice-graph.js).
    onProgress('Связываю ошибки, причины и решения…');
    await yieldToMain();
    const graph = await stage(
        'graph',
        fingerprint([
            materialsKey,
            casesKey,
            ...src.cases.map((c) => c.answer || ''),
            ...(src.chatFacts || []).map(
                (f) => `${f.symptom}|${f.cause}|${(f.actions || []).join('|')}`,
            ),
        ]),
        async () => {
            // Связи статьи или пары «вопрос — ответ» зависят только от её текста: разбирается
            // только изменившееся.
            const found = itemMemo(cache, 'graphFacts');
            const parts = itemMemo(cache, 'graphParts');
            const facts = await collectFactsAsync(src, yieldToMain, (key, make) =>
                found.get(fingerprint([key]), make),
            );
            const g = await buildGraphAsync(
                facts,
                { expand, memo: (key, make) => parts.get(fingerprint([abbrKey, key]), make) },
                yieldToMain,
            );
            found.report('graph');
            return g;
        },
    );
    // Смысловые векторы симптомов графа (глубокая модель): подтверждают частичное совпадение
    // слов. Одной близости векторов слов мало — по реальным обращениям она путает соседние
    // темы («сведения по доверенности» и «место представления сведений»).
    let graphVecs = null;
    if (deep && graph?.N) {
        const memo = itemMemo(cache, 'graphVecs');
        const deepId = `${deep.stats?.trainedAt || 0}|${deep.size}`;
        graphVecs = graph.nodes.map((n) =>
            memo.get(`${deepId}|${n.symptom}`, () => deep.embed(n.symptom)),
        );
    }
    // Частые проблемы из переписок: одинаковые по сути вопросы — одна тема, с лучшим ответом и
    // исходами «помогло / не помогло» (вкладка «Обучение»).
    const problems = await stage(
        'problems',
        fingerprint([
            casesKey,
            deep?.stats?.trainedAt || 0,
            ...src.cases.map((c) => `${c.answer || ''}|${c.ok ?? ''}`),
        ]),
        () =>
            recurringProblemsAsync(
                src.cases.filter((c) => !c.builtIn),
                {
                    expand,
                    limit: 15,
                    ...(deep ? { similar: deepSimilar(deep) } : {}),
                },
                yieldToMain,
            ),
    );
    await yieldToMain();
    onProgress('Учу темы обращений…');
    // Частые обращения весомее (логарифм частоты), материалы — как один текст.
    const topicInput = [
        ...src.cases
            .filter((c) => !c.builtIn)
            .map((c) => ({ text: c.text, weight: 1 + Math.log(c.count || 1) })),
        ...src.materials
            .filter((m) => m.kind !== 'link' && m.kind !== 'extLink' && !isMemoKind(m))
            .map((m) => `${m.title}\n${m.text}`),
    ];
    const topicInputKey = fingerprint([
        abbrKey,
        ...topicInput.map((x) => (typeof x === 'string' ? x : `${x.weight}|${x.text}`)),
    ]);
    // Между запусками: тот же код обучения и те же встроенные знания. Номер сборки не входит:
    // обновление вида приложения не должно стирать выученное.
    const topicSavedKey = `${LEARN_VERSIONS.topics}|${starter ? 'starter' : 'none'}|${topicInputKey}`;
    const topicItemText = (x) => (typeof x === 'string' ? x : `${x.weight}|${x.text}`);
    const topicModel = await stage(
        'topics',
        `${starterId(starter)}|${topicInputKey}`,
        async (prev) => {
            const prints = () => {
                const out = new Map();
                for (const x of topicInput) {
                    const p = fingerprint([topicItemText(x)]);
                    if (!out.has(p)) out.set(p, []);
                    out.get(p).push(x);
                }
                return out;
            };
            // Изменилась малая часть текстов при тех же встроенных знаниях и сокращениях — модель
            // дообучается: новые тексты добавляются, убранные вычитаются из счётчиков.
            if (
                prev?.incr &&
                prev.incr.starter === starterId(starter) &&
                prev.incr.abbrKey === abbrKey
            ) {
                const now = prints();
                const counts = (m) => new Map([...m].map(([p, list]) => [p, list.length]));
                const { added, removed } = printsDiff(prev.incr.counts, counts(now));
                // Накопленные изменения считаются от последнего полного обучения.
                const changed = (prev.incr.changed || 0) + added.length + removed.length;
                if (changed <= prev.incr.trained * INCREMENTAL_SHARE) {
                    const take = (pool, list) => {
                        const used = new Map();
                        return list.map((p) => {
                            const i = used.get(p) || 0;
                            used.set(p, i + 1);
                            return pool.get(p)[i];
                        });
                    };
                    prev.expand = expand;
                    prev.learnMore(take(now, added));
                    prev.learnMore(take(prev.incr.items, removed), -1);
                    prev.incr = { ...prev.incr, counts: counts(now), items: now, changed };
                    stageReuse.set('topics', { incremental: added.length + removed.length });
                    persistLater(deps, 'topics', topicSavedKey, () =>
                        runSliced(prev.serializeSteps(), yieldToMain),
                    );
                    return prev;
                }
            }
            const remember = (model) => {
                const items = prints();
                model.incr = {
                    starter: starterId(starter),
                    abbrKey,
                    trained: topicInput.length,
                    items,
                    counts: new Map([...items].map(([p, list]) => [p, list.length])),
                };
                return model;
            };
            const saved = TopicModel.revive(await persistedGet(deps, 'topics', topicSavedKey), {
                expand,
            });
            if (saved) return remember(saved);
            // Модель тем, обученная на эталонной базе, дополняется базой пользователя.
            const model = await new TopicModel({ expand }).trainAsync(
                topicInput,
                { base: starter?.topicModel || null },
                yieldToMain,
            );
            persistLater(deps, 'topics', topicSavedKey, () =>
                runSliced(model.serializeSteps(), yieldToMain),
            );
            return remember(model);
        },
    );
    await yieldToMain();
    onProgress('Учу формулировки ответов…');
    // Модель формулировок и база фраз аддитивны: новые тексты дописываются к прошлым, полное
    // обучение — только если что-то убрали (или изменили).
    const languageKey = fingerprint(src.language.map((x) => `${x.weight}|${x.source}|${x.text}`));
    const { lm, bank } = await stage('language', languageKey, async (prev) => {
        const printOf = (x) => [x.weight, x.source, x.text];
        const counts = itemPrints(src.language, printOf);
        const learnItems = (lm, items) => {
            const bankItems = [];
            const tick = slicer();
            return (async () => {
                for (const raw of items) {
                    await tick();
                    // Ругательства не подсказываются никогда (в том числе из загруженных ранее
                    // переписок).
                    const item = isProfane(raw.text)
                        ? {
                              ...raw,
                              text: sentences(raw.text)
                                  .filter((x) => !isProfane(x))
                                  .join('\n'),
                          }
                        : raw;
                    if (!item.text) continue;
                    lm.learn(item.text, item.weight);
                    if (item.weight >= 1)
                        for (const s of sentences(item.text))
                            bankItems.push({
                                text: s,
                                source: item.source,
                                weight: item.weight >= 2 ? 1.1 : 1,
                            });
                }
                return bankItems;
            })();
        };
        if (prev?.counts) {
            const { added, removed } = printsDiff(prev.counts, counts);
            if (!removed.length) {
                const want = new Map();
                for (const p of added) want.set(p, (want.get(p) || 0) + 1);
                const fresh = [];
                for (const x of src.language) {
                    const p = fingerprint(printOf(x));
                    const n = want.get(p);
                    if (!n) continue;
                    want.set(p, n - 1);
                    fresh.push(x);
                }
                await prev.bank.addAsync(await learnItems(prev.lm, fresh), yieldToMain);
                prev.counts = counts;
                stageReuse.set('language', { incremental: fresh.length });
                return prev;
            }
        }
        const lm = new PhraseModel();
        const bank = new PhraseBank();
        await bank.addAsync(await learnItems(lm, src.language), yieldToMain);
        return { lm, bank, counts };
    });
    // Отметки наставника («Угу ❌») — советы в «Обработать».
    bank.banned = src.speech?.banned || [];
    // Ответы из переписок по темам — запасной путь для «Как отвечали раньше».
    const dialogsByTopic = new Map();
    for (const c of src.cases) {
        if (c.kind !== 'dialog') continue;
        const entry = { ...c, stems: new Set(stems(c.text)) };
        for (const t of topicModel.topicsOf(c.text)) {
            if (!dialogsByTopic.has(t)) dialogsByTopic.set(t, []);
            const list = dialogsByTopic.get(t);
            if (list.length < 2000) list.push(entry);
        }
    }
    // Справочник номеров для маршрутизации — из ваших же материалов и переписок.
    const phones = buildPhoneBook(src.materials, src.phones);
    // Орфография: рабочие слова базы («автонастройка», «переотправить») — не опечатки.
    const lexicon = await runSliced(
        lexiconSteps(
            [...src.materials, ...src.cases].map((x) => x.text),
            starter?.lexicon || [],
        ),
        yieldToMain,
    );
    const byKey = new Map();
    for (const m of src.materials) byKey.set(m.key, m);
    // Измерения материалов (ведомство, документ, операция, компонент, код ошибки): по ним
    // проверяется применимость к обращению (novice-applicability.js).
    // Устойчивые выражения базы («контейнер закрытого ключа»): отдельный сигнал поиска.
    const terms = await stage('terms', materialsKey, async (prev) => {
        const list = src.materials.filter((m) => m.kind !== 'quiz' && !isMemoKind(m));
        const sigs = new Map(list.map((m) => [m.key, materialSigs.get(m.key)]));
        // Словарь прежний, а выражения изменившихся материалов — новые.
        if (prev && settled(prev.base, sigCounts(sigs))) {
            const changed = list.filter((m) => prev.sigs.get(m.key) !== sigs.get(m.key));
            const removed = [...prev.sigs.keys()].filter((x) => sigs.get(x) !== prev.sigs.get(x));
            updateTermIndex(prev.index, prev.terms, { removed, changed }, list.length);
            prev.sigs = sigs;
            stageReuse.set('terms', { settled: true });
            return prev;
        }
        const t = await learnTermsAsync(
            list.map((m) => `${m.title}\n${m.text}`),
            {},
            yieldToMain,
        );
        return {
            terms: t,
            index: await termIndexAsync(list, t, yieldToMain),
            sigs,
            base: sigCounts(sigs),
        };
    });
    const facets = await stage('facets', materialsKey, async () => {
        // Измерения материала зависят только от его названия и текста.
        const memo = itemMemo(cache, 'facets');
        const out = new Map();
        await warmFacets(yieldToMain);
        const tick = slicer();
        for (const m of src.materials)
            if (m.kind !== 'quiz') {
                await tick();
                out.set(
                    m.key,
                    memo.get(materialSigs.get(m.key), () => materialFacets(m)),
                );
            }
        memo.report('facets');
        return out;
    });
    for (const c of src.cases) byKey.set(c.key, c);
    onProgress('');
    const k = {
        profile: deps.profile || null,
        materials,
        titlePhrases,
        deep,
        dense,
        answers,
        graph,
        failures: buildFailures(src.cases),
        graphVecs,
        problems,
        assoc,
        assocWeight,
        isTerm,
        bursts,
        trendFreshness: freshness,
        quiz,
        memos,
        cases,
        topicModel,
        lm,
        bank,
        byKey,
        facets,
        terms: terms.terms,
        termIndex: terms.index,
        related: await stage('related', materialsKey, () =>
            buildRelated(
                src.materials.filter((m) => m.kind !== 'quiz' && !isMemoKind(m)),
                facets,
            ),
        ),
        senses,
        dialogsByTopic,
        expand,
        abbreviations,
        clients: src.clients,
        blacklist: src.blacklist,
        phones,
        speech: src.speech || { rules: [], banned: [] },
        lexicon,
        counts: {
            ...src.counts,
            abbreviations: abbreviations.size,
            deepVocab: deep?.size || 0,
            materials: src.materials.length,
            cases: src.cases.length,
            phrases: bank.size,
            graphFacts: graph?.N || 0,
            terms: terms.terms.size,
            senses: senses.size,
            problems: problems?.length || 0,
        },
        builtAt: Date.now(),
        // Версии производных знаний (раздел «Версии и свежесть»): у каждого слоя — своя
        // отметка, чтобы было видно, что пересобрано, а что обучено на старых данных.
        versions: {
            model: LEARN_VERSIONS.ranker,
            index: fingerprint(Object.values(LEARN_VERSIONS)).slice(0, 8),
            corpus: materialsKey.slice(0, 8),
            cases: casesKey.slice(0, 8),
            deep: deep
                ? {
                      version: deep.version,
                      trainedAt: deep.stats?.trainedAt || 0,
                      base: deep.stats?.baseTexts || 0,
                      chat: deep.stats?.chatTexts || 0,
                  }
                : null,
        },
    };
    // Выученные связи слов в индексах считаются здесь частями, а не лениво при первом поиске:
    // на большой базе это сотни миллисекунд, которые ложились на первую подсказку.
    for (const index of [materials, memos, quiz, cases])
        await index?.ensureAssocAsync?.(yieldToMain);
    // Порядок выдачи, обученный по своим данным (novice-reranker.js): только с глубокой моделью
    // (гибридный поиск). Считается один раз на набор данных и сохраняется между запусками.
    if (deep && dense) {
        onProgress('Учу порядок выдачи по вашим данным…');
        await yieldToMain();
        const rankKey = fingerprint([
            LEARN_VERSIONS.ranker,
            materialsKey,
            casesKey,
            deep.stats?.trainedAt || 0,
            deps.profile?.ranking ? `profile:${deps.profile.id}` : '',
            ...(src.assoc || []).map((a) => `${a.q}|${a.item}`),
        ]);
        // На чём обучался порядок: малая доля новых материалов и обращений его не портит
        // (веса — у признаков, а не у документов), поэтому он не переобучается на каждую правку.
        const basis = {
            materials: src.materials.length,
            cases: src.cases.length,
            assoc: fingerprint((src.assoc || []).map((a) => `${a.q}|${a.item}`)),
            profile: deps.profile?.ranking ? deps.profile.id : '',
        };
        const ready = stageCache.get('ranker');
        let reuse = false;
        if (ready?.key === rankKey) k.ranker = ready.value;
        else {
            const saved = await persistedGet(deps, 'ranker', rankKey);
            const last = ready?.value || (await persistedAny(deps, 'ranker'));
            if (saved?.w) k.ranker = saved;
            else if (last?.w && closeBasis(last.basis, basis)) {
                k.ranker = { ...last, stale: true };
                reuse = true;
                timings.set('ranker', { ms: 0, cached: false, reusedWeights: true });
            } else {
                // Обучение — в фоне: подсказки доступны сразу (с прошлыми весами, если они есть,
                // иначе с ручным порядком), обученный включается, когда готов (и только если
                // прошёл проверку).
                if (last?.w) k.ranker = { ...last, stale: true };
                // Пересборка до конца обучения (правка закладки и т. п.) не запускает второе
                // такое же: ждёт уже идущее и берёт его результат.
                let shared = rankerJobs.get(rankKey);
                if (!shared) {
                    shared = (async () => {
                        const made = await fitRankerOffThread(
                            await rankerGroups(k, src),
                            HYBRID,
                            deps,
                        );
                        const value = { ...made, trainedAt: Date.now(), basis };
                        stageCache.set('ranker', { key: rankKey, value });
                        persistLater(deps, 'ranker', rankKey, () => value);
                        return value;
                    })().finally(() => rankerJobs.delete(rankKey));
                    rankerJobs.set(rankKey, shared);
                }
                const job = shared.then((value) => {
                    k.rankerDone = true;
                    k.ranker = value;
                    k.counts.rankerQueries = value.report?.queries || 0;
                    return value;
                });
                k.rankerJob = job;
                if (deps.waitRanker) await job;
            }
        }
        if (k.ranker && !k.ranker.stale && !reuse)
            stageCache.set('ranker', { key: rankKey, value: k.ranker });
        if (k.rankerJob && !timings.has('ranker'))
            timings.set('ranker', { ms: 0, cached: false, background: true });
        k.counts.rankerQueries = k.ranker?.report?.queries || 0;
    }
    k.build = { ms: Math.round(nowMs() - buildStart), stages: timings };
    if (!deps.isolated) {
        stageTimings.clear();
        for (const [n, v] of timings) stageTimings.set(n, v);
    }
    onProgress('');
    return k;
}

const EMPTY_LEARNING = Object.freeze({ topics: {}, helpful: {} });

/**
 * Обучение порядка выдачи в фоновом потоке (novice-ranker-worker.js): подбор весов — секунды
 * чистых вычислений, на основном потоке они останавливали интерфейс (на реальной базе — до 4 с
 * подряд). Без воркеров (тесты, старый браузер) или при ошибке потока — здесь же.
 */
export async function fitRankerOffThread(groups, base, deps = {}) {
    const prior = deps.profile?.ranking?.w || null;
    const opts = prior ? { prior: { ...prior } } : {};
    if (typeof Worker !== 'undefined' && deps.rankerWorker !== false) {
        try {
            const { result } = await callWorker(
                new URL('./novice-ranker-worker.js', import.meta.url),
                { op: 'fit', groups, base: { ...base }, opts },
            );
            return result;
        } catch (e) {
            console.warn('[novice] порядок выдачи обучается без фонового потока:', e?.message);
        }
    }
    return fitRanker(groups, base, opts);
}

/**
 * Вопросы для обучения порядка выдачи: ссылки наставника (вопрос → статья) и вопросы из
 * переписок, ответ на которые почти дословно пересказывает один материал (ответ покрыт текстом
 * материала на 70 %+, и этот материал заметно впереди второго по поиску).
 */
async function rankerGroups(k, src) {
    const targets = [];
    for (const a of src.assoc || []) {
        const m = k.byKey.get(a.item);
        if (m) targets.push({ q: a.q, doc: materialDoc(m), weight: 1 });
    }
    const answered = (src.cases || []).filter(
        (c) => (c.kind === 'dialog' || c.kind === 'colleague') && c.answer?.length > 60 && c.text,
    );
    let checked = 0;
    // Части по ~10 мс: подбор примеров — сотни поисков, и пачкой они останавливали интерфейс.
    const tick = slicer();
    for (const c of answered) {
        if (checked++ >= 8000 || targets.length >= 400) break;
        await tick();
        const a = new Set(stems(c.answer).filter((x) => x.length > 3));
        if (a.size < 8) continue;
        const q = keyQuery(k.materials, c.answer, 10);
        if (!q) continue;
        const hits = k.materials.search(q, { limit: 2, match: 'some' }).hits;
        const m = hits[0] && k.byKey.get(hits[0].id);
        if (!m || hits[0].score <= 1.3 * (hits[1]?.score || 0)) continue;
        const ms = new Set(stems(`${m.title} ${m.text}`).filter((x) => x.length > 3));
        let common = 0;
        for (const x of a) if (ms.has(x)) common++;
        if (common / a.size >= 0.7) targets.push({ q: c.text, doc: materialDoc(m), weight: 0.6 });
    }
    const groups = [];
    for (const t of targets) {
        await tick();
        const expanded = k.expand(t.q);
        const kf = caseFacets(t.q);
        const rows = hybridRows(k, t.q, expanded, {
            learning: EMPTY_LEARNING,
            topicId: null,
            top: null,
            evidence: [],
            qv: k.deep.embed(focusText(t.q, 2000)),
            nq: null,
            fit: (m) => (k.facets?.get(m.key) ? applicability(kf, k.facets.get(m.key)) : null),
            query: t.q,
        });
        for (const r of rows) r.rel = materialDoc(r.m) === t.doc ? 1 : 0;
        groups.push({
            q: t.q,
            weight: t.weight,
            rows: rows.map((r) => ({ x: r.x, mult: r.mult, rel: r.rel, doc: materialDoc(r.m) })),
        });
    }
    return groups;
}

/**
 * Подсказки по текущему обращению.
 * @param {ReturnType<typeof buildKnowledge> extends Promise<infer K> ? K : never} k
 * exclude — «вид|ключ» подсказок, отвергнутых 👎 в текущем звонке: они не показываются,
 * похожие на них опускаются, а на их места ищутся другие варианты.
 * @param {{ notes:string, answers?:Record<string,string>, learning?:{topics:object, helpful:object},
 *   exclude?: Set<string>|string[] }} ctx
 */
export function advise(k, ctx) {
    const notes = String(ctx.notes || '');
    // Ответы специалиста на вопросы диагностики («Сертификат: нет / истёк») — тоже слова
    // обращения: раньше они меняли только вероятности тем, но не поиск материалов и случаев.
    const told = interviewTerms(ctx.answers) || answerSearchText(ctx.answers);
    // Понимание заметок по частям (novice-context.js): текущая проблема без решённой
    // предыстории и без «исправного», идентификаторы ошибок из любой части заметок.
    const cx = readContext(notes);
    const asked = told ? `${cx.query}\n${told}` : cx.query;
    const expanded = k.expand ? k.expand(asked) : asked;
    const learning = ctx.learning || { topics: {}, helpful: {} };
    const exclude = ctx.exclude instanceof Set ? ctx.exclude : new Set(ctx.exclude || []);
    // Слова обращения: для «помогло», для фрагмента, отвечающего на вопрос, и для отказов 👎,
    // которые относятся к похожим обращениям, а не ко всей теме.
    let adviceQuery = keyQuery(k.materials, expanded, 10);
    // Одни разговорные слова («созданной по ошибке»): без подписи обращения отказ 👎 не
    // запомнился бы и подсказка вернулась бы в том же обращении.
    if (adviceQuery.split(' ').filter(Boolean).length < 2)
        adviceQuery = [
            ...new Set([
                ...adviceQuery.split(' '),
                ...prepareText(expanded).words.filter((w) => w.length > 3),
            ]),
        ]
            .filter(Boolean)
            .slice(0, 10)
            .join(' ');
    // Измерения обращения: материал другого ведомства или канала не перекрывается близостью слов.
    const kf = caseFacets(`${cx.current}\n${told}`);
    const caseSig = contextSignature(kf);
    const dislikes = appealDislikes(learning, adviceQuery, Date.now(), caseSig);
    const cls = classifyText(expanded);
    const prior = k.topicModel.posterior(notes, blendTopics(learning.topics, k.profile?.topics));
    // Что уже известно из заметок («ФНС», «ошибка при отправке») — не спрашиваем повторно.
    const dx = diagnose(prior, notes, ctx.answers || {});
    const posterior = dx.posterior;
    const top = posterior[0];
    const hasInput = !!notes.trim() || Object.keys(ctx.answers || {}).length > 0;
    const topicId = hasInput && top && top.id !== '_none' && top.p >= 0.25 ? top.id : null;
    const evidence = topicId ? k.topicModel.explain(notes, topicId) : [];
    const fit = (m) =>
        k.facets?.get(m.key)
            ? applicability(kf, k.facets.get(m.key), { strict: learning.strict })
            : null;

    // Материалы: по словам заметок и по теме; выученная польза поднимает материал выше.
    const hits = new Map();
    const addHits = (query, factor) => {
        if (!query.trim()) return;
        const res = k.materials.search(query, { limit: 40, match: 'some', strict: STRICT_SEARCH });
        const best = res.hits[0]?.score || 1;
        for (const h of res.hits) {
            const m = k.byKey.get(h.id);
            if (!m) continue;
            // Отзывы специалиста (👍/👎, открытия): обучение с подкреплением, novice-feedback.js.
            if (isRejected(learning, 'material', h.id, topicId)) continue;
            const ap = fit(m);
            const score =
                (h.score / best) *
                    factor *
                    (ap ? ap.factor : 1) *
                    (KIND_WEIGHT[m.kind] || 1) *
                    (m.boost || 1) *
                    freshness(m) +
                0.15 * feedbackBoost(learning, 'material', h.id, topicId);
            const prev = hits.get(h.id);
            // own — балл по словам самого обращения (без поиска по названию темы).
            const own = Math.max(prev?.own || 0, factor >= 1 ? score : 0);
            if (!prev || prev.score < score) hits.set(h.id, { ...m, score, why: h.why || [], own });
            else prev.own = own;
        }
    };
    // С глубокой моделью — гибридное ранжирование (слова + смысл), без неё — по словам и теме.
    const hybrid = !!(k.dense && k.deep);
    const qv = hybrid && notes.trim() ? k.deep.embed(focusText(cx.query || notes, 2000)) : null;
    // Вектор заметок от нейросетевой модели смысла предложений (если загружена и готов).
    const nv = neuralQuery(k, notes, ctx);
    if (hybrid)
        hybridHits(
            k,
            notes,
            expanded,
            { learning, topicId, top, evidence, qv, nq: nv, fit, query: cx.query },
            hits,
        );
    else {
        addHits(keyQuery(k.materials, expanded), 1);
        if (nv) neuralMaterialHits(k, nv, learning, topicId, hits);
    }
    // Текст ошибки, совпавший с названием материала целиком, — самый надёжный признак.
    if (!hybrid && k.titlePhrases?.size && notes.length >= 15) {
        const ph = phraseOf(notes);
        for (const [title, key] of k.titlePhrases) {
            if (!ph.includes(title)) continue;
            const m = k.byKey.get(key);
            if (!m || isRejected(learning, 'material', key, topicId)) continue;
            const words = title.trim().split(' ').length;
            const score = Math.min(1.6, 0.9 + 0.08 * words) * (m.boost || 1);
            const prev = hits.get(key);
            if (!prev || prev.score < score)
                hits.set(key, {
                    ...m,
                    score,
                    own: score,
                    why: [...(prev?.why || []), 'название'],
                });
        }
    }
    if (!hybrid && topicId) addHits(`${top.label} ${evidence.join(' ')}`, 0.6);
    // Похожие прошлые вопросы: материал, который помог тогда (ссылка наставника, 👍 или
    // открытие специалистом), предлагается снова; 👎 по похожему вопросу опускает его.
    const votes = assocVotes(k.assoc, expanded);
    for (const [item, v] of assocVotes(learnedAssoc(k, learning), expanded))
        votes.set(item, (votes.get(item) || 0) + v);
    for (const [item, v] of votes) {
        const m = k.byKey.get(item);
        if (!m || m.kind === 'quiz') continue;
        const add = ASSOC_WEIGHT * (hybrid ? HYBRID_SCALE : 1) * Math.max(-1.2, Math.min(1.5, v));
        const prev = hits.get(item);
        if (prev) {
            prev.score += add;
            if (add > 0) {
                prev.why = [...(prev.why || []), 'помогало в похожих вопросах'];
                prev.learned = true;
            }
        } else if (add > 0.05 && !isRejected(learning, 'material', item, topicId))
            hits.set(item, {
                ...m,
                score: add,
                why: ['помогало в похожих вопросах'],
                learned: true,
            });
    }
    const ranked = notHereMaterials(k, [...hits.values()], exclude, dislikes);
    // Кейсы из тестов — отдельно («Как правильно»): коротких вопросов теста много, в общем
    // списке они вытесняли бы инструкции. Показываются только при сильном совпадении.
    // Статья, PDF, длинная закладка — одна карточка с лучшей частью; другие подошедшие разделы
    // той же статьи — ссылками внутри неё (sections). Раньше части одной статьи занимали
    // соседние места, и список повторял сам себя.
    const perDoc = new Map();
    const materials = ranked
        .filter((m) => {
            if (m.kind === 'quiz') return false;
            const doc = materialDoc(m);
            const first = perDoc.get(doc);
            if (!first) {
                perDoc.set(doc, m);
                return true;
            }
            if (m.kind === 'kb' && m.title !== first.title && m.score >= SHOW_RATIO * first.score) {
                first.sections ||= [];
                if (first.sections.length < 3 && !first.sections.some((x) => x.title === m.title))
                    first.sections.push({
                        key: m.key,
                        title: m.title,
                        kind: m.kind,
                        href: m.href,
                        url: m.url,
                    });
            }
            return false;
        })
        .slice(0, 8)
        // Хвост заметно слабее лучшего — чаще шум, чем помощь (разметка 100 реальных запросов:
        // на базе без статей список короче на четверть, доля полезного выше). Замена
        // отвергнутому 👎 тоже должна быть сопоставима с ним по силе — иначе вместо ответа
        // показывался бы случайный хвост поиска.
        .filter((m, i, arr) =>
            i === 0 ? m.score >= REPLACE_RATIO * ranked.best : m.score >= SHOW_RATIO * arr[0].score,
        );
    // Абсолютная пригодность (novice-suitability.js): лучший из найденного не обязательно
    // годится — такой материал не показывается, даже если он первый.
    const suitCtx = {
        queryStems: queryStemsOf(expanded, k.materials),
        codes: errorCodes(notes),
    };
    // Есть смысловая модель: материал, найденный другим путём (тема, польза), без своей
    // близости к заметкам — без смысловой опоры.
    // Если модель не узнала ни одного слова заметок, близости нет ни у одного материала — это
    // тоже признак вопроса не по базе.
    const semKnown = !!k.dense?.keys?.length;
    for (const m of materials) {
        const ap = fit(m);
        // Чем материал отличается от обращения — для причины 👎 (novice-dislike.js).
        if (ap?.reasons.length && !m.mismatch) m.mismatch = ap.reasons;
        m.suitability = suitability(m, {
            ...suitCtx,
            applicability: ap,
            freshness: freshness(m),
            semantic: typeof m.sem === 'number' ? m.sem : semKnown ? 0 : undefined,
            neural: m.neural,
            learned: !!m.learned,
        });
    }
    const { kept: suitable, withheld: unsuitable } = selectSuitable(materials, {
        coverage: (m) => titleCoverage(m, suitCtx.queryStems, k.expand),
    });
    materials.length = 0;
    materials.push(...suitable);
    // Уверенность в каждом материале: «Подходит» показывается сразу, остальное — свёрнуто.
    const lead = materials[0]?.score || 1;
    for (const m of materials) {
        m.chance = relevanceChance(m, {
            ratio: m.score / lead,
            coverage: titleCoverage(m, suitCtx.queryStems, k.expand),
        });
        m.sure = m.chance >= SURE;
    }
    const askedStems = new Set(stems(expanded));
    // Порядок показанного: из близких по баллу первым — тот, чьё название целиком об обращении.
    // «Чужие» слова в названии («…для ИП», «…до 5 февраля») выдают соседнюю статью той же темы.
    if (hybrid && materials.length) {
        const focus = new Map(materials.map((m) => [m, titleOverlap(k, m.title, askedStems)]));
        const rank = (m) => m.score + TITLE_FOCUS * focus.get(m).share;
        materials.sort((a, b) => rank(b) - rank(a));
        const [first, second] = materials;
        // Процитированной ошибки нет в базе или ответа, скорее всего, нет — метки не будет (ниже).
        first.lead =
            leadChance({
                margin: rank(first) - (second ? rank(second) : 0),
                ...focus.get(first),
            }) >= LEAD;
    }
    // Уверенные — первыми; лучший по рангу остаётся первым (иначе страдает поиск по симптому).
    if (materials.some((m) => m.sure)) materials[0].sure = true;
    materials.sort((a, b) => Number(b.sure) - Number(a.sure));
    // Есть ли ответ вообще: оценка по всей выдаче (шкала баллов известна только с глубокой
    // моделью) и проверяемый факт — встречается ли в базе процитированный текст ошибки.
    const chance = hybrid
        ? answerChance(materials, {
              neural: !!nv,
              precision: (m) => titleShare(k, m.title, askedStems),
          })
        : null;
    const missingError =
        hybrid && materials.length
            ? unknownError(notes, {
                  stemsOf: (t) => queryStemsOf(k.expand ? k.expand(t) : t, k.materials),
                  find: (t) => [
                      ...materials,
                      ...k.materials
                          .search(t, { limit: 12, match: 'some' })
                          .hits.map((h) => k.byKey.get(h.id))
                          .filter(Boolean),
                  ],
              })
            : '';
    if (materials[0]?.lead && (chance < ANSWER.near || missingError)) materials[0].lead = false;
    for (const m of materials) {
        if (String(m.text || '').length <= 150) continue;
        const passage = bestPassage(m.text, adviceQuery, (st) => k.materials.idf(st), {
            expand: k.expand,
        });
        if (passage) m.passage = passage;
        // Условия и исключения решения (novice-chunking.js): когда это решение применимо.
        const sol = solutionOf(m.text, { max: 160 });
        if (sol && (sol.conditions || sol.exceptions))
            m.applies = { conditions: sol.conditions, exceptions: sol.exceptions };
    }
    // Связанные материалы (novice-related.js): на один шаг от лучших, только по явной ссылке
    // или общему редкому коду ошибки, и только применимые к обращению.
    const shown = new Set(materials.map((m) => materialDoc(m)));
    for (const m of materials.slice(0, 3)) {
        const rel = [];
        for (const r of k.related?.get(m.key) || []) {
            const x = k.byKey.get(r.key);
            if (!x || shown.has(materialDoc(x)) || exclude.has(`material|${r.key}`)) continue;
            if (dislikedHere(dislikes.get(`material|${r.key}`))) continue;
            if (isRejected(learning, 'material', r.key, topicId)) continue;
            const ap = fit(x);
            if (ap && ap.factor < 0.8) continue;
            rel.push({
                key: x.key,
                title: x.title,
                kind: x.kind,
                href: x.href,
                url: x.url,
                why: r.why,
            });
            shown.add(materialDoc(x));
            if (rel.length >= 2) break;
        }
        if (rel.length) m.related = rel;
    }
    /**
     * Запись переписки — о том же, что и обращение: достаточная доля значимых слов обращения
     * (по весу редкости) и то же ведомство. Одно общее «отчёт» ничего не говорит о предмете.
     */
    const aboutCase = (m, min) => {
        const title = m.kind === 'tip' ? '' : m.text || m.title || '';
        const text = m.kind === 'tip' ? m.text || '' : m.answer || '';
        // В длинной записи случайно найдётся почти любое слово — от неё требуется больше.
        const long = Math.sqrt(new Set(stems(`${title}\n${text}`)).size / TALK_LENGTH);
        const share = queryStemShare(`${title}\n${text}`, suitCtx.queryStems, k.expand);
        if (min && share < min * Math.max(1, Math.min(1.8, long))) return false;
        return !applicability(kf, materialFacets({ kind: m.kind, title, text })).conflict;
    };
    let quiz = [];
    if (k.quiz?.N) {
        const qq = keyQuery(k.quiz, expanded, 5);
        const res = qq ? k.quiz.search(qq, { limit: 3 }) : { hits: [] };
        // Только уверенные совпадения: не меньше двух общих слов и высокий балл.
        const mine = new Set(stems(expanded).filter((x) => x.length > 3));
        quiz = res.hits
            .map((h) => ({ ...k.byKey.get(h.id), score: h.score }))
            .filter((m) => {
                if (!m.key) return false;
                const theirs = new Set(
                    stems(k.expand ? k.expand(m.title) : m.title).filter((x) => x.length > 3),
                );
                let common = 0;
                for (const x of mine) if (theirs.has(x)) common++;
                return common >= 3 && common / Math.min(mine.size, theirs.size) >= 0.4;
            })
            .filter((m) => !exclude.has(`material|${m.key}`))
            .slice(0, 2);
    }

    // Памятки из рабочих чатов: отдельный список и только при заметном совпадении слов.
    let memos = [];
    if (k.memos?.N) {
        const mq = keyQuery(k.memos, expanded, 6);
        const mine = new Set(stems(expanded).filter((x) => x.length > 3));
        memos = (mq ? k.memos.search(mq, { limit: 6 }).hits : [])
            .map((h) => {
                const m = k.byKey.get(h.id);
                return { ...m, score: h.score * (m ? freshness(m) : 1) };
            })
            .filter((m) => {
                if (!m.key || !mine.size) return false;
                // Объявлению больше года — его время прошло, подсказкой оно только путает.
                if ((noticeAgeDays(m) ?? 0) > NOTICE_EXPIRED_DAYS) return false;
                const theirs = new Set(stems(k.expand ? k.expand(m.text) : m.text));
                let common = 0;
                for (const x of mine) if (theirs.has(x)) common++;
                // Длинная памятка содержит «все слова сразу»: совпадение делится на её длину.
                return (
                    common >= 2 &&
                    common / mine.size >= 0.3 &&
                    common / Math.sqrt(theirs.size) >= 0.35
                );
            })
            .filter((m) => aboutCase(m, TALK_SHARE))
            .filter(
                (m) => !exclude.has(`tip|${m.key}`) && !dislikedHere(dislikes.get(`tip|${m.key}`)),
            )
            .sort((x, y) => y.score - x.score)
            .slice(0, 2);
    }

    // Похожие случаи и как на них отвечали.
    const caseQuery = keyQuery(k.cases, expanded, 7);
    const similar = caseQuery
        ? k.cases
              .search(caseQuery, { limit: 12, minShould: 0.34 })
              .hits.map((h) => ({ ...k.byKey.get(h.id), score: h.score }))
              .filter((c) => c && c.key)
        : [];
    // Перефразированный вопрос из переписок — по смыслу (нейросетевая модель): без общих слов.
    const neuralCases = new Set();
    if (nv && k.neural.cases) {
        const nn = neuralScores(k.neural.cases, nv);
        const have = new Set(similar.map((c) => c.key));
        for (const key of nn.top(8, k.neural.cases.cut.q998)) {
            neuralCases.add(key);
            const c = k.byKey.get(key);
            if (c && !have.has(key)) similar.push({ ...c, score: nn.of(key) });
        }
    }
    const seenText = new Set();
    const rejectedAnswers = rejectedTexts(k, exclude, ['case', 'reply']);
    /**
     * Единый последний фильтр для всех каналов ответов (найденные по словам, по смыслу, по теме):
     * отвергнутое в этом звонке, 👎 по похожим обращениям, уверенно отвергнутое по опыту, почти
     * тот же текст, что отвергнутый, и совет, после которого написали «не помогло». Раньше
     * ответы глубокой модели (smartAnswers) и добор по теме его обходили и могли вернуть
     * отвергнутое.
     */
    const sameTopic = new Set((k.dialogsByTopic?.get(topicId) || []).map((c) => c.key));
    const admissible = (c) => {
        if (!c?.key) return false;
        const kind = c.kind === 'dialog' || c.kind === 'colleague' ? 'reply' : 'case';
        if (exclude.has(`${kind}|${c.key}`) || dislikedHere(dislikes.get(`${kind}|${c.key}`)))
            return false;
        if (learning.feedback && isRejected(learning, kind, c.key, topicId)) return false;
        if (c.ok === false) return false;
        // Близкое по смыслу (нейросеть) не обязано совпадать словами.
        // Переписка с клиентом на ту же тему — тоже: её тема уже определена.
        const min = neuralCases.has(c.key) ? 0 : sameTopic.has(c.key) ? 0.15 : TALK_SHARE;
        if (!aboutCase(c, min)) return false;
        return !nearAny(c.answer || c.title || '', rejectedAnswers);
    };
    const unique = similar.filter((c) => {
        if (!admissible(c)) return false;
        const t = (c.answer || c.title || '')
            .toLowerCase()
            .replace(/[^\p{L}\d]+/gu, ' ')
            .trim();
        if (seenText.has(t)) return false;
        seenText.add(t);
        return true;
    });
    // С глубокой моделью — ответы, близкие по смыслу и к вопросу, и к обращению (без ругани и
    // болтовни); без неё — по общим словам.
    const smart =
        qv && k.answers ? smartAnswers(k, qv, unique, notes, neuralCases).filter(admissible) : null;
    const replies = smart
        ? smart.filter((c) => c.kind === 'dialog').slice(0, 4)
        : unique.filter((c) => c.kind === 'dialog' && c.answer).slice(0, 4);
    // Перефразированный вопрос может не совпасть словами: добираем ответы той же темы,
    // ближайшие по общим основам слов.
    if (!smart && replies.length < 2 && topicId && k.dialogsByTopic?.get(topicId)?.length) {
        const mine = new Set(stems(notes));
        const seen = new Set(replies.map((r) => r.key));
        const extra = k.dialogsByTopic
            .get(topicId)
            .filter((c) => !seen.has(c.key) && admissible(c))
            .map((c) => {
                let common = 0;
                for (const s of c.stems) if (mine.has(s)) common++;
                return { c, score: common / Math.sqrt(c.stems.size + 1) };
            })
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 2 - replies.length);
        for (const x of extra) replies.push(x.c);
    }
    const colleagues = smart
        ? smart.filter((c) => c.kind === 'colleague').slice(0, 2)
        : unique.filter((c) => c.kind === 'colleague' && c.answer).slice(0, 2);
    const cases = unique.filter((c) => c.kind !== 'dialog' && c.kind !== 'colleague').slice(0, 4);
    // Отзывы специалиста меняют порядок: 👎 — ниже (уверенно отвергнутое — скрыто), 👍 — выше.
    const fbOpts = (kind) => ({
        learning,
        kind,
        ctx: topicId,
        id: (x) => x.key,
        score: (x, i) => -0.35 * i,
        exclude,
        dislikes,
    });
    const rankedReplies = rerank(replies, fbOpts('reply'));
    const rankedCases = rerank(cases, fbOpts('case'));
    const rankedMemos = rerank(memos, fbOpts('tip'));

    // Что спросить: недостающие факты, затем самый информативный вопрос диагностики.
    const facts = missingFacts(notes, topicId);
    // Вопросы из самых подходящих статей и регламентов: «Уточните у клиента, какой
    // криптопровайдер установлен» — точнее общих вопросов, потому что про этот случай.
    const articleAsks = [];
    const noteStems = new Set(stems(notes));
    for (const m of materials.slice(0, 4)) {
        if (!['kb', 'step', 'reglament', 'algorithm', 'pdf', 'bookmark'].includes(m.kind)) continue;
        const full = k.byKey.get(m.key)?.text || m.text || '';
        for (const q of articleQuestions(full, 2)) {
            // Уже есть в заметках — не спрашиваем.
            const qs = stems(q).filter((x) => x.length > 3);
            const known = qs.filter((x) => noteStems.has(x)).length;
            if (qs.length && known / qs.length > 0.6) continue;
            // Ответ уже в заметках (текст ошибки, ИНН, ведомство, период) — не спрашиваем.
            if (askKnown(q, dx.case)) continue;
            if (articleAsks.some((x) => x.text === q)) continue;
            articleAsks.push({ text: q, title: m.title, key: m.key });
        }
        if (articleAsks.length >= 3) break;
    }

    const client = clientContext(k, notes);
    const tips = [];
    // Массовая проблема: таких обращений сейчас много — решение, скорее всего, общее.
    const trend = burstsFor(k.bursts, expanded, qv)[0] || null;
    if (trend)
        tips.push(
            `Похоже на массовую проблему: «${trend.label}» — ${trend.count} ${plural(trend.count, 'клиент', 'клиента', 'клиентов')} за последние дни (обычно ${trend.expected < 1 ? 'меньше одного' : `около ${Math.round(trend.expected)}`}). ${trend.semantic && !trend.code ? 'Это догадка по смыслу обращений — сверьте с примерами. ' : ''}${trend.confirmed ? `В базе есть материал: «${trend.confirmed}». ` : ''}${trend.course ? `Динамика: ${courseText(trend.course)}. ` : ''}Проверьте объявления и памятки; если решения нет — сообщите наставнику.`,
        );
    if (client?.blacklisted)
        tips.push(
            `Клиент есть в «Чёрном списке»${client.blacklisted.name ? ` (${client.blacklisted.name})` : ''}: прочитайте заметку о нём, говорите спокойно и фиксируйте договорённости письменно.`,
        );
    if (client?.count >= 3)
        tips.push(
            `Клиент обращался уже ${client.count} раз — посмотрите историю: возможно, проблема повторяется.`,
        );
    if (cls.negativity >= 2)
        tips.push(
            'Клиент раздражён: начните с извинения и покажите, что разбираетесь в его ситуации.',
        );
    if (cls.urgency >= 2)
        tips.push(
            'Срочное обращение: уточните крайний срок и, если не успеваете решить, сразу передайте вопрос по регламенту.',
        );
    if (!notes.trim())
        tips.push(
            'Записывайте в заметки то, что говорит клиент: подсказки появятся по ходу разговора.',
        );

    // Известные причины и действия по симптомам из заметок (граф знаний).
    // Уже испробованное по заметкам («переустановили — не помогло») — отдельно, причина,
    // противоречащая исправному («сертификат действующий»), — ниже.
    const causes = k.graph
        ? rerank(
              applyFailures(
                  applyAttempts(
                      queryGraph(k.graph, notes, {
                          idf: (st) => k.materials.idf(st),
                          limit: 8,
                          ...graphSemantic(k, notes, ctx, qv),
                      }),
                      cx.attempts,
                  ),
                  // Что уже не помогало в похожих обращениях из переписок.
                  failuresFor(k.failures, notes, (st) => k.materials.idf(st)),
              ),
              {
                  learning,
                  kind: 'cause',
                  ctx: topicId,
                  id: (c) => c.id,
                  score: (c) => c.score,
                  weight: 0.3,
                  exclude,
                  dislikes,
              },
          ).slice(0, 4)
        : [];
    // Опрос: общие причины и решения из базы — версии, вопросы их различают.
    const iv = interview({
        kase: dx.case,
        answers: ctx.answers,
        topics: prior,
        causes: strongCauses(causes, dx.case),
        confirmed: learning.causes,
    });

    const result = {
        empty: !notes.trim(),
        // Ключевые слова обращения — для ассоциаций, когда специалист выберет материал.
        query: adviceQuery,
        intent: { id: cls.intent, label: INTENT_LABELS[cls.intent] || '' },
        mood: { urgency: cls.urgency, negativity: cls.negativity },
        topics: posterior.filter((t) => t.id !== '_none').slice(0, 3),
        topicId,
        topicConfidence: top ? confidenceLabel(top.p) : '',
        evidence,
        checklist: [],
        // Точного ответа, скорее всего, нет (novice-suitability.js, answerChance): показывается
        // ближайшее с честной пометкой; none — похоже, нет совсем: ближайшее свёрнуто.
        weak:
            hybrid &&
            materials.length > 0 &&
            (chance < ANSWER.near || !!missingError || !materials.some((m) => m.sure)),
        none: hybrid && materials.length > 0 && chance < ANSWER.none,
        answerChance: chance,
        // Процитированная в заметках ошибка, которой нет ни в одном материале базы.
        missingError,
        causes,
        // Канал СФР (бывш. ПФР или бывш. ФСС) и что помощник понял из заметок.
        channel: top?.channel || null,
        caseSummary: [...caseSummary(dx.case), ...contextSummary(cx)],
        facts,
        interview: iv,
        question: iv.next,
        known: iv.known,
        articleAsks: articleAsks.slice(0, 3),
        materials,
        // Сколько найденных материалов не прошли абсолютную проверку пригодности.
        withheld: unsuitable.length,
        // Предметная подпись обращения: хранится с 👎 (перенос только на совместимые обращения).
        caseSig,
        cases: rankedCases,
        replies: rankedReplies,
        colleagues: rerank(colleagues, fbOpts('reply')),
        memos: rankedMemos,
        quiz,
        client,
        tips,
        trend,
        trends: k.bursts || [],
        trendFreshness: k.trendFreshness || null,
        routes: routeCall(notes, {
            phones: k.phones,
            learning,
            topicId,
            exclude,
            dislikes,
        }),
    };
    // «Что проверить» — по этому обращению: шаги из фактов в заметках и применимые пункты темы
    // (решения из графа знаний показаны рядом, в «Причины и решения»; в итоге диагностики они
    // входят в план — см. caseChecklist с causes).
    // Решение из найденной статьи (novice-solution.js): статья точно про это обращение — её
    // шаги идут в план. Смысловая близость названия — нейросетевая модель, если загружена,
    // иначе глубокая модель приложения.
    result.solution = articleSolution(k, notes, dx.case, result.materials, { nv, qv });
    result.checklist = caseChecklist(topicId ? top : null, dx.case, {
        solution: result.solution,
    });
    return result;
}

/**
 * Близость статьи к заметкам по смыслу. Глубокая модель — косинус с названием раздела (0,85).
 * Нейросеть — по её же шкале на этой базе: ближе, чем 99,8 % случайных пар материалов (та же
 * доля шкалы выше 90-го процентиля, что и nn.of), но не ниже половины шкалы.
 */
const SOLUTION_SIM = Object.freeze({ deep: 0.85 });
/** То же для встроенной нейросети — доля шкалы PASSAGE_SCALE. */
const PASSAGE_SOLUTION_CUT = 0.8;
const neuralSolutionCut = (cut) =>
    Math.max(0.5, (cut.q998 - cut.q90) / Math.max(0.05, 1 - cut.q90));

/**
 * Решение из найденной статьи для плана: см. pickSolution. nv — вектор заметок нейросетевой
 * модели (её близость к материалу — доля шкалы выше 90-го процентиля случайных пар), qv —
 * глубокой (косинус с названием раздела).
 */
function articleSolution(k, notes, kase, materials, { nv, qv }) {
    if (!materials?.length || !notes.trim()) return null;
    // Каждая модель — по своей шкале (1 — порог). Хватает уверенности одной: нейросеть находит
    // перефразированное, глубокая — то же название другими формами слов.
    const votes = [];
    if (nv && k.neural?.mat) {
        const nn = neuralScores(k.neural.mat, nv);
        const cut = k.neural.mat.own ? PASSAGE_SOLUTION_CUT : neuralSolutionCut(k.neural.mat.cut);
        votes.push((m) => nn.of(m.key) / cut);
    }
    if (qv && k.deep) {
        const cache = new Map();
        votes.push((m) => {
            const t = titleParts(m.title).core;
            if (!cache.has(t)) cache.set(t, k.deep.embed(t));
            const v = cache.get(t);
            return v ? k.deep.cos(qv, v) / SOLUTION_SIM.deep : 0;
        });
    }
    const similar = votes.length ? (m) => Math.max(...votes.map((f) => f(m))) : null;
    const simCut = votes.length ? 1 : Infinity;
    return pickSolution({
        notes,
        materials,
        fullText: (m) => docText(k.byKey, m.key),
        expand: k.expand,
        idf: (st) => k.materials.idf(st),
        similar,
        simCut,
        top: 8,
        problem: !!(kase?.failure || kase?.refusal || kase?.errorMentioned),
    });
}

/**
 * Смысловая близость заметок к симптомам графа: нейросетевая модель смысла предложений
 * (novice-neural.js), если загружена и вектор заметок готов, иначе векторы глубокой модели —
 * только как подтверждение частичного совпадения слов.
 */
function graphSemantic(k, notes, ctx, qv) {
    const nq = neuralQuery(k, notes, ctx);
    if (nq && k.neural.graph) {
        const vecs = k.neural.graph.vecs;
        const c = k.neural.cut.graph;
        const q = queryFor(k.neural.graph, nq);
        return {
            semantic: (i) => dotVec(q, vecs[i]),
            semCut: { alone: Math.max(c.q998, 0.5), support: Math.max(c.q99, 0.4) },
        };
    }
    if (!k.graphVecs || !k.deep || !notes.trim()) return {};
    const v = qv || k.deep.embed(focusText(notes, 2000));
    if (!v) return {};
    const vecs = k.graphVecs;
    return { semantic: (i) => (vecs[i] ? k.deep.cos(v, vecs[i]) : 0), semCut: DEEP_GRAPH_CUT };
}
/**
 * Смысловая близость двух вопросов из переписок для склейки тем (глубокая модель). Сдвиг 0,35:
 * близость векторов 0,85 и выше считается той же темой — на реальных переписках так
 * «КриптоПро не видит рутокен» и «криптопро не видит серт налоговой» становятся одной темой,
 * а соседние («не видит серт в 1С») — нет.
 */
function deepSimilar(deep) {
    const cache = new Map();
    const vec = (c) => {
        let v = cache.get(c.key);
        if (v === undefined) cache.set(c.key, (v = deep.embed(c.text || '')));
        return v;
    };
    return (a, b) => {
        const x = vec(a);
        const y = vec(b);
        return x && y ? deep.cos(x, y) - 0.35 : 0;
    };
}

/** Текст материала для нейросетевой модели: название и начало текста. */
const neuralMaterialText = (m) => `${m.title || ''}\n${String(m.text || '').slice(0, 1200)}`.trim();

/**
 * Подключить нейросетевую модель смысла предложений к собранным знаниям: векторы материалов,
 * симптомов графа и вопросов из переписок (в фоновом потоке, с кэшем — второй раз мгновенно).
 * Знания работают и до окончания: подсказки по смыслу появляются, когда векторы готовы.
 * @param {ReturnType<typeof buildKnowledge> extends Promise<infer K> ? K : never} k
 * @param {ReturnType<typeof import('./novice-neural.js').createNeuralEngine>} engine
 * @param {{ onProgress?: (p:{step:string, done:number, total:number})=>void,
 *   isStale?: ()=>boolean }} [opts] isStale — знания пересобраны, работа не нужна
 * @returns {Promise<boolean>} true — подключена
 */
export async function attachNeural(k, engine, opts = {}) {
    const info = await engine.status();
    if (!info || !k) return false;
    const stale = () => opts.isStale?.() === true;
    const matKeys = k.materials.docs.map((d) => d.id).filter((key) => k.byKey.get(key)?.text);
    const caseKeys = [];
    for (const [key, c] of k.byKey) {
        if ((c.kind !== 'colleague' && c.kind !== 'dialog') || !c.answer || c.ok === false)
            continue;
        if (String(c.text || '').length < 20) continue;
        caseKeys.push(key);
    }
    if (info.builtin) return attachBuiltin(k, engine, { info, matKeys, caseKeys, stale, opts });
    // Сначала симптомы графа (короткие, читаются за секунды и нужны плану диагностики), затем
    // материалы, затем переписки; каждая часть работает сразу, как готова.
    const parts = [
        {
            name: 'graph',
            step: 'симптомы ошибок',
            keys: (k.graph?.nodes || []).map((n) => n.id),
            text: (id) => k.graph.nodes[id].symptom,
        },
        {
            name: 'mat',
            step: 'материалы базы',
            keys: matKeys,
            text: (key) => neuralMaterialText(k.byKey.get(key)),
        },
        {
            name: 'cases',
            step: 'вопросы из переписок',
            keys: caseKeys,
            text: (key) => k.byKey.get(key).text,
        },
    ];
    const total = parts.reduce((a, p) => a + p.keys.length, 0);
    let done = 0;
    const out = {};
    for (const p of parts) {
        if (stale()) return false;
        const vecs = await engine.embed(p.keys.map(p.text), {
            cache: true,
            onProgress: (x) => opts.onProgress?.({ step: p.step, done: done + x.done, total }),
        });
        done += p.keys.length;
        opts.onProgress?.({ step: p.step, done, total });
        if (stale()) return false;
        out[p.name] = {
            keys: p.keys,
            vecs,
            pos: new Map(p.keys.map((key, i) => [key, i])),
            cut: calibrate(vecs),
        };
        if (p.name === 'mat' && out.graph && opts.adapter !== false) {
            const tuned = await tuneNeural(k, out, { isStale: stale, info });
            if (stale()) return false;
            if (tuned) {
                out.mat = tuned.mat;
                out.graph = tuned.graph;
            }
        }
        // Готовая часть подключается сразу: подсказки по смыслу не ждут всей базы.
        k.neural = {
            info,
            mat: out.mat || null,
            graph: out.graph || null,
            cases: out.cases || null,
            cut: { graph: out.graph?.cut },
            partial: p !== parts[parts.length - 1],
            tune: out.tune || null,
        };
        opts.onPart?.(p.name);
    }
    return !stale();
}

/**
 * Порог «тот же вопрос» для встроенной нейросети: на реальных переписках ниже 0,5 — вопросы с
 * общими словами («отправляли», «ошибка»), но о другом.
 */
const questionCut = (cut) => ({ ...cut, q998: Math.max(cut.q998, 0.5) });

/** Вопросов из переписок, по которым считается фон вопросов (вместе с симптомами). */
const QUERY_SAMPLE = 400;

/**
 * Встроенная нейросеть: материалы читаются отрывками, из всех векторов вычитается фон базы
 * (novice-passages.js), вопросы и тексты — со своими приставками (kind). Порядок прежний: симптомы,
 * материалы, переписки; каждая часть работает сразу, как готова.
 */
async function attachBuiltin(k, engine, { info, matKeys, caseKeys, stale, opts }) {
    const nodes = k.graph?.nodes || [];
    const step = Math.max(1, Math.floor(caseKeys.length / QUERY_SAMPLE));
    const sample = caseKeys.filter((_, i) => i % step === 0).slice(0, QUERY_SAMPLE);
    const caseText = (key) => spellOutSlang(k.byKey.get(key).text);
    const own = [];
    const texts = [];
    matKeys.forEach((key, i) => {
        const m = k.byKey.get(key);
        const title = String(m.title || '').trim();
        const parts = splitPassages(m.text);
        texts.push(title || parts[0] || '');
        own.push(i);
        for (const p of parts) {
            texts.push(`${title}\n${p}`.trim());
            own.push(i);
        }
    });
    const total = sample.length + nodes.length + texts.length + caseKeys.length;
    let done = 0;
    const read = async (list, name, kind) => {
        const vecs = await engine.embed(list, {
            cache: true,
            kind,
            onProgress: (x) => opts.onProgress?.({ step: name, done: done + x.done, total }),
        });
        done += list.length;
        opts.onProgress?.({ step: name, done, total });
        return vecs;
    };
    const asked = await read(sample.map(caseText), 'симптомы ошибок', 'query');
    if (stale()) return false;
    const symptoms = await read(
        nodes.map((n) => n.symptom),
        'симптомы ошибок',
        'query',
    );
    if (stale()) return false;
    const bg = { query: meanVector([...asked, ...symptoms]), mean: null, dirs: [] };
    const publish = (part, partial) => {
        k.neural = { ...(k.neural || {}), info, bg, partial, tune: null };
        opts.onPart?.(part);
    };
    /** Набор «вопрос — вопрос»: симптомы и вопросы из переписок. */
    const questions = (keys, vecs) => {
        const clean = vecs.map((v) => withoutBackground(v, bg.query));
        return {
            keys,
            vecs: clean,
            pos: new Map(keys.map((key, i) => [key, i])),
            cut: questionCut(calibrate(clean)),
            bg,
        };
    };
    const graph = questions(
        nodes.map((n) => n.id),
        symptoms,
    );
    k.neural = { mat: null, cases: null, graph, cut: { graph: graph.cut } };
    publish('graph', true);
    const vecs = await read(texts, 'материалы базы', 'passage');
    if (stale()) return false;
    Object.assign(bg, backgroundOf(vecs) || {});
    k.neural.mat = Object.assign(passageSet(matKeys, own, vecs, bg), { bg });
    publish('mat', true);
    const cases = await read(caseKeys.map(caseText), 'вопросы из переписок', 'query');
    if (stale()) return false;
    k.neural.cases = questions(caseKeys, cases);
    publish('cases', false);
    return true;
}

/** Текст заметок для вектора: встроенная нейросеть читает сокращения полными словами. */
export const neuralInput = (text, info) => (info?.builtin ? spellOutSlang(text) : text);

/** Источники симптомов, у которых есть своя статья в базе (не переписки). */
const TUNE_KINDS = new Set(['kb', 'bookmark', 'tip', 'notice', 'reglament', 'algorithm', 'pdf']);

/**
 * Дообучить слой поверх нейросети на парах «симптом ошибки → статья, где он описан» (оба
 * вектора уже посчитаны). Слой включается, только если на отложенной пятой части пар статья
 * находится лучше (novice-adapter.js). На реальной базе с векторами модели приложения: своя
 * статья среди первых 10 из 3 208 материалов — 44–51 % → 57–59 % на симптомах вне обучения;
 * на обращениях — небольшой плюс (из 120: 10 выдач лучше, 7 хуже). Пары «вопрос → ответ» из
 * переписок точность снижали — они не используются.
 * @returns {Promise<null|{mat:object, graph:object}>}
 */
async function tuneNeural(k, out, { isStale, info } = {}) {
    const pairs = [];
    const nodes = k.graph?.nodes || [];
    for (let i = 0; i < out.graph.keys.length; i++) {
        const n = nodes[out.graph.keys[i]];
        if (!n || !TUNE_KINDS.has(n.src?.kind)) continue;
        const j = out.mat.pos.get(n.src.key);
        if (j === undefined || !out.graph.vecs[i] || !out.mat.vecs[j]) continue;
        pairs.push([out.graph.vecs[i], out.mat.vecs[j]]);
    }
    // Половина выученной поправки: на реальных обращениях полный слой переставлял первые
    // материалы в 86 из 120 (часто без пользы), половинный — в 51, и на отложенных парах
    // «симптом → статья» он не хуже полного (77 % → 87 % против 85 %).
    const res = await trainAdapter(pairs, { isStale, strength: 0.5, ...(k.tuneOptions || {}) });
    out.tune = { pairs: pairs.length, before: res.before, after: res.after, on: !!res.adapter };
    let adapter = res.adapter;
    // Свой слой не включился (мало пар или не помог) — слой из профиля обучения для той же
    // модели, если на своих парах он находит статью чаще, чем без него.
    const imported = !adapter && !isStale?.() ? adapterFor(k.profile, info) : null;
    if (imported) {
        const chk = checkAdapter(imported, pairs);
        out.tune.profile = chk;
        if (chk.on) {
            adapter = imported;
            out.tune = { ...out.tune, before: chk.before, after: chk.after, on: true };
        }
    }
    out.tune.source = adapter ? (adapter === imported ? 'profile' : 'own') : '';
    if (!adapter || isStale?.()) return null;
    const set = async (x) => {
        const vecs = await adaptAllAsync(adapter, x.vecs, { isStale });
        return vecs && { ...x, vecs, cut: calibrate(vecs), adapter };
    };
    const mat = await set(out.mat);
    const graph = mat && (await set(out.graph));
    return graph ? { mat, graph } : null;
}

/**
 * Близость вектора заметок к набору векторов нейросетевой модели: of(ключ) — 0…1 выше
 * 90-го процентиля случайных пар (0 — не ближе обычного), top(n) — ближайшие ключи.
 */
function neuralScores(set, nq) {
    nq = queryFor(set, nq);
    if (set.own) {
        const raw = passageScores(set, nq);
        return {
            raw,
            of(key) {
                const i = set.pos.get(key);
                return i === undefined ? 0 : passageScale(raw[i]);
            },
            top(n, min = PASSAGE_SCALE.candidate) {
                return topIndices(raw, n, raw.length)
                    .filter((i) => raw[i] >= min)
                    .map((i) => set.keys[i]);
            },
        };
    }
    const raw = new Float32Array(set.keys.length);
    for (let i = 0; i < raw.length; i++) raw[i] = dotVec(nq, set.vecs[i]);
    const lo = set.cut.q90;
    const span = Math.max(0.05, 1 - lo);
    return {
        raw,
        of(key) {
            const i = set.pos.get(key);
            return i === undefined ? 0 : Math.max(0, (raw[i] - lo) / span);
        },
        top(n, min = set.cut.q99) {
            return [...raw.keys()]
                .filter((i) => raw[i] >= min)
                .sort((a, b) => raw[b] - raw[a])
                .slice(0, n)
                .map((i) => set.keys[i]);
        },
    };
}

/** Вектор заметок для набора: через дообученный слой, если векторы набора прошли через него. */
const adaptedQueries = new WeakMap();
const cleanQueries = new WeakMap();
function queryFor(set, nq) {
    if (set?.bg && nq) {
        // Встроенная нейросеть: вектор заметок без фона — свой для отрывков и для вопросов.
        const { bg } = set;
        let c = cleanQueries.get(nq);
        if (!c || c.bg !== bg || c.mean !== bg.mean)
            cleanQueries.set(
                nq,
                (c = {
                    bg,
                    mean: bg.mean,
                    passage: withoutBackground(nq, bg.query, bg.dirs),
                    question: withoutBackground(nq, bg.query),
                }),
            );
        return set.own ? c.passage : c.question;
    }
    if (!set?.adapter || !nq) return nq;
    let v = adaptedQueries.get(nq);
    if (!v || v.ad !== set.adapter) {
        v = { ad: set.adapter, vec: adapt(set.adapter, nq) };
        adaptedQueries.set(nq, v);
    }
    return v.vec;
}

/** Материалы по смыслу (без глубокой модели): ближайшие сильнее 99-го процентиля. */
function neuralMaterialHits(k, nq, learning, topicId, hits) {
    if (!k.neural?.mat) return;
    const nn = neuralScores(k.neural.mat, nq);
    for (const key of nn.top(8)) {
        const m = k.byKey.get(key);
        if (!m || isRejected(learning, 'material', key, topicId)) continue;
        const score = (0.4 + 0.6 * nn.of(key)) * (KIND_WEIGHT[m.kind] || 1) * (m.boost || 1);
        const prev = hits.get(key);
        // Ближе 99-го процентиля своей шкалы нейросетевой модели — сильная смысловая опора.
        const neural = Math.max(0.6, nn.of(key));
        if (!prev) hits.set(key, { ...m, score, why: ['по смыслу'], own: score, neural });
        else if (prev.score < score)
            hits.set(key, { ...prev, score, why: [...(prev.why || []), 'по смыслу'], neural });
    }
}

/** Пороги близости векторов глубокой модели для графа (по реальным обращениям). */
const DEEP_GRAPH_CUT = Object.freeze({ alone: Infinity, support: 0.78 });

/** Скалярное произведение (векторы нормированы — косинус); нет вектора — 0. */
function dotVec(a, b) {
    if (!a || !b) return 0;
    let d = 0;
    for (let j = 0; j < a.length; j++) d += a[j] * b[j];
    return d;
}

/**
 * Вектор заметок от нейросетевой модели: считается в фоновом потоке, поэтому приходит в ctx
 * готовым ({ text, vec }). Годится, только если посчитан для этих же заметок.
 */
function neuralQuery(k, notes, ctx) {
    const q = ctx.neuralQuery;
    if (!k.neural || !q?.vec || q.text !== neuralText(notes)) return null;
    return q.vec;
}

/** Текст заметок, по которому считается вектор нейросетевой модели (хвост — свежее). */
export const neuralText = (notes) => focusText(notes, 1500);

/**
 * Смысловые векторы материалов (глубокая модель): название отдельно и название с текстом,
 * основы слов названия — для «покрытия названия» запросом.
 */
async function buildDense(index, list, deep, expand, memoOf = (m, make) => make(), ivfOpts = {}) {
    const byKey = new Map(list.map((m) => [m.key, m]));
    const keys = index.docs.map((d) => d.id);
    const K = deep.dim;
    const t = new Float32Array(keys.length * K);
    const b = new Float32Array(keys.length * K);
    const titleStems = new Array(keys.length);
    const tick = slicer();
    for (let i = 0; i < keys.length; i++) {
        await tick();
        const m = byKey.get(keys[i]);
        if (!m) {
            titleStems[i] = [];
            continue;
        }
        const v = memoOf(m, () => ({
            vt: deep.embed(m.title || ''),
            vb: deep.embed(`${m.title || ''}\n${m.text || ''}`),
            ts: [...new Set(prepareText(expand(m.title || '')).stems.filter((x) => x.length > 2))],
        }));
        if (v.vt) t.set(v.vt, i * K);
        if (v.vb) b.set(v.vb, i * K);
        // Память сборки ссылается на итоговые массивы, а не держит вторую копию векторов.
        if (v.vt) v.vt = t.subarray(i * K, (i + 1) * K);
        if (v.vb) v.vb = b.subarray(i * K, (i + 1) * K);
        titleStems[i] = v.ts;
    }
    const weigher = termWeigher(deep, (st) => (index.df.get(st) || 0) / (index.N || 1));
    // Большая база — приближённый поиск по группам векторов (novice-ivf.js); центры прошлой
    // сборки — начальные (дообучение вместо обучения с нуля).
    const n = keys.length;
    const ivf =
        n >= (ivfOpts.min ?? IVF_MIN)
            ? {
                  t: await buildIvf(t, n, K, { tick, init: ivfOpts.prev?.t?.C }),
                  b: await buildIvf(b, n, K, { tick, init: ivfOpts.prev?.b?.C }),
              }
            : null;
    return { keys, K, t, b, titleStems, weigher, ivf, pos: new Map(keys.map((x, i) => [x, i])) };
}

/**
 * Веса гибридного ранжирования. Подобраны по ручной разметке 100 реальных запросов
 * (обращения и вопросы из рабочих чатов) с перекрёстной проверкой: nDCG@5 33,5 → 48,2,
 * точность первой подсказки 41 → 52 %. Смысловые признаки учитываются выше порога d0.
 */
const HYBRID = Object.freeze({
    bm: 0.75,
    bmw: 1,
    dt: 2,
    db: 1,
    tcov: 0.5,
    art: 1,
    ph: 0.5,
    tp: 0.3,
    d0: 0.25,
    old: 0.85,
    // Нейросетевая близость (0…1 выше 90-го процентиля случайных пар базы): по весу — как
    // близость к названию у глубокой модели.
    nn: 2,
    // Устойчивые выражения заметок в материале (доля их веса).
    term: 0.5,
});
/** Вес доли названия, которая есть в обращении, в порядке показанных материалов (advise). */
const TITLE_FOCUS = 1.5;
/** Масштаб гибридного балла относительно поиска по словам (для голосов и отзывов). */
const HYBRID_SCALE = 3;
/** Встроенная нейросеть весомее загруженной: шкала отрывков точнее (замер в novice-passages.js). */
const BUILTIN_NN = 1.5;

/**
 * Гибридное ранжирование материалов: поиск по ключевым словам, поиск по всему тексту с весами
 * слов из переписок, смысловая близость к названию и к тексту, покрытие названия, совпадение
 * названия целиком и тема обращения.
 */
/**
 * Точный канал кодов ошибок: материалы, где встречается тот же код, что в обращении, попадают
 * в кандидаты даже при слабом совпадении остальных слов (код — самый точный признак проблемы).
 * Коды, встречающиеся в слишком многих материалах (не различают проблемы), пропускаются.
 */
function codeCandidates(k, text) {
    if (!k.facets) return [];
    if (!k.byCode) {
        k.byCode = new Map();
        for (const [key, f] of k.facets)
            for (const c of f.codes || []) {
                let list = k.byCode.get(c);
                if (!list) k.byCode.set(c, (list = []));
                list.push(key);
            }
    }
    const out = [];
    for (const c of codesOf(text)) {
        const list = k.byCode.get(c);
        if (list && list.length <= 12) out.push(...list);
    }
    return out.slice(0, 24);
}

export function hybridRows(
    k,
    notes,
    expanded,
    { learning, topicId, top, evidence, qv, nq, fit, query },
) {
    const { dense, materials: index } = k;
    // Совпадение устойчивых выражений заметок с материалами (novice-terminology.js).
    const tm = termMatches(query || notes, k.terms, k.termIndex);
    const lexical = (query, weights) => {
        const out = new Map();
        if (!query.trim()) return out;
        const res = index.search(query, {
            limit: 60,
            match: 'some',
            strict: STRICT_SEARCH,
            ...(weights ? { weights } : {}),
        });
        const best = res.hits[0]?.score || 1;
        for (const h of res.hits) out.set(h.id, { v: h.score / best, why: h.why || [] });
        return out;
    };
    const f1 = lexical(keyQuery(index, expanded));
    // Коды и тексты ошибок из начала длинных заметок при обрезке не теряются.
    const tail = focusText(expanded, 1200);
    const weights = new Map();
    for (const st of prepareText(tail).stems) weights.set(st, dense.weigher(st));
    const f2 = lexical(tail, weights);
    const ph = new Map();
    if (k.titlePhrases?.size && notes.length >= 15) {
        const s = phraseOf(notes);
        for (const [title, key] of k.titlePhrases)
            if (s.includes(title)) ph.set(key, title.trim().split(' ').length);
    }
    const tp = new Map();
    if (topicId && top)
        for (const [key, x] of lexical(`${top.label} ${evidence.join(' ')}`))
            if (tp.size < 20) tp.set(key, x.v * top.p);
    // Смысловая близость к материалам: на обычной базе — ко всем (точно), на большой — к
    // материалам из ближайших групп векторов (IVF); у кандидатов других каналов она досчитывается
    // точно.
    const n = dense.keys.length;
    const K = dense.K;
    const ct = new Float32Array(n);
    const cb = new Float32Array(n);
    const pos = dense.pos || new Map(dense.keys.map((key, i) => [key, i]));
    const done = dense.ivf && qv ? new Uint8Array(n) : null;
    const sim = (i) => {
        let a = 0;
        let c = 0;
        const o = i * K;
        for (let j = 0; j < K; j++) {
            a += qv[j] * dense.t[o + j];
            c += qv[j] * dense.b[o + j];
        }
        ct[i] = a;
        cb[i] = c;
        if (done) done[i] = 1;
    };
    let probeT = null;
    let probeB = null;
    if (qv && dense.ivf) {
        probeT = ivfCandidates(dense.ivf.t, qv);
        probeB = ivfCandidates(dense.ivf.b, qv);
        for (const i of probeT) if (!done[i]) sim(i);
        for (const i of probeB) if (!done[i]) sim(i);
    } else if (qv) for (let i = 0; i < n; i++) sim(i);
    // Лучшие 40 без сортировки всех материалов (тот же порядок, что у полной сортировки).
    const topBy = (arr, ids) => (qv ? topIndices(arr, 40, n, ids).map((i) => dense.keys[i]) : []);
    // Нейросетевая модель: близость заметок к каждому материалу (по своей шкале модели).
    const nn = nq && k.neural.mat ? neuralScores(k.neural.mat, nq) : null;
    const cand = new Set([
        ...[...f1.keys()].slice(0, 40),
        ...[...f2.keys()].slice(0, 40),
        ...ph.keys(),
        ...tp.keys(),
        ...topBy(ct, probeT),
        ...topBy(cb, probeB),
        ...(nn ? nn.top(30) : []),
        ...[...tm]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 20)
            .map(([key]) => key),
        ...codeCandidates(k, query || notes),
    ]);
    const qset = prepareText(expanded).stemSet;
    const docOf = (m) =>
        m.kind === 'kb' || m.kind === 'pdf'
            ? `${m.kind}:${String(m.key).split(':')[1].split('#')[0]}`
            : m.key;
    const rows = [];
    const art = new Map();
    for (const key of cand) {
        const m = k.byKey.get(key);
        const i = pos.get(key);
        if (!m || i === undefined || isRejected(learning, 'material', key, topicId)) continue;
        if (done && !done[i]) sim(i);
        const dt = ct[i];
        const db = cb[i];
        const doc = docOf(m);
        art.set(doc, Math.max(art.get(doc) || 0, (dt + db) / 2));
        let a = 0;
        let b = 0;
        for (const st of dense.titleStems[i]) {
            const w = index.idf(st);
            b += w;
            if (qset.has(st)) a += w;
        }
        rows.push({ m, key, doc, dt, db, tcov: b ? a / b : 0, nn: nn ? nn.of(key) : 0 });
    }
    const W = HYBRID;
    for (const r of rows) {
        // Признаки ранжирования (novice-reranker.js): по ним считается и ручной балл, и
        // обученный по своим данным.
        r.x = {
            bm: f1.get(r.key)?.v || 0,
            bmw: f2.get(r.key)?.v || 0,
            tcov: r.tcov,
            ph: Math.min(1, (ph.get(r.key) || 0) / 3),
            tp: tp.get(r.key) || 0,
            term: tm.get(r.key) || 0,
            dt: Math.max(0, r.dt - W.d0),
            db: Math.max(0, r.db - W.d0),
            art: Math.max(0, (art.get(r.doc) || 0) - W.d0),
            nn: r.nn * (k.neural?.mat?.own ? BUILTIN_NN : 1),
        };
        const old =
            /^OLD\b/.test(r.m.title || '') || r.m.validity?.status === 'historical' ? W.old : 1;
        r.ap = fit ? fit(r.m) : null;
        r.mult = old * (r.ap ? r.ap.factor : 1) * (r.m.boost || 1) * freshness(r.m);
        r.why = [...(f2.get(r.key)?.why || f1.get(r.key)?.why || [])];
        if (ph.has(r.key)) r.why.push('название');
    }
    return rows;
}

/** Признаки, которые относятся к смыслу (для объяснения «по смыслу»). */
const DENSE_FEATURES = ['dt', 'db', 'art', 'nn'];

/**
 * Гибридное ранжирование материалов: поиск по ключевым словам, поиск по всему тексту с весами
 * слов из переписок, смысловая близость к названию и к тексту, покрытие названия, совпадение
 * названия целиком, тема обращения и устойчивые выражения. Веса — обученные по своим данным
 * (k.ranker, если обучение дало прирост на отложенной проверке) или ручные (HYBRID).
 */
function hybridHits(k, notes, expanded, opts, hits) {
    const { learning, topicId } = opts;
    const rows = hybridRows(k, notes, expanded, opts);
    const w = k.ranker?.used ? k.ranker.w : HYBRID;
    for (const r of rows) {
        let lexPart = 0;
        let densePart = 0;
        for (const f of RANK_FEATURES) {
            const v = (w[f] || 0) * r.x[f];
            if (DENSE_FEATURES.includes(f)) densePart += v;
            else lexPart += v;
        }
        const score =
            (lexPart + densePart) * r.mult +
            0.15 * HYBRID_SCALE * feedbackBoost(learning, 'material', r.key, topicId);
        if (score <= 0) continue;
        const why = r.why;
        if (densePart > 0.3 && densePart >= lexPart) why.push('по смыслу');
        if (r.ap?.matches.length) why.push(...r.ap.matches);
        hits.set(r.key, {
            ...r.m,
            score,
            // Смысловая близость к заметкам (косинус, без нормировки по выдаче).
            sem: Math.max(r.dt, r.db),
            ...(r.nn > 0 ? { neural: r.nn } : {}),
            why,
            ...(r.ap?.reasons.length ? { mismatch: r.ap.reasons } : {}),
        });
    }
}

/** Служебное в названии: пометка старой статьи и номер части — не слова темы. */
const TITLE_SERVICE = /(?<![\p{L}\d])OLD(?![\p{L}\d])|\((?:ч\. ?)?\d+(?:\/\d+)?\)/gu;

/** Слова названия, которые есть в обращении: их доля и сумма (по весу редкости). */
function titleOverlap(k, rawTitle, noteStems) {
    const title = String(rawTitle || '').replace(TITLE_SERVICE, ' ');
    let all = 0;
    let mass = 0;
    for (const st of new Set(stems(k.expand ? k.expand(title) : title))) {
        if (st.length <= 2) continue;
        const w = k.materials.idf(st) || 0;
        all += w;
        if (noteStems.has(st)) mass += w;
    }
    return { share: all ? mass / all : 0, mass };
}

/** Доля слов названия материала (по весу редкости), которые есть в обращении. */
const titleShare = (k, title, noteStems) => titleOverlap(k, title, noteStems).share;

/** Документ материала: фрагменты одного PDF или одной статьи базы — один документ. */
const materialDoc = (m) => {
    const key = String(m.key);
    // Шаг алгоритма — часть алгоритма: «step:раздел:id:n» → «alg:раздел:id».
    if (key.startsWith('step:')) return `alg:${key.split(':').slice(1, 3).join(':')}`;
    if (m.kind === 'kb' || m.kind === 'pdf') return `${m.kind}:${key.split(':')[1].split('#')[0]}`;
    return key;
};

const contentStems = (text) => new Set(stems(String(text || '')).filter((x) => x.length > 2));

/** Сходство множеств основ: косинус. */
function stemSim(a, b) {
    if (!a.size || !b.size) return 0;
    let common = 0;
    for (const x of a) if (b.has(x)) common++;
    return common / Math.sqrt(a.size * b.size);
}

/**
 * Материалы без отвергнутых в этом обращении (relevance feedback, Rocchio): отвергнутое 👎
 * в звонке убирается, другие фрагменты того же документа и материалы с почти тем же
 * названием опускаются, отказ по похожему прошлому обращению — опускает или скрывает.
 * Список отсортирован; best — лучший балл до отказов (порог для замены).
 */
function notHereMaterials(k, list, exclude, dislikes) {
    list.sort((a, b) => b.score - a.score);
    const best = list.find((m) => m.kind !== 'quiz')?.score || 0;
    const rejected = [];
    for (const id of exclude) {
        if (!id.startsWith('material|')) continue;
        const m = k.byKey.get(id.slice('material|'.length));
        if (m) rejected.push({ doc: materialDoc(m), title: contentStems(m.title) });
    }
    // Есть отвергнутое (в звонке или в том же обращении раньше) — ищем замену.
    const replacing =
        rejected.length > 0 || list.some((m) => dislikedHere(dislikes.get(`material|${m.key}`)));
    const out = [];
    for (const m of list) {
        const id = `material|${m.key}`;
        const d = dislikes.get(id) || 0;
        if (exclude.has(id) || dislikedHere(d)) continue;
        let f = Math.exp(dislikePenalty(d) / 3);
        if (replacing) {
            const doc = materialDoc(m);
            const title = contentStems(m.title);
            for (const r of rejected)
                if (r.doc === doc) f = Math.min(f, 0.5);
                else if (stemSim(r.title, title) >= 0.6) f = Math.min(f, 0.65);
            // Замена отвергнутому должна совпадать со словами обращения: найденное по
            // названию темы — общий материал темы, а не ответ на этот вопрос.
            if (typeof m.own === 'number' && m.own < m.score)
                f = Math.min(f, Math.max(m.own, 0.3 * m.score) / m.score);
        }
        out.push(f < 1 ? { ...m, score: m.score * f } : m);
    }
    out.sort((a, b) => b.score - a.score);
    out.best = best;
    return out;
}

/** Основы текстов ответов, отвергнутых в этом звонке (похожие случаи и ответы). */
function rejectedTexts(k, exclude, kinds) {
    const out = [];
    for (const id of exclude) {
        const [kind, ...rest] = id.split('|');
        if (!kinds.includes(kind)) continue;
        const c = k.byKey.get(rest.join('|'));
        if (c) out.push(contentStems(c.answer || c.title || c.text));
    }
    return out;
}

/** Почти тот же ответ, что отвергнутый: другая запись с тем же текстом. */
const nearAny = (text, sets) => {
    if (!sets.length) return false;
    const mine = contentStems(text);
    return sets.some((s) => stemSim(mine, s) >= 0.7);
};

/** Минимальная сумма редкости общих слов обращения и вопроса из переписки. */
const ANSWER_ANCHOR = 4;
/** Реплика, которая продолжает чужой разговор и без него непонятна. */
const CONTEXT_RE =
    /^\s*(?:так|а|ну|он|она|они|оно|это|этот|эта|там|тут|тогда|да|нет|разобрал\p{L}*|понял\p{L}*|ок|ага|угу)[\s,.!?)]/iu;

/** Болтовня, смех, ругань и отметки ошибок — такой ответ не подсказывается. */
const CHATTER_RE =
    /(?<![\p{L}])(?:лол|кек|ору|ржу|а?х[ах]{3,}|жесть|капец|пипец|блин)(?![\p{L}])|❌|\[ошибка\]|\){2,}/iu;

/**
 * Полезность ответа из переписки: 0 — не подсказывать (короткий, ругань, болтовня), иначе
 * доля рабочих слов (встречаются в материалах базы), с штрафом за перечень ссылок.
 */
export function answerQuality(text, index) {
    const t = String(text || '');
    if (t.length < 25 || isProfane(t) || CHATTER_RE.test(t)) return 0;
    const st = prepareText(t).stems.filter((x) => x.length > 2);
    if (st.length < 4) return 0;
    const work = st.filter((x) => (index.df.get(x) || 0) >= 3).length / st.length;
    const urls = (t.match(/https?:\/\//g) || []).length;
    return Math.min(1, work * 1.6) * (urls > 1 ? 0.5 : 1);
}

/** Нормализованный текст ответа — для подсчёта, сколько раз он дан на разные вопросы. */
const answerKey = (t) =>
    fold(t)
        .replace(/[^\p{L}\d]+/gu, ' ')
        .trim()
        .slice(0, 160);

/**
 * Качество ответа по нескольким измерениям, а не одним признаком «ответил наставник»:
 * - предметность (доля рабочих слов базы, answerQuality);
 * - конкретность действия (что сделать) или точной детали (код, путь, раздел в кавычках);
 * - проверка делом («помогло» после ответа) — самый сильный признак;
 * - авторитет (наставник) — добавляет доверия, но не гарантирует пользу ответа;
 * - шаблонность: один и тот же ответ на много разных вопросов («перезагрузите») — общий
 *   совет, редкий подтверждённый ответ ценнее.
 * @param {{answer:string, mentor?:boolean, ok?:boolean}} c
 * @param {number} [repeats] сколько раз этот же ответ дан на разные вопросы
 * @returns {{quality:number, dims:{specific:number, actionable:boolean, confirmed:boolean,
 *   authority:boolean, generic:boolean, guess:boolean}}}
 */
export function answerProfile(c, index, repeats = 1) {
    const text = String(c.answer || '');
    const specific = answerQuality(text, index);
    const actionable =
        isAction(text) || errorCodes(text).length > 0 || /[«"][^«»"]{3,60}[»"]/u.test(text);
    const confirmed = c.ok === true;
    const authority = !!c.mentor;
    const generic = repeats >= 3;
    let q = specific;
    if (actionable) q += 0.15;
    if (authority) q += 0.25;
    if (confirmed) q += 0.4;
    q = Math.min(1, q);
    // «Возможно, …» без подтверждения: догадка коллеги уступает проверенному совету.
    const guess = !!c.guess && !confirmed;
    if (guess) q *= 0.7;
    if (generic) q *= confirmed ? 0.9 : 0.75;
    // Ответ наставника или проверенный делом не отбрасывается из-за краткости («да, нужно
    // переотправить»), но и не получает высшую оценку автоматически.
    if (authority || confirmed) q = Math.max(q, 0.45);
    return {
        quality: q,
        dims: { specific, actionable, confirmed, authority, generic, guess },
    };
}

/** Векторы вопросов и ответов из переписок (только годные ответы). */
/**
 * Исходный вектор из памяти инкрементальной сборки: сам вектор или ссылка на итог прошлой
 * сборки ответов (центрированный вектор, его длина до нормировки и среднее). Ссылка не
 * дублирует векторы в памяти: итоговые массивы и так держит сборка.
 */
function rawVector(v) {
    if (!v || v instanceof Float32Array || Array.isArray(v)) return v;
    const { res, i, field } = v;
    const K = res.K;
    const c = field === 'q' ? res.q : res.a;
    const mu = field === 'q' ? res.muQ : res.muA;
    const n = (field === 'q' ? res.nq : res.na)[i];
    const out = new Float32Array(K);
    for (let j = 0; j < K; j++) out[j] = c[i * K + j] * n + mu[j];
    return out;
}

async function buildAnswers(
    list,
    deep,
    index,
    embed = (t) => deep.embed(t),
    remember = null,
    ivfOpts = {},
) {
    const K = deep.dim;
    const items = [];
    const tick = slicer();
    const repeats = new Map();
    for (const c of list)
        if (c.answer) {
            await tick();
            const key = answerKey(c.answer);
            if (key.length >= 8) repeats.set(key, (repeats.get(key) || 0) + 1);
        }
    for (const c of list) {
        if ((c.kind !== 'dialog' && c.kind !== 'colleague') || !c.answer) continue;
        await tick();
        // «Не помогло» после ответа — не подсказывать; «помогло» — ответ проверен делом.
        if (c.ok === false) continue;
        const { quality } = answerProfile(c, index, repeats.get(answerKey(c.answer)) || 1);
        if (quality < 0.35) continue;
        // Короткий вопрос без контекста («а 1С его видит?») не сравнить с обращением.
        if (!c.mentor && String(c.text || '').length < 30) continue;
        const q = embed(c.text || c.title || '');
        const a = embed(c.answer);
        if (!q || !a) continue;
        items.push({ key: c.key, q, a, quality, qt: c.text || c.title || '', at: c.answer });
    }
    // Векторы центрируются (вычитается средний вектор): иначе длинные «обо всём» тексты похожи
    // на любой запрос и попадают в подсказки везде (hubness, Radovanović et al., 2010).
    const center = (field) => {
        const mu = new Float32Array(K);
        for (const x of items) for (let j = 0; j < K; j++) mu[j] += x[field][j] / items.length;
        const out = new Float32Array(items.length * K);
        // Длина вектора до нормировки — чтобы следующая сборка восстановила исходный вектор.
        const norms = new Float32Array(items.length);
        items.forEach((x, i) => {
            const c = centered(x[field], mu);
            out.set(c.v, i * K);
            norms[i] = c.n;
        });
        return { mu, out, norms };
    };
    const q = center('q');
    const a = center('a');
    const res = {
        K,
        keys: items.map((x) => x.key),
        quality: Float32Array.from(items, (x) => x.quality),
        q: q.out,
        a: a.out,
        muQ: q.mu,
        muA: a.mu,
        nq: q.norms,
        na: a.norms,
        // Большая база — приближённый поиск похожих вопросов (novice-ivf.js).
        ivf:
            items.length >= (ivfOpts.min ?? IVF_MIN)
                ? await buildIvf(q.out, items.length, K, { tick, init: ivfOpts.prev?.C })
                : null,
    };
    if (remember)
        items.forEach((x, i) => {
            remember(x.qt, { res, i, field: 'q' });
            remember(x.at, { res, i, field: 'a' });
        });
    return res;
}

/** Вектор минус среднее, нормированный; n — длина до нормировки. */
function centered(v, mu) {
    const out = new Float32Array(v.length);
    let n = 0;
    for (let j = 0; j < v.length; j++) {
        out[j] = v[j] - mu[j];
        n += out[j] * out[j];
    }
    n = Math.sqrt(n) || 1;
    for (let j = 0; j < v.length; j++) out[j] /= n;
    return { v: out, n };
}

/** Реплика продолжает чужой разговор («Так это…», «Разобрался, они…»): без него непонятна. */
export const continuesOtherTalk = (text) => CONTEXT_RE.test(String(text || ''));

/**
 * Ответы из переписок по смыслу: вопрос похож на обращение, ответ — о том же (близок и к
 * обращению, и к своему вопросу). Пороги — по центрированным векторам, подобраны на реальных
 * обращениях. Найденные по словам тоже проходят эту проверку.
 */
function smartAnswers(k, qv, lexical, notes = '', neural = new Set()) {
    const { K, keys, quality, q, a } = k.answers;
    const vq = centered(qv, k.answers.muQ).v;
    const va = centered(qv, k.answers.muA).v;
    const dot = (arr, i) => {
        let d = 0;
        const o = i * K;
        const v = arr === q ? vq : va;
        for (let j = 0; j < K; j++) d += v[j] * arr[o + j];
        return d;
    };
    const qa = (i) => {
        let d = 0;
        const o = i * K;
        for (let j = 0; j < K; j++) d += q[o + j] * a[o + j];
        return d;
    };
    const pos = k.answers.pos || (k.answers.pos = new Map(keys.map((x, i) => [x, i])));
    const out = new Map();
    const idx = k.materials;
    const mine = new Set(prepareText(notes).stems.filter((x) => x.length > 3));
    // «Якорь»: сумма редкости слов, общих у обращения и вопроса из переписки.
    const anchorOf = (text) => {
        let w = 0;
        for (const st of new Set(prepareText(text).stems))
            if (st.length > 3 && mine.has(st)) w += idx.idf(st) || 0;
        return w;
    };
    const consider = (i, need) => {
        const cq = dot(q, i);
        if (cq < need) return;
        if (dot(a, i) < 0.4 || qa(i) < 0.4) return;
        const c = k.byKey.get(keys[i]);
        if (!c) return;
        // Ответ коллеги без общих с обращением редких слов или продолжающий чужой разговор
        // («Так это…», «Разобрался, они…») не подсказывается: по ручной разметке ответов на
        // 40 реальных обращений доля полезного 13 → 21 %, лишних подсказок почти вдвое меньше.
        // Вопрос, близкий по смыслу по нейросетевой модели, не обязан совпадать словами.
        if (!c.mentor) {
            if (!neural.has(c.key) && anchorOf(c.text || '') < ANSWER_ANCHOR) return;
            if (continuesOtherTalk(c.text) || continuesOtherTalk(c.answer)) return;
        }
        const score = cq * (0.6 + 0.4 * quality[i]) * (c.ok ? 1.15 : 1);
        const prev = out.get(c.key);
        if (!prev || prev.score < score) out.set(c.key, { ...c, score });
    };
    // Большая база — только вопросы из ближайших групп (IVF, по возрастанию номера, как полный
    // проход); обычная — все.
    if (k.answers.ivf) for (const i of ivfCandidates(k.answers.ivf, vq)) consider(i, 0.6);
    else for (let i = 0; i < keys.length; i++) consider(i, 0.6);
    // Совпавшие по словам — с порогом чуть ниже: общие слова уже говорят в их пользу.
    for (const c of lexical) {
        const i = pos.get(c.key);
        if (i !== undefined) consider(i, neural.has(c.key) ? 0.4 : 0.5);
    }
    const seen = new Set();
    return [...out.values()]
        .sort((x, y) => y.score - x.score)
        .filter((c) => {
            const t = String(c.answer || '')
                .toLowerCase()
                .replace(/[^\p{L}\d]+/gu, ' ')
                .trim();
            if (seen.has(t)) return false;
            seen.add(t);
            return true;
        });
}

/** Ассоциации из действий специалиста: перестраиваются только при изменении списка. */
const learnedCache = new WeakMap();
function learnedAssoc(k, learning) {
    const list = learning?.assoc;
    if (!Array.isArray(list) || !list.length || !k.assocWeight) return null;
    const sig = `${list.length}|${list.reduce((a, x) => a + (x.t || 0) + x.w, 0)}`;
    const hit = learnedCache.get(list);
    if (hit && hit.sig === sig && hit.k === k) return hit.assoc;
    const assoc = buildAssoc(
        list.map((e) => ({ ...e, q: k.expand ? k.expand(e.q) : e.q })),
        k.assocWeight,
    );
    learnedCache.set(list, { sig, k, assoc });
    return assoc;
}

/**
 * Клиент по ИНН из заметок: прошлые обращения (новые сверху) и отметка «Чёрного списка».
 * @returns {null | {inn:string, count:number, items:Array<{date:string,text:string,href?:string}>, blacklisted:null|{name:string,href:string}}}
 */
export function clientContext(k, notes) {
    const inns = [...new Set(String(notes || '').match(/(?<!\d)(?:\d{12}|\d{10})(?!\d)/g) || [])];
    for (const inn of inns.reverse()) {
        const history = k.clients?.get(inn) || { total: 0, items: [] };
        const blacklisted = k.blacklist?.get(inn) || null;
        if (!history.total && !blacklisted) continue;
        const seen = new Set();
        const items = history.items
            .filter((x) => x.text && !seen.has(x.text) && seen.add(x.text))
            .slice(0, 5)
            .map((x) => ({
                date: x.date,
                text: x.text,
                href:
                    x.id !== undefined
                        ? buildAppLinkHref({
                              type: 'clientAnalyticsRecord',
                              section: 'clientAnalytics',
                              id: x.id,
                          })
                        : undefined,
            }));
        return { inn, count: history.total, items, blacklisted };
    }
    return null;
}
