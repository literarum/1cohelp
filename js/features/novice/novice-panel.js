'use strict';

/**
 * Панель «Помощник» режима новичка — инспектор справа, как в приложениях Apple:
 * не перекрывает работу, обновляется по ходу разговора (по заметкам «Информация по обращению»).
 *
 *  • Подсказки   — тема обращения и почему так решено, что спросить у клиента, материалы
 *                  из вашей базы, как отвечали раньше, похожие обращения, чек-лист;
 *  • Диагностика — вопросы клиенту по одному, самый полезный — первым; вероятности причин;
 *  • Ответ       — черновик ответа с автодополнением (Tab), «Обработать» в одном из тонов
 *                  с подсветкой правок, типовые фразы;
 *  • Обучение    — что выучено из базы, загрузка переписок, переобучение.
 */

import { WorkerUnavailable, callWorker, openWorker, runHeavy } from '../../services/background.js';
import { yieldToMain } from '../../utils/yield.js';
import { MIME, downloadFile } from '../../services/files.js';
import { copyToClipboard } from '../../utils/clipboard.js';
import { formatDate } from '../../utils/datetime.js';
import { formatBytes } from '../../utils/format.js';
import { pluralRu } from '../../utils/plural.js';
import { h, icon } from '../../ui/kit/dom.js';
import * as V from './novice-learn-view.js';
import { showAppConfirm } from '../../ui/app-confirm-modal.js';
import { ui } from '../../ui/kit/recipes.js';
import { notify } from '../../ui/kit/notify.js';
import {
    getAllFromIndexedDB,
    getFromIndexedDB,
    getStoreVersion,
    saveToIndexedDB,
} from '../../db/indexeddb.js';
import {
    buildKnowledge,
    advise,
    attachNeural,
    neuralInput,
    neuralText,
    KIND_LABELS,
    SOURCE_STORES,
    noticeAgeDays,
    NOTICE_STALE_DAYS,
} from './novice-knowledge.js';
import { caseChecklist } from './novice-diagnosis.js';
import {
    READY,
    REASK,
    SKIP,
    interviewQuestion,
    interviewSummary,
    likelyWord,
} from './novice-interview.js';
import { appealDislikes } from './novice-feedback.js';
import { attachPanelFrame } from './novice-panel-frame.js';
import {
    registerDockWindow,
    adoptWindow,
    releaseWindow,
    placeWindow,
    isFloating,
    minimizeModal,
    restoreModal,
} from '../../ui/modal-windows.js';
import { checkFacts, factIndexOf } from './novice-facts.js';
import { checkStatements, findContradictions, statementIndexOf } from './novice-claims.js';
import { dictionaryRow } from './novice-dictionary.js';
import { memoryLayers } from './novice-memory.js';
import { rewriteText, diffWords, TONES, BUILTIN_PHRASES, ruleKey } from './novice-rewrite.js';
import {
    appendDialogs,
    clearDialogs,
    loadDialogs,
    loadLearning,
    markHelpful,
    giveFeedback,
    resetFeedback,
    confirmTopic,
    confirmCause,
    updateLearning,
} from './novice-store.js';
import {
    completionStats,
    currentContour,
    KEEP_CHECK_MS,
    recordCompletion,
    sentenceAt,
} from './novice-lm-context.js';
import { clip } from './novice-text.js';
import { courseText } from './novice-trends.js';
import { adviceDelay, stabilize } from './novice-stability.js';
import {
    dislikeReason,
    learnFromRating,
    REASON_LABELS,
    strictnessSummary,
} from './novice-dislike.js';
import {
    addToCorpus,
    cacheRead,
    cacheRemove,
    cacheWrite,
    corpusFromChats,
    reviveDeep,
    scrubText,
    trainFromStore,
} from './novice-deep.js';
import { createNeuralEngine } from './novice-neural.js';
import {
    modelChip,
    modelKind,
    modelName,
    storageVerdict,
    weakerThanBuiltin,
} from './novice-model-info.js';
import {
    buildProfile,
    chooseLanguage,
    profileSummary,
    properNameStems,
    readProfile,
    serializeProfile,
} from './novice-profile.js';
import { answerQuestion } from './novice-answer.js';
import { answerCard, answerPlain, askField } from './novice-ask-view.js';
import { runSliced, runSync } from './novice-slice.js';
import { jsonBytes } from '../../utils/json-chunks.js';
import { APP_VERSION } from '../../app/app-version.js';
import { currentCall } from '../client-notes-calls.js';
import { formatPhone, routeCall, ROUTE_KIND_LABELS, ROUTES } from './novice-routing.js';
import { feedbackSummary, rejectedItems, trustedItems } from './novice-feedback.js';
import { readSetting, writeSetting } from '../../services/settings-store.js';
import { listenKeys, pushEscape } from '../../services/hotkeys.js';
import { escapeRegExp, fold } from '../../utils/text.js';

const ROUTES_LABEL = new Map(ROUTES.map((r) => [r.id, r.label]));

/**
 * Обученные модели между запусками (модель тем на реальной базе учится секунды): хранятся
 * в Cache Storage браузера — не в базе приложения, поэтому не попадают в резервные копии.
 * Ключ — отпечаток данных: изменилась база — модель обучится заново.
 */
const MODEL_CACHE = 'copilot-novice-models-v1';
const modelUrl = (name) => new URL(`./__novice-model/${name}.json`, location.href).href;
const persist = {
    async get(name) {
        if (typeof caches === 'undefined') return null;
        const res = await (await caches.open(MODEL_CACHE)).match(modelUrl(name));
        return res ? res.json() : null;
    },
    async set(name, key, data) {
        if (typeof caches === 'undefined') return;
        const body = new Blob(await jsonBytes({ key, data }));
        await (
            await caches.open(MODEL_CACHE)
        ).put(
            modelUrl(name),
            new Response(body, { headers: { 'content-type': 'application/json' } }),
        );
    },
};

/** Корпус и модель глубокого обучения (novice-deep.js) — там же, в Cache Storage. */
/** Профиль обучения из другого приложения (novice-profile.js) — там же. */
const PROFILE_URL = () => modelUrl('learning-profile');

const deepStore = () => ({
    name: MODEL_CACHE,
    corpusUrl: modelUrl('deep-corpus'),
    metaUrl: modelUrl('deep-corpus-meta'),
    modelUrl: modelUrl('deep-model'),
});

/**
 * Нейросетевая модель смысла предложений (novice-neural.js): файлы модели загружает
 * специалист, модель и векторы базы — в Cache Storage, считает фоновый поток.
 */
let neuralEngine = null;
const neural = () =>
    neuralEngine ||
    (neuralEngine = createNeuralEngine({
        name: MODEL_CACHE,
        modelUrl: new URL('./__novice-model/neural-model.bin', location.href).href,
        vecUrl: new URL('./__novice-model/neural-vectors.bin', location.href).href,
    }));

const deps = {
    persist,
    getAll: (s) => getAllFromIndexedDB(s),
    getOne: (s, k) => getFromIndexedDB(s, k),
    // Кэш текста PDF (preferences.novicePdfText) — извлечённый текст не разбирается повторно.
    save: (s, v) => saveToIndexedDB(s, v),
    onPdfProgress: (stage) => {
        state.stage = stage;
        syncStatus();
        if (state.tab === 'hints' || state.tab === 'learn') renderStage();
    },
};

/** Состояние помощника (одно на приложение). */
const state = {
    knowledge: null,
    /** Нейросетевая модель: знания, к которым подключается; вектор заметок; ход работы. */
    neuralFor: null,
    neuralQuery: null,
    neuralPending: '',
    neuralProgress: null,
    neuralError: '',
    neuralImport: '',
    /** Хранилище модели прочитано: известно, есть ли она. */
    neuralKnown: false,
    /** Проверка модели: { busy, probe, report, error } — см. novice-model-info.js. */
    neuralCheck: null,
    building: null,
    signature: '',
    stage: '',
    tab: 'hints',
    /** «Спросите базу»: { q, busy, answer } — последний вопрос и ответ на него. */
    ask: null,
    answers: {},
    /** Начатый дословный ответ в диагностике: {id, text}. */
    qdraft: null,
    moreOpen: false,
    checked: new Set(),
    lastNotes: '',
    /** Обращение в заметках (между линиями Ctrl+Enter), которое разбирает помощник. */
    callKey: '',
    /** Подсказки, убранные 👎 в текущем звонке (вид|ключ). */
    hidden: new Set(),
    callIndex: 0,
    callTotal: 1,
    advice: null,
    /** Обращение, к которому относится state.advice (для стабильного порядка). */
    adviceCall: null,
    /** Сколько миллисекунд шёл последний пересчёт подсказок. */
    lastAdviceMs: 40,
    /** Правки, отменённые в этом окне (до порога «уверенно отвергнуто»). */
    skipNow: new Set(),
    /** Варианты «возможной опечатки», выбранные в этом окне. */
    preferNow: new Set(),
    tone: 'professional',
    greet: false,
    close: false,
    learning: null,
    importDraft: null,
    /** Глубокая модель: undefined — ещё не читали, null — нет. */
    deep: undefined,
    /** Своя глубокая модель (state.deep — она или язык профиля обучения, см. chooseLanguage). */
    deepOwn: null,
    /** Профиль обучения из другого приложения: undefined — ещё не читали, null — нет. */
    profile: undefined,
    profileDeep: null,
    profileWarnings: [],
    /** Описание входных данных сохранённой модели и корпуса переписок. */
    deepMeta: null,
    corpusMeta: null,
    /** Идёт глубокое обучение: { step, done, total, detail, startedAt }. */
    deepJob: null,
    deepError: '',
};

let root = null;
let body = null;
let tabButtons = null;
let notesTimer = null;
let revalidateTimer = null;

/**
 * Подпись версий источников. «preferences» не учитывается: туда же помощник пишет, что помогло
 * (иначе каждая отметка «Помогло» переучивала бы модель); импорт переписок переучивает явно.
 */
const signature = () =>
    SOURCE_STORES.filter((s) => s !== 'preferences')
        .map((s) => getStoreVersion(s))
        .join('.') + (builtInEnabled() ? '' : '|no-builtin');
/** База изменилась после последней сборки знаний. */
const outdated = () => !!state.knowledge && signature() !== state.signature;
const notesField = () =>
    /** @type {HTMLTextAreaElement|null} */ (document.getElementById('clientNotes'));
/** Ответы и отметки по обращениям (номер → отметки), пока открыта страница. */
const callMarks = new Map();
/**
 * Текст обращения, в котором стоит курсор. Ctrl+Enter в заметках ставит линию — новый звонок;
 * щелчок или стрелки в прежнее обращение возвращают подсказки по нему.
 * Ответы диагностики и отметки у каждого обращения свои: при возврате они на месте.
 */
function currentNotes() {
    const f = notesField();
    if (!f) return '';
    const call = currentCall(f.value, f.selectionStart);
    const key = `${call.index}:${call.start}`;
    // Обращений стало меньше — заметки очистили или удалили линию: прежние отметки не подходят.
    if (call.total < state.callTotal) callMarks.clear();
    if (state.callKey && state.callKey !== key && call.index !== state.callIndex) {
        callMarks.set(state.callIndex, {
            answers: state.answers,
            qdraft: state.qdraft,
            checked: [...state.checked],
            hidden: [...state.hidden],
        });
        const saved = callMarks.get(call.index);
        state.answers = saved?.answers || {};
        state.qdraft = saved?.qdraft || null;
        state.checked.clear();
        state.hidden.clear();
        saved?.checked.forEach((x) => state.checked.add(x));
        saved?.hidden.forEach((x) => state.hidden.add(x));
    }
    state.callKey = key;
    state.callIndex = call.index;
    state.callTotal = call.total;
    // Только номер нового пункта («2) ») — обращение ещё не описано.
    return /^\d+[).]$/.test(call.text) ? '' : call.text;
}

/**
 * Встроенные знания (js/data/novice-starter.js) можно исключить из подсказок: тогда помощник
 * опирается только на вашу базу и загруженные файлы. Выбор хранится в этом браузере.
 */
const BUILTIN_KEY = 'novice.builtInKnowledge';
export function builtInEnabled() {
    return readSetting(BUILTIN_KEY) !== 'off';
}
function setBuiltInEnabled(on) {
    writeSetting(BUILTIN_KEY, on ? null : 'off');
}

/**
 * Встроенная нейросеть (assets/novice-model, multilingual-e5-small, MIT) подключается сама при
 * первом запуске помощника: файл приложения скачивается один раз и дальше работает без сети.
 * Выключатель — на вкладке «Обучение»; своя модель из файлов, если загружена, остаётся.
 */
const NEURAL_KEY = 'novice.builtInNeural';
const NEURAL_URL = new URL('../../../assets/novice-model/e5-ru.bin', import.meta.url).href;
function builtInNeuralEnabled() {
    return readSetting(NEURAL_KEY) !== 'off';
}
function setBuiltInNeuralEnabled(on) {
    writeSetting(NEURAL_KEY, on ? null : 'off');
}

/** Скачать и подключить встроенную нейросеть. false — не вышло (причина в state.neuralError). */
async function installNeural() {
    if (state.neuralImport) return false;
    const step = (text) => {
        state.neuralImport = text;
        syncStatus();
        refreshLearnHero();
    };
    state.neuralError = '';
    step('Скачиваю модель…');
    try {
        await neural().installBuiltin(NEURAL_URL, ({ loaded, total }) =>
            step(
                total > loaded
                    ? `Скачиваю модель: ${formatBytes(loaded)} из ${formatBytes(total)}`
                    : `Скачиваю модель: ${formatBytes(loaded)}`,
            ),
        );
        return true;
    } catch (e) {
        console.warn('[novice] встроенная нейросеть:', e);
        state.neuralError = String(e?.message || e);
        return false;
    } finally {
        state.neuralImport = '';
        syncStatus();
        if (state.tab === 'learn' && !job && isNovicePanelOpen()) renderLearn();
    }
}

let neuralTried = false;
/** Нейросеть для собранных знаний: своя, уже скачанная встроенная или скачать встроенную. */
async function connectNeural(k) {
    const info = await neural().status();
    state.neuralKnown = true;
    syncModelChip();
    // Встроенная модель прежней версии приложения заменяется нынешней; своя — остаётся своей.
    const need = modelKind(info) === 'none' || modelKind(info) === 'builtin-old';
    if (need && !neuralTried && builtInNeuralEnabled() && !navigator.connection?.saveData) {
        // Одна попытка за запуск: нет сети или старый браузер — помощник работает без неё.
        neuralTried = true;
        if (!(await installNeural()) && !info) return;
    }
    if (state.knowledge) startNeural(state.knowledge === k ? k : state.knowledge);
}

async function ensureKnowledge(force = false) {
    const sig = signature();
    if (!force && state.knowledge && state.signature === sig) return state.knowledge;
    if (state.building) {
        if (!force) return state.building;
        // Идущая сборка началась до изменения и его не учтёт: нужна ещё одна после неё (общая
        // для всех, кто её ждёт).
        await state.building.catch(() => {});
        if (state.building) return state.building;
    }
    state.building = (async () => {
        try {
            state.learning = await loadLearning();
            if (state.profile === undefined) await loadProfile();
            if (state.deep === undefined) await loadDeep();
            deps.deep = state.deep || null;
            deps.profile = state.profile || null;
            if (builtInEnabled()) delete deps.starter;
            else deps.starter = false;
            const k = await buildKnowledge(deps, (stage) => {
                state.stage = stage;
                syncStatus();
                if (state.tab === 'hints' || state.tab === 'learn') renderStage();
            });
            state.knowledge = k;
            state.signature = sig;
            scheduleDeepTraining();
            if (typeof Worker !== 'undefined') connectNeural(k).catch(() => {});
            return k;
        } finally {
            state.building = null;
            state.stage = '';
            syncStatus();
        }
    })();
    syncStatus();
    return state.building;
}

/**
 * Переобучить помощника после изменения его данных. Прежние знания остаются в работе до конца
 * сборки: подсказки посреди разговора не сменяются экраном ожидания.
 */
function relearn() {
    state.signature = '';
    return ensureKnowledge(true);
}

/** Показать результат там, где специалист сейчас: с подсказок на «Обучение» не уводит. */
function showRelearned() {
    if (state.tab !== 'reply') render();
}

// ---------------------------------------------------------------------------
// Глубокое обучение: все переписки, обращения и база → векторы слов и текстов (novice-deep.js)
// ---------------------------------------------------------------------------

/** Прочитать сохранённую модель и описание корпуса. */
async function loadDeep() {
    const store = deepStore();
    try {
        const [saved, corpus] = await Promise.all([
            cacheRead(store.name, store.modelUrl),
            cacheRead(store.name, store.metaUrl),
        ]);
        state.corpusMeta = corpus?.data || null;
        state.deepOwn = saved?.data ? reviveDeep(saved.data) : null;
        state.deepMeta = state.deepOwn ? saved.key || saved.data.meta || null : null;
    } catch {
        state.deepOwn = null;
    }
    state.deep = chooseLanguage(state.deepOwn, state.profileDeep);
}

/** Прочитать загруженный профиль обучения (если есть). */
async function loadProfile() {
    try {
        const saved = await cacheRead(MODEL_CACHE, PROFILE_URL());
        setProfile(saved?.data || null);
    } catch {
        setProfile(null);
    }
}

function setProfile(raw) {
    const r = raw ? readProfile(raw) : null;
    state.profile = r?.ok ? r.profile : null;
    state.profileWarnings = r?.ok ? r.warnings : [];
    state.profileDeep = state.profile?.language ? reviveDeep(state.profile.language.model) : null;
}

/**
 * Тексты для обучения из собранных знаний: материалы базы — «язык базы», обращения, архив и
 * пары из переписок — «язык обращений». Корпус переписок целиком читает фоновый поток.
 */
function* deepInputSteps(k) {
    const ready = deepInputs.get(k);
    if (ready) return ready;
    let n = 0;
    const base = [];
    const chat = [];
    const pairs = [];
    for (const x of k.byKey.values()) {
        if (++n % 8 === 0) yield;
        // Памятки из рабочих чатов написаны языком переписок, а не базы.
        if (
            x.kind === 'appeal' ||
            x.kind === 'archive' ||
            x.kind === 'tip' ||
            x.kind === 'notice'
        ) {
            const t = scrubText(x.text);
            if (t) chat.push(t);
        } else if (x.kind === 'dialog' || x.kind === 'colleague') {
            const q = scrubText(x.text);
            const a = scrubText(x.answer);
            if (q) chat.push(q);
            if (a) chat.push(a);
            if (q && a) pairs.push([q, a]);
        } else {
            const t = `${x.title || ''}\n${x.text || ''}`.trim();
            if (t.length > 20) base.push(t);
        }
    }
    const input = { base, chat, pairs };
    deepInputs.set(k, input);
    return input;
}

/** Собранные тексты на каждую сборку знаний: очистка тысяч текстов занимает сотни миллисекунд. */
const deepInputs = new WeakMap();
const deepInput = (k) => runSync(deepInputSteps(k));

/** Модель устарела: новые переписки, заметно изменилась база или обращения. */
function deepStale(input) {
    const m = state.deepMeta;
    if (!state.deepOwn || !m) return true;
    if ((state.corpusMeta?.updatedAt || 0) !== (m.corpusAt || 0)) return true;
    const moved = (a, b, share) => Math.abs(a - b) > Math.max(20, b * share);
    return (
        moved(input.base.length, m.base || 0, 0.05) || moved(input.chat.length, m.chat || 0, 0.1)
    );
}

let deepTimer = null;
/** После сборки знаний — в свободное время проверить, не пора ли переобучить глубокую модель. */
function scheduleDeepTraining() {
    if (deepTimer || state.deepJob || state.deepError) return;
    deepTimer = setTimeout(async () => {
        deepTimer = null;
        const k = state.knowledge;
        if (!k || state.deepJob) return;
        const input = await runSliced(deepInputSteps(k), yieldToMain);
        if (k !== state.knowledge || state.deepJob) return;
        if (deepStale(input)) trainDeepModel(input).catch(() => {});
    }, 4000);
}

/** Обучение в фоновом потоке; без него — здесь же, частями. */
async function deepCall(msg, onProgress) {
    try {
        const url = new URL('./novice-deep-worker.js', import.meta.url);
        return (await callWorker(url, msg, { onProgress })).model;
    } catch (e) {
        if (!(e instanceof WorkerUnavailable)) throw e;
        return trainFromStore(msg, { onProgress, tick: yieldToMain });
    }
}

const DEEP_STEPS = [
    ['tokens', 'Читаю все тексты'],
    ['pairs', 'Замечаю, какие слова встречаются рядом'],
    ['svd', 'Запоминаю, что близко по смыслу'],
    ['salience', 'Отделяю важное от вежливости'],
    ['jargon', 'Учу рабочий сленг и обращение на «Вы»'],
];

/** Глубокое обучение: в фоне, с прогрессом во вкладке «Обучение». */
async function trainDeepModel(input, manual = false) {
    if (state.deepJob) return;
    const corpusAt = state.corpusMeta?.updatedAt || 0;
    state.deepJob = { step: 'tokens', done: 0, total: 0, detail: '', startedAt: Date.now() };
    state.deepError = '';
    if (state.tab === 'learn' && !job) renderLearn();
    let last = 0;
    try {
        const model = await deepCall(
            {
                op: 'train',
                store: deepStore(),
                base: input.base,
                chat: input.chat,
                pairs: input.pairs,
                meta: { corpusAt, base: input.base.length, chat: input.chat.length },
            },
            (p) => {
                state.deepJob = { ...state.deepJob, ...p };
                syncStatus();
                const now = Date.now();
                if (state.tab === 'learn' && !job && now - last > 400) {
                    last = now;
                    renderDeepProgress();
                }
            },
        );
        state.deepOwn = reviveDeep(model);
        state.deep = chooseLanguage(state.deepOwn, state.profileDeep);
        state.deepMeta = model.meta || null;
        state.deepJob = null;
        syncStatus();
        // Знания пересобираются с новой моделью (тяжёлые этапы берутся из кэша). Прежние знания
        // остаются в работе до конца сборки: подсказки не сменяются экраном ожидания посреди
        // разговора, новые появляются, когда готовы.
        await ensureKnowledge(true);
        if (manual)
            notify.success(
                `Глубокое обучение завершено: ${model.stats.texts.toLocaleString('ru-RU')} текстов, ${model.stats.vocab.toLocaleString('ru-RU')} основ слов.`,
            );
    } catch (e) {
        state.deepJob = null;
        syncStatus();
        state.deepError = String(e?.message || e);
        if (manual) notify.error(`Глубокое обучение не удалось: ${state.deepError}`);
    }
    if (state.tab === 'learn' && !job) renderLearn();
    else if (state.tab === 'hints' && body) renderHints();
}

function renderDeepProgress() {
    refreshLearnHero();
}

// ---------------------------------------------------------------------------
// Профиль обучения: выученное без данных — в файл и из файла (novice-profile.js)
// ---------------------------------------------------------------------------

/** Собрать профиль из своего обучения и скачать файлом. */
async function exportProfile() {
    const k = state.knowledge || (await ensureKnowledge());
    const store = deepStore();
    const saved = await cacheRead(store.name, store.modelUrl).catch(() => null);
    // Имена собственные из общего словаря (фамилии, имена, редкие названия) — не в файл.
    const sp = await getSpeller().catch(() => null);
    const properNames = sp?.stems ? properNameStems(sp.stems) : null;
    const tune = k?.neural?.tune;
    const profile = buildProfile({
        deepModel: saved?.data || null,
        languageOptions: properNames ? { properNames } : {},
        ranker: k?.ranker || null,
        topics: state.learning?.topics || {},
        neural:
            tune?.source === 'own' && k.neural.mat?.adapter
                ? { info: neural().info, adapter: k.neural.mat.adapter, tune }
                : null,
        counts: {
            materials: k?.materials?.docs?.length || 0,
            texts: saved?.data?.stats?.texts || 0,
        },
        appVersion: APP_VERSION,
    });
    if (
        !profile.language &&
        !profile.ranking &&
        !Object.keys(profile.topics).length &&
        !profile.neuralTune
    ) {
        notify.error(
            'Пока нечего выгружать: помощник ещё не обучился на вашей базе (нет глубокой модели, обученного порядка, подтверждённых тем и слоя нейросети).',
        );
        return;
    }
    downloadFile(
        JSON.stringify(profile),
        `profil-obucheniya-${profile.meta.createdAt}.json`,
        MIME.json,
    );
    const parts = [
        profile.language && `язык (${profile.language.kept.toLocaleString('ru-RU')} основ слов)`,
        profile.ranking && 'порядок выдачи',
        Object.keys(profile.topics).length && 'частоты тем',
        profile.neuralTune && 'слой нейросети',
    ].filter(Boolean);
    notify.success(
        `Профиль обучения выгружен: ${parts.join(', ')}. Текстов базы и переписок в нём нет.`,
    );
}

/** Загрузить профиль из файла, сохранить и пересобрать знания с ним. */
async function importProfile(file) {
    if (!file) return;
    let text = '';
    try {
        text = await file.text();
    } catch {
        notify.error('Не удалось прочитать файл.');
        return;
    }
    const r = readProfile(text);
    if (!r.ok) {
        notify.error(`Профиль не загружен: ${r.error}.`);
        return;
    }
    const data = serializeProfile(r.profile);
    try {
        await cacheWrite(MODEL_CACHE, PROFILE_URL(), r.profile.id, data);
    } catch {
        /* хранилище недоступно — профиль действует до перезагрузки */
    }
    setProfile(data);
    state.deep = chooseLanguage(state.deepOwn, state.profileDeep);
    await relearn();
    if (r.warnings.length) notify.warning(`Профиль загружен частично: ${r.warnings.join('; ')}.`);
    else
        notify.success(
            'Профиль обучения загружен: помощник учитывает его и проверяет на ваших данных.',
        );
    if (state.tab === 'learn') renderLearn();
}

async function removeProfile() {
    await cacheRemove(MODEL_CACHE, [PROFILE_URL()]).catch(() => {});
    setProfile(null);
    state.deep = chooseLanguage(state.deepOwn, null);
    await relearn();
    if (state.tab === 'learn') renderLearn();
}

/** Что из профиля работает сейчас (по каждой части). */
function profileUse(p) {
    const k = state.knowledge;
    const rows = [];
    if (p.language)
        rows.push([
            'Язык',
            state.deep?.fromProfile === 'language'
                ? 'работает: своя модель пока меньше'
                : 'своя модель больше — из профиля дополняются сленг и обращения на «Вы»',
        ]);
    if (p.ranking) {
        const r = k?.ranker;
        rows.push([
            'Порядок выдачи',
            k?.rankerJob && !k.rankerDone
                ? 'обучается с учётом профиля…'
                : r?.fromProfile
                  ? r.report?.learned
                      ? 'дообучен от профиля на ваших вопросах и лучше ручного'
                      : 'веса профиля (своих вопросов для проверки пока мало)'
                  : r?.used
                    ? 'свой обученный оказался лучше профиля на ваших вопросах'
                    : r
                      ? 'ручной: на ваших вопросах профиль не лучше'
                      : 'включится после глубокого обучения на вашей базе',
        ]);
    }
    if (Object.keys(p.topics || {}).length)
        rows.push(['Темы', 'учитываются с весом 1/4 к вашим подтверждениям']);
    if (p.neuralTune) {
        const t = k?.neural?.tune;
        const pct = (x) => `${Math.round((x || 0) * 100)} %`;
        rows.push([
            'Слой нейросети',
            t?.source === 'profile'
                ? `включён: на ваших парах статья среди первых 5 — ${pct(t.before)} → ${pct(t.after)}`
                : t?.source === 'own'
                  ? 'работает свой дообученный слой'
                  : t?.profile
                    ? t.profile.pairs < 10
                        ? 'ждёт проверки: мало пар «симптом → статья» в вашей базе'
                        : `не включён: на ваших парах не лучше (${pct(t.profile.before)} → ${pct(t.profile.after)})`
                    : neural().info && p.neuralTune.model?.name !== neural().info.name
                      ? 'для другой нейросетевой модели — не используется'
                      : 'ждёт нейросетевой модели и проверки на ваших данных',
        ]);
    }
    return rows;
}

/** Забыть корпус и модель (вместе с перепиской). */
async function forgetDeep() {
    const store = deepStore();
    await cacheRemove(store.name, [store.corpusUrl, store.metaUrl, store.modelUrl]).catch(() => {});
    state.deepOwn = null;
    state.deep = chooseLanguage(null, state.profileDeep);
    state.deepMeta = null;
    state.corpusMeta = null;
    state.deepError = '';
}

// ---------------------------------------------------------------------------
// Каркас
// ---------------------------------------------------------------------------

const TABS = [
    ['hints', 'Подсказки', 'fa-lightbulb'],
    ['diag', 'Диагностика', 'fa-stethoscope'],
    ['reply', 'Ответ', 'fa-pen-nib'],
    ['learn', 'Обучение', 'fa-graduation-cap'],
];

/** Перемещение и размер окна (novice-panel-frame.js). */
let frame = null;
/** Помощник в общем доке окон, пока закреплён справа (своё положение, не окно движка). */
let dockWin = null;
/**
 * Окно помощника в оконном движке (modal-windows.js): обёртка role=dialog вокруг панели.
 * Свободное окно — обычное окно приложения: скругление, панель управления (развернуть,
 * свернуть в док), прилипание к краям и половинам экрана, слои. data-mw-tool — немодальное:
 * без затемнения, ловушки фокуса и блокировки прокрутки страницы.
 */
let win = null;
/** Полоса состояния под шапкой: что помощник делает сейчас (на любой вкладке). */
let statusEl = null;
/** Строка «Спросите базу» над подсказками. */
let askBar = null;
let offEscape = null;

/** Окном сейчас управляет движок: свободное окно на широком экране (не телефон, не справа). */
function engineManaged() {
    return !!win && isFloating(win);
}

/** Положение окна сменилось (рамка): отдать окно движку или забрать у него. */
function onFrameMode(mode, rect) {
    if (!win) return;
    if (mode === 'float') {
        dockWin?.forget();
        adoptWindow(win, rect || null);
    } else {
        releaseWindow(win);
    }
    dockWin?.sync();
}

/** Где открыть помощника впервые: справа, на высоту рабочей области. */
function defaultWindowRect(area) {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const w = Math.round(Math.min(26 * rem, Math.max(320, area.w * 0.4)));
    const h = Math.round(Math.min(area.h, Math.max(480, area.h * 0.9)));
    return { x: area.x + area.w - w, y: area.y, w, h };
}

function buildShell() {
    document.addEventListener('copilot1co:remote-store-write', onRemoteWrite);
    const closeBtn = h(
        'button',
        {
            type: 'button',
            class: ui('btn ghost icon round'),
            title: 'Закрыть (Ctrl+Alt+H)',
            'aria-label': 'Закрыть помощника',
        },
        icon('fas fa-times'),
    );
    closeBtn.addEventListener('click', () => closeNovicePanel());
    const dockBtn = h(
        'button',
        {
            type: 'button',
            class: ui('btn ghost icon round'),
            title: 'Закрепить справа (двойной щелчок по заголовку)',
            'aria-label': 'Закрепить помощника справа',
            hidden: true,
        },
        icon('fas fa-columns'),
    );
    const minBtn = h(
        'button',
        {
            type: 'button',
            class: ui('btn ghost icon round'),
            title: 'Свернуть в док — заметки и подсказки сохранятся',
            'aria-label': 'Свернуть помощника в док',
            dataset: { nvMinimize: '' },
        },
        icon('fas fa-window-minimize'),
    );
    minBtn.addEventListener('click', () => {
        if (engineManaged()) minimizeModal(win);
        else dockWin?.minimize();
    });
    // div, а не header: правила верхней панели приложения (html.dark header { background … },
    // header button:hover) иначе перекрашивали шапку помощника.
    const head = h(
        'div',
        {
            class: 'nv-head',
            title: 'Перетащите, чтобы переместить окно; двойной щелчок — закрепить или открепить',
        },
        h('div', { class: 'nv-head-icon', 'aria-hidden': 'true' }, icon('fas fa-hands-helping')),
        h(
            'div',
            { class: 'nv-head-text' },
            h('h2', { id: 'nvTitle' }, 'Помощник'),
            h(
                'div',
                { class: 'nv-sub-row' },
                h('p', { class: 'nv-sub', id: 'nvSub' }, 'Режим новичка'),
                modelChipButton(),
            ),
        ),
        dockBtn,
        minBtn,
        closeBtn,
    );
    tabButtons = TABS.map(([id, label, ic]) => {
        const b = h(
            'button',
            {
                type: 'button',
                class: 'nv-tab',
                role: 'tab',
                id: `nvTab-${id}`,
                'aria-controls': 'nvBody',
                dataset: { tab: id },
            },
            icon(`fas ${ic}`),
            h('span', null, label),
        );
        b.addEventListener('click', () => switchTab(id));
        return b;
    });
    body = h('div', {
        class: 'nv-body',
        id: 'nvBody',
        role: 'tabpanel',
        tabindex: '-1',
        // Область прокрутки для движка окон: прокручивается только она, шапка и вкладки на месте;
        // бегунок — общий тонкий поверх содержимого (overlay-scrollbar.js), и в закреплённом виде.
        'data-mw-scroll': '',
        'data-overlay-scroll': '',
    });
    askBar = askField({
        onAsk: askBase,
        onClear: () => {
            state.ask = null;
            if (state.tab === 'hints' && state.knowledge) renderHints();
        },
    });
    statusEl = h(
        'div',
        { class: 'nv-status', role: 'status', 'aria-live': 'polite', hidden: true },
        h('span', { class: 'nv-status-spin', 'aria-hidden': 'true' }),
        h('span', { class: 'nv-status-text' }),
        h('span', { class: 'nv-status-pct' }),
        h(
            'span',
            { class: 'nv-status-bar', 'aria-hidden': 'true' },
            h('span', { class: 'nv-status-fill' }),
        ),
    );
    // Тонкая линия под вкладками — только когда содержимое уходит под них.
    body.addEventListener(
        'scroll',
        () => body.classList.toggle('is-scrolled', body.scrollTop > 2),
        { passive: true },
    );
    root = h(
        'aside',
        {
            class: 'nv-panel',
            id: 'noviceAssistantPanel',
            role: 'complementary',
            'aria-label': 'Помощник новичка',
        },
        head,
        statusEl,
        h(
            'nav',
            { class: 'nv-tabs', role: 'tablist', 'aria-label': 'Разделы помощника' },
            tabButtons,
        ),
        askBar.el,
        body,
    );
    offEscape = pushEscape(closeNovicePanel, { element: () => win, isOpen: isNovicePanelOpen });
    win = h(
        'div',
        {
            class: 'fixed inset-0 hidden nv-window',
            id: 'noviceAssistantWindow',
            role: 'dialog',
            'aria-modal': 'false',
            'aria-labelledby': 'nvTitle',
            dataset: { mwTool: '', mwFloat: '', mwIcon: 'fa-hands-helping', noAutofocus: '' },
        },
        root,
    );
    win.mwDefaultRect = defaultWindowRect;
    document.body.append(win);
    frame = attachPanelFrame(root, head, {
        dockButton: dockBtn,
        engine: {
            mode: onFrameMode,
            move: (rect) => placeWindow(win, rect),
            end: () => win && placeWindow(win, frameRect(), { remember: true }),
        },
    });
    if (frame.state().mode === 'dock') win.setAttribute('data-mw-off', '');
    dockWin = registerDockWindow('novice', {
        title: 'Помощник',
        kicker: 'Панель',
        icon: 'fa-hands-helping',
        element: () => win,
        // Свободным окном док управляет как обычным окном (ярлык движка), здесь — закреплённым.
        isOpen: () => isNovicePanelOpen() && !engineManaged(),
        show: () => openNovicePanel(),
        hide: () => closeNovicePanel(),
        close: () => closeNovicePanel(),
    });
}

/** Текущее место карточки помощника (для запоминания после перетаскивания). */
function frameRect() {
    const b = root.getBoundingClientRect();
    return { x: b.left, y: b.top, w: b.width, h: b.height };
}

/**
 * Что помощник делает сейчас — одной строкой под шапкой, на любой вкладке: сборка знаний,
 * загрузка файлов модели, чтение базы нейросетью (N из M, %), глубокое обучение, долгая
 * операция. Обновляется не чаще раза в кадр, без перерисовки вкладки.
 */
let statusFrame = 0;
function syncStatus() {
    syncModelChip();
    if (!statusEl || statusFrame) return;
    statusFrame = requestAnimationFrame(() => {
        statusFrame = 0;
        // Помощника успели выключить до этого кадра.
        if (!statusEl) return;
        const st = statusNow();
        statusEl.hidden = !st;
        if (!st) return;
        statusEl.querySelector('.nv-status-text').textContent = st.text;
        statusEl.querySelector('.nv-status-pct').textContent = st.pct == null ? '' : `${st.pct}%`;
        statusEl.classList.toggle('is-indeterminate', st.pct == null);
        statusEl.querySelector('.nv-status-fill').style.width =
            st.pct == null ? '' : `${Math.max(2, st.pct)}%`;
        statusEl.title = st.title || st.text;
    });
}

/** @returns {{ text: string, pct: number|null, title?: string } | null} */
export function statusOf(s) {
    const pct = (done, total) =>
        total > 0 ? Math.min(100, Math.max(0, Math.floor((done / total) * 100))) : null;
    const n = (x) => (x || 0).toLocaleString('ru-RU');
    if (s.job) return { text: s.job.detail || s.job.title, pct: s.job.pct ?? null };
    if (s.neuralImport) return { text: `Модель: ${s.neuralImport}`, pct: null };
    if (s.building)
        return {
            text: s.stage ? `Изучаю базу: ${s.stage}` : 'Изучаю базу…',
            pct: null,
        };
    if (s.neuralProgress) {
        const p = s.neuralProgress;
        return {
            text: `Нейросеть читает ${p.step}: ${n(p.done)} из ${n(p.total)}`,
            pct: pct(p.done, p.total),
            title: 'Подсказки работают и сейчас; по смыслу станут точнее, когда чтение закончится.',
        };
    }
    if (s.deepJob) {
        const j = s.deepJob;
        const step = DEEP_STEPS.find(([id]) => id === j.step)?.[1] || 'Глубокое обучение';
        return { text: `Глубокое обучение: ${step.toLowerCase()}`, pct: pct(j.done, j.total) };
    }
    return null;
}

function statusNow() {
    return statusOf({
        job: job && { title: job.title, detail: job.detail, pct: job.pct },
        neuralImport: state.neuralImport,
        building: !!state.building,
        stage: state.stage,
        neuralProgress: state.neuralProgress,
        deepJob: state.deepJob,
    });
}

/** Какая модель ИИ работает сейчас: видно в шапке на любой вкладке, нажатие — её паспорт. */
function modelChipButton() {
    const b = h(
        'button',
        { type: 'button', class: 'nv-model', id: 'nvModel', hidden: true },
        h('span', { class: 'nv-model-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'nv-model-text' }),
    );
    b.addEventListener('click', () => {
        V.setLearnPage('control');
        V.openRow('neural-model');
        if (state.tab === 'learn' && state.knowledge) renderLearn();
        else switchTab('learn');
    });
    return b;
}

function syncModelChip() {
    const b = root?.querySelector('#nvModel');
    if (!b) return;
    const eng = neural();
    // Пока хранилище не прочитано, говорить «не загружен» рано.
    b.hidden = !state.neuralKnown && !state.neuralImport;
    const c = modelChip({
        info: eng.info,
        busy: !!state.neuralImport,
        error: state.neuralError || eng.problem,
        disabled: !builtInNeuralEnabled(),
    });
    b.querySelector('.nv-model-text').textContent = c.text;
    b.dataset.tone = c.tone;
    b.title = 'Какая модель ИИ загружена — открыть сведения и проверку';
}

function switchTab(id) {
    state.tab = id;
    for (const b of tabButtons) {
        const on = b.dataset.tab === id;
        b.setAttribute('aria-selected', String(on));
        b.classList.toggle('is-active', on);
        b.tabIndex = on ? 0 : -1;
    }
    body.setAttribute('aria-labelledby', `nvTab-${id}`);
    askBar.el.hidden = id !== 'hints';
    render();
}

function setSub(text, title = '') {
    const el = root?.querySelector('#nvSub');
    if (!el) return;
    el.textContent = text;
    el.title = title;
}

/**
 * «Сейчас часто обращаются»: всплески похожих обращений за последние дни (novice-trends.js).
 * Специалист заранее знает о массовой проблеме и не ищет решение с нуля.
 */
function trendsSection(trends) {
    return section(
        'Сейчас часто обращаются',
        h(
            'ul',
            { class: 'nv-trends' },
            ...trends.map((t) =>
                h(
                    'li',
                    { class: 'nv-trend' },
                    h('span', { class: 'nv-trend-label' }, capital(t.label)),
                    h(
                        'span',
                        { class: 'nv-trend-count' },
                        `${t.count} ${pluralRu(t.count, 'клиент', 'клиента', 'клиентов')}`,
                    ),
                    t.semantic
                        ? h(
                              'span',
                              {
                                  class: 'nv-trend-tag nv-muted nv-small',
                                  title: t.code
                                      ? 'У обращений один и тот же код ошибки, хотя написаны они по-разному.'
                                      : 'Обращения написаны разными словами, но похожи по смыслу. Сверьте с примерами.',
                              },
                              `${t.code ? 'общий код ошибки' : 'по смыслу, догадка'}${t.confirmed ? ` · в базе: «${t.confirmed}»` : ''}`,
                          )
                        : null,
                    t.course
                        ? h(
                              'span',
                              { class: 'nv-trend-tag nv-muted nv-small' },
                              capital(courseText(t.course)),
                          )
                        : null,
                    t.examples?.[0]
                        ? h('span', { class: 'nv-trend-example nv-muted' }, `«${t.examples[0]}»`)
                        : null,
                ),
            ),
        ),
        h(
            'p',
            { class: 'nv-muted nv-small' },
            'За последние два дня — заметно больше обычного. Похоже на массовую проблему: проверьте объявления и памятки.',
        ),
    );
}

/** Журнал обращений давно не пополнялся: «массовых проблем нет» ни о чём не говорит. */
export const STALE_TREND_DAYS = 3;
function staleTrendsNote(f) {
    if (!f?.lastDay || f.days == null || f.days <= STALE_TREND_DAYS) return null;
    return h(
        'p',
        { class: 'nv-weak nv-small' },
        `Журнал обращений последний раз пополнялся ${f.days} ${pluralRu(f.days, 'день', 'дня', 'дней')} назад — отсутствие массовых проблем ничего не говорит о сегодняшнем дне.`,
    );
}

function section(title, ...children) {
    return h(
        'section',
        { class: 'nv-section' },
        title ? h('h3', { class: 'nv-h' }, title) : null,
        ...children,
    );
}

/** Экран ожидания; force — и при готовых знаниях (долгий импорт выгрузки). */
function renderStage(force = false) {
    if (job && state.tab === 'learn') return renderJob();
    if (!body || (state.knowledge && !force)) return;
    body.replaceChildren(
        h(
            'div',
            { class: 'nv-loading', role: 'status' },
            h('span', { class: 'nv-spinner', 'aria-hidden': 'true' }),
            h('p', null, state.stage || 'Изучаю базу…'),
            h(
                'p',
                { class: 'nv-muted' },
                'Помощник читает алгоритмы, регламенты, закладки, обращения и переписки. Это делается один раз и после изменений в базе.',
            ),
        ),
    );
}

async function render() {
    if (!body) return;
    if (state.tab === 'reply') return renderReply();
    if (!state.knowledge) {
        renderStage();
        try {
            await ensureKnowledge();
        } catch (e) {
            console.error('[novice] сборка знаний:', e);
            body.replaceChildren(
                h(
                    'p',
                    { class: 'nv-error' },
                    'Не удалось изучить базу. Попробуйте ещё раз на вкладке «Обучение».',
                ),
            );
            return;
        }
    }
    updateSub();
    if (state.tab === 'hints') renderHints();
    else if (state.tab === 'diag') renderDiag();
    else if (state.tab === 'learn') renderLearn();
}

function updateSub() {
    const c = state.knowledge?.counts;
    if (!c) return;
    const n = (c.materials || 0) + (c.cases || 0);
    setSub(
        `Изучено: ${n.toLocaleString('ru-RU')}`,
        `Изучено записей базы: ${n.toLocaleString('ru-RU')}`,
    );
}

// ---------------------------------------------------------------------------
// Подсказки
// ---------------------------------------------------------------------------

function refreshAdvice() {
    if (!state.knowledge) return null;
    state.lastNotes = currentNotes();
    const prev = state.advice && state.adviceCall === state.callKey ? state.advice : null;
    const started = performance.now();
    state.advice = advise(state.knowledge, {
        notes: state.lastNotes,
        answers: state.answers,
        learning: state.learning,
        // Отвергнутое 👎 в этом звонке: не показывать, похожее опустить, искать замену.
        exclude: state.hidden,
        // Вектор заметок от нейросетевой модели (считается в фоне, см. requestNeuralQuery).
        neuralQuery: state.neuralQuery,
    });
    state.lastAdviceMs = performance.now() - started;
    // То же обращение: почти равные по оценке карточки остаются на своих местах.
    if (prev)
        for (const f of ['materials', 'cases', 'replies', 'colleagues'])
            if (Array.isArray(state.advice[f]) && state.advice[f].every((x) => x?.key))
                state.advice[f] = stabilize(state.advice[f], prev[f]);
    state.adviceCall = state.callKey;
    requestNeuralQuery();
    return state.advice;
}

// ---------------------------------------------------------------------------
// Нейросетевая модель смысла предложений
// ---------------------------------------------------------------------------

/**
 * Поколение чтения базы нейросетью. Новая модель или новые знания начинают чтение заново, а
 * прежнее, ещё идущее, становится устаревшим: его прогресс и итог больше ничего не меняют.
 * Раньше прежнее чтение после загрузки новой модели дописывало свой прогресс и, закончившись,
 * стирало прогресс нового — помощник выглядел пустым, без всякой индикации.
 */
let neuralGen = 0;

/** Подключить модель к собранным знаниям: векторы базы в фоне (с кэшем). */
function startNeural(k) {
    if (typeof Worker === 'undefined' || state.neuralFor === k) return;
    const gen = ++neuralGen;
    const stale = () => gen !== neuralGen || state.knowledge !== k;
    state.neuralFor = k;
    state.neuralQuery = null;
    state.neuralProgress = null;
    attachNeural(k, neural(), {
        isStale: stale,
        // Часть базы прочитана (сначала симптомы ошибок): подсказки по смыслу — сразу с ней.
        onPart: () => {
            if (stale() || !isNovicePanelOpen()) return;
            requestNeuralQuery();
            if (state.tab === 'hints') renderHints();
            else if (state.tab === 'diag') renderDiag();
        },
        onProgress: (p) => {
            if (stale()) return;
            state.neuralProgress = p;
            syncStatus();
            if (state.tab === 'learn' && !job) updateNeuralProgress();
        },
    })
        .then((ok) => {
            if (gen !== neuralGen) return;
            state.neuralProgress = null;
            state.neuralError = '';
            syncStatus();
            if (!ok || state.knowledge !== k) return;
            if (state.tab === 'hints') renderHints();
            else if (state.tab === 'diag') renderDiag();
            else if (state.tab === 'learn' && !job) renderLearn();
        })
        .catch((e) => {
            if (gen !== neuralGen) return;
            console.warn('[novice] нейросетевая модель:', e);
            state.neuralProgress = null;
            state.neuralError = String(e?.message || e);
            syncStatus();
            if (state.tab === 'learn' && !job) renderLearn();
        });
}

/**
 * Вектор заметок считается в фоновом потоке; когда готов (и заметки те же) — подсказки
 * пересчитываются с ним. Запрашивается только последний текст.
 */
function requestNeuralQuery() {
    const k = state.knowledge;
    if (!k?.neural) return;
    const text = neuralText(state.lastNotes);
    if (text.length < 6 || state.neuralQuery?.text === text || state.neuralPending === text) return;
    state.neuralPending = text;
    neural()
        .embedQuery(neuralInput(text, neural().info))
        .then((vec) => {
            if (state.neuralPending === text) state.neuralPending = '';
            if (state.knowledge !== k || neuralText(currentNotes()) !== text) return;
            state.neuralQuery = { text, vec };
            if (!isNovicePanelOpen()) return;
            if (state.tab === 'hints') renderHints();
            else if (state.tab === 'diag') renderDiag();
        })
        .catch(() => {
            if (state.neuralPending === text) state.neuralPending = '';
        });
}


function updateNeuralProgress() {
    refreshLearnHero();
}

async function importNeural(files) {
    if (!files.length || state.neuralImport) return;
    state.neuralError = '';
    state.neuralImport = 'Читаю файлы…';
    // Прежнее чтение базы (старой моделью) больше не нужно: его итог устарел бы.
    neuralGen += 1;
    state.neuralProgress = null;
    state.neuralFor = null;
    if (state.knowledge) state.knowledge.neural = null;
    state.neuralQuery = null;
    syncStatus();
    if (state.tab === 'learn' && !job) renderLearn();
    try {
        await neural().importFiles(files, (step) => {
            state.neuralImport = step;
            syncStatus();
            refreshLearnHero();
        });
        state.neuralImport = '';
        notify.success(
            'Модель загружена. Помощник читает базу — ход чтения виден в шапке помощника.',
        );
        if (state.knowledge) startNeural(state.knowledge);
        else ensureKnowledge().catch(() => {});
    } catch (e) {
        state.neuralImport = '';
        state.neuralError = String(e?.message || e);
    }
    syncStatus();
    if (state.tab === 'learn' && !job) renderLearn();
    // Подсказки и диагностика — сразу с новой моделью (по мере чтения базы).
    else if (state.tab === 'hints' && state.knowledge) renderHints();
    else if (state.tab === 'diag' && state.knowledge) renderDiag();
}

/** Неявный сигнал (вставил, скопировал, открыл) — слабее, чем 👍. */
function signal(kind, item, sig) {
    if (!item) return;
    giveFeedback({
        kind,
        item,
        ctx: state.advice?.topicId || null,
        signal: sig,
        // Слова обращения: материал запомнится для похожих вопросов (novice-assoc.js).
        query: state.advice?.query || '',
    }).then((l) => (state.learning = l));
}

const copyText = (text, what = 'Скопировано') => void copyToClipboard(text, what);

function displayWord(stem) {
    const k = state.knowledge;
    return k?.cases.display?.get(stem) || k?.materials.display?.get(stem) || stem;
}

async function openMaterial(m) {
    if (!m.href) return;
    markHelpful(state.advice?.topicId, m.key, 0.5, state.advice?.query || '').then(
        (l) => (state.learning = l),
    );
    try {
        const { followAppLink } = await import('../app-link-picker.js');
        await followAppLink(m.href, { label: m.title });
    } catch (e) {
        console.warn('[novice] не удалось открыть материал:', e);
        notify.warning('Не удалось открыть материал.');
    }
}

function topicBars(topics) {
    return h(
        'ul',
        { class: 'nv-bars' },
        topics.map((t) =>
            h(
                'li',
                null,
                h('span', { class: 'nv-bar-label' }, t.label),
                h(
                    'span',
                    { class: 'nv-bar', 'aria-hidden': 'true' },
                    h('span', { style: { width: `${Math.max(3, Math.round(t.p * 100))}%` } }),
                ),
                h('span', { class: 'nv-bar-p' }, `${Math.round(t.p * 100)}%`),
            ),
        ),
    );
}

function answerButtons(q, onAnswered) {
    return h(
        'div',
        { class: 'nv-options', role: 'group', 'aria-label': `Ответ клиента: ${q.ask}` },
        q.options.map((o) => {
            const b = h('button', { type: 'button', class: 'nv-option' }, o.label);
            b.addEventListener('click', () => {
                state.answers[q.id] = o.id;
                onAnswered?.(o);
            });
            return b;
        }),
    );
}

/**
 * Как показать материал в списке: у шага алгоритма заголовок — название шага, а алгоритм
 * уходит в подпись; текст не повторяет заголовок.
 */
/**
 * Строки текста в одну строку для краткой выдержки: после строки без знака препинания в конце
 * (названия шагов, пункты списка) — « · », иначе пробел. Без этого «Приветствие» и «Уточнение
 * ИНН» сливались в «Приветствие Уточнение ИНН».
 */
export function joinLines(text) {
    const lines = String(text || '')
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean);
    let out = '';
    for (const line of lines) {
        if (!out) out = line;
        else out += /[.!?:;,…—-]$/.test(out) ? ` ${line}` : ` · ${line}`;
    }
    return out;
}

/**
 * Когда решение применимо: условия и исключения из самой статьи (novice-chunking.js) и
 * расхождения с обращением, найденные проверкой применимости (novice-applicability.js).
 */
function materialNotes(m) {
    const rows = [];
    if (m.applies?.conditions)
        rows.push(['Когда применимо', clip(m.applies.conditions, 160), 'nv-item-note']);
    if (m.applies?.exceptions)
        rows.push(['Не применяется', clip(m.applies.exceptions, 160), 'nv-item-note']);
    const v = m.validity;
    if (v?.reason)
        rows.push([
            'Актуальность',
            v.reason,
            `nv-item-note${v.status === 'historical' ? ' nv-item-note--warn' : ''}`,
        ]);
    if (m.replacement && !m.replacement.url && !m.replacement.href)
        rows.push(['Действующая статья', `«${m.replacement.title}»`, 'nv-item-note']);
    // Версия из заголовка уже видна — повторять её строкой незачем.
    const versions = (v?.versions || []).filter((x) => !String(m.title).includes(x.version));
    if (versions.length)
        rows.push([
            'В статье речь о версиях',
            versions
                .slice(0, 3)
                .map((x) => `${x.label} ${x.version}`)
                .join(', '),
            'nv-item-note',
        ]);
    if (m.changedAt && m.previous) {
        const when = formatDate(m.changedAt);
        const what = [
            m.previous.was ? `было «${clip(m.previous.was, 90)}»` : '',
            m.previous.now ? `стало «${clip(m.previous.now, 90)}»` : '',
        ]
            .filter(Boolean)
            .join(' → ');
        rows.push([
            `Статья обновлена ${when} (версия ${m.version})`,
            what || 'текст изменился',
            'nv-item-note',
        ]);
    }
    if (m.mismatch?.length)
        rows.push([
            'Проверьте применимость',
            m.mismatch.slice(0, 2).join('; '),
            'nv-item-note nv-item-note--warn',
        ]);
    if (!rows.length) return null;
    return rows.map(([label, text, cls]) =>
        h('span', { class: cls }, h('b', null, `${label}: `), text),
    );
}

/** Связанные материалы (novice-related.js): по явной ссылке или общему редкому коду. */
function relatedLine(m) {
    return [
        linksLine('Действующая статья:', m.replacement?.url || m.replacement?.href ? [m.replacement] : null),
        linksLine('В этой статье ещё:', m.sections),
        linksLine('Связано:', m.related),
    ];
}

function linksLine(label, links) {
    if (!links?.length) return null;
    return h(
        'div',
        { class: 'nv-item-related' },
        h('span', { class: 'nv-item-related-label' }, label),
        links.map((r) =>
            h(
                'button',
                {
                    type: 'button',
                    class: 'nv-related-link',
                    title: r.why || 'Открыть раздел',
                    onClick: () => {
                        signal('material', r.key, 'open');
                        if (r.href) openMaterial(r);
                        else if (r.url) window.open(r.url, '_blank', 'noopener,noreferrer');
                    },
                },
                clip(r.title || 'материал', 70),
            ),
        ),
    );
}

export function materialDisplay(m) {
    let kind = KIND_LABELS[m.kind] || m.kind;
    if (m.builtIn) kind += ' · встроено';
    let title = String(m.title || '');
    const step = m.kind === 'step' ? /^(.*) — шаг (\d+)(?::\s*(.*))?$/.exec(title) : null;
    if (step) {
        const alg = step[1].replace(/\s*\([^)]*\)\s*$/, '').trim();
        kind = `Шаг ${step[2]} · ${clip(alg, 40)}`;
        title = step[3] || `Шаг ${step[2]}`;
    }
    // Объявление: дата публикации и честное предупреждение, если оно старое.
    const age = noticeAgeDays(m);
    if (age != null) {
        if (m.date) kind += ` · ${m.date.split('-').reverse().join('.')}`;
        if (age > NOTICE_STALE_DAYS) kind += ' · давнее, срок действия неизвестен';
    }
    // Место материала, где есть слова обращения (novice-passage.js), — вместо начала текста.
    if (m.passage) return { kind, title, snippet: m.passage };
    let text = joinLines(String(m.text || ''))
        .replace(/[_=]{3,}|-{4,}/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    const head = title.trim().toLowerCase();
    if (head && text.toLowerCase().startsWith(head))
        text = text.slice(head.length).replace(/^[\s.:—-]+/, '');
    return { kind, title, snippet: text };
}

/** Памятка из рабочего чата: открывается прямо в списке (своей карточки у неё нет). */
const isMemo = (m) => m.kind === 'tip' || m.kind === 'notice';
/** Раскрывается по клику: памятки и фрагменты PDF (полный текст — прямо в подсказке). */
const isExpandable = (m) => isMemo(m) || m.kind === 'pdf' || m.kind === 'kb';

function toggleMemo(btn, m) {
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    const snippet = btn.querySelector('.nv-item-snippet');
    if (!snippet) return;
    snippet.textContent = open ? m.text : clip(materialDisplay(m).snippet, 150);
    snippet.classList.toggle('is-open', open);
}

/**
 * «Уже известно из заметок»: ответы, которые помощник понял сам и не спрашивает повторно.
 * ✕ — «спросить всё равно» (вывод отменяется до сброса диагностики).
 */
/**
 * «Понято из заметок»: ведомство и канал (бывш. ПФР или бывш. ФСС), документ, что делает
 * клиент, текст ошибки. Специалист видит, на чём основаны подсказки и вопросы.
 * @param {Array<[string, string]>} rows
 */
function caseView(rows) {
    if (!rows?.length) return null;
    return h(
        'dl',
        { class: 'nv-case', 'aria-label': 'Понято из заметок' },
        rows.map(([label, value]) => [h('dt', null, label), h('dd', null, value)]),
    );
}

function knownView(known, rerender) {
    const entries = Object.entries(known || {});
    if (!entries.length) return null;
    return h(
        'div',
        { class: 'nv-known', role: 'list', 'aria-label': 'Уже известно из заметок' },
        h(
            'span',
            { class: 'nv-known-label nv-muted nv-small' },
            icon('fas fa-check-double'),
            ' Из заметок',
        ),
        entries.map(([qid, oid]) => {
            const q = interviewQuestion(qid);
            const o = q?.options?.find((x) => x.id === oid);
            if (!q || !o) return null;
            return h(
                'span',
                { class: 'nv-known-chip', role: 'listitem', title: q.ask },
                h('span', null, `${q.short}: `, h('b', null, o.label)),
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'nv-edit-undo',
                        title: 'Понято неверно — спросить клиента',
                        'aria-label': `Спросить клиента: ${q.ask}`,
                        onClick: () => {
                            state.answers[qid] = REASK;
                            rerender();
                        },
                    },
                    icon('fas fa-xmark'),
                ),
            );
        }),
    );
}

/** Карточка материала в списке «Из вашей базы». */
function materialItem(m) {
    return h(
        'li',
        { class: 'nv-item' },
        h(
            'button',
            {
                type: 'button',
                class: 'nv-item-main',
                disabled: !m.href && !m.insert && !isExpandable(m),
                'aria-expanded': isExpandable(m) ? 'false' : null,
                onClick: (e) => {
                    if (isExpandable(m)) {
                        const btn = e.currentTarget;
                        if (btn.getAttribute('aria-expanded') !== 'true')
                            signal('material', m.key, 'open');
                        return toggleMemo(e.currentTarget, m);
                    }
                    return m.insert ? insertIntoReply(m.insert) : openMaterial(m);
                },
            },
            h('span', { class: `nv-kind nv-kind--${m.kind}` }, materialDisplay(m).kind),
            m.lead
                ? h(
                      'span',
                      { class: 'nv-lead' },
                      icon('fas fa-circle-check'),
                      h('span', null, 'Скорее всего, это'),
                  )
                : null,
            h('span', { class: 'nv-item-title' }, materialDisplay(m).title),
            h(
                'span',
                {
                    class:
                        m.kind === 'link' && !/\s/.test(m.text || '')
                            ? 'nv-item-snippet nv-item-snippet--path'
                            : 'nv-item-snippet',
                },
                clip(materialDisplay(m).snippet, 150),
            ),
            materialNotes(m),
        ),
        m.kind === 'pdf' && m.href
            ? h(
                  'button',
                  {
                      type: 'button',
                      class: ui('btn ghost icon round'),
                      title: `Открыть «${m.source || 'карточку'}» с документом`,
                      'aria-label': 'Открыть карточку с документом',
                      onClick: () => openMaterial(m),
                  },
                  icon('fas fa-up-right-from-square'),
              )
            : null,
        m.kind === 'kb' && m.url
            ? h(
                  'a',
                  {
                      class: ui('btn ghost icon round'),
                      href: m.url,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      title: `Открыть статью в базе знаний${m.source ? ` (${m.source})` : ''}`,
                      'aria-label': 'Открыть статью в базе знаний',
                      onClick: () => signal('material', m.key, 'open'),
                  },
                  icon('fas fa-up-right-from-square'),
              )
            : null,
        rateButtons('material', m.key, '.nv-item'),
        relatedLine(m),
    );
}

const materialList = (list) => h('ul', { class: 'nv-list' }, list.map(materialItem));

/** Материалы, в которых помощник не уверен: не мешают, но и не пропадают. */
function moreMaterials(list, afterSure) {
    const box = h(
        'details',
        { class: 'nv-more', open: state.moreOpen },
        h(
            'summary',
            null,
            icon('fas fa-chevron-right'),
            h('span', null, afterSure ? 'Возможно, пригодится' : 'Ещё похожее'),
            h('span', { class: 'nv-muted' }, String(list.length)),
        ),
        materialList(list),
    );
    box.addEventListener('toggle', () => (state.moreOpen = box.open));
    return box;
}

/**
 * Вопрос к базе: ответ собирается дословно из материалов (novice-answer.js). Модель смысла —
 * та, что уже загружена в приложение; без неё ответ ищется по словам. Ничего не отправляется.
 */
async function askBase(q) {
    // «А что делать?» понимается вместе с прошлым вопросом или с заметками обращения.
    const same = state.ask?.call === state.callKey;
    const prev = (same && state.ask.answer?.asked) || currentNotes();
    const ask = { q, busy: true, call: state.callKey };
    state.ask = ask;
    const show = () => {
        if (state.ask === ask && state.tab === 'hints' && state.knowledge && body) renderHints();
    };
    if (body) body.scrollTop = 0;
    show();
    try {
        const k = await ensureKnowledge();
        const eng = neural();
        ask.answer = await answerQuestion(k, q, {
            prev,
            learning: state.learning,
            info: eng.info,
            embed: k.neural?.mat
                ? (texts, kind) => eng.embed(texts, { kind, cache: false })
                : undefined,
        });
    } catch (e) {
        console.error('[novice] вопрос к базе:', e);
        ask.error = true;
    }
    ask.busy = false;
    show();
}

function askSection() {
    return answerCard(state.ask, {
        open: (s) => {
            if (s.href) return void openMaterial(s);
            signal('material', s.key, 'open');
            window.open(s.url, '_blank', 'noopener,noreferrer');
        },
        actions: (a) => [
            textButton('В ответ', 'fa-reply', () => {
                signal('material', a.source.key, 'insert');
                insertIntoReply(answerPlain(a));
            }),
            textButton('Копировать', 'fa-copy', () => {
                signal('material', a.source.key, 'copy');
                copyText(answerPlain(a));
            }),
            rateButtons('material', a.source.key, null),
        ],
    });
}

function renderHints() {
    const a = refreshAdvice();
    if (!a) return;
    const parts = [];
    if (state.ask) parts.push(askSection());
    if (a.empty && state.ask) {
        // Ответ на вопрос важнее подсказки, как начать.
    } else if (a.empty) {
        parts.push(
            h(
                'div',
                { class: 'nv-empty' },
                icon('fas fa-comments'),
                h('p', null, 'Записывайте в «Информацию по обращению» то, что говорит клиент.'),
                h(
                    'p',
                    { class: 'nv-muted' },
                    'Помощник по ходу разговора подскажет тему, вопросы, нужные алгоритмы и регламенты, а также как на такие вопросы отвечали раньше.',
                ),
            ),
        );
        if (a.trends?.length) parts.push(trendsSection(a.trends));
        const stale = staleTrendsNote(a.trendFreshness);
        if (stale) parts.push(stale);
    } else {
        const head = h('div', { class: 'nv-topic' });
        if (a.topicId) {
            appendAll(
                head,
                h(
                    'p',
                    { class: 'nv-topic-title' },
                    h('span', { class: 'nv-muted' }, `${capital(a.topicConfidence)}: `),
                    a.topics[0].label,
                ),
                a.evidence.length
                    ? h(
                          'p',
                          { class: 'nv-muted nv-small' },
                          `Почему: ${a.evidence.map((s) => `«${displayWord(s)}»`).join(', ')}`,
                      )
                    : null,
            );
        } else
            head.append(
                h(
                    'p',
                    { class: 'nv-topic-title' },
                    'Тема пока не ясна — уточните у клиента, что он делает.',
                ),
            );
        if (a.intent.id !== 'other')
            head.append(
                h(
                    'p',
                    { class: 'nv-muted nv-small' },
                    `Обращение: ${a.intent.label.toLowerCase()}`,
                ),
            );
        head.append(topicBars(a.topics));
        const understood = caseView(a.caseSummary);
        if (understood) head.append(understood);
        parts.push(section(null, head));
    }
    if (state.callTotal > 1)
        parts.unshift(
            h(
                'p',
                { class: 'nv-muted nv-small nv-call-mark' },
                icon('fas fa-phone'),
                ` Обращение ${state.callIndex + 1} из ${state.callTotal}: подсказки только по нему. Ctrl+Enter в заметках — новый звонок.`,
            ),
        );
    for (const tip of a.empty ? [] : a.tips) {
        const mass = a.trend && tip.startsWith('Похоже на массовую проблему');
        parts.push(
            h(
                'p',
                { class: mass ? 'nv-callout nv-callout--warn' : 'nv-callout' },
                icon(mass ? 'fas fa-tower-broadcast' : 'fas fa-circle-info'),
                h('span', null, tip),
            ),
        );
    }

    const routes = (a.routes || []).filter(notHidden('route'));
    if (routes.length && !a.empty) parts.push(routesSection(routes));

    if (a.client && !a.empty) parts.push(clientSection(a.client));

    const asks = [...a.facts.map((f) => ({ text: f.ask }))];
    // Дословный текст просит уже «Спросите клиента»; остальные вопросы — с вариантами ответа.
    if (a.question?.options) asks.push({ text: a.question.ask, q: a.question });
    for (const x of a.articleAsks || []) asks.push({ text: x.text, from: x });
    if (asks.length && !a.empty) {
        parts.push(
            section(
                'Спросите клиента',
                knownView(a.known, () => renderHints()),
                ...asks.map((x) =>
                    h(
                        'div',
                        { class: 'nv-ask' },
                        h(
                            'div',
                            { class: 'nv-ask-row' },
                            h('p', null, x.text),
                            iconButton('fa-copy', 'Скопировать вопрос', () =>
                                copyText(x.text, 'Вопрос скопирован'),
                            ),
                        ),
                        x.q ? answerButtons(x.q, () => renderHints()) : null,
                        x.from
                            ? h(
                                  'button',
                                  {
                                      type: 'button',
                                      class: 'nv-fact-src',
                                      title: 'Вопрос из материала базы — открыть',
                                      onClick: () => {
                                          const m = state.knowledge?.byKey?.get(x.from.key);
                                          if (m) openMaterial(m);
                                      },
                                  },
                                  icon('fas fa-book-open'),
                                  ` ${clip(x.from.title, 70)}`,
                              )
                            : null,
                    ),
                ),
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton('Разобраться по шагам', 'fa-stethoscope', () => switchTab('diag')),
                ),
            ),
        );
    }
    if (a.causes?.length && !a.empty) parts.push(causesSection(a.causes, 2));
    const materials = a.materials.filter(notHidden('material'));
    if (materials.length) {
        // Уверенные — сразу; остальное свёрнуто. Уверенных нет — два ближайших.
        const sure = materials.filter((m) => m.sure !== false);
        // Ответа, похоже, нет совсем — ближайшее свёрнуто, но доступно одним нажатием.
        const first = a.none ? [] : sure.length && !a.weak ? sure : materials.slice(0, 2);
        const rest = materials.filter((m) => !first.includes(m));
        parts.push(
            section(
                'Из вашей базы',
                // Слабое совпадение: точного ответа в базе, скорее всего, нет — честно говорим.
                a.weak
                    ? h(
                          'p',
                          { class: 'nv-weak', role: 'note' },
                          icon('fas fa-circle-question'),
                          h('span', null, weakNote(a)),
                      )
                    : null,
                first.length ? materialList(first) : null,
                rest.length ? moreMaterials(rest, first.length > 0) : null,
            ),
        );
    }
    if (a.replies.length) {
        parts.push(
            section(
                'Как отвечали раньше',
                ...a.replies.filter(notHidden('reply')).map((r) =>
                    h(
                        'div',
                        { class: 'nv-reply' },
                        h('p', { class: 'nv-muted nv-small' }, `Клиент: ${clip(r.text, 120)}`),
                        h('p', null, r.answer),
                        h(
                            'div',
                            { class: 'nv-actions' },
                            textButton('В ответ', 'fa-reply', () => {
                                signal('reply', r.key, 'insert');
                                insertIntoReply(r.answer);
                            }),
                            textButton('Копировать', 'fa-copy', () => {
                                signal('reply', r.key, 'copy');
                                copyText(r.answer);
                            }),
                            rateButtons('reply', r.key, '.nv-reply'),
                        ),
                    ),
                ),
            ),
        );
    }
    if (a.colleagues?.length || a.memos?.length) {
        parts.push(
            section(
                'Из рабочих чатов',
                a.memos?.length
                    ? h(
                          'ul',
                          { class: 'nv-list' },
                          a.memos.filter(notHidden('tip')).map((m) =>
                              h(
                                  'li',
                                  { class: 'nv-item' },
                                  h(
                                      'button',
                                      {
                                          type: 'button',
                                          class: 'nv-item-main',
                                          'aria-expanded': 'false',
                                          onClick: (e) => toggleMemo(e.currentTarget, m),
                                      },
                                      h(
                                          'span',
                                          { class: `nv-kind nv-kind--${m.kind}` },
                                          materialDisplay(m).kind,
                                      ),
                                      h('span', { class: 'nv-item-title' }, m.title),
                                      h(
                                          'span',
                                          { class: 'nv-item-snippet' },
                                          clip(materialDisplay(m).snippet, 150),
                                      ),
                                  ),
                                  rateButtons('tip', m.key, '.nv-item'),
                              ),
                          ),
                      )
                    : null,
                ...(a.colleagues || []).filter(notHidden('reply')).map((c) =>
                    h(
                        'div',
                        { class: 'nv-reply' },
                        h(
                            'p',
                            { class: 'nv-muted nv-small' },
                            `${c.mentor ? 'Вопрос наставнику' : 'Вопрос в рабочем чате'}${c.builtIn ? ' · встроено' : ''}${c.date ? ` · ${c.date}` : ''}: ${clip(c.text, 160)}`,
                        ),
                        h('p', null, c.answer),
                        c.ok
                            ? h(
                                  'p',
                                  { class: 'nv-ok-badge' },
                                  icon('fas fa-circle-check'),
                                  ' Проверено: после этого совета написали «помогло»',
                              )
                            : null,
                        h(
                            'div',
                            { class: 'nv-actions' },
                            textButton('Копировать', 'fa-copy', () => {
                                signal('reply', c.key, 'copy');
                                copyText(c.answer);
                            }),
                            rateButtons('reply', c.key, '.nv-reply'),
                        ),
                    ),
                ),
            ),
        );
    }
    if (a.quiz?.length) {
        parts.push(
            section(
                'Как правильно (из тестов)',
                ...a.quiz.map((q) =>
                    h(
                        'div',
                        { class: 'nv-reply' },
                        h(
                            'p',
                            { class: 'nv-muted nv-small' },
                            `${q.source || 'Тест'}: ${clip(q.title, 220)}`,
                        ),
                        h('p', null, q.text.replace(/^Правильно:\s*/, '')),
                    ),
                ),
            ),
        );
    }
    if (a.cases.length) {
        parts.push(
            section(
                'Похожие обращения',
                h(
                    'ul',
                    { class: 'nv-list' },
                    a.cases.filter(notHidden('case')).map((c) =>
                        h(
                            'li',
                            { class: 'nv-item' },
                            h(
                                'button',
                                {
                                    type: 'button',
                                    class: 'nv-item-main',
                                    disabled: !c.href,
                                    onClick: () => openMaterial(c),
                                },
                                h(
                                    'span',
                                    { class: 'nv-kind' },
                                    `${KIND_LABELS[c.kind] || ''}${c.date ? ` · ${c.date}` : ''}${c.count > 1 ? ` · похожих: ${c.count}` : ''}`,
                                ),
                                h('span', { class: 'nv-item-snippet' }, clip(c.text, 200)),
                            ),
                            rateButtons('case', c.key, '.nv-item'),
                        ),
                    ),
                ),
            ),
        );
    }
    if (a.checklist.length)
        parts.push(section('Что проверить', checklist(a.channel || a.topicId, a.checklist)));
    if (!a.empty && !a.materials.length && a.withheld > 0)
        // Найденное не прошло проверку пригодности: лучше честно промолчать, чем подсказать не то.
        parts.push(
            h(
                'p',
                { class: 'nv-weak', role: 'note' },
                icon('fas fa-circle-question'),
                h(
                    'span',
                    null,
                    'Уверенного ответа в базе нет: найденное слишком мало похоже на это обращение. Уточните у клиента текст ошибки, где и на каком шаге она появляется.',
                ),
            ),
        );
    else if (!a.empty && !a.materials.length && !a.replies.length)
        parts.push(
            h(
                'p',
                { class: 'nv-muted nv-small' },
                'В базе пока нет материалов по этому обращению. Добавьте алгоритм или регламент — помощник начнёт их предлагать.',
            ),
        );
    body.replaceChildren(...parts);
}

/** Почему найденному не стоит доверять целиком: сначала проверяемый факт, потом оценка. */
function weakNote(a) {
    if (a.missingError)
        return `Ошибки «${clip(a.missingError, 90)}» в базе нет. Ниже — похожие случаи: решение может отличаться.`;
    if (a.none)
        return 'Ответа на это обращение в базе, похоже, нет. Уточните у клиента текст ошибки, где и на каком шаге она появляется.';
    return 'Точного ответа в базе, похоже, нет — ниже ближайшее. Ответьте на вопросы выше или в «Диагностике»: подбор станет точнее.';
}

/**
 * Пункты «что проверить» с отметками. Пункт — строка или { text, src }: src — откуда пункт
 * (факт из заметок, решение из базы), чтобы было видно, почему он здесь.
 */
function checklist(topicId, items) {
    return h(
        'ul',
        { class: 'nv-check' },
        items.map((item, i) => {
            const text = typeof item === 'string' ? item : item.text;
            const src = typeof item === 'string' ? '' : item.src || '';
            // Шаг из статьи базы: источник — кнопка, открывающая статью.
            const doc =
                typeof item === 'object' && item.kind === 'article' && item.key
                    ? state.knowledge?.byKey?.get(item.key)
                    : null;
            // Ключ — по тексту: при смене плана отметка остаётся у своего пункта.
            const key = `${topicId}:${text.slice(0, 80) || i}`;
            const box = h('input', {
                type: 'checkbox',
                class: ui('check'),
                checked: state.checked.has(key),
            });
            box.addEventListener('change', () =>
                box.checked ? state.checked.add(key) : state.checked.delete(key),
            );
            return h(
                'li',
                null,
                h(
                    'label',
                    null,
                    box,
                    h(
                        'span',
                        null,
                        text,
                        src && !doc ? h('span', { class: 'nv-check-src' }, capital(src)) : null,
                    ),
                ),
                doc && (src || item.more)
                    ? h(
                          'button',
                          {
                              type: 'button',
                              class: 'nv-fact-src nv-check-open',
                              title: 'Открыть статью',
                              onClick: () => openMaterial(doc),
                          },
                          icon('fas fa-book-open'),
                          ` ${item.more ? `Ещё ${item.more} ${pluralRu(item.more, 'шаг', 'шага', 'шагов')} — в статье` : capital(src)}`,
                      )
                    : null,
            );
        }),
    );
}

/** append без «null» в тексте (Element.append превращает null в строку). */
const appendAll = (el, ...nodes) =>
    el.append(...nodes.filter((n) => n !== null && n !== undefined && n !== false));

const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function iconButton(ic, label, onClick) {
    const b = h(
        'button',
        { type: 'button', class: 'nv-icon-btn', title: label, 'aria-label': label },
        icon(`fas ${ic}`),
    );
    b.addEventListener('click', onClick);
    return b;
}

/**
 * 👍/👎 к подсказке — обучение с подкреплением (novice-feedback.js). 👎 значит «не подходит
 * к этому обращению»: подсказка скрывается, похожие на неё опускаются, и помощник сразу ищет
 * замену; в похожих обращениях она будет ниже, в других вопросах той же темы — как прежде.
 * @param {string} kind вид подсказки (material, reply, case, route, tip, phrase…)
 * @param {string} item ключ подсказки
 * @param {string} [hostSel] селектор элемента подсказки, который скрыть по 👎
 */
function rateButtons(kind, item, hostSel) {
    const ctx = state.advice?.topicId || null;
    const query = state.advice?.query || '';
    // Предметная подпись обращения: отказ перенесётся только на совместимые обращения.
    const sig = state.advice?.caseSig || null;
    const box = h('span', { class: 'nv-rate', role: 'group', 'aria-label': 'Оценить подсказку' });
    // Материал из текущей выдачи: по его отличиям от обращения определяется причина 👎.
    const material =
        kind === 'material' ? (state.advice?.materials || []).find((m) => m.key === item) : null;
    const rateMaterial = (signal) => {
        if (!material) return null;
        let r = null;
        updateLearning((l) => {
            r = learnFromRating(l, material, signal);
        }).then((l) => (state.learning = l));
        return r || dislikeReason(material);
    };
    const up = iconButton('fa-thumbs-up', 'Полезно — показывать выше', () => {
        if (up.classList.contains('is-on')) return;
        giveFeedback({ kind, item, ctx, signal: 'up', query, sig }).then(
            (l) => (state.learning = l),
        );
        rateMaterial('up');
        up.classList.add('is-on');
        down.classList.remove('is-on');
        up.setAttribute('aria-pressed', 'true');
        notify.success('Учту: такие подсказки будут выше в похожих обращениях.');
    });
    const down = iconButton(
        'fa-thumbs-down',
        'Не подходит к этому обращению — убрать и найти другое',
        () => {
            if (down.classList.contains('is-on')) return;
            const tab = state.tab;
            giveFeedback({ kind, item, ctx, signal: 'down', query, sig }).then(
                (l) => (state.learning = l),
            );
            down.classList.add('is-on');
            up.classList.remove('is-on');
            down.setAttribute('aria-pressed', 'true');
            state.hidden.add(`${kind}|${item}`);
            const host = hostSel ? box.closest(hostSel) : null;
            if (host) host.classList.add('nv-dismissed');
            const why = rateMaterial('down');
            const dimNote = why?.dims?.length
                ? ` Похоже, ${REASON_LABELS[why.reason]} — буду строже проверять это в других обращениях.`
                : why?.reason
                  ? ` Похоже, ${REASON_LABELS[why.reason]}.`
                  : '';
            notify.info(`Учту: к этому обращению не подходит. Ищу другие варианты.${dimNote}`);
            // Пересобрать подсказки без отвергнутого: на его место — следующие по смыслу.
            setTimeout(() => {
                if (host) host.remove();
                if (state.tab === tab && tab === 'hints') renderHints();
                else if (state.tab === tab && tab === 'diag') renderDiag();
            }, 320);
        },
    );
    up.setAttribute('aria-pressed', 'false');
    down.setAttribute('aria-pressed', 'false');
    box.append(up, down);
    return box;
}

/** Подсказка скрыта 👎 в текущем звонке. */
const notHidden = (kind) => (x) => !state.hidden.has(`${kind}|${x.key || x.id}`);

function textButton(label, ic, onClick, primary = false) {
    const b = h(
        'button',
        { type: 'button', class: primary ? 'nv-btn nv-btn--primary' : 'nv-btn' },
        ic ? icon(`fas ${ic}`) : null,
        h('span', null, label),
    );
    b.addEventListener('click', onClick);
    return b;
}

// ---------------------------------------------------------------------------
// Диагностика
// ---------------------------------------------------------------------------

/** Записать ответ и показать следующий вопрос; фокус остаётся в карточке вопроса. */
function answerDiag(qid, value) {
    state.answers[qid] = value;
    renderDiag();
    body.querySelector('.nv-qcard .nv-option, .nv-qcard textarea')?.focus({ preventScroll: true });
}

/** Поле для дословного ответа: текст ошибки, причина отказа, документ. */
function textAnswer(q) {
    const area = h('textarea', {
        class: 'nv-qtext',
        rows: 2,
        placeholder: 'Запишите со слов клиента',
        'aria-label': q.ask,
        dataset: { noAppLinks: '' },
    });
    // Подсказки пересобираются в фоне: начатый ответ не теряется.
    area.value = state.qdraft?.id === q.id ? state.qdraft.text : '';
    area.addEventListener('input', () => (state.qdraft = { id: q.id, text: area.value }));
    const save = () => {
        const v = area.value.trim().replace(/\s+/g, ' ');
        if (!v) return area.focus();
        // Текст идёт в заметки: по нему ищутся материалы и причины.
        state.qdraft = null;
        appendToNotes(q.note(v), true);
        answerDiag(q.id, 'said');
    };
    area.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        save();
    });
    return h(
        'div',
        { class: 'nv-qform' },
        area,
        h(
            'div',
            { class: 'nv-actions' },
            textButton('Записать', 'fa-check', save, true),
            textButton('Клиент не знает', '', () => answerDiag(q.id, SKIP)),
        ),
    );
}

/** Карточка вопроса: что спросить, зачем и варианты ответа. */
function questionCard(iv) {
    const q = iv.next;
    let options;
    if (q.kind === 'text') options = textAnswer(q);
    else {
        options = answerButtons(q, () => answerDiag(q.id, state.answers[q.id]));
        // «Не знает» — тоже ответ: стоит в одном ряду с остальными.
        const skip = h(
            'button',
            { type: 'button', class: 'nv-option nv-option--skip' },
            q.self ? 'Не проверить' : 'Клиент не знает',
        );
        skip.addEventListener('click', () => answerDiag(q.id, SKIP));
        options.append(skip);
    }
    const short = (c) => `«${clip(c.label, 60)}»`;
    return section(
        `${iv.ready ? 'Уточнить ещё' : 'Спросите'} · вопрос ${iv.asked + 1}`,
        h(
            'div',
            { class: 'nv-qcard' },
            h(
                'div',
                { class: 'nv-q-head' },
                h('p', { class: 'nv-q' }, q.ask),
                q.self
                    ? null
                    : iconButton('fa-copy', 'Скопировать вопрос', () =>
                          copyText(q.ask, 'Вопрос скопирован'),
                      ),
            ),
            q.hint ? h('p', { class: 'nv-muted nv-small' }, q.hint) : null,
            iv.why
                ? h(
                      'p',
                      { class: 'nv-muted nv-small' },
                      `Зачем: поможет отличить ${short(iv.why[0])} от ${short(iv.why[1])}.`,
                  )
                : null,
            options,
        ),
    );
}

/** Версия: насколько вероятна, как убедиться, что делать и помогло ли. */
function causeRow(c, iv, { open = false, lead = 1, plan = [] } = {}) {
    const solved = iv.solved?.id === c.id;
    const steps = h('div', { class: 'nv-ver-body', hidden: !open });
    const result = (v) => {
        state.answers[`fix:${c.id}`] = v;
        if (v === 'yes') {
            confirmCause(c.id).then((l) => (state.learning = l));
            if (state.advice?.topicId) confirmTopic(state.advice.topicId);
            if (c.source) signal('cause', c.source.id, 'copy');
            notify.success('Отлично! Помощник учтёт это в следующих обращениях.');
        } else notify.info('Понял. Эту причину исключаю, проверяем следующую.');
        renderDiag();
    };
    appendAll(
        steps,
        h('p', { class: 'nv-ver-check' }, h('b', null, 'Как убедиться: '), c.check),
        checklist(`fix:${c.id}`, c.fix),
        plan.length ? h('p', { class: 'nv-ver-check' }, h('b', null, 'Из вашей базы')) : null,
        plan.length ? checklist(`plan:${c.id}`, plan) : null,
        solved
            ? null
            : h(
                  'div',
                  { class: 'nv-actions' },
                  textButton('Помогло', 'fa-check', () => result('yes'), true),
                  textButton('Не помогло', 'fa-xmark', () => result('no')),
              ),
    );
    const head = h(
        'button',
        {
            type: 'button',
            class: 'nv-ver-head',
            'aria-expanded': String(open),
            onClick: () => {
                steps.hidden = !steps.hidden;
                head.setAttribute('aria-expanded', String(!steps.hidden));
            },
        },
        h('span', { class: 'nv-ver-title' }, c.label),
        h(
            'span',
            { class: 'nv-ver-word' },
            solved ? 'решено' : c.failed ? 'не помогло' : likelyWord(c.p, lead),
        ),
        icon('fas fa-chevron-down'),
        h(
            'span',
            { class: 'nv-bar', 'aria-hidden': 'true' },
            h('span', { style: { width: `${Math.max(3, Math.round(c.p * 100))}%` } }),
        ),
    );
    return h('li', { class: c.failed ? 'nv-ver is-failed' : 'nv-ver' }, head, steps);
}

function renderDiag() {
    const k = state.knowledge;
    const a = refreshAdvice();
    if (!a) return;
    const iv = a.interview;
    const notes = state.lastNotes;
    const parts = [];
    // Продукт или вопрос не нашей линии (Астрал.Отчет, 1С-ЭДО, оплата…) — сначала маршрут.
    const routes = routeCall(notes, {
        phones: k.phones,
        learning: state.learning,
        topicId: a.topicId,
        exclude: state.hidden,
        dislikes: appealDislikes(state.learning, a.query || ''),
    }).filter(notHidden('route'));
    if (routes.length) parts.push(routesSection(routes));

    // План из базы: шаги по фактам заметок и решение из статьи — внутри главной версии.
    const causes = (a.causes || []).filter(notHidden('cause'));
    const plan = caseChecklist(a.topicId ? a.topics[0] : null, iv.kase, {
        causes,
        solution: a.solution || null,
    }).filter((x) => x.kind !== 'topic');
    const inPlan = new Set(plan.map((x) => x.cause).filter(Boolean));

    const best = iv.solved || iv.causes[0];
    const lead = best.p / (iv.causes[1]?.p || 1e-9);
    const rows = iv.solved
        ? [iv.solved]
        : iv.causes.filter((c, i) => !c.failed && (i === 0 || c.p >= 0.04)).slice(0, 5);
    // Пока ничего не известно, список версий — случайный: сначала вопрос.
    const started = iv.informed;
    const versions = section(
        iv.solved
            ? 'Решено'
            : iv.ready && best.p >= READY.p
              ? 'Что делать'
              : 'Версии — от вероятной к менее вероятной',
        h(
            'ul',
            { class: 'nv-vers' },
            [...rows, ...(iv.solved ? [] : iv.causes.filter((c) => c.failed))].map((c) => {
                const main = c.id === best.id;
                return causeRow(c, iv, {
                    open: main && iv.ready,
                    lead: main ? lead : 1,
                    // Решение той же записи базы второй раз не показывается.
                    plan: main ? plan.filter((x) => !(c.source && x.cause === c.source.id)) : [],
                });
            }),
        ),
        started
            ? h(
                  'div',
                  { class: 'nv-actions' },
                  textButton('Итог в заметки', 'fa-file-pen', () =>
                      appendToNotes(interviewSummary(iv, state.answers, causes)),
                  ),
              )
            : null,
    );
    const question = iv.next ? questionCard(iv) : null;
    if (iv.ready) appendParts(parts, versions, question);
    else appendParts(parts, question, started ? versions : null);

    const understood = [caseView(a.caseSummary), knownView(iv.known, () => renderDiag())].filter(
        Boolean,
    );
    if (understood.length) parts.push(section('Понято из заметок', ...understood));
    // Другие решения из базы по симптомам, которые не вошли в план.
    const own = new Set(iv.causes.map((c) => c.source?.id).filter(Boolean));
    const rest = causes.filter((c) => !inPlan.has(c.id) && !own.has(c.id));
    if (rest.length) parts.push(causesSection(rest, 3));

    const answered = Object.entries(state.answers).filter(([, v]) => v !== REASK);
    if (answered.length) {
        parts.push(
            section(
                'Ответы',
                h(
                    'ul',
                    { class: 'nv-answers' },
                    answered.map(([qid, oid]) => {
                        const fix = qid.startsWith('fix:');
                        const q = fix ? null : interviewQuestion(qid, causes);
                        const name = fix
                            ? iv.causes.find((c) => c.id === qid.slice(4))?.label
                            : q?.short;
                        if (!name) return null;
                        const value = fix
                            ? oid === 'yes'
                                ? 'помогло'
                                : 'не помогло'
                            : oid === SKIP
                              ? 'неизвестно'
                              : q.options?.find((x) => x.id === oid)?.label || 'записано в заметки';
                        return h(
                            'li',
                            null,
                            h('span', null, `${name} — `, h('b', null, value)),
                            iconButton('fa-rotate-left', `Изменить ответ: ${name}`, () => {
                                delete state.answers[qid];
                                renderDiag();
                            }),
                        );
                    }),
                ),
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton('Начать заново', 'fa-arrows-rotate', () => {
                        state.answers = {};
                        state.checked.clear();
                        renderDiag();
                    }),
                ),
            ),
        );
    }
    const typing = document.activeElement?.classList.contains('nv-qtext');
    body.replaceChildren(...parts);
    if (typing) body.querySelector('.nv-qtext')?.focus({ preventScroll: true });
}

const appendParts = (parts, ...items) => parts.push(...items.filter(Boolean));

function appendToNotes(text, quiet = false) {
    const f = notesField();
    if (!f) {
        notify.warning('Поле «Информация по обращению» не найдено.');
        return;
    }
    f.value = f.value.trimEnd() ? `${f.value.trimEnd()}\n${text}` : text;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    if (!quiet) notify.success('Добавлено в заметки.');
}

// ---------------------------------------------------------------------------
// Ответ: черновик, автодополнение, «Обработать»
// ---------------------------------------------------------------------------

let replyDraft = '';
let replyResult = null;

function insertIntoReply(text) {
    replyDraft = replyDraft.trim() ? `${replyDraft.trimEnd()} ${text}` : text;
    replyResult = null;
    switchTab('reply');
}

const PHRASE_GROUPS = [
    ['Начало', [0, 1, 2, 3, 4]],
    ['Ожидание', [6, 7, 8, 9]],
    ['Сочувствие', [10, 11, 12]],
    ['Завершение', [16, 17, 18, 19]],
];

function renderReply() {
    const parts = [];
    const area = h('textarea', {
        class: 'nv-draft',
        id: 'noviceReplyDraft',
        rows: 6,
        spellcheck: true,
        placeholder:
            'Напишите ответ клиенту своими словами — помощник предложит продолжение (Tab) и приведёт текст к деловому стилю.',
        'aria-label': 'Черновик ответа клиенту',
        dataset: { noAppLinks: '' },
    });
    area.value = replyDraft;
    const ghost = h('div', { class: 'nv-ghost', 'aria-hidden': 'true' });
    const wrap = h('div', { class: 'nv-draft-wrap' }, ghost, area);
    attachAutocomplete(area, ghost);
    area.addEventListener('input', () => {
        replyDraft = area.value;
    });
    const live = h('div', { class: 'nv-live', 'aria-live': 'polite' });
    const refreshLive = attachLiveSuggestions(area, live, () => ({
        tone: state.tone,
        speller: spellerReady,
        skip: new Set([...rejectedRules(), ...state.skipNow]),
        prefer: trustedRules(),
        onDismiss: (c) => state.skipNow.add(ruleKey(c.from, c.to)),
        onChange: () => (replyDraft = area.value),
    }));
    // Словарь опечаток грузится при первом открытии вкладки «Ответ».
    if (!spellerReady) getSpeller().then((sp) => sp && area.isConnected && refreshLive());

    const tones = h(
        'div',
        { class: 'nv-seg', role: 'radiogroup', 'aria-label': 'Тон' },
        Object.values(TONES).map((t) => {
            const b = h(
                'button',
                {
                    type: 'button',
                    role: 'radio',
                    class: 'nv-seg-btn',
                    'aria-checked': String(state.tone === t.id),
                },
                t.label,
            );
            b.addEventListener('click', () => {
                state.tone = t.id;
                if (replyResult) runRewrite(area.value);
                renderReply();
            });
            return b;
        }),
    );
    const opt = (label, key) => {
        const box = h('input', { type: 'checkbox', class: ui('check'), checked: state[key] });
        box.addEventListener('change', () => {
            state[key] = box.checked;
        });
        return h('label', { class: 'nv-opt' }, box, h('span', null, label));
    };
    parts.push(
        section(
            'Черновик ответа',
            wrap,
            h('div', { class: 'nv-row' }, tones),
            h('div', { class: 'nv-row' }, opt('Приветствие', 'greet'), opt('Завершение', 'close')),
            h(
                'div',
                { class: 'nv-actions' },
                textButton(
                    'Обработать',
                    'fa-wand-magic-sparkles',
                    () => {
                        runRewrite(area.value);
                        renderReply();
                    },
                    true,
                ),
                textButton(
                    'Копировать',
                    'fa-copy',
                    () => area.value.trim() && copyText(area.value, 'Ответ скопирован'),
                ),
                iconButton('fa-eraser', 'Очистить черновик', () => {
                    replyDraft = '';
                    replyResult = null;
                    renderReply();
                }),
            ),
            live,
            h(
                'p',
                { class: 'nv-muted nv-small' },
                'Обработать текст в любом поле приложения: выделите его и нажмите Ctrl+Alt+P.',
            ),
        ),
    );
    if (replyResult)
        parts.push(
            resultView(
                replyResult,
                area.value,
                (text) => {
                    replyDraft = text;
                    replyResult = null;
                    renderReply();
                },
                () => {
                    replyResult = null;
                    renderReply();
                },
                {
                    onUndo: (c) => {
                        state.skipNow.add(ruleKey(c.from, c.to));
                        runRewrite(area.value);
                        renderReply();
                    },
                    onPick: (c) => {
                        state.preferNow.add(ruleKey(c.from, c.to));
                        runRewrite(area.value);
                        renderReply();
                    },
                },
            ),
        );
    parts.push(
        section(
            'Типовые фразы',
            ...PHRASE_GROUPS.map(([label, idx]) =>
                h(
                    'div',
                    { class: 'nv-phrases' },
                    h('span', { class: 'nv-muted nv-small' }, label),
                    idx.map((i) => {
                        const text = BUILTIN_PHRASES[i];
                        const b = h(
                            'button',
                            { type: 'button', class: 'nv-chip', title: text },
                            text.replace(/\{имя\}/, '…'),
                        );
                        b.addEventListener('click', () =>
                            insertIntoReply(text.replace(/\{имя\}/, '').replace(/\s+,/, ',')),
                        );
                        return b;
                    }),
                ),
            ),
        ),
    );
    body.replaceChildren(...parts);
}

/** Правки текста, которые специалист раз за разом отменял: «Обработать» их не делает. */
export function rejectedRules() {
    return rejectedItems(state.learning, 'rule');
}

/** Выученное глубокой моделью для «Обработать»: формы «ты» → «Вы» и сленг → термин базы. */
let learnedCache = { deep: null, value: null };
export function learnedRewrite() {
    const d = state.deep || null;
    if (learnedCache.deep !== d)
        learnedCache = {
            deep: d,
            value: d
                ? {
                      imperatives: new Map(d.imperatives.map(([a, b]) => [a, b])),
                      jargon: new Map(d.jargon.map((x) => [x[0], x[1]])),
                  }
                : null,
        };
    return learnedCache.value;
}

function runRewrite(text) {
    replyResult = rewriteText(text, {
        learned: learnedRewrite(),
        tone: state.tone,
        greet: state.greet,
        close: state.close,
        bank: state.knowledge?.bank || null,
        speller: spellerReady,
        skip: new Set([...rejectedRules(), ...state.skipNow]),
        prefer: trustedRules(),
    });
    // Словарь ещё грузится — пересчитать, когда загрузится (опечатки по словарю).
    if (!spellerReady)
        getSpeller().then((sp) => {
            if (sp && replyResult && state.tab === 'reply') {
                runRewrite(replyDraft || text);
                renderReply();
            }
        });
}

const REASON_ORDER = [
    'опечатка',
    'разговорное слово',
    'речевой стандарт',
    'слово-паразит',
    'обращение на «Вы»',
    'обращение «Вы» с заглавной',
    'деловой стиль',
    'как пишет наставник',
    'короче и проще',
    'лишний оборот',
    'текст без КАПСа',
    'аббревиатура',
    'пунктуация',
    'приветствие',
    'завершение ответа',
];

/**
 * Результат «Обработать»: правки подсвечены, ниже — советы и формулировки из базы.
 * @param {ReturnType<typeof rewriteText>} r
 */
/** Правки, которые можно отменить по одной (пунктуация и рамка ответа — целиком). */
const UNDO_SKIP_REASONS = new Set(['пунктуация', 'приветствие', 'завершение ответа']);
export function undoableChanges(r) {
    const seen = new Set();
    return r.changes.filter((c) => {
        if (!c.from || UNDO_SKIP_REASONS.has(c.reason) || !/\p{L}/u.test(c.from)) return false;
        const k = ruleKey(c.from, c.to);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

/** «Возможно, опечатка» — варианты исправления (до двух на слово), выбираются кликом. */
export function doubtEdits(r) {
    return (r.spelling || []).flatMap((d) =>
        (d.suggestions || [])
            .slice(0, 2)
            .map((to) => ({ from: d.found, to, reason: 'возможно, опечатка', doubt: true })),
    );
}

/** Исправления опечаток, которые специалист выбирал не раз, — делаются сразу. */
export function trustedRules() {
    return new Set([...trustedItems(state.learning, 'rule'), ...state.preferNow]);
}

/** Отзыв о правках «Обработать»: принято — награда правилам, отменено — штраф. */
export function rateRules(changes, sig) {
    const evs = changes
        .slice(0, 40)
        .map((c) => ({ kind: 'rule', item: ruleKey(c.from, c.to), signal: sig }));
    if (evs.length) giveFeedback(evs).then((l) => (state.learning = l));
}

/** Проверка сроков и чисел текста по базе знаний (novice-facts.js). */
export function factsFor(text) {
    let out = [];
    try {
        out = checkFacts(text, factIndexOf(state.knowledge));
    } catch {
        out = [];
    }
    // Утверждения «нужно / не нужно / можно / нельзя» (novice-claims.js). «Частично» не
    // показывается: совпадение предмета слабое, предупреждение было бы шумом.
    try {
        for (const s of checkStatements(text, statementIndexOf(state.knowledge)))
            if (s.state !== 'partial')
                out.push({
                    verdict: 'statement',
                    state: s.state,
                    claim: { raw: s.sentence },
                    facts: s.sources,
                    strong: s.state === 'refuted',
                });
    } catch {
        /* проверка утверждений необязательна */
    }
    return out;
}

const STATEMENT_HEAD = {
    refuted: (t) => `В базе сказано обратное: «${clip(t, 90)}» — сверьте`,
    conditional: (t) =>
        `В базе обратное, но с условием: «${clip(t, 90)}» — уточните, подходит ли случай клиента`,
    otherChannel: (t) =>
        `«${clip(t, 90)}»: в базе для этого документа указан другой канал — сверьте`,
    conflict: (t) => `Источники в базе расходятся по «${clip(t, 90)}» — сверьте, какой актуален`,
    outdated: (t) =>
        `«${clip(t, 90)}» подтверждается только устаревшим материалом — проверьте, действует ли`,
};

/**
 * Блок «Проверка по базе»: расхождения — предупреждением с цитатой и источником,
 * совпадения — коротко «сверено». Замена значения — одной кнопкой.
 * @param {ReturnType<typeof checkFacts>} facts
 * @param {() => string} getText текущий текст результата
 * @param {(text: string) => void} onApply
 */
export function factsView(facts, getText, onApply) {
    if (!facts?.length) return null;
    // Расхождения, противоречия между источниками и сроки в других единицах — с цитатами.
    const conflicts = facts.filter(
        (f) =>
            ['conflict', 'disputed', 'units'].includes(f.verdict) ||
            (f.verdict === 'statement' && f.state !== 'confirmed'),
    );
    const agrees = facts.filter((f) => f.verdict === 'agree');
    const confirmed = facts.filter((f) => f.verdict === 'statement' && f.state === 'confirmed');
    const source = (f) =>
        f.key
            ? h(
                  'button',
                  {
                      type: 'button',
                      class: 'nv-fact-src',
                      title: 'Открыть источник',
                      onClick: () => {
                          const m = state.knowledge?.byKey?.get(f.key);
                          if (m) openMaterial(m);
                      },
                  },
                  icon('fas fa-book-open'),
                  ` ${f.title || 'Источник'}`,
              )
            : null;
    return h(
        'div',
        { class: 'nv-facts', role: 'group', 'aria-label': 'Проверка по базе знаний' },
        conflicts.map((c) =>
            h(
                'div',
                { class: `nv-fact nv-fact--${c.strong ? 'conflict' : 'doubt'}`, role: 'note' },
                h(
                    'p',
                    { class: 'nv-fact-head' },
                    icon(`fas ${c.strong ? 'fa-triangle-exclamation' : 'fa-circle-question'}`),
                    h(
                        'span',
                        null,
                        c.verdict === 'statement'
                            ? STATEMENT_HEAD[c.state](c.claim.raw)
                            : c.verdict === 'disputed'
                              ? `Источники в базе называют разные сроки для «${c.claim.raw}» — сверьте, какой актуален`
                              : c.verdict === 'units'
                                ? `Срок «${c.claim.raw}» в базе указан в других единицах (рабочие и календарные дни) — сверьте по календарю`
                                : c.strong
                                  ? `Срок «${c.claim.raw}» расходится с базой знаний`
                                  : `Сверьте срок «${c.claim.raw}» — в базе похожий случай с другим сроком`,
                    ),
                ),
                c.facts.map((f) =>
                    h('blockquote', { class: 'nv-fact-quote' }, h('p', null, f.text), source(f)),
                ),
                c.replace
                    ? h(
                          'div',
                          { class: 'nv-actions' },
                          textButton(`Исправить на «${c.replace}»`, 'fa-right-left', () => {
                              const text = getText();
                              const at = text.indexOf(c.claim.raw);
                              if (at < 0) return;
                              onApply(
                                  text.slice(0, at) +
                                      c.replace +
                                      text.slice(at + c.claim.raw.length),
                              );
                          }),
                      )
                    : null,
            ),
        ),
        agrees.length || confirmed.length
            ? h(
                  'p',
                  { class: 'nv-fact nv-fact--ok' },
                  icon('fas fa-circle-check'),
                  h(
                      'span',
                      null,
                      ` Сверено с базой: ${[
                          ...agrees.map((a) => `«${a.claim.raw}»`),
                          ...(confirmed.length
                              ? [
                                    `${confirmed.length} ${confirmed.length === 1 ? 'утверждение' : confirmed.length < 5 ? 'утверждения' : 'утверждений'} «нужно / можно»`,
                                ]
                              : []),
                      ].join(', ')}`,
                  ),
              )
            : null,
    );
}

export function resultView(r, original, onAccept, onCancel, opts = {}) {
    const diff = h(
        'p',
        { class: 'nv-diff' },
        diffWords(original, r.text).map((p) =>
            p.type === 'same' ? p.text : h(p.type === 'add' ? 'ins' : 'del', null, p.text),
        ),
    );
    const counts = new Map();
    for (const c of r.changes) counts.set(c.reason, (counts.get(c.reason) || 0) + 1);
    const summary = [...counts.entries()]
        .sort((a, b) => REASON_ORDER.indexOf(a[0]) - REASON_ORDER.indexOf(b[0]))
        .map(([reason, n]) => `${reason}${n > 1 ? ` ×${n}` : ''}`)
        .join(' · ');
    let current = r.text;
    const undoable = opts.onUndo ? undoableChanges(r) : [];
    const accept = (text) => {
        rateRules(undoable, 'accept');
        onAccept(text);
    };
    const facts = r.facts || factsFor(r.text);
    const box = section(
        'Результат',
        factsView(facts, () => current, accept),
        diff,
        h('p', { class: 'nv-muted nv-small' }, summary || 'Текст уже в порядке — правок нет.'),
        undoable.length
            ? h(
                  'div',
                  { class: 'nv-edits', role: 'list', 'aria-label': 'Правки' },
                  undoable.map((c) =>
                      h(
                          'span',
                          { class: 'nv-edit', role: 'listitem', title: c.reason },
                          h('del', null, c.from),
                          ' → ',
                          h('ins', null, c.to || '∅'),
                          h(
                              'button',
                              {
                                  type: 'button',
                                  class: 'nv-edit-undo',
                                  title: 'Не исправлять так (помощник запомнит)',
                                  'aria-label': `Отменить правку «${c.from}» → «${c.to}»`,
                                  onClick: () => {
                                      rateRules([c], 'down');
                                      opts.onUndo(c);
                                  },
                              },
                              icon('fas fa-xmark'),
                          ),
                      ),
                  ),
              )
            : null,
        opts.onPick && r.spelling?.length
            ? h(
                  'div',
                  { class: 'nv-edits', role: 'list', 'aria-label': 'Возможные опечатки' },
                  h('span', { class: 'nv-muted nv-small' }, 'Возможно, опечатка:'),
                  doubtEdits(r).map((c) =>
                      h(
                          'button',
                          {
                              type: 'button',
                              class: 'nv-edit nv-edit--doubt',
                              role: 'listitem',
                              title: 'Исправить (помощник запомнит выбор)',
                              onClick: () => {
                                  rateRules([c], 'up');
                                  opts.onPick(c);
                              },
                          },
                          h('del', null, c.from),
                          ' → ',
                          h('ins', null, c.to),
                      ),
                  ),
              )
            : null,
        ...r.advice.map((a) =>
            h(
                'div',
                { class: 'nv-advice' },
                h(
                    'p',
                    null,
                    icon('fas fa-lightbulb'),
                    h('span', null, a.found ? ` «${a.found}»: ${a.tip}` : ` ${a.tip}`),
                ),
                a.better ? h('p', { class: 'nv-better' }, a.better) : null,
                a.replace
                    ? h(
                          'div',
                          { class: 'nv-actions' },
                          textButton(`Заменить на «${a.replace}»`, 'fa-right-left', () => {
                              const at = findWord(current, a.found);
                              if (at >= 0)
                                  current =
                                      current.slice(0, at) +
                                      a.replace +
                                      current.slice(at + a.found.length);
                              accept(current);
                          }),
                      )
                    : null,
                a.better && a.kind !== 'structure'
                    ? h(
                          'div',
                          { class: 'nv-actions' },
                          textButton('Добавить в ответ', 'fa-plus', () => {
                              current = `${current.trimEnd()} ${a.better}`;
                              accept(current);
                          }),
                      )
                    : null,
            ),
        ),
        ...r.suggestions.map((s) =>
            h(
                'div',
                { class: 'nv-advice' },
                h('p', { class: 'nv-muted nv-small' }, `Обычно пишут (${s.source.toLowerCase()}):`),
                h('p', { class: 'nv-better' }, s.better),
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton('Заменить предложение', 'fa-right-left', () => {
                        current = current.replace(s.sentence, s.better);
                        accept(current);
                    }),
                ),
            ),
        ),
        h(
            'div',
            { class: 'nv-actions' },
            textButton('Принять', 'fa-check', () => accept(current), true),
            textButton('Оставить как было', 'fa-rotate-left', onCancel),
        ),
    );
    return box;
}

/** Позиция слова целиком (кириллица: границы по буквам, а не \b). */
function findWord(text, w, from = 0) {
    const re = new RegExp(
        `(?<![\\p{L}\\d])${escapeRegExp(w)}(?![\\p{L}\\d])`,
        'gu',
    );
    re.lastIndex = from;
    const m = re.exec(text);
    return m ? m.index : -1;
}

/** Заменить первое вхождение слова в поле, сохранив курсор и историю правки (Ctrl+Z). */
function applyEdit(area, c) {
    const at = findWord(area.value, c.from);
    if (at < 0) return false;
    const caret = area.selectionStart;
    area.focus({ preventScroll: true });
    area.setSelectionRange(at, at + c.from.length);
    const ok = document.execCommand?.('insertText', false, c.to);
    if (!ok) area.setRangeText(c.to, at, at + c.from.length, 'end');
    const shift = c.to.length - c.from.length;
    const pos = caret > at ? Math.max(at, caret + shift) : caret;
    area.setSelectionRange(pos, pos);
    if (!ok) area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
}

/**
 * Подсказки по ходу набора: под полем — правки «было → стало» по законченным словам
 * (слово, которое ещё набирается, не трогается). Клик — применить, ✕ — не исправлять так
 * (отзыв в обучение), «Исправить всё» — все правки разом. Кнопка «Обработать» остаётся
 * для готовых длинных текстов: пунктуация, структура, приветствие.
 * @param {HTMLTextAreaElement} area
 * @param {HTMLElement} box
 * @param {() => {tone?:string, speller?:any, skip?:Set<string>, onDismiss?:Function, onChange?:Function}} getOpts
 */
export function attachLiveSuggestions(area, box, getOpts) {
    let timer = null;
    const refresh = () => {
        const text = area.value;
        const o = getOpts() || {};
        if (!text.trim() || text.length > 6000) return box.replaceChildren();
        // Слово под курсором ещё набирается: проверяется текст до его начала и после.
        const caret = area.selectionStart ?? text.length;
        let cut = caret;
        while (cut > 0 && /[\p{L}\d-]/u.test(text[cut - 1])) cut--;
        const typingWord = caret === text.length || !/[\p{L}\d]/u.test(text[caret] || '');
        const r = rewriteText(text, {
            learned: learnedRewrite(),
            tone: o.tone,
            greet: false,
            close: false,
            speller: o.speller,
            skip: o.skip,
            prefer: o.prefer,
        });
        const fromDocs = r.advice
            .filter((a) => a.replace)
            .map((a) => ({ from: a.found, to: a.replace, reason: 'по документу' }));
        const edits = [...undoableChanges(r), ...fromDocs, ...doubtEdits(r)].filter((c) => {
            const at = findWord(text, c.from);
            if (at < 0) return false;
            // Ещё набирается — не мешать.
            return !(typingWord && at === cut && at + c.from.length >= caret);
        });
        // Сроки, расходящиеся с базой, — сразу при наборе (только уверенные расхождения).
        const facts = factsFor(text).filter((f) => f.verdict === 'conflict' && f.strong);
        const factChips = facts.map((f) =>
            h(
                'button',
                {
                    type: 'button',
                    class: 'nv-edit nv-edit--fact',
                    title: `В базе: ${f.facts[0]?.text || ''}${f.facts[0]?.title ? ` (${f.facts[0].title})` : ''}`,
                    onClick: () => {
                        if (!f.replace) return switchTab('reply');
                        if (applyEdit(area, { from: f.claim.raw, to: f.replace })) o.onChange?.();
                        schedule();
                    },
                },
                icon('fas fa-triangle-exclamation'),
                ' ',
                h('del', null, f.claim.raw),
                f.replace ? [' → ', h('ins', null, f.replace)] : ' — сверьте с базой',
            ),
        );
        if (!edits.length && !factChips.length) return box.replaceChildren();
        // «Исправить всё» — только уверенные правки; опечатку с вариантами выбирают сами.
        const sure = edits.filter((c) => !c.doubt);
        const applyAll = () => {
            let n = 0;
            for (const c of sure) if (applyEdit(area, c)) n++;
            if (n) rateRules(sure, 'accept');
            o.onChange?.();
            schedule();
        };
        const chips = [
            ...factChips,
            ...edits.slice(0, 8).map((c) =>
                h(
                    'span',
                    { class: 'nv-edit nv-edit--live', title: c.reason },
                    h(
                        'button',
                        {
                            type: 'button',
                            class: 'nv-edit-apply',
                            title: `Исправить: ${c.reason}`,
                            onClick: () => {
                                if (applyEdit(area, c)) rateRules([c], c.doubt ? 'up' : 'accept');
                                o.onChange?.();
                                schedule();
                            },
                        },
                        h('del', null, c.from),
                        ' → ',
                        h('ins', null, c.to || '∅'),
                    ),
                    h(
                        'button',
                        {
                            type: 'button',
                            class: 'nv-edit-undo',
                            title: 'Не исправлять так (помощник запомнит)',
                            'aria-label': `Не исправлять «${c.from}»`,
                            onClick: () => {
                                rateRules([c], 'down');
                                o.onDismiss?.(c);
                                schedule();
                            },
                        },
                        icon('fas fa-xmark'),
                    ),
                ),
            ),
            sure.length > 1
                ? h(
                      'button',
                      { type: 'button', class: 'nv-chip nv-live-all', onClick: applyAll },
                      `Исправить всё (${sure.length})`,
                  )
                : null,
        ].filter(Boolean); // replaceChildren(null) вставил бы текст «null».
        // Значок — отдельной колонкой, правки переносятся ровно под первой.
        box.replaceChildren(
            h(
                'span',
                { class: 'nv-live-icon', 'aria-hidden': 'true' },
                icon(edits.length ? 'fas fa-spell-check' : 'fas fa-triangle-exclamation'),
            ),
            h('div', { class: 'nv-live-chips' }, chips),
        );
    };
    const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(refresh, 300);
    };
    area.addEventListener('input', schedule);
    area.addEventListener('keyup', (e) => {
        if (e.key === ' ' || e.key === 'Enter' || /^[.,!?;:]$/.test(e.key)) schedule();
    });
    area.addEventListener('blur', schedule);
    schedule();
    return refresh;
}

/**
 * Продолжение по явному Tab: модель фраз с пониженным порогом, затем — готовая фраза базы,
 * начало которой совпадает с набранным концом предложения.
 */
function completionFor(before) {
    const k = state.knowledge;
    if (!k) return null;
    const s = k.lm?.suggest(before, { minConfidence: 0.12, context: contourFor(before) });
    if (s?.completion?.trim()) return s.completion;
    const tail = (before.split(/(?<=[.!?…])\s+|\n/).pop() || '').trimStart();
    if (tail.length < 4) return null;
    const low = fold(tail);
    for (const item of k.bank?.items || []) {
        const t = String(item.text || '');
        if (t.length > tail.length + 2 && fold(t).startsWith(low))
            return t.slice(tail.length);
    }
    return null;
}

/** Серый «призрачный» текст продолжения поверх поля; Tab — принять, Esc — скрыть. */
export function attachAutocomplete(area, ghost) {
    let suggestion = null;
    let shownFor = null;
    let timer = null;
    const clear = () => {
        suggestion = null;
        ghost.textContent = '';
        area.classList.remove('nv-ghost-active');
    };
    const update = () => {
        const lm = state.knowledge?.lm;
        if (!lm || document.activeElement !== area || area.selectionStart !== area.value.length)
            return clear();
        const s = lm.suggest(area.value, { context: contourFor(area.value) });
        if (!s) return clear();
        if (s.completion !== suggestion || area.value !== shownFor) {
            shownFor = area.value;
            countCompletion('shown');
        }
        suggestion = s.completion;
        ghost.replaceChildren(
            h('span', { class: 'nv-ghost-pre' }, area.value),
            h('span', { class: 'nv-ghost-add' }, suggestion),
            h('span', { class: 'nv-ghost-key' }, ' Tab'),
        );
        ghost.scrollTop = area.scrollTop;
        area.classList.add('nv-ghost-active');
    };
    area.addEventListener('input', () => {
        clear();
        clearTimeout(timer);
        timer = setTimeout(update, 160);
    });
    area.addEventListener('scroll', () => (ghost.scrollTop = area.scrollTop));
    area.addEventListener('blur', clear);
    let lastMiss = 0;
    area.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && suggestion) {
            e.preventDefault();
            clear();
            return;
        }
        if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
        const caret = area.selectionStart;
        if (caret !== area.selectionEnd) return;
        const before = area.value.slice(0, caret);
        // Подсказка уже видна — принять. Нет — по Tab поискать продолжение явно (с порогом
        // ниже, чем для автоматического показа) и вставить его в позицию курсора.
        let add = suggestion && caret === area.value.length ? suggestion : null;
        if (!add && before.trim()) add = completionFor(before);
        if (add) {
            e.preventDefault();
            area.setRangeText(add, caret, caret, 'end');
            area.dispatchEvent(new Event('input', { bubbles: true }));
            countCompletion('accepted');
            // Осталось ли дополнение без правок: проверка чуть позже, когда фраза дописана.
            const prefix = area.value.slice(0, caret + add.length);
            setTimeout(() => {
                if (area.value.startsWith(prefix))
                    countCompletion('kept', sentenceAt(area.value, caret + add.length - 1));
            }, KEEP_CHECK_MS);
            return;
        }
        // Продолжения нет: первый Tab не уводит фокус из черновика (подсказка «нет вариантов»),
        // второй подряд — обычный переход к следующему элементу.
        if (before.trim() && Date.now() - lastMiss > 1500) {
            e.preventDefault();
            lastMiss = Date.now();
            ghost.replaceChildren(
                h('span', { class: 'nv-ghost-pre' }, area.value),
                h(
                    'span',
                    { class: 'nv-ghost-key nv-ghost-miss' },
                    state.knowledge
                        ? '  Нет продолжения — допишите пару слов (Tab ещё раз — выйти из поля)'
                        : '  Помощник ещё изучает базу…',
                ),
            );
            area.classList.add('nv-ghost-active');
            if (!state.knowledge) ensureKnowledge().catch(() => {});
        }
    });
    if (!state.knowledge) ensureKnowledge().catch(() => {});
}

// ---------------------------------------------------------------------------
// Обучение
// ---------------------------------------------------------------------------

/** История клиента по ИНН из заметок. */
/**
 * «Куда направить»: продукт или ситуация не нашей линии — что сказать, какой номер
 * продиктовать, можно ли перевести (правила наставника, novice-routing.js).
 */
const CAUSE_SOURCE = {
    kb: ['fas fa-book', 'База знаний'],
    pdf: ['fas fa-file-pdf', 'Документ'],
    reglament: ['fas fa-scale-balanced', 'Регламент'],
    algorithm: ['fas fa-diagram-project', 'Алгоритм'],
    step: ['fas fa-diagram-project', 'Алгоритм'],
    bookmark: ['fas fa-bookmark', 'Закладка'],
    tip: ['fas fa-thumbtack', 'Памятка'],
    notice: ['fas fa-bullhorn', 'Объявление'],
    mentor: ['fas fa-user-graduate', 'Разбор наставника'],
    thread: ['fas fa-user-graduate', 'Разбор наставника'],
    colleague: ['fas fa-user-group', 'Ответ коллеги'],
    dialog: ['fas fa-comments', 'Переписка'],
    chat: ['fas fa-comments', 'Переписки'],
};

/**
 * «Причины и решения»: граф знаний «ошибка → причина → что делать». Симптом, причина,
 * действия, источники (статья открывается) и сколько источников это подтверждают.
 */
function causesSection(causes, limit) {
    const list = causes.filter(notHidden('cause')).slice(0, limit);
    if (!list.length) return null;
    return section(
        'Причины и решения',
        ...list.map((c) => {
            const sources = c.sources.map((src) => {
                const [ic, label] = CAUSE_SOURCE[src.kind] || ['fas fa-circle-info', 'Источник'];
                const m = state.knowledge?.byKey?.get(src.key);
                const title = src.title ? `${label}: ${src.title}` : label;
                if (m?.href || m?.url)
                    return h(
                        'button',
                        {
                            type: 'button',
                            class: 'nv-fact-src',
                            title: `${title} — открыть`,
                            onClick: () => {
                                signal('cause', c.id, 'open');
                                if (m.href) openMaterial(m);
                                else window.open(m.url, '_blank', 'noopener');
                            },
                        },
                        icon(ic),
                        ` ${clip(src.title || label, 48)}`,
                    );
                return h('span', { class: 'nv-fact-src', title }, icon(ic), ` ${label}`);
            });
            const text = [
                `Симптом: ${c.symptom}`,
                c.cause ? `Причина: ${c.cause}` : '',
                ...c.actions.map((x, i) => `${i + 1}. ${x}`),
                c.tried?.length ? `Уже пробовали: ${c.tried.join('; ')}` : '',
            ]
                .filter(Boolean)
                .join('\n');
            return h(
                'div',
                { class: 'nv-cause' },
                h(
                    'p',
                    { class: 'nv-cause-sym' },
                    icon('fas fa-triangle-exclamation'),
                    h('span', null, clip(c.symptom, 160)),
                ),
                c.cause
                    ? h('p', { class: 'nv-cause-why' }, h('b', null, 'Причина: '), c.cause)
                    : null,
                c.actions.length
                    ? h(
                          'ol',
                          { class: 'nv-cause-steps' },
                          c.actions.map((x) => h('li', null, x)),
                      )
                    : null,
                // Действия, которые по заметкам уже сделаны и не помогли, — не советуем снова.
                c.tried?.length
                    ? h(
                          'p',
                          { class: 'nv-cause-tried' },
                          icon('fas fa-rotate-left'),
                          h('span', null, `Уже пробовали: ${c.tried.join('; ')}`),
                      )
                    : null,
                h(
                    'div',
                    { class: 'nv-cause-meta' },
                    ...sources,
                    c.confirmed
                        ? h(
                              'span',
                              { class: 'nv-ok-badge' },
                              icon('fas fa-circle-check'),
                              ' Помогло на практике',
                          )
                        : null,
                    c.support > 1
                        ? h(
                              'span',
                              { class: 'nv-muted nv-small' },
                              `Подтверждают ${c.support} ${pluralRu(c.support, 'источник', 'источника', 'источников')}`,
                          )
                        : null,
                ),
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton('В заметки', 'fa-file-pen', () => {
                        signal('cause', c.id, 'insert');
                        appendToNotes(
                            c.cause ? `Причина: ${c.cause}` : `Проверить: ${c.actions[0]}`,
                        );
                    }),
                    textButton('Копировать', 'fa-copy', () => {
                        signal('cause', c.id, 'copy');
                        copyText(text);
                    }),
                    rateButtons('cause', c.id, '.nv-cause'),
                ),
            );
        }),
    );
}

function routesSection(routes) {
    return section(
        'Куда направить',
        ...routes.map((r) => {
            const say = r.say.join('. ').replace(/\.\./g, '.');
            return h(
                'div',
                { class: `nv-route nv-route--${r.kind}` },
                h(
                    'p',
                    { class: 'nv-route-head' },
                    icon(
                        `fas ${r.kind === 'transfer' ? 'fa-phone-volume' : r.kind === 'internal' ? 'fa-people-arrows' : r.kind === 'dictate' ? 'fa-hashtag' : 'fa-comment-dots'}`,
                    ),
                    h('strong', null, r.label),
                    h('span', { class: 'nv-kind' }, ROUTE_KIND_LABELS[r.kind] || ''),
                ),
                r.phone
                    ? h(
                          'p',
                          { class: 'nv-route-phone' },
                          'Номер: ',
                          h('strong', null, formatPhone(r.phone)),
                          ' ',
                          iconButton('fa-copy', 'Скопировать номер', () => {
                              signal('route', r.id, 'copy');
                              copyText(formatPhone(r.phone), 'Номер скопирован');
                          }),
                      )
                    : r.kind === 'transfer' || r.kind === 'dictate'
                      ? h(
                            'p',
                            { class: 'nv-muted nv-small' },
                            'Номер возьмите в справочнике (Манго). Добавьте его в закладку или регламент рядом с названием продукта — помощник будет подставлять его сам.',
                        )
                      : null,
                h(
                    'ol',
                    { class: 'nv-route-steps' },
                    r.steps.map((t) => h('li', null, t)),
                ),
                h('p', { class: 'nv-route-say' }, say),
                r.comment
                    ? h('p', { class: 'nv-muted nv-small' }, `Комментарий к переводу: ${r.comment}`)
                    : null,
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton('В ответ', 'fa-reply', () => {
                        signal('route', r.id, 'insert');
                        insertIntoReply(say);
                    }),
                    textButton('Копировать', 'fa-copy', () => {
                        signal('route', r.id, 'copy');
                        copyText(say);
                    }),
                    rateButtons('route', r.id, '.nv-route'),
                ),
            );
        }),
    );
}

function clientSection(c) {
    return section(
        `Клиент ${c.inn}`,
        c.blacklisted
            ? h(
                  'button',
                  {
                      type: 'button',
                      class: 'nv-btn',
                      onClick: () =>
                          openMaterial({ href: c.blacklisted.href, title: 'Чёрный список' }),
                  },
                  icon('fas fa-user-slash'),
                  h('span', null, 'Заметка в «Чёрном списке»'),
              )
            : null,
        c.count
            ? h('p', { class: 'nv-muted nv-small' }, `Обращений в базе: ${c.count}. Последние:`)
            : null,
        c.items.length
            ? h(
                  'ul',
                  { class: 'nv-list' },
                  c.items.map((x) =>
                      h(
                          'li',
                          { class: 'nv-item' },
                          h(
                              'button',
                              {
                                  type: 'button',
                                  class: 'nv-item-main',
                                  disabled: !x.href,
                                  onClick: () => openMaterial({ href: x.href, title: x.text }),
                              },
                              h('span', { class: 'nv-kind' }, x.date || ''),
                              h('span', { class: 'nv-item-snippet' }, clip(x.text, 160)),
                          ),
                      ),
                  ),
              )
            : null,
    );
}

/** Что знает помощник: группы экрана «Обзор». Первое число группы — сумма её главных строк. */
const KNOWLEDGE_GROUPS = [
    {
        key: 'materials',
        ic: 'fa-book',
        title: 'Материалы базы',
        text: 'Алгоритмы, регламенты, закладки, статьи, PDF',
        rows: [
            ['algorithms', 'Алгоритмы', true],
            ['steps', 'Шаги алгоритмов'],
            ['reglaments', 'Регламенты', true],
            ['bookmarks', 'Закладки и заметки', true],
            ['kbArticles', 'Статьи базы знаний', true],
            ['links', 'Ссылки 1С', true],
            ['extLinks', 'Внешние ресурсы', true],
            ['snippets', 'Быстрые фразы', true],
            ['training', 'Учебные материалы', true],
            ['quiz', 'Задания из тестов', true],
            ['clientTexts', 'Инструкции клиентам', true],
            ['pdfDocs', 'Документы PDF', true],
            ['pdfChunks', 'Отрывки из PDF'],
            ['favorites', 'В избранном'],
            ['graphFacts', 'Ошибки с причиной и решением'],
        ],
    },
    {
        key: 'appeals',
        ic: 'fa-headset',
        title: 'Обращения клиентов',
        text: 'С чем обращались и чем закончилось',
        rows: [
            ['appeals', 'Разные обращения', true],
            ['clients', 'Клиенты с историей'],
            ['blacklist', 'В чёрном списке'],
            ['archive', 'Заметки из архива', true],
            ['appealsSkipped', 'Без текста вопроса — пропущены'],
        ],
    },
    {
        key: 'chats',
        ic: 'fa-comments',
        title: 'Опыт из переписок',
        text: 'Советы коллег, ответы и памятки',
        rows: [
            ['dialogPairs', 'Вопросы с ответами', true],
            ['colleaguePairs', 'Советы коллег', true],
            ['assoc', 'Вопросы, где коллега дал ссылку', true],
            ['replies', 'Фразы для клиента', true],
            ['tips', 'Памятки и объявления', true],
            ['chatFacts', 'Выводы из сообщений', true],
            ['confirmedAdvice', 'Советы, которые помогли'],
            ['failedAdvice', 'Не помогли — не предлагаются'],
        ],
    },
    {
        key: 'speech',
        ic: 'fa-pen-nib',
        title: 'Грамотная речь',
        text: 'Формулировки и правила для ответа',
        rows: [
            ['phrases', 'Готовые формулировки', true],
            ['docSpeech', 'Замены из речевых стандартов', true],
            ['speechRules', 'Правила общения', true],
            ['bannedWords', 'Слова, которых лучше избегать', true],
        ],
    },
];

/** Паспорт полноты: что не вошло в знания помощника и почему (ошибки, лимиты, повторы). */
const LOSS_LABELS = [
    ['lostAppeals', 'Обращений не вошло: предел 8000 разных вопросов'],
    ['lostArchive', 'Заметок архива не вошло: предел 3000 последних'],
    ['lostPairs', 'Вопросов и ответов из переписок не поместилось в хранилище'],
    ['lostReplies', 'Фраз оператора не поместилось в хранилище'],
    ['lostTips', 'Памяток из чатов не поместилось в хранилище'],
    ['lostFacts', 'Знаний из сообщений не поместилось (оставлены самые частые)'],
    ['lostKb', 'Статей базы знаний не вошло: предел 20 000'],
    ['pdfFailed', 'PDF не прочитаны: файл повреждён или защищён паролем'],
    ['pdfEmpty', 'PDF без текста (скан без распознавания)'],
    ['pdfTooBig', 'PDF не прочитаны: файла нет или он больше 25 МБ'],
    ['pdfCutPages', 'Страниц очень длинных PDF не прочитано'],
    ['pdfCutChunks', 'Фрагментов PDF не вошло'],
];
const KEPT_LABELS = [
    ['splitMaterials', 'Длинных материалов разбито на части (текст сохранён целиком)'],
    ['kbDuplicates', 'Повторов статей базы знаний пропущено'],
];

/**
 * Версии и свежесть: у каждого производного слоя знаний — своя версия и дата, и видно, какой
 * обучен на старых данных (модель смысла слов переобучается в фоне, порядок выдачи — при
 * пересборке знаний).
 */
const STAGE_LABELS = {
    abbr: 'сокращения',
    senses: 'значения сокращений',
    materials: 'индекс материалов',
    dense: 'смысл материалов',
    answers: 'ответы из переписок',
    cases: 'индекс обращений',
    graph: 'граф ошибок',
    problems: 'частые проблемы',
    topics: 'темы обращений',
    language: 'формулировки',
    terms: 'устойчивые выражения',
    facets: 'измерения материалов',
    related: 'связанные материалы',
    ranker: 'порядок выдачи',
};

/**
 * Что пересчитала последняя сборка знаний: этапы без изменений берутся из прошлой сборки,
 * изменившиеся — дообучаются или пересчитываются только по новым элементам.
 * @param {{ ms:number, stages: Map<string, object> }} [build]
 */
export function buildLine(build) {
    if (!build?.stages?.size) return '';
    const sec = (ms) => `${(ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с`;
    const done = [];
    let kept = 0;
    for (const [name, v] of build.stages) {
        const label = STAGE_LABELS[name] || name;
        if (v.cached) {
            kept++;
            continue;
        }
        let how = '';
        if (v.settled) {
            // Одна правка словарь базы не меняет — он прежний.
            kept++;
            continue;
        }
        if (v.reusedWeights) how = 'прежние веса';
        else if (v.background) how = 'в фоне';
        else if (v.incremental != null)
            how = `${name === 'materials' ? 'обновлено' : 'дообучение'}: ${v.incremental}`;
        else if (v.made != null) how = `новых ${v.made}, из прошлой сборки ${v.reused}`;
        done.push(`${label}${how ? ` (${how})` : ''}${v.ms >= 50 ? ` ${sec(v.ms)}` : ''}`);
    }
    const parts = [`${sec(build.ms)}`];
    if (done.length) parts.push(`пересчитано: ${done.join(', ')}`);
    if (kept) parts.push(`без изменений: ${kept}`);
    return parts.join(' · ');
}

/** Текущий контур автодополнения: материалы обращения, заметки, черновик, ваши фразы. */
const contourFor = (draft) =>
    currentContour({
        advice: state.advice,
        notes: state.lastNotes,
        draft,
        learning: state.learning,
    });

const countCompletion = (event, phrase) =>
    updateLearning((l) => recordCompletion(l, event, phrase)).then((l) => (state.learning = l));

// ---------------------------------------------------------------------------
// Вкладка «Обучение» (компоненты экрана — novice-learn-view.js)
// ---------------------------------------------------------------------------

/** Что происходит с обучением сейчас: одна карточка на все страницы вкладки. */
function learnHero() {
    const j = state.deepJob;
    if (state.neuralImport)
        return V.hero({ tone: 'busy', title: 'Подключаю нейросеть', text: state.neuralImport });
    if (j) {
        const step = DEEP_STEPS.findIndex(([id]) => id === j.step);
        const part = j.total ? Math.min(1, j.done / j.total) : 0;
        return V.hero({
            tone: 'busy',
            title: 'Помощник учится',
            text: `${DEEP_STEPS[step]?.[1] || 'Готовлю материалы'}. Работать можно как обычно.`,
            progress: (Math.max(0, step) + part) / DEEP_STEPS.length,
        });
    }
    const p = state.neuralProgress;
    if (p)
        return V.hero({
            tone: 'busy',
            title: 'Нейросеть читает вашу базу',
            text: `Прочитано ${V.num(p.done)} из ${V.num(p.total)}. Подсказки уже работают, а по мере чтения станут точнее.`,
            progress: p.total ? p.done / p.total : 0,
        });
    const at = V.when(state.knowledge?.builtAt);
    return V.hero({
        title: 'Помощник обучен',
        text: `${at ? `Обновлено ${at}. ` : ''}Дальше он учится сам, когда вы пополняете базу.`,
    });
}

/** Ход фонового обучения меняет только карточку состояния, а не всю вкладку. */
function refreshLearnHero() {
    if (state.tab !== 'learn' || job) return;
    const el = body?.querySelector('.nvl-hero');
    if (el) el.replaceWith(learnHero());
    else if (state.knowledge) renderLearn();
}

const sumCounts = (rows, c) => rows.reduce((a, [key, , main]) => a + (main ? c[key] || 0 : 0), 0);

// ---- Обзор ----------------------------------------------------------------

/** Точность — только измеренная на отложенных примерах, с размером проверки. */
function accuracyRows(k) {
    const topic = k.topicModel?.calibration;
    const r = k.ranker?.report;
    const order = r?.base?.test && r?.learned?.test;
    const tune = k.neural?.tune;
    const typed = completionStats(state.learning);
    return [
        topic
            ? V.row({
                  ic: 'fa-bullseye',
                  title: 'Понимает тему обращения',
                  text: topic.builtIn
                      ? `Проверено на ${V.num(topic.n)} образцовых обращениях`
                      : `Проверено на ${V.num(topic.n)} ваших обращениях`,
                  value: V.percent(topic.accuracy),
              })
            : null,
        order
            ? V.row({
                  ic: 'fa-arrow-down-wide-short',
                  title: 'Сразу предлагает нужное',
                  text: `Верный материал первым: ${V.num(r.test)} ${pluralRu(r.test, 'проверочный вопрос', 'проверочных вопроса', 'проверочных вопросов')}`,
                  value: V.percent((k.ranker.used ? r.learned : r.base).test.p1),
              })
            : null,
        tune?.pairs
            ? V.row({
                  ic: 'fa-brain',
                  title: 'Находит статью по описанию ошибки',
                  text: 'Нужная статья среди первых пяти',
                  value: V.percent(tune.on ? tune.after : tune.before),
              })
            : null,
        typed
            ? V.row({
                  ic: 'fa-keyboard',
                  title: 'Угадывает продолжение фразы',
                  text: `Вы приняли ${V.num(typed.accepted)} из ${V.num(typed.shown)}`,
                  value: V.percent(typed.accepted / Math.max(1, typed.shown)),
              })
            : null,
    ];
}

/** Частые проблемы из переписок: вопрос, сколько раз спрашивали, лучший ответ. */
function problemRows(k) {
    const list = k.problems || [];
    const one = (p, i) =>
        V.row({
            title: p.label.replace(/^./, (c) => c.toUpperCase()),
            text: `Спрашивали ${V.num(p.count)} ${pluralRu(p.count, 'раз', 'раза', 'раз')}${p.confirmed ? ' · решение помогло' : ''}`,
            key: `problem-${i}`,
            details: V.text(
                p.answer || 'Однозначного ответа в переписках нет — хороший вопрос для наставника.',
            ),
        });
    const rest = list.slice(5);
    return [
        ...list.slice(0, 5).map(one),
        rest.length
            ? V.row({
                  title: `Ещё ${V.num(rest.length)}`,
                  key: 'problems-rest',
                  details: h(
                      'div',
                      { class: 'nvl-sublist' },
                      rest.map((p, i) => one(p, i + 5)),
                  ),
              })
            : null,
    ];
}

/** Памятка наставника: каких слов избегать и о чём помнить в разговоре. */
function speechRows(k) {
    const words = [
        ...new Map(
            (k.speech?.banned || []).map((b) => [b.phrase.toLowerCase(), b.phrase]),
        ).values(),
    ].map((w) => w.replace(/^./, (c) => c.toUpperCase()));
    const rules = (k.speech?.rules || [])
        .map((r) =>
            r
                .replace(/[❌✅❗️‼️⛔]/gu, '')
                .replace(/\s+/g, ' ')
                .trim(),
        )
        .filter((r) => r.length > 8);
    return [
        words.length
            ? V.row({
                  ic: 'fa-comment-slash',
                  title: 'Слова, которых лучше избегать',
                  text: '«Обработать» заменит или подсветит их',
                  value: V.num(words.length),
                  key: 'banned',
                  details: V.chips(words.slice(0, 60)),
              })
            : null,
        rules.length
            ? V.row({
                  ic: 'fa-list-check',
                  title: 'О чём помнить в разговоре',
                  text: 'Замечания наставника из переписок',
                  value: V.num(rules.length),
                  key: 'rules',
                  details: h(
                      'ul',
                      { class: 'nvl-bullets' },
                      rules.slice(0, 60).map((r) => h('li', null, r)),
                  ),
              })
            : null,
    ];
}

/** Оценки 👍/👎: сколько их и что помогает чаще. */
function feedbackRows(learning) {
    const sum = feedbackSummary(learning);
    const label = (x) => {
        if (x.kind === 'route') return ROUTES_LABEL.get(x.item) || x.item;
        const m = state.knowledge?.byKey?.get(x.item);
        return clip(m?.title || m?.answer || m?.text || x.item, 80);
    };
    const total = (key) => Object.values(sum.byKind).reduce((a, v) => a + v[key], 0);
    const best = sum.best.slice(0, 3).map(label);
    const worst = sum.worst.slice(0, 3).map(label);
    const strict = strictnessSummary(learning);
    const links = learning?.assoc?.length || 0;
    const any = total('up') + total('down') >= 0.5;
    return [
        V.row({
            ic: 'fa-thumbs-up',
            title: 'Ваши оценки',
            text: any
                ? 'Помощник подстраивается под них'
                : 'Отмечайте 👍 и 👎 — подсказки станут точнее',
            value: any
                ? `👍 ${V.num(Math.round(total('up')))}  👎 ${V.num(Math.round(total('down')))}`
                : null,
            key: 'feedback',
            details: [
                V.text(
                    '👍 поднимает подсказку в похожих обращениях. 👎 убирает её из этого обращения и подбирает замену, а в похожих ставит ниже.',
                ),
                best.length
                    ? V.facts([['Чаще помогает', best.join('; ')]], { stacked: true })
                    : null,
                worst.length
                    ? V.facts([['Не подходило', worst.join('; ')]], { stacked: true })
                    : null,
                strict?.reasons.length
                    ? V.facts(
                          [
                              [
                                  'Почему не подходило',
                                  strict.reasons.map((r) => `${r.label} — ${r.count}`).join(', '),
                              ],
                          ],
                          { stacked: true },
                      )
                    : null,
                links
                    ? V.text(
                          `Запомнил ${V.num(links)} ${pluralRu(links, 'материал, который вы открывали', 'материала, которые вы открывали', 'материалов, которые вы открывали')}: в похожем обращении предложит сразу.`,
                      )
                    : null,
            ],
        }),
    ];
}

function overviewPage(k, learning) {
    const c = k.counts || {};
    const losses = LOSS_LABELS.filter(([key]) => c[key] > 0);
    const sums = Object.fromEntries(KNOWLEDGE_GROUPS.map((g) => [g.key, sumCounts(g.rows, c)]));
    const missing = KNOWLEDGE_GROUPS.flatMap((g) => g.rows)
        .filter(([key, , main]) => main && !(c[key] > 0))
        .map(([, label]) => label);
    return [
        V.group('Что знает', [
            ...KNOWLEDGE_GROUPS.filter((g) => g.rows.some(([key]) => c[key] > 0)).map((g) =>
                V.row({
                    ic: g.ic,
                    title: g.title,
                    text: g.text,
                    value: V.num(sums[g.key]),
                    key: `know-${g.key}`,
                    details: V.facts(
                        g.rows.filter(([key]) => c[key] > 0).map(([key, label]) => [label, c[key]]),
                    ),
                }),
            ),
            dictionaryRow(k),
            losses.length
                ? V.row({
                      ic: 'fa-triangle-exclamation',
                      title: 'Прочитано не всё',
                      text: 'Посмотрите, что не вошло и почему',
                      key: 'losses',
                      details: V.facts(losses.map(([key, label]) => [label, c[key]])),
                  })
                : null,
            missing.length
                ? V.row({
                      ic: 'fa-plus',
                      title: 'Чего пока нет',
                      text: 'Добавьте — и помощник станет полезнее',
                      key: 'missing',
                      details: V.chips(missing),
                  })
                : null,
        ]),
        V.group('Насколько точен', [...accuracyRows(k), ...feedbackRows(learning)]),
        V.group('О чём чаще спрашивают коллеги', problemRows(k)),
        V.group('Памятка для разговора', speechRows(k)),
    ];
}

// ---- Материалы ------------------------------------------------------------

/** Подтверждение удаления + пересборка: общая развязка для «забыть». */
async function forget(question, action) {
    if (
        !(await showAppConfirm({
            title: question,
            message: 'Материалы самого приложения останутся на месте.',
            confirmText: 'Удалить',
        }))
    )
        return;
    await action();
    await relearn();
    showRelearned();
}

const forgetRow = (title, onClick) =>
    V.row({
        ic: 'fa-trash-can',
        tone: 'danger',
        title,
        action: V.button('Удалить', onClick, { kind: 'danger' }),
    });

/** «30 советов, 368 фраз» — только то, что есть. */
const listCounts = (items) =>
    items
        .filter(([n]) => n > 0)
        .map(([n, ...forms]) => `${V.num(n)} ${pluralRu(n, ...forms)}`)
        .join(', ');

function chatsGroup(dialogs) {
    const any = dialogs.sources.length || dialogs.pairs.length || dialogs.replies.length;
    return V.group(
        'Переписки',
        [
            V.row({
                ic: 'fa-comments',
                title: 'Чаты с клиентами и коллегами',
                text: 'Помощник выучит ответы, советы и памятки',
                action: V.filePicker({
                    id: 'noviceChatFiles',
                    label: 'Загрузить',
                    accept: '.json,.html,.htm,.txt',
                    onFiles: importFiles,
                    kind: 'primary',
                }),
            }),
            state.importDraft ? importDraftView() : null,
            ...dialogs.sources.slice(0, 12).map((s) =>
                V.row({
                    ic: 'fa-file-lines',
                    tone: 'plain',
                    title: s.name || 'Переписка',
                    text: [
                        V.when(s.importedAt),
                        listCounts([
                            [
                                s.pairs,
                                ...(s.kind === 'staff'
                                    ? ['совет', 'совета', 'советов']
                                    : ['ответ', 'ответа', 'ответов']),
                            ],
                            [s.replies, 'фраза', 'фразы', 'фраз'],
                            [s.tips, 'памятка', 'памятки', 'памяток'],
                        ]),
                    ]
                        .filter(Boolean)
                        .join(' · '),
                }),
            ),
            V.row({
                ic: 'fa-circle-question',
                title: 'Какие файлы подойдут',
                key: 'chat-files',
                details: [
                    V.text(
                        'Telegram: «Экспорт истории чата» в формате JSON или HTML. Ещё подойдёт обычный текст переписки.',
                    ),
                    V.text(
                        'Болтовня, личное и ругательства пропускаются. Телефоны, почта, ИНН, СНИЛС, номера карт и имена скрываются до сохранения.',
                    ),
                ],
            }),
            any
                ? forgetRow('Забыть все переписки', () =>
                      forget('Забыть все переписки?', async () => {
                          await clearDialogs();
                          await forgetDeep();
                      }),
                  )
                : null,
        ],
        'Кто, где и когда это написал, не сохраняется — только содержание.',
    );
}

async function kbGroup() {
    const { loadKb, clearKb } = await import('./novice-kb.js');
    const kb = await loadKb();
    return V.group(
        'База знаний',
        [
            V.row({
                ic: 'fa-book-medical',
                title: 'Статьи, инструкции, решения ошибок',
                text: 'Можно сразу архивом ZIP',
                action: V.filePicker({
                    id: 'noviceKbFiles',
                    label: 'Загрузить',
                    accept: '.zip,.json,.html,.htm,.md,.txt,.csv,.tsv,.xlsx,.xls,.pdf,.docx',
                    onFiles: importKbFiles,
                    kind: 'primary',
                }),
            }),
            ...kb.sources.slice(0, 20).map((s) => {
                const extra = [kbVersionView(s), conflictsView(s.conflicts)].filter(Boolean);
                return V.row({
                    ic: 'fa-file-lines',
                    tone: 'plain',
                    title: s.name || 'Файл',
                    text: [
                        V.when(s.importedAt),
                        listCounts([[s.articles, 'статья', 'статьи', 'статей']]),
                    ]
                        .filter(Boolean)
                        .join(' · '),
                    ...(extra.length ? { key: `kb-${s.name}`, details: extra } : {}),
                });
            }),
            V.row({
                ic: 'fa-circle-question',
                title: 'Какие файлы подойдут',
                key: 'kb-files',
                details: [
                    V.chips([
                        'ZIP',
                        'PDF',
                        'DOCX',
                        'XLSX',
                        'CSV',
                        'HTML',
                        'Markdown',
                        'TXT',
                        'JSON',
                    ]),
                    V.text(
                        'Архив читается целиком, вместе с вложенными: выгрузка Confluence тоже подойдёт. В таблице одна строка — одна ошибка и её решение.',
                    ),
                    V.text(
                        'PDF из закладок загружать не нужно: помощник читает их сам. Чаты из архива он тоже распознает.',
                    ),
                ],
            }),
            kb.articles.length
                ? forgetRow('Забыть базу знаний', () =>
                      forget('Забыть загруженную базу знаний?', clearKb),
                  )
                : null,
        ],
        'Всё хранится только на этом компьютере и попадает в вашу резервную копию.',
    );
}

function importDraftView() {
    const d = state.importDraft;
    const kinds = [
        ['clients', 'С клиентами'],
        ['staff', 'Между коллегами'],
    ].map(([id, label]) =>
        h(
            'button',
            {
                type: 'button',
                role: 'radio',
                class: 'nvl-seg-btn',
                'aria-checked': String(d.kind === id),
                onClick: () => {
                    d.kind = id;
                    renderLearn();
                },
            },
            label,
        ),
    );
    return h(
        'div',
        { class: 'nvl-row nvl-draft' },
        h('b', null, 'Чья это переписка?'),
        V.text(
            `${V.num(d.chats)} ${pluralRu(d.chats, 'чат', 'чата', 'чатов')}, ${V.num(d.messages)} ${pluralRu(d.messages, 'сообщение', 'сообщения', 'сообщений')}`,
        ),
        h('div', { class: 'nvl-seg', role: 'radiogroup', 'aria-label': 'Вид переписки' }, kinds),
        h(
            'div',
            { class: 'nvl-buttons' },
            V.button('Отмена', () => {
                state.importDraft = null;
                renderLearn();
            }),
            V.button('Выучить', () => learnDraft(d), { kind: 'primary' }),
        ),
    );
}

// ---- Управление -----------------------------------------------------------

function trainingGroup(dialogs) {
    const st = state.deep?.stats;
    const again = !state.corpusMeta?.texts && dialogs.sources.length;
    let status = 'Начнётся само через несколько секунд';
    if (state.deepJob) status = 'Идёт прямо сейчас';
    else if (state.deepError) status = `Не получилось: ${state.deepError}`;
    else if (state.deep?.fromProfile === 'language') status = 'Пока работает из загруженного файла';
    else if (st)
        status = [
            V.when(st.trainedAt),
            `${V.num(st.texts)} ${pluralRu(st.texts, 'текст', 'текста', 'текстов')}`,
        ]
            .filter(Boolean)
            .join(' · ');
    return V.group(
        'Обучение',
        [
            V.row({
                ic: 'fa-arrows-rotate',
                title: 'Обновить знания',
                text: 'Учесть последние изменения в базе',
                action: V.button('Обновить', () => retrainWithJob(), { kind: 'primary' }),
            }),
            V.row({
                ic: 'fa-language',
                title: 'Выучить язык базы',
                text: status,
                action: V.button(
                    'Обучить',
                    () => {
                        const k = state.knowledge;
                        if (k && !state.deepJob) trainDeepModel(deepInput(k), true);
                    },
                    { disabled: !!state.deepJob },
                ),
            }),
            V.row({
                ic: 'fa-recycle',
                title: 'Прочитать всё заново',
                text: 'Если подсказки кажутся устаревшими',
                action: V.button('Начать', () => reprocessAll()),
            }),
        ],
        again
            ? 'Старые переписки сохранены не целиком. Загрузите их ещё раз — повторов не будет.'
            : 'Обычно ничего нажимать не нужно: помощник учится сам.',
    );
}

function neuralGroup() {
    const eng = neural();
    const info = eng.info;
    const picker = (label, kind) =>
        V.filePicker({
            id: 'noviceNeuralFiles',
            label,
            accept: '.safetensors,.txt,.json',
            onFiles: importNeural,
            kind,
        });
    const own = !!info && !info.builtin;
    /** Забыть текущую модель; векторы базы посчитаны ею — тоже. */
    const forget = async () => {
        await eng.remove();
        if (state.knowledge) state.knowledge.neural = null;
        state.neuralFor = null;
        state.neuralQuery = null;
    };
    const useBuiltIn = async (on) => {
        setBuiltInNeuralEnabled(on);
        neuralGen += 1;
        state.neuralProgress = null;
        state.neuralCheck = null;
        if (!on) await forget();
        else if (await installNeural()) {
            // Прежняя модель остаётся, пока новая не скачана целиком: нет сети — работаем с ней.
            if (state.knowledge) state.knowledge.neural = null;
            state.neuralFor = null;
            state.neuralQuery = null;
        }
        if (on && state.knowledge) startNeural(state.knowledge);
        syncStatus();
        if (state.tab === 'learn' && !job) renderLearn();
    };
    const kind = modelKind(info);
    const { name, guessed } = modelName(info);
    const check = state.neuralCheck;
    const read = state.knowledge?.neural?.mat?.keys.length || 0;
    const all = state.knowledge?.dense?.keys.length || 0;
    const rows = [];
    const problem = state.neuralError || eng.problem;
    if (problem)
        rows.push(
            V.row({
                ic: 'fa-triangle-exclamation',
                title: info ? 'Последняя загрузка не удалась' : 'Модель не работает',
                text: problem,
                action: V.button('Загрузить заново', () => useBuiltIn(true)),
            }),
        );
    if (info) {
        rows.push(
            V.row({
                ic: 'fa-brain',
                title: name,
                text: `${own ? 'Ваша модель' : 'Встроенная модель'} · загружена и работает`,
                key: 'neural-model',
                details: [
                    V.facts(
                        [
                            [
                                'Откуда',
                                own
                                    ? `Файлы, которые выбрали вы${guessed ? ' (имени в них нет, модель узнана по размерам)' : ''}`
                                    : kind === 'builtin-old'
                                      ? 'Прежняя версия приложения'
                                      : 'Поставляется с приложением',
                            ],
                            ['Размер', formatBytes(info.bytes)],
                            [
                                'Устройство',
                                `${V.num(info.layers)} ${pluralRu(info.layers, 'слой', 'слоя', 'слоёв')}, вектор из ${V.num(info.hidden)} чисел, словарь ${V.num(info.vocab)}`,
                            ],
                            ['Скорость', info.simd ? 'Ускорена (WASM SIMD)' : 'Медленный режим'],
                            all && ['Прочитано материалов', `${V.num(read)} из ${V.num(all)}`],
                        ].filter(Boolean),
                    ),
                    checkView(check),
                    h(
                        'div',
                        { class: 'nv-actions' },
                        V.button(check?.busy ? 'Проверяю…' : 'Проверить модель', checkNeural, {
                            disabled: !!check?.busy,
                        }),
                    ),
                ],
            }),
        );
        if (weakerThanBuiltin(info))
            rows.push(
                V.row({
                    ic: 'fa-circle-up',
                    title: 'Встроенная модель сильнее',
                    text: `У вашей слоёв ${info.layers}, у встроенной 12: она точнее различает смысл и обучена искать ответ на вопрос.`,
                    action: V.button('Перейти', () => useBuiltIn(true), { kind: 'primary' }),
                }),
            );
        else if (own)
            rows.push(
                V.row({
                    ic: 'fa-rotate-left',
                    title: 'Встроенная модель',
                    text: 'Поставляется с приложением',
                    action: V.button('Вернуть', () => useBuiltIn(true)),
                }),
            );
    }
    if (!own)
        rows.push(
            V.row({
                ic: 'fa-power-off',
                title: 'Поиск по смыслу',
                text: info
                    ? 'Находит нужное, даже если слова другие'
                    : state.neuralImport || 'Выключен: помощник ищет только по словам',
                action: V.toggle('Поиск по смыслу', !!info || !!state.neuralImport, useBuiltIn),
            }),
        );
    rows.push(
        V.row({
            ic: 'fa-sliders',
            title: 'Своя модель',
            text: 'Для тех, кто хочет попробовать другую',
            key: 'neural-how',
            details: [
                h('ol', { class: 'nvl-bullets nvl-bullets--num' }, [
                    h(
                        'li',
                        null,
                        'Подойдёт модель BERT для русского языка с файлом vocab.txt. Маленькие модели (rubert-tiny2) слабее встроенной.',
                    ),
                    h('li', null, 'Скачайте model.safetensors, vocab.txt и config.json.'),
                    h('li', null, 'Нажмите «Выбрать файлы» и отметьте все три сразу.'),
                ]),
                picker(own ? 'Заменить' : 'Выбрать файлы'),
            ],
        }),
    );
    return V.group(
        'Модель ИИ',
        rows,
        'Работает на этом компьютере: ваши данные никуда не отправляются.',
    );
}

/** Проверка модели: что лежит в браузере и понимает ли она русский. */
async function checkNeural() {
    if (state.neuralCheck?.busy) return;
    state.neuralCheck = { busy: true };
    renderLearn();
    const eng = neural();
    const next = {};
    try {
        next.report = await eng.inspect();
        next.probe = await eng.check();
    } catch (e) {
        next.error = String(e?.message || e);
    }
    next.for = eng.info;
    state.neuralCheck = next;
    if (state.tab === 'learn' && !job) renderLearn();
}

function checkView(c) {
    if (!c || c.busy || (c.for && c.for !== neural().info)) return null;
    const rows = [];
    if (c.report) {
        const v = storageVerdict(c.report);
        rows.push([
            'Файл',
            c.report.stored
                ? v.text
                : 'Работает до закрытия вкладки: сохранить в браузере не вышло (мало места)',
        ]);
        if (c.report.stored)
            rows.push([
                'Загружена',
                c.report.savedAt
                    ? V.when(c.report.savedAt)
                    : 'Раньше, до версии 4.25 (дата тогда не записывалась)',
            ]);
    }
    if (c.probe)
        rows.push(
            [
                'Понимает смысл',
                `${c.probe.passed} из ${c.probe.total} пар фраз${c.probe.ok ? '' : ' — слабо'}`,
            ],
            ['Время на фразу', `${Math.max(1, Math.round(c.probe.msPerText))} мс`],
        );
    return [
        c.error ? h('p', { class: 'nv-error' }, `Проверка не удалась: ${c.error}`) : null,
        rows.length ? V.facts(rows) : null,
        c.probe
            ? h(
                  'ul',
                  { class: 'nvl-bullets nv-probe' },
                  c.probe.rows.map((r) =>
                      h(
                          'li',
                          null,
                          `«${r.ask}» — ближе ${r.ok ? `«${r.near}», чем «${r.far}»` : `«${r.far}», это неверно`}`,
                      ),
                  ),
              )
            : null,
    ];
}

function profileGroup() {
    const p = state.profile;
    return V.group('Перенос на другой компьютер', [
        V.row({
            ic: 'fa-file-export',
            title: 'Сохранить обучение',
            text: 'Одним файлом, без самой базы',
            action: V.button('Сохранить', () =>
                exportProfile().catch((e) =>
                    notify.error(`Не удалось сохранить: ${String(e?.message || e)}`),
                ),
            ),
        }),
        V.row({
            ic: 'fa-file-import',
            title: 'Загрузить обучение',
            text: p ? 'Загружено и работает' : 'Файл из другого приложения',
            action: V.filePicker({
                id: 'noviceProfileFile',
                label: p ? 'Заменить' : 'Выбрать',
                accept: '.json',
                multiple: false,
                onFiles: ([f]) => importProfile(f),
            }),
        }),
        p
            ? V.row({
                  ic: 'fa-file-circle-check',
                  title: 'Что в загруженном файле',
                  key: 'profile-info',
                  details: [
                      V.facts([...profileSummary(p), ...profileUse(p)], { stacked: true }),
                      state.profileWarnings.length
                          ? V.text(`Не загружено: ${state.profileWarnings.join('; ')}.`)
                          : null,
                  ],
              })
            : null,
        p
            ? forgetRow('Убрать загруженное обучение', async () => {
                  if (
                      await showAppConfirm({
                          title: 'Убрать загруженное обучение?',
                          message: 'То, чему помощник научился на вашей базе, останется.',
                          confirmText: 'Убрать',
                      })
                  )
                      await removeProfile();
              })
            : null,
        V.row({
            ic: 'fa-circle-question',
            title: 'Что попадёт в файл',
            key: 'profile-what',
            details: [
                V.text(
                    'Связи между словами, порядок подсказок, частые темы и настройка нейросети — всё, что помогает понимать обращения с первого дня.',
                ),
                V.text('Статей, переписок, обращений, имён, номеров и ссылок в файле нет.'),
            ],
        }),
    ]);
}

/** Проверка на образцовых обращениях: собирается отдельно и не трогает рабочие знания. */
function benchRow() {
    const out = h('div', { class: 'nvl-row nvl-bench', 'aria-live': 'polite', hidden: true });
    const say = (...children) => {
        out.hidden = false;
        out.replaceChildren(...children);
    };
    const btn = V.button('Проверить', async () => {
        btn.disabled = true;
        say(V.text('Проверяю…'));
        try {
            const B = await import('./novice-bench.js');
            const k = await buildKnowledge(B.benchDeps());
            const r = B.runBench(k, advise);
            say(
                V.text(`Верно решено ${r.solved} из ${r.n} учебных обращений.`),
                V.bar(r.solved / r.n, 'Верно решено'),
                r.fails.length
                    ? h(
                          'ul',
                          { class: 'nvl-bullets' },
                          r.fails.map((f) =>
                              h('li', null, `«${f.q}» → ${f.got || 'ничего не предложил'}`),
                          ),
                      )
                    : '',
            );
        } catch (e) {
            console.warn('[novice] проверка движка не удалась:', e);
            say(V.text('Проверка не удалась. Попробуйте ещё раз.'));
        } finally {
            btn.disabled = false;
        }
    });
    return [
        V.row({
            ic: 'fa-vial-circle-check',
            title: 'Проверить помощника',
            text: 'На учебных обращениях, вашу базу не трогает',
            action: btn,
        }),
        out,
    ];
}

/** Для тех, кому нужны подробности: версии слоёв, объёмы, последняя сборка. */
function technicalFacts(k) {
    const v = k.versions || {};
    const st = state.deep?.stats;
    const input = v.deep ? deepInput(k) : null;
    const r = k.ranker;
    const info = neural().info;
    const layers = memoryLayers(k, state.learning, { advice: state.advice }).filter(
        (l) => l.items > 0 && l.id !== 'operative',
    );
    const kept = KEPT_LABELS.filter(([key]) => k.counts?.[key] > 0);
    const build = buildLine(k.build);
    return V.facts(
        [
            ['Версия приложения', APP_VERSION],
            v.model && [
                'Версии знаний',
                `алгоритмы — ${v.model.slice(0, 6)}, материалы — ${v.corpus}, обращения — ${v.cases}, индекс — ${v.index}; оценок — ${V.num(feedbackSummary(state.learning).total)}`,
            ],
            v.deep && [
                'Язык базы',
                `${V.when(v.deep.trainedAt)}, ${V.num(v.deep.base)} материалов и ${V.num(v.deep.chat)} текстов переписок${deepStale(input) ? '; данные изменились, обновится в фоне' : ''}`,
            ],
            st && ['Слов в словаре', V.num(st.vocab)],
            st && ['Связей между словами', V.num(st.links)],
            state.corpusMeta?.texts && ['Сообщений переписок', V.num(state.corpusMeta.texts)],
            [
                'Порядок подсказок',
                r
                    ? r.used
                        ? `обучен ${V.when(r.trainedAt)}`
                        : `обычный: ${r.report?.reason || 'обученный не лучше'}`
                    : k.rankerJob
                      ? 'обучается в фоне'
                      : 'обычный',
            ],
            info && [
                'Нейросеть прочитала',
                `${V.num(k.neural?.mat?.keys.length)} из ${V.num(k.dense?.keys.length)} материалов${info.simd ? '' : ' (медленный режим браузера)'}`,
            ],
            layers.length && [
                'Память',
                layers.map((l) => `${l.label.toLowerCase()} — ${V.num(l.items)}`).join(', '),
            ],
            k.abbreviations?.size && [
                'Сокращения',
                [...k.abbreviations]
                    .slice(0, 12)
                    .map(([a, b]) => `${a} — ${b}`)
                    .join(', '),
            ],
            ...kept.map(([key, label]) => [label, V.num(k.counts[key])]),
            build && ['Последнее обновление', build],
        ].filter(Boolean),
        { stacked: true },
    );
}

function controlPage(k, learning, dialogs) {
    const rated = feedbackSummary(learning).total || learning?.assoc?.length;
    return [
        neuralGroup(),
        trainingGroup(dialogs),
        profileGroup(),
        V.group('Дополнительно', [
            V.row({
                ic: 'fa-box-open',
                title: 'Встроенные знания',
                text: 'Помогают, пока в базе мало своего',
                action: V.toggle('Встроенные знания', builtInEnabled(), (on) => {
                    setBuiltInEnabled(on);
                    // Словарь орфографии соберётся заново: с встроенными словами или без них.
                    spellerPromise = null;
                    spellerReady = null;
                    retrainWithJob();
                }),
            }),
            ...benchRow(),
            V.row({
                ic: 'fa-circle-info',
                title: 'Технические сведения',
                key: 'tech',
                details: technicalFacts(k),
            }),
            rated
                ? V.row({
                      ic: 'fa-trash-can',
                      tone: 'danger',
                      title: 'Забыть мои оценки',
                      action: V.button(
                          'Сбросить',
                          async () => {
                              state.learning = await resetFeedback();
                              notify.success('Оценки сброшены.');
                              renderLearn();
                          },
                          { kind: 'danger' },
                      ),
                  })
                : null,
        ]),
    ];
}

let learnRender = 0;
async function renderLearn() {
    // Идёт загрузка или переобучение — показываем прогресс, а не устаревшие цифры.
    if (job) return renderJob();
    const turn = ++learnRender;
    const dialogs = await loadDialogs();
    const learning = await loadLearning();
    await neural().status();
    const kb = await kbGroup();
    const k = state.knowledge;
    // Пока читались данные, вкладку сменили или начали новую перерисовку.
    if (turn !== learnRender || state.tab !== 'learn' || !k || !body) return;
    if (job) return renderJob();
    const top = body.querySelector('.nvl') ? body.scrollTop : 0;
    const layout = V.learnLayout(
        {
            overview: overviewPage(k, learning),
            sources: [chatsGroup(dialogs), kb],
            control: controlPage(k, learning, dialogs),
        },
        body,
    );
    layout.prepend(learnHero());
    body.replaceChildren(layout);
    body.scrollTop = top;
}

/** Противоречия загруженного файла: новое утверждение и обратное ему из базы. */
function conflictsView(list) {
    if (!Array.isArray(list) || !list.length) return null;
    return h(
        'details',
        { class: 'nv-conflicts' },
        h(
            'summary',
            null,
            `Расходится с базой: ${list.length} — проверьте, какая статья актуальна`,
        ),
        h(
            'ul',
            null,
            list
                .slice(0, 20)
                .map((c) =>
                    h(
                        'li',
                        null,
                        h('b', null, clip(c.title, 90)),
                        h('q', null, c.sentence),
                        h(
                            'span',
                            { class: 'nv-muted' },
                            c.inBatch ? 'В этой же загрузке — ' : 'В базе — ',
                            h('b', null, clip(c.other?.title || '', 90)),
                        ),
                        h('q', null, c.other?.text || ''),
                    ),
                ),
        ),
    );
}

/**
 * Что изменилось при повторной загрузке источника: новые, изменённые (их прежние версии
 * сохранены) и пропавшие из выгрузки статьи.
 */
export function kbVersionView(s) {
    if (!s || !(s.version > 1)) return null;
    const n = (x) => (x || 0).toLocaleString('ru-RU');
    const parts = [`версия ${s.version}`];
    if (s.changed) parts.push(`изменилось ${n(s.changed)}`);
    if (s.added) parts.push(`новых ${n(s.added)}`);
    if (s.removed) parts.push(`пропало из выгрузки ${n(s.removed)}`);
    if (!s.changed && !s.added && !s.removed) parts.push('без изменений');
    const title = [
        s.changedTitles?.length ? `Изменились: ${s.changedTitles.join('; ')}` : '',
        s.removedTitles?.length ? `Пропали: ${s.removedTitles.join('; ')}` : '',
    ]
        .filter(Boolean)
        .join('\n');
    return h(
        'span',
        { class: 'nv-muted nv-small nv-kb-version', ...(title ? { title } : {}) },
        parts.join(' · '),
    );
}

async function importKbFiles(files) {
    if (!files.length) return;
    const { parseKbFile, parseKbArchive, appendKb } = await import('./novice-kb.js');
    // Противоречия считаются по знаниям до загрузки: новая статья против уже известного.
    const before = state.knowledge ? statementIndexOf(state.knowledge) : null;
    let conflicts = 0;
    let changed = 0;
    const save = async (name, articles) => {
        let found = [];
        try {
            found = findContradictions(articles, before);
        } catch (e) {
            console.warn('[novice] сверка противоречий не удалась', e);
        }
        conflicts += found.length;
        const kb = await appendKb(name, articles, found.length ? { conflicts: found } : {});
        changed += kb?.sources?.[0]?.changed || 0;
    };
    let total = 0;
    const chatFiles = [];
    const failed = [];
    let skipped = 0;
    const stage = (text) => {
        state.stage = text;
        if (text) renderStage(true);
    };
    for (const f of files) {
        try {
            stage(`Читаю «${f.name}»…`);
            if (/\.zip$/i.test(f.name)) {
                const res = await parseKbArchive(f, {
                    onFile: (name, n, all) =>
                        stage(`Читаю архив «${f.name}»: ${n} из ${all} — ${name}`),
                });
                for (const g of res.groups) {
                    stage(`Сохраняю «${g.name}»…`);
                    await save(`${f.name} · ${g.name}`, g.articles);
                    total += g.articles.length;
                }
                chatFiles.push(...res.chats);
                failed.push(...res.failed.map((x) => `${x.name} (${x.error})`));
                skipped += res.skipped.length;
                continue;
            }
            const articles = await parseKbFile(f);
            if (!articles.length) {
                notify.warning(`В «${f.name}» не нашлось статей с текстом.`);
                continue;
            }
            await save(f.name, articles);
            total += articles.length;
        } catch (e) {
            console.warn('[novice] не удалось разобрать базу знаний', f.name, e);
            notify.warning(
                `Не удалось прочитать «${f.name}»: ${e?.message || 'неизвестный формат'}.`,
            );
        }
    }
    stage('');
    if (failed.length)
        notify.warning(
            `Не удалось прочитать: ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? '…' : ''}`,
        );
    if (total) {
        await relearn();
        notify.success(
            `Выучено статей и разделов: ${total.toLocaleString('ru-RU')}.${changed ? ` Изменилось с прошлой загрузки: ${changed.toLocaleString('ru-RU')} (прежние версии сохранены).` : ''}${skipped ? ` Картинки и другие файлы без текста пропущены: ${skipped}.` : ''}`,
        );
    }
    if (conflicts)
        notify.warning(
            `Новые статьи расходятся с базой в ${conflicts} ${pluralRu(conflicts, 'месте', 'местах', 'местах')}. Список — в разделе «База знаний и документы».`,
        );
    // Чаты из архива — к обычному обучению на переписках (выбор наставника, затем «Выучить»).
    if (chatFiles.length) {
        notify.info(
            `В архиве есть выгрузки чатов: ${chatFiles.length}. Нажмите «Выучить» — помощник возьмёт только содержание, без имён и дат.`,
        );
        switchTab('learn');
        stage('Читаю выгрузки чатов…');
        await importFiles(chatFiles);
        stage('');
        return;
    }
    switchTab('learn');
}

// ---------------------------------------------------------------------------
// Долгие операции: прогресс по шагам (загрузка переписок, переработка, переобучение)
// ---------------------------------------------------------------------------

/** Текущая долгая операция: { title, steps:[[id,label]], current, detail, startedAt, pct }. */
let job = null;
let jobTimer = null;

function setJob(next) {
    job = next ? { ...(job || {}), ...next } : null;
    syncStatus();
    clearInterval(jobTimer);
    if (job) {
        job.startedAt ||= Date.now();
        jobTimer = setInterval(() => {
            const el = body?.querySelector('.nv-job-time');
            if (el) el.textContent = elapsed();
        }, 1000);
        renderJob();
        setSub(job.title);
    } else updateSub();
}

const elapsed = () => {
    const sec = Math.round((Date.now() - (job?.startedAt || Date.now())) / 1000);
    return sec < 60 ? `${sec} с` : `${Math.floor(sec / 60)} мин ${sec % 60} с`;
};

/** Карточка прогресса: шаги с отметками, полоса, что делается сейчас, сколько прошло. */
function renderJob() {
    if (!body || !job || state.tab !== 'learn') return;
    const idx = job.steps.findIndex(([id]) => id === job.current);
    const pct = job.pct != null ? job.pct : Math.round((Math.max(0, idx) / job.steps.length) * 100);
    body.replaceChildren(
        h(
            'div',
            { class: 'nv-job', role: 'status', 'aria-live': 'polite' },
            h('p', { class: 'nv-job-title' }, job.title),
            h(
                'div',
                {
                    class: `nv-job-bar${job.pct == null ? ' is-indeterminate' : ''}`,
                    role: 'progressbar',
                    'aria-valuemin': '0',
                    'aria-valuemax': '100',
                    'aria-valuenow': String(pct),
                },
                h('span', { style: { width: `${Math.max(4, pct)}%` } }),
            ),
            h(
                'ol',
                { class: 'nv-job-steps' },
                job.steps.map(([id, label], i) =>
                    h(
                        'li',
                        {
                            class: i < idx ? 'is-done' : i === idx ? 'is-active' : 'is-pending',
                        },
                        icon(
                            i < idx
                                ? 'fas fa-circle-check'
                                : i === idx
                                  ? 'fas fa-circle-notch fa-spin'
                                  : 'far fa-circle',
                        ),
                        h('span', null, label),
                    ),
                ),
            ),
            job.detail ? h('p', { class: 'nv-muted nv-small nv-job-detail' }, job.detail) : null,
            h(
                'p',
                { class: 'nv-muted nv-small' },
                'Прошло: ',
                h('span', { class: 'nv-job-time' }, elapsed()),
                '. Приложением можно пользоваться — работа идёт в фоне.',
            ),
        ),
    );
}

/** Отрисовка успела показаться до тяжёлой работы. */
const nextFrame = () =>
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

// Разбор переписок — в фоновом потоке (Web Worker); без него — тот же код здесь.
let chatWorker = null;
let localChats = null;
async function chatCall(msg, onProgress) {
    if (!localChats) {
        chatWorker ||= openWorker(new URL('./novice-chat-worker.js', import.meta.url));
        try {
            const r = await chatWorker.call(msg, { onProgress });
            if (msg.op === 'learn') stopChatWorker();
            return r;
        } catch (e) {
            stopChatWorker();
            if (!(e instanceof WorkerUnavailable)) throw e;
            // Разобранные переписки были в памяти потока — без них учиться не на чем.
            if (msg.op === 'learn')
                throw new Error('фоновая обработка прервалась, загрузите файлы ещё раз', {
                    cause: e,
                });
        }
    }
    // Поток не запустился (старый браузер, политика) — работаем здесь.
    const mod = await import('./novice-chat-import.js');
    await nextFrame();
    if (msg.op === 'parse') {
        const r = await mod.parseChatFiles(msg.files, onProgress);
        localChats = r.chats;
        return {
            type: 'parsed',
            kind: r.kind,
            chats: r.chats.length,
            messages: r.messages,
            failed: r.failed,
        };
    }
    const corpus = mod.learnChats(localChats || [], msg.kind, onProgress);
    let deepCorpus = null;
    try {
        deepCorpus = await addToCorpus(msg.store, corpusFromChats(localChats || []));
    } catch {
        /* корпус не сохранился — эти чаты выучены без глубокой модели */
    }
    localChats = null;
    return { type: 'learned', corpus, deepCorpus };
}

function stopChatWorker() {
    chatWorker?.stop();
    chatWorker = null;
}

const CHAT_STEPS = [
    ['read', 'Читаю файл'],
    ['parse', 'Разбираю сообщения'],
    ['mine', 'Выделяю вопросы, ответы и памятки'],
    ['save', 'Сохраняю выученное'],
    ['train', 'Переобучаю помощника'],
];

async function importFiles(files) {
    if (!files.length) return;
    const size = files.reduce((n, f) => n + (f.size || 0), 0);
    setJob({
        title: 'Загрузка переписок',
        steps: CHAT_STEPS.slice(0, 2),
        current: 'read',
        detail: `${files.length === 1 ? files[0].name : `Файлов: ${files.length}`} · ${formatBytes(size)}`,
        pct: null,
        startedAt: Date.now(),
    });
    await nextFrame();
    let r;
    try {
        r = await chatCall({ op: 'parse', files }, (p) => {
            if (job && p.step !== job.current) setJob({ current: p.step });
        });
    } catch (e) {
        setJob(null);
        notify.error(`Не удалось разобрать переписки: ${e.message}`);
        return renderLearn();
    }
    setJob(null);
    for (const name of r.failed || []) notify.warning(`Не удалось прочитать «${name}».`);
    if (!r.chats) {
        notify.warning(
            'В файлах не найдено сообщений. Нужна выгрузка Telegram (JSON/HTML) или текст переписки.',
        );
        return renderLearn();
    }
    state.importDraft = { chats: r.chats, messages: r.messages, kind: r.kind };
    renderLearn();
}

async function learnDraft(d) {
    setJob({
        title: `Обучение на ${d.messages.toLocaleString('ru-RU')} сообщениях`,
        steps: CHAT_STEPS.slice(2),
        current: 'mine',
        detail: d.kind === 'staff' ? 'Рабочий чат сотрудников' : 'Переписки с клиентами',
        pct: null,
        startedAt: Date.now(),
    });
    await nextFrame();
    let corpus;
    let deepCorpus = null;
    try {
        ({ corpus, deepCorpus } = await chatCall(
            { op: 'learn', kind: d.kind, store: deepStore() },
            () => {},
        ));
    } catch (e) {
        setJob(null);
        notify.error(`Не удалось выучить переписки: ${e.message}`);
        return renderLearn();
    }
    const tips = corpus.tips?.length || 0;
    if (!corpus.pairs.length && !corpus.replies.length && !tips) {
        setJob(null);
        state.importDraft = null;
        notify.warning(
            d.kind === 'staff'
                ? 'В чате не нашлось рабочих сообщений.'
                : 'В переписках не нашлось ответов сотрудника.',
        );
        return renderLearn();
    }
    if (deepCorpus) state.corpusMeta = deepCorpus;
    setJob({ current: 'save', detail: '' });
    await appendDialogs(corpus, {
        name: d.kind === 'staff' ? 'Рабочие чаты' : 'Переписки с клиентами',
    });
    state.importDraft = null;
    await retrainWithJob();
    // Переписки сразу прочитываются целиком (глубокое обучение) — с ходом и итогом на вкладке.
    if (state.knowledge && !state.deepJob)
        trainDeepModel(deepInput(state.knowledge), true).catch(() => {});
    notify.success(
        d.kind === 'staff'
            ? `Выучено: фраз для клиента — ${corpus.replies.length}, советов коллег — ${corpus.pairs.length}, памяток — ${tips}, отметок наставника — ${corpus.banned?.length || 0}. Болтовня и личное пропущены.`
            : `Выучено: вопросов и ответов — ${corpus.pairs.length}, ответов оператора — ${corpus.replies.length}.`,
    );
}

/** Переобучение с показом шагов построения знаний. */
async function retrainWithJob() {
    if (!job)
        setJob({
            title: 'Переобучение помощника',
            steps: [['train', 'Переобучаю помощника']],
            current: 'train',
            pct: null,
            startedAt: Date.now(),
        });
    else setJob({ current: 'train', detail: '' });
    const orig = state.stage;
    const watch = setInterval(() => {
        if (job && state.stage && state.stage !== job.detail) setJob({ detail: state.stage });
    }, 250);
    try {
        await relearn();
    } finally {
        clearInterval(watch);
        state.stage = orig;
        setJob(null);
    }
    showRelearned();
}

/** «Переработать загруженное»: всё выученное — заново через текущие алгоритмы. */
async function reprocessAll() {
    setJob({
        title: 'Переработка загруженного',
        steps: [
            ['dialogs', 'Переписки: личные данные, мусор, повторы'],
            ['kb', 'База знаний: оглавления, пустые и повторы'],
            ['pdf', 'PDF: повторное чтение нечитавшихся'],
            ['train', 'Переобучаю помощника'],
        ],
        current: 'dialogs',
        pct: null,
        startedAt: Date.now(),
    });
    await nextFrame();
    try {
        const { reprocessLearned } = await import('./novice-reprocess.js');
        const r = await reprocessLearned(
            {
                getOne: (store, key) => getFromIndexedDB(store, key),
                save: (store, row) => saveToIndexedDB(store, row),
            },
            (step) => setJob({ current: step }),
        );
        await retrainWithJob();
        const parts = [];
        if (r.dialogsRemoved) parts.push(`убрано лишнего из переписок — ${r.dialogsRemoved}`);
        if (r.masked) parts.push(`скрыто личных данных — ${r.masked}`);
        if (r.kbRemoved) parts.push(`убрано статей-дублей и оглавлений — ${r.kbRemoved}`);
        if (r.pdfRetry) parts.push(`PDF прочитаны заново — ${r.pdfRetry}`);
        notify.success(
            parts.length
                ? `Готово: ${parts.join(', ')}. Помощник переобучен.`
                : 'Готово: всё уже было в порядке. Помощник переобучен.',
        );
    } catch (e) {
        setJob(null);
        notify.error(`Не удалось переработать: ${e.message}`);
        renderLearn();
    }
}

// ---------------------------------------------------------------------------
// Открытие и закрытие
// ---------------------------------------------------------------------------

function onNotesInput(e) {
    if (e.target?.id !== 'clientNotes' || !root || root.hidden) return;
    clearTimeout(notesTimer);
    // Новый звонок (Ctrl+Enter поставил линию) — подсказки по нему сразу, без паузы набора.
    const call = currentCall(e.target.value, e.target.selectionStart);
    const newCall = call.index !== state.callIndex || call.total !== state.callTotal;
    notesTimer = setTimeout(
        () => {
            if (state.tab === 'hints' && state.knowledge) renderHints();
            else if (state.tab === 'diag' && state.knowledge) renderDiag();
            // Закладку или регламент добавили при открытом помощнике — учесть их, не дожидаясь
            // повторного открытия.
            if (outdated()) scheduleRevalidate();
        },
        newCall
            ? 120
            : adviceDelay(
                  e.target.value.slice(0, e.target.selectionStart ?? undefined),
                  state.lastAdviceMs,
              ),
    );
}

/** Курсор перешёл в другое обращение заметок (щелчок, стрелки, касание) — подсказки по нему. */
function onNotesCaret() {
    const f = notesField();
    if (!f || document.activeElement !== f || !root || root.hidden || !state.knowledge) return;
    const call = currentCall(f.value, f.selectionStart);
    if (call.index === state.callIndex && call.total === state.callTotal) return;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => {
        if (state.tab === 'hints') renderHints();
        else if (state.tab === 'diag') renderDiag();
    }, 120);
}
/** Отписка от перемещений курсора в заметках. */
let offCaretKeys = null;

function onRemoteWrite() {
    // Запись в соседнем окне не меняет местные версии хранилищ — знания помечаются устаревшими.
    state.signature = '';
    if (root && !root.hidden) scheduleRevalidate();
}

function scheduleRevalidate() {
    clearTimeout(revalidateTimer);
    revalidateTimer = setTimeout(async () => {
        if (!root || root.hidden || state.building || !outdated()) return;
        try {
            await ensureKnowledge(true);
            if (state.tab !== 'reply') render();
        } catch {
            /* оставим прежние знания */
        }
    }, 1500);
}

/**
 * Изучить базу заранее, в свободное время (режим новичка включён): первое открытие помощника
 * и подсказки по Tab — без ожидания.
 */
export function prewarmNoviceKnowledge() {
    return ensureKnowledge().then(
        () => true,
        () => false,
    );
}

export function isNovicePanelOpen() {
    return !!root && !root.hidden && !!win && !win.classList.contains('hidden');
}

export function openNovicePanel(tab) {
    if (!root) buildShell();
    // Открыли кнопкой, пока помощник свёрнут в док, — ярлык больше не нужен.
    dockWin?.forget();
    root.hidden = false;
    win.classList.remove('hidden');
    document.documentElement.classList.add('novice-panel-open');
    frame?.apply();
    // Свободное окно — в оконном движке (место запоминается им же); ярлык движка в доке
    // снимается сам, когда окно показано.
    if (frame?.state().mode !== 'dock') adoptWindow(win);
    syncStatus();
    document.getElementById('noviceAssistantBtn')?.setAttribute('aria-expanded', 'true');
    document.addEventListener('input', onNotesInput, true);
    offCaretKeys?.();
    offCaretKeys = listenKeys(onNotesCaret, { phase: 'capture', type: 'keyup' });
    document.addEventListener('mouseup', onNotesCaret, true);
    document.addEventListener('selectionchange', onNotesCaret);
    switchTab(tab || state.tab);
    if (outdated()) scheduleRevalidate();
    dockWin?.sync();
}

export function closeNovicePanel() {
    if (!root || root.hidden) return;
    root.hidden = true;
    win?.classList.add('hidden');
    // Свёрнутое в док движка окно закрыли — его ярлык тоже не нужен.
    if (win?.dataset.mwDocked === '1') restoreModal(win) && win.classList.add('hidden');
    document.documentElement.classList.remove('novice-panel-open');
    frame?.apply();
    const btn = document.getElementById('noviceAssistantBtn');
    btn?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('input', onNotesInput, true);
    offCaretKeys?.();
    offCaretKeys = null;
    document.removeEventListener('mouseup', onNotesCaret, true);
    document.removeEventListener('selectionchange', onNotesCaret);
    if (root.contains(document.activeElement)) btn?.focus();
    dockWin?.sync();
}

export function toggleNovicePanel() {
    if (isNovicePanelOpen()) closeNovicePanel();
    else if (win?.dataset.mwDocked === '1') restoreModal(win);
    else if (dockWin?.isDocked()) dockWin.restore();
    else openNovicePanel();
}

/** Свёрнут ли помощник в док. */
export function isNovicePanelDocked() {
    return !!dockWin?.isDocked() || win?.dataset.mwDocked === '1';
}

/** Знания для «Обработать» в любом поле (база формулировок). */
/**
 * Орфографический словарь (Hunspell + рабочие слова). Грузится лениво при первом
 * «Обработать»; рабочие слова базы добавляются порциями, чтобы не подвешивать интерфейс.
 */
let spellerPromise = null;
let spellerReady = null;
const spellerFed = new WeakSet();
export function getSpeller() {
    if (!spellerPromise)
        spellerPromise = (async () => {
            const { loadSpeller } = await import('./novice-spell.js');
            const { NOVICE_STARTER } = await import('../../data/novice-starter.js').catch(() => ({
                NOVICE_STARTER: null,
            }));
            // Встроенные знания отключены — без встроенного словаря рабочих слов.
            const sp = await loadSpeller(builtInEnabled() ? NOVICE_STARTER?.lexicon || [] : []);
            if (!sp) spellerPromise = null;
            spellerReady = sp;
            return sp;
        })();
    return spellerPromise.then(async (sp) => {
        const k = state.knowledge;
        if (sp && k?.lexicon && !spellerFed.has(k)) {
            spellerFed.add(k);
            const { addWorkWords } = await import('./novice-spell.js');
            const fresh = k.lexicon.filter(([w]) => !sp.freq.has(w));
            for (let i = 0; i < fresh.length; i += 150) {
                addWorkWords(sp, fresh.slice(i, i + 150));
                await yieldToMain();
            }
        }
        return sp;
    });
}

export async function getPhraseBank() {
    try {
        return (await ensureKnowledge())?.bank || null;
    } catch {
        return null;
    }
}

/** Полное удаление панели (режим выключен). */
export function destroyNovicePanel() {
    closeNovicePanel();
    // Режим новичка выключен — ярлыка помощника в доке тоже быть не должно.
    dockWin?.forget();
    dockWin = null;
    document.removeEventListener('copilot1co:remote-store-write', onRemoteWrite);
    frame?.destroy();
    frame = null;
    root?.remove();
    win?.remove();
    win = null;
    root = null;
    body = null;
    statusEl = null;
    offEscape?.();
    offEscape = null;
}
