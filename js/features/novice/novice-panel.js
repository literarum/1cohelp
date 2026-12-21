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

import { h, icon } from '../../ui/kit/dom.js';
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
    neuralText,
    KIND_LABELS,
    SOURCE_STORES,
    noticeAgeDays,
    NOTICE_STALE_DAYS,
} from './novice-knowledge.js';
import {
    QUESTIONS,
    nextQuestion,
    diagnose,
    ASK,
    QUESTION_SHORT,
    confidenceLabel,
    caseChecklist,
} from './novice-diagnosis.js';
import { caseSummary } from './novice-case.js';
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
    blendTopics,
    buildProfile,
    chooseLanguage,
    profileSummary,
    properNameStems,
    readProfile,
    serializeProfile,
} from './novice-profile.js';
import { APP_VERSION } from '../../app/app-version.js';
import { currentCall } from '../client-notes-calls.js';
import { formatPhone, routeCall, ROUTE_KIND_LABELS, ROUTES } from './novice-routing.js';
import { feedbackSummary, FEEDBACK_KINDS, rejectedItems, trustedItems } from './novice-feedback.js';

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
        const body = JSON.stringify({ key, data });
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
    building: null,
    signature: '',
    stage: '',
    tab: 'hints',
    answers: {},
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
        .join('.');
const notesField = () =>
    /** @type {HTMLTextAreaElement|null} */ (document.getElementById('clientNotes'));
/**
 * Текст текущего обращения. Ctrl+Enter в заметках ставит линию — новый звонок: помощник
 * разбирает только обращение, в котором стоит курсор (обычно последнее), а не все звонки дня.
 * Сменилось обращение — ответы диагностики и отметки начинаются заново.
 */
function currentNotes() {
    const f = notesField();
    if (!f) return '';
    const call = currentCall(f.value, f.selectionStart);
    const key = `${call.index}:${call.start}`;
    if (state.callKey && state.callKey !== key && call.index !== state.callIndex) {
        state.answers = {};
        state.checked.clear();
        state.hidden.clear();
    }
    state.callKey = key;
    state.callIndex = call.index;
    state.callTotal = call.total;
    return call.text;
}

/**
 * Встроенные знания (js/data/novice-starter.js) можно исключить из подсказок: тогда помощник
 * опирается только на вашу базу и загруженные файлы. Выбор хранится в этом браузере.
 */
const BUILTIN_KEY = 'novice.builtInKnowledge';
export function builtInEnabled() {
    try {
        return localStorage.getItem(BUILTIN_KEY) !== 'off';
    } catch {
        return true;
    }
}
function setBuiltInEnabled(on) {
    try {
        if (on) localStorage.removeItem(BUILTIN_KEY);
        else localStorage.setItem(BUILTIN_KEY, 'off');
    } catch {
        /* хранилище недоступно — выбор действует до перезагрузки */
    }
}

async function ensureKnowledge(force = false) {
    const sig = `${signature()}${builtInEnabled() ? '' : '|no-builtin'}`;
    if (!force && state.knowledge && state.signature === sig) return state.knowledge;
    if (state.building) return state.building;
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
            startNeural(k);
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
function deepInput(k) {
    const base = [];
    const chat = [];
    const pairs = [];
    for (const x of k.byKey.values()) {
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
    return { base, chat, pairs };
}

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
    deepTimer = setTimeout(() => {
        deepTimer = null;
        const k = state.knowledge;
        if (!k || state.deepJob) return;
        const input = deepInput(k);
        if (deepStale(input)) trainDeepModel(input).catch(() => {});
    }, 4000);
}

let deepWorker = null;
/** Обучение в фоновом потоке; без него — здесь же, частями. */
function deepCall(msg, onProgress) {
    if (deepWorker === null && typeof Worker !== 'undefined') {
        try {
            deepWorker = new Worker(new URL('./novice-deep-worker.js', import.meta.url), {
                type: 'module',
            });
        } catch {
            deepWorker = false;
        }
    }
    if (deepWorker) {
        return new Promise((resolve, reject) => {
            const done = () => {
                deepWorker.removeEventListener('message', onMsg);
                deepWorker.removeEventListener('error', onErr);
            };
            const onMsg = (e) => {
                const d = e.data || {};
                if (d.type === 'progress') return onProgress(d);
                done();
                if (d.type === 'error') reject(new Error(d.message));
                else resolve(d.model);
            };
            const onErr = (err) => {
                done();
                deepWorker.terminate();
                deepWorker = false;
                err.preventDefault?.();
                deepCall(msg, onProgress).then(resolve, reject);
            };
            deepWorker.addEventListener('message', onMsg);
            deepWorker.addEventListener('error', onErr);
            deepWorker.postMessage(msg);
        });
    }
    return (async () => {
        const { yieldToBrowser } = await import('./novice-knowledge.js');
        return trainFromStore(msg, { onProgress, tick: yieldToBrowser });
    })();
}

const DEEP_STEPS = [
    ['tokens', 'Читаю все тексты: каждое слово'],
    ['pairs', 'Считаю связи слов в контексте'],
    ['svd', 'Строю векторы смысла'],
    ['salience', 'Учу, какие слова важны в вопросах'],
    ['jargon', 'Учу сленг и обращение на «Вы»'],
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
    const el = body?.querySelector('.nv-deep-progress');
    if (!el) return renderLearn();
    el.replaceWith(deepProgressView());
}

function deepProgressView() {
    const j = state.deepJob;
    const idx = DEEP_STEPS.findIndex(([id]) => id === j.step);
    const pct = j.total ? Math.min(100, Math.round((j.done / j.total) * 100)) : null;
    return h(
        'div',
        { class: 'nv-deep-progress', role: 'status', 'aria-live': 'polite' },
        h(
            'ol',
            { class: 'nv-job-steps' },
            DEEP_STEPS.map(([id, label], i) =>
                h(
                    'li',
                    { class: i < idx ? 'is-done' : i === idx ? 'is-current' : '' },
                    icon(
                        i < idx
                            ? 'fas fa-circle-check'
                            : i === idx
                              ? 'fas fa-circle-notch fa-spin'
                              : 'far fa-circle',
                    ),
                    h(
                        'span',
                        null,
                        label,
                        i === idx && pct !== null && j.step === 'tokens'
                            ? ` — ${j.done.toLocaleString('ru-RU')} из ${j.total.toLocaleString('ru-RU')}`
                            : '',
                    ),
                ),
            ),
        ),
        j.detail ? h('p', { class: 'nv-muted nv-small' }, j.detail) : null,
        h(
            'p',
            { class: 'nv-muted nv-small' },
            'Идёт в фоне: помощником можно пользоваться, подсказки улучшатся, когда обучение закончится.',
        ),
    );
}

/** Раздел «Глубокое обучение» во вкладке «Обучение». */
function deepView(dialogs) {
    const d = state.deep;
    const st = d?.stats || {};
    const n = (x) => (x || 0).toLocaleString('ru-RU');
    const corpus = state.corpusMeta;
    const children = [
        h(
            'p',
            { class: 'nv-small' },
            'Помощник прочитывает все тексты целиком — каждое сообщение переписок, каждое обращение, каждую статью и материал базы — и учит, какие слова встречаются в одних и тех же ситуациях («серт» — «сертификат», «рукль» — «директор»), какие слова в вопросе важны, а какие — просто вежливость. Так подсказки находятся по смыслу, даже когда слова не совпадают.',
        ),
    ];
    if (d?.fromProfile === 'language')
        children.push(
            h(
                'p',
                { class: 'nv-small nv-muted' },
                'Сейчас работает язык из загруженного профиля обучения: своя модель пока меньше его словаря (или ещё не обучена). Она обучается как обычно и заменит язык профиля, когда станет больше.',
            ),
        );
    if (state.deepJob) children.push(deepProgressView());
    else if (d) {
        children.push(
            h(
                'dl',
                { class: 'nv-stats' },
                [
                    ['Текстов прочитано', n(st.texts)],
                    ['Из них переписок и обращений', n(st.chatTexts)],
                    ['Материалов базы', n(st.baseTexts)],
                    ['Слов обработано', n(st.tokens)],
                    ['Основ слов в словаре', n(st.vocab)],
                    ['Связей между словами', n(st.links)],
                    ['Пар «вопрос → ответ»', n(st.pairs)],
                    [
                        'Ответов коллег, пригодных для подсказок',
                        n(state.knowledge?.answers?.keys.length),
                    ],
                    ['Сленг → термин базы', n(d.jargon.length)],
                    ['Обращения «ты» → «Вы»', n(d.imperatives.length)],
                ].map(([label, v]) => [h('dt', null, label), h('dd', null, v)]),
            ),
            d.examples?.length
                ? h(
                      'p',
                      { class: 'nv-small nv-muted' },
                      `Примеры выученных связей: ${d.examples
                          .slice(0, 6)
                          .map((x) => `${x.word} → ${x.near.slice(0, 3).join(', ')}`)
                          .join('; ')}.`,
                  )
                : null,
            h(
                'p',
                { class: 'nv-muted nv-small' },
                `Обучено: ${st.trainedAt ? new Date(st.trainedAt).toLocaleString('ru-RU') : '—'} за ${((st.ms || 0) / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с. Переобучается само после загрузки переписок и заметных изменений в базе.`,
            ),
        );
    } else
        children.push(
            h(
                'p',
                { class: 'nv-small nv-muted' },
                state.deepError
                    ? `Пока не обучено: ${state.deepError}.`
                    : 'Модель ещё не обучена — обучение начнётся само через несколько секунд.',
            ),
        );
    if (!corpus?.texts && dialogs?.sources?.length)
        children.push(
            h(
                'p',
                { class: 'nv-small nv-muted' },
                'Переписки, загруженные до этой версии, сохранены только парами «вопрос → ответ». Загрузите выгрузки чатов ещё раз — помощник выучит их целиком (повторы не задвоятся).',
            ),
        );
    else if (corpus?.texts)
        children.push(
            h(
                'p',
                { class: 'nv-small nv-muted' },
                `Корпус переписок: ${n(corpus.texts)} сообщений, ${n(corpus.pairs)} пар «сообщение → ответ». Хранится обезличенно (без имён, дат и авторов) только на этом компьютере и не попадает в резервную копию.`,
            ),
        );
    children.push(
        h(
            'div',
            { class: 'nv-actions' },
            textButton(state.deepJob ? 'Обучение идёт…' : 'Обучить заново', 'fa-brain', () => {
                const k = state.knowledge;
                if (k && !state.deepJob) trainDeepModel(deepInput(k), true);
            }),
        ),
    );
    return section('Глубокое обучение', ...children);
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
    const blob = new Blob([JSON.stringify(profile)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `profil-obucheniya-${profile.meta.createdAt}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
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
    state.knowledge = null;
    await ensureKnowledge(true);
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
    state.knowledge = null;
    await ensureKnowledge(true);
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

/** Раздел «Профиль обучения» во вкладке «Обучение». */
function profileView() {
    const file = h('input', {
        type: 'file',
        accept: '.json',
        class: 'nv-file',
        id: 'noviceProfileFile',
    });
    file.addEventListener('change', () =>
        importProfile(file.files?.[0]).finally(() => (file.value = '')),
    );
    const p = state.profile;
    const dl = (rows) =>
        h(
            'dl',
            { class: 'nv-stats' },
            rows.map(([label, v]) => [h('dt', null, label), h('dd', null, v)]),
        );
    return section(
        'Профиль обучения',
        h(
            'p',
            { class: 'nv-small' },
            'Один файл с тем, чему помощник научился на вашей базе, — без самой базы: язык предметной области (связи слов, сленг → термины, обращение на «Вы»), веса порядка выдачи, частоты тем, дообученный слой нейросети и описание, как всё это обучалось и с каким качеством. Другое приложение загружает файл и с первого дня работает как обученное, а дальше проверяет каждую часть на своих данных и учится само.',
        ),
        h(
            'p',
            { class: 'nv-muted nv-small' },
            'В файл не попадают тексты статей, обращений и переписок, названия и адреса материалов, отметки «помогло» и «не подходит», имена, фамилии, номера и ссылки. В словарь идут только основы слов, которые встречаются хотя бы в 10 текстах; слова только из переписок — лишь как выученный сленг.',
        ),
        h(
            'div',
            { class: 'nv-actions' },
            textButton(
                'Выгрузить профиль обучения',
                'fa-file-export',
                () =>
                    exportProfile().catch((e) =>
                        notify.error(`Профиль не выгружен: ${String(e?.message || e)}`),
                    ),
                true,
            ),
            h(
                'label',
                { class: 'nv-btn nv-file-label', for: 'noviceProfileFile' },
                icon('fas fa-file-import'),
                h('span', null, 'Загрузить профиль'),
            ),
            file,
        ),
        p ? h('p', { class: 'nv-small' }, h('strong', null, 'Загруженный профиль')) : null,
        p ? dl(profileSummary(p)) : null,
        p ? h('p', { class: 'nv-small' }, h('strong', null, 'Что из него работает')) : null,
        p ? dl(profileUse(p)) : null,
        p && state.profileWarnings.length
            ? h(
                  'p',
                  { class: 'nv-muted nv-small' },
                  `Не загружено: ${state.profileWarnings.join('; ')}.`,
              )
            : null,
        p
            ? h(
                  'div',
                  { class: 'nv-actions' },
                  textButton('Убрать профиль', 'fa-trash-can', async () => {
                      if (
                          !window.confirm(
                              'Убрать загруженный профиль обучения? Своё обучение останется.',
                          )
                      )
                          return;
                      await removeProfile();
                  }),
              )
            : null,
    );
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
            h('p', { class: 'nv-sub', id: 'nvSub' }, 'Режим новичка'),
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
        body,
    );
    root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !root.querySelector('.nv-ghost-active')) {
            e.stopPropagation();
            closeNovicePanel();
        }
    });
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
        element: () => root,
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
    if (!statusEl || statusFrame) return;
    statusFrame = requestAnimationFrame(() => {
        statusFrame = 0;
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

function switchTab(id) {
    state.tab = id;
    for (const b of tabButtons) {
        const on = b.dataset.tab === id;
        b.setAttribute('aria-selected', String(on));
        b.classList.toggle('is-active', on);
        b.tabIndex = on ? 0 : -1;
    }
    body.setAttribute('aria-labelledby', `nvTab-${id}`);
    render();
}

function setSub(text) {
    const el = root?.querySelector('#nvSub');
    if (el) el.textContent = text;
}

function pluralRu(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    return b === 1 ? one : many;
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
    setSub(`Изучено: ${n.toLocaleString('ru-RU')} записей базы`);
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
        .embedQuery(text)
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

const mb = (bytes) =>
    `${(bytes / 1048576).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`;

/** Строка прогресса векторизации базы (обновляется без перерисовки вкладки). */
function neuralProgressText() {
    const p = state.neuralProgress;
    if (!p) return '';
    return `Читаю базу нейросетью: ${p.step} — ${p.done.toLocaleString('ru-RU')} из ${p.total.toLocaleString('ru-RU')}. Подсказки работают и сейчас; по смыслу станут точнее, когда чтение закончится.`;
}

function updateNeuralProgress() {
    const el = root?.querySelector('.nv-neural-progress');
    if (el) el.textContent = neuralProgressText();
    else if (state.neuralProgress) renderLearn();
}

/** Вкладка «Обучение»: модель смысла предложений — состояние, загрузка, удаление. */
function neuralView() {
    const eng = neural();
    const info = eng.info;
    const k = state.knowledge;
    const file = h('input', {
        type: 'file',
        accept: '.safetensors,.txt,.json',
        multiple: true,
        class: 'nv-file',
        id: 'noviceNeuralFiles',
    });
    file.addEventListener('change', () => importNeural([...file.files]));
    const children = [
        h(
            'p',
            { class: 'nv-small' },
            'Нейросеть, обученная на миллионах русских текстов, понимает смысл фразы целиком: «компьютер не находит флешку с подписью» и «ключевой носитель не обнаружен» для неё — одно и то же, хотя общих слов нет. Помощник находит по смыслу материалы, причины ошибок и ответы коллег. Работает на этом компьютере, без интернета; модель хранится в браузере и не попадает в резервную копию.',
        ),
    ];
    if (state.neuralImport)
        children.push(h('p', { class: 'nv-small nv-neural-progress' }, state.neuralImport));
    else if (info) {
        const n = (x) => (x || 0).toLocaleString('ru-RU');
        children.push(
            h(
                'dl',
                { class: 'nv-stats' },
                [
                    ['Модель', info.name],
                    ['Слоёв × размер', `${info.layers} × ${info.hidden}`],
                    ['Словарь частей слов', n(info.vocab)],
                    ['Занимает', mb(info.bytes)],
                    ['Ускорение', info.simd ? 'WebAssembly SIMD' : 'нет (медленнее)'],
                    // Части базы подключаются по готовности: непрочитанной ещё нет.
                    ['Материалов прочитано', n(k?.neural?.mat?.keys.length)],
                    ['Симптомов ошибок', n(k?.neural?.graph?.keys.length)],
                    ['Вопросов из переписок', n(k?.neural?.cases?.keys.length)],
                    ...(k?.neural?.tune?.pairs
                        ? [
                              [
                                  'Дообучение на базе',
                                  k.neural.tune.on
                                      ? `включено (${Math.round(k.neural.tune.before * 100)} → ${Math.round(k.neural.tune.after * 100)} % на проверке)`
                                      : 'не включено — лучше не стало',
                              ],
                          ]
                        : []),
                ].map(([label, v]) => [h('dt', null, label), h('dd', null, v)]),
            ),
            state.neuralProgress
                ? h('p', { class: 'nv-small nv-neural-progress' }, neuralProgressText())
                : null,
        );
    } else
        children.push(
            h(
                'p',
                { class: 'nv-small nv-muted' },
                'Модель не загружена. Подойдёт компактная модель BERT для русского языка, например rubert-tiny2 (лицензия MIT): скачайте со страницы модели файлы model.safetensors, vocab.txt и config.json (по желанию — tokenizer_config.json) и выберите их все сразу.',
            ),
        );
    if (state.neuralError)
        children.push(
            h('p', { class: 'nv-small nv-error' }, `Не получилось: ${state.neuralError}`),
        );
    children.push(
        h(
            'div',
            { class: 'nv-actions' },
            h(
                'label',
                { class: 'nv-btn nv-file-label', for: 'noviceNeuralFiles' },
                icon('fas fa-microchip'),
                h('span', null, info ? 'Заменить модель' : 'Загрузить файлы модели'),
            ),
            file,
            info
                ? textButton('Удалить модель', 'fa-trash-can', async () => {
                      if (!window.confirm('Удалить нейросетевую модель? Её можно загрузить снова.'))
                          return;
                      await eng.remove();
                      if (state.knowledge) state.knowledge.neural = null;
                      state.neuralFor = null;
                      state.neuralQuery = null;
                      renderLearn();
                  })
                : null,
        ),
    );
    return section('Нейросеть смысла предложений', ...children);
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
            const el = root?.querySelector('.nv-neural-progress');
            if (el) el.textContent = step;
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

function copyText(text, what = 'Скопировано') {
    navigator.clipboard?.writeText(text).then(
        () => notify.success(what),
        () => notify.warning('Не удалось скопировать: браузер не дал доступ к буферу обмена.'),
    );
}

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
    if (m.changedAt && m.previous) {
        const when = new Date(m.changedAt).toLocaleDateString('ru-RU');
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
    if (!m.related?.length) return null;
    return h(
        'div',
        { class: 'nv-item-related' },
        h('span', { class: 'nv-item-related-label' }, 'Связано:'),
        m.related.map((r) =>
            h(
                'button',
                {
                    type: 'button',
                    class: 'nv-related-link',
                    title: r.why,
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
        if (age > NOTICE_STALE_DAYS) kind += ' · возможно, уже неактуально';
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
            const q = QUESTIONS.find((x) => x.id === qid);
            const o = q?.options.find((x) => x.id === oid);
            if (!q || !o) return null;
            return h(
                'span',
                { class: 'nv-known-chip', role: 'listitem', title: q.ask },
                h('span', null, `${QUESTION_SHORT[qid] || q.ask}: `, h('b', null, o.label)),
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'nv-edit-undo',
                        title: 'Понято неверно — спросить клиента',
                        'aria-label': `Спросить клиента: ${q.ask}`,
                        onClick: () => {
                            state.answers[qid] = ASK;
                            rerender();
                        },
                    },
                    icon('fas fa-xmark'),
                ),
            );
        }),
    );
}

function renderHints() {
    const a = refreshAdvice();
    if (!a) return;
    const parts = [];
    if (a.empty) {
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
    if (a.question) asks.push({ text: a.question.ask, q: a.question });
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
            ),
        );
    }
    if (a.causes?.length && !a.empty) parts.push(causesSection(a.causes, 2));
    if (a.materials.length) {
        parts.push(
            section(
                'Из вашей базы',
                // Слабое совпадение: точного ответа в базе, скорее всего, нет — честно говорим.
                a.weak
                    ? h(
                          'p',
                          { class: 'nv-weak', role: 'note' },
                          icon('fas fa-circle-question'),
                          h(
                              'span',
                              null,
                              'Точного совпадения в базе не нашлось — ниже ближайшее. Уточните у клиента текст ошибки или что именно он делает.',
                          ),
                      )
                    : null,
                h(
                    'ul',
                    { class: 'nv-list' },
                    a.materials.filter(notHidden('material')).map((m) =>
                        h(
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
                                        return m.insert
                                            ? insertIntoReply(m.insert)
                                            : openMaterial(m);
                                    },
                                },
                                h(
                                    'span',
                                    { class: `nv-kind nv-kind--${m.kind}` },
                                    materialDisplay(m).kind,
                                ),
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
                        ),
                    ),
                ),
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

function renderDiag() {
    const k = state.knowledge;
    const notes = currentNotes();
    const prior = k.topicModel.posterior(
        notes,
        blendTopics(state.learning?.topics, state.profile?.topics),
    );
    const dx = diagnose(prior, notes, state.answers);
    const post = dx.posterior.filter((t) => t.id !== '_none');
    const nq = nextQuestion(dx.posterior, dx.answers, dx.case);
    const parts = [];
    // Продукт или вопрос не нашей линии (Астрал.Отчет, 1С-ЭДО, оплата…) — сначала маршрут.
    const routes = routeCall(notes, {
        phones: k.phones,
        learning: state.learning,
        topicId: post[0]?.id || null,
        exclude: state.hidden,
        dislikes: appealDislikes(state.learning, state.advice?.query || ''),
    }).filter(notHidden('route'));
    if (routes.length) parts.push(routesSection(routes));
    parts.push(
        section(
            'Вероятные причины',
            topicBars(post.slice(0, 4)),
            caseView(caseSummary(dx.case)),
            knownView(dx.known, () => renderDiag()),
            notes.trim()
                ? null
                : h(
                      'p',
                      { class: 'nv-muted nv-small' },
                      'Заметки пусты — вывод строится только по ответам клиента.',
                  ),
        ),
    );
    // Известные причины и решения по симптомам из заметок (граф знаний).
    const causes = (state.advice?.causes || []).filter(notHidden('cause'));
    // Итог (вопросов больше нет): план по этому обращению — шаги из заметок, уверенные решения
    // из базы, применимые пункты темы. Решения, вошедшие в план, второй раз не показываются.
    const top = post[0];
    const plan = nq
        ? []
        : caseChecklist(top, dx.case, { causes, solution: state.advice?.solution || null });
    const inPlan = new Set(plan.map((x) => x.cause).filter(Boolean));
    const restCauses = causes.filter((c) => !inPlan.has(c.id));
    if (restCauses.length) parts.push(causesSection(restCauses, 4));
    if (nq) {
        const q = nq.question;
        parts.push(
            section(
                `Вопрос ${Object.values(state.answers).filter((v) => v !== ASK).length + 1}`,
                h(
                    'div',
                    { class: 'nv-qcard' },
                    h(
                        'div',
                        { class: 'nv-q-head' },
                        h('p', { class: 'nv-q' }, q.ask),
                        iconButton('fa-copy', 'Скопировать вопрос', () =>
                            copyText(q.ask, 'Вопрос скопирован'),
                        ),
                    ),
                    q.hint ? h('p', { class: 'nv-muted nv-small' }, q.hint) : null,
                    (() => {
                        const options = answerButtons(q, (o) => {
                            if (o.tip) notify.info(o.tip);
                            renderDiag();
                        });
                        // «Не знает» — тоже ответ: стоит в одном ряду с остальными.
                        const skip = h(
                            'button',
                            { type: 'button', class: 'nv-option nv-option--skip' },
                            'Клиент не знает',
                        );
                        skip.addEventListener('click', () => {
                            state.answers[q.id] = '_skip';
                            renderDiag();
                        });
                        options.append(skip);
                        return options;
                    })(),
                ),
            ),
        );
    } else {
        parts.push(
            section(
                'Итог',
                h(
                    'p',
                    { class: 'nv-topic-title' },
                    `${capital(confidenceLabel(top.p))}: ${top.label}`,
                ),
                plan.length
                    ? checklist(top.channel || top.id, plan)
                    : h(
                          'p',
                          { class: 'nv-muted nv-small' },
                          'Уверенного плана по этому обращению нет: запишите в заметки, что клиент делает и что видит на экране (текст ошибки дословно), — помощник подберёт шаги.',
                      ),
                h(
                    'div',
                    { class: 'nv-actions' },
                    textButton(
                        'Подтвердилось',
                        'fa-check',
                        () => {
                            confirmTopic(top.id);
                            notify.success('Спасибо! Помощник учтёт это в следующих обращениях.');
                        },
                        true,
                    ),
                    textButton('Итог в заметки', 'fa-file-pen', () =>
                        appendToNotes(diagSummary(top, plan)),
                    ),
                ),
            ),
        );
    }
    const answered = Object.entries(state.answers).filter(([, v]) => v !== '_skip' && v !== ASK);
    if (answered.length) {
        parts.push(
            section(
                'Ответы клиента',
                h(
                    'ul',
                    { class: 'nv-answers' },
                    answered.map(([qid, oid]) => {
                        const q = QUESTIONS.find((x) => x.id === qid);
                        const o = q?.options.find((x) => x.id === oid);
                        return h(
                            'li',
                            null,
                            h('span', null, `${q?.ask || qid} — `, h('b', null, o?.label || oid)),
                            iconButton('fa-rotate-left', 'Изменить ответ', () => {
                                delete state.answers[qid];
                                renderDiag();
                            }),
                        );
                    }),
                ),
            ),
        );
    }
    parts.push(
        h(
            'div',
            { class: 'nv-actions' },
            textButton('Начать заново', 'fa-arrows-rotate', () => {
                state.answers = {};
                state.checked.clear();
                renderDiag();
            }),
        ),
    );
    body.replaceChildren(...parts);
}

function diagSummary(top, plan = []) {
    const lines = Object.entries(state.answers)
        .filter(([, v]) => v !== '_skip' && v !== ASK)
        .map(([qid, oid]) => {
            const q = QUESTIONS.find((x) => x.id === qid);
            return `— ${q?.ask || qid}: ${q?.options.find((o) => o.id === oid)?.label || oid}`;
        });
    // Что из плана сделано — по отметкам специалиста.
    const done = plan
        .filter((x) => state.checked.has(`${top.channel || top.id}:${x.text.slice(0, 80)}`))
        .map((x) => `— сделано: ${x.text}`);
    return [`Диагностика: ${top.label} (${confidenceLabel(top.p)}).`, ...lines, ...done].join('\n');
}

function appendToNotes(text) {
    const f = notesField();
    if (!f) {
        notify.warning('Поле «Информация по обращению» не найдено.');
        return;
    }
    f.value = f.value.trimEnd() ? `${f.value.trimEnd()}\n${text}` : text;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    notify.success('Добавлено в заметки.');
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
        `(?<![\\p{L}\\d])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\d])`,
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
    const low = tail.toLowerCase().replace(/ё/g, 'е');
    for (const item of k.bank?.items || []) {
        const t = String(item.text || '');
        if (t.length > tail.length + 2 && t.toLowerCase().replace(/ё/g, 'е').startsWith(low))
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

const COUNT_LABELS = [
    ['algorithms', 'Алгоритмы'],
    ['steps', 'Шаги алгоритмов'],
    ['reglaments', 'Регламенты'],
    ['bookmarks', 'Закладки и заметки'],
    ['links', 'Ссылки 1С'],
    ['extLinks', 'Внешние ресурсы'],
    ['snippets', 'Быстрые фразы'],
    ['training', 'Учебные материалы'],
    ['quiz', 'Кейсы из тестов'],
    ['clientTexts', 'Инструкции клиентам'],
    ['favorites', 'В избранном'],
    ['appeals', 'Обращения клиентов (без повторов)'],
    ['appealsSkipped', 'Пропущено (без текста вопроса)'],
    ['clients', 'Клиентов с историей'],
    ['blacklist', 'В «Чёрном списке»'],
    ['archive', 'Архив заметок'],
    ['dialogPairs', 'Вопросы и ответы из переписок'],
    ['replies', 'Фразы оператора для клиента'],
    ['colleaguePairs', 'Советы коллег из рабочих чатов'],
    ['assoc', 'Вопросы коллег со ссылкой наставника на статью'],
    ['tips', 'Памятки и объявления из чатов'],
    ['bannedWords', 'Слова, отмеченные наставником'],
    ['speechRules', 'Правила общения'],
    ['phrases', 'Формулировок для «Обработать»'],
    ['pdfDocs', 'PDF-документы (прочитан текст)'],
    ['pdfChunks', 'Фрагменты PDF'],
    ['kbArticles', 'Статьи загруженной базы знаний'],
    ['docSpeech', 'Замены из речевых стандартов'],
    ['graphFacts', 'Связей «ошибка → причина → что делать»'],
    ['chatFacts', 'Знаний из сообщений чатов («если…, то…», «помогло…»)'],
    ['confirmedAdvice', 'Советов, подтверждённых «помогло»'],
    ['failedAdvice', 'Советов с «не помогло» (не подсказываются)'],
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
        if (v.reusedWeights) how = 'прежние веса';
        else if (v.background) how = 'в фоне';
        else if (v.incremental != null)
            how = `${name === 'materials' ? 'дописано' : 'дообучение'}: ${v.incremental}`;
        else if (v.made != null) how = `новых ${v.made}, из прошлой сборки ${v.reused}`;
        done.push(`${label}${how ? ` (${how})` : ''}${v.ms >= 50 ? ` ${sec(v.ms)}` : ''}`);
    }
    const parts = [`${sec(build.ms)}`];
    if (done.length) parts.push(`пересчитано: ${done.join(', ')}`);
    if (kept) parts.push(`без изменений: ${kept}`);
    return parts.join(' · ');
}

function versionsView(k, learning) {
    const date = (t) => (t ? new Date(t).toLocaleString('ru-RU') : '—');
    const v = k.versions || {};
    const rows = [['Приложение', APP_VERSION]];
    rows.push(['Знания помощника', `собраны ${date(k.builtAt)} · база ${v.corpus || '—'}`]);
    const stale = [];
    if (v.deep) {
        const input = deepInput(k);
        const old = deepStale(input);
        rows.push([
            'Модель смысла слов',
            `версия ${v.deep.version}, обучена ${date(v.deep.trainedAt)} на ${v.deep.base.toLocaleString('ru-RU')} материалах и ${v.deep.chat.toLocaleString('ru-RU')} текстах переписок${old ? ' — устарела' : ' — актуальна'}`,
        ]);
        if (old)
            stale.push(
                `модель смысла слов обучена до последних изменений (материалов тогда ${v.deep.base.toLocaleString('ru-RU')}, сейчас ${input.base.length.toLocaleString('ru-RU')}) — переобучится в фоне`,
            );
    } else rows.push(['Модель смысла слов', 'ещё не обучена']);
    const info = neural().info;
    const read = k.neural?.mat?.keys.length || 0;
    const total = k.dense?.keys.length || 0;
    rows.push([
        'Нейросеть смысла фраз',
        info
            ? `${info.name}: прочитано материалов ${read.toLocaleString('ru-RU')}${total ? ` из ${total.toLocaleString('ru-RU')}` : ''}`
            : 'не загружена',
    ]);
    if (info && total && read < total) stale.push('нейросеть ещё дочитывает материалы');
    const tune = k.neural?.tune;
    if (info && tune?.pairs) {
        const pct = (x) => `${Math.round(x * 100)} %`;
        rows.push([
            'Дообучение на вашей базе',
            tune.on
                ? `включено: по ${tune.pairs.toLocaleString('ru-RU')} парам «симптом → статья»; на отложенных парах статья находится среди первых пяти в ${pct(tune.after)} случаев (без дообучения — ${pct(tune.before)})`
                : `не включено: на отложенных парах лучше не стало (${pct(tune.before)} → ${pct(tune.after)}), нейросеть работает как есть`,
        ]);
    }
    const r = k.ranker;
    rows.push([
        'Порядок выдачи',
        r
            ? r.used
                ? `обучен по вашим данным ${date(r.trainedAt)} (${r.report.reason})${r.stale ? (k.rankerJob ? ' — переобучается в фоне' : ' — с тех пор данные изменились меньше чем на 5 %, веса подходят') : ''}`
                : `ручной: ${r.report?.reason || 'обученный не принят'}`
            : k.rankerJob
              ? 'обучается в фоне'
              : 'ручной (нужна модель смысла слов)',
    ]);
    const build = buildLine(k.build);
    if (build) rows.push(['Последняя сборка', build]);
    const fb = Object.keys(learning?.feedback || {}).length;
    const dis = Array.isArray(learning?.dislikes) ? learning.dislikes.length : 0;
    rows.push([
        'Отзывы специалиста',
        `${fb.toLocaleString('ru-RU')} оценок, ${dis} отказов по обращениям`,
    ]);
    return h(
        'div',
        { class: 'nv-passport', role: 'group', 'aria-label': 'Версии и свежесть знаний' },
        h(
            'p',
            { class: `nv-passport-head${stale.length ? ' nv-passport-head--warn' : ''}` },
            icon(stale.length ? 'fas fa-clock-rotate-left' : 'fas fa-circle-check'),
            h(
                'span',
                null,
                stale.length
                    ? `Версии и свежесть: ${stale.join('; ')}`
                    : 'Версии и свежесть: все слои знаний собраны по текущим данным',
            ),
        ),
        h(
            'dl',
            { class: 'nv-stats nv-stats--text nv-passport-list' },
            rows.map(([label, val]) => [h('dt', null, label), h('dd', null, val)]),
        ),
    );
}

function passportView(k) {
    const c = k.counts || {};
    const losses = LOSS_LABELS.filter(([key]) => c[key] > 0);
    const kept = KEPT_LABELS.filter(([key]) => c[key] > 0);
    const row = ([key, label]) => [
        h('dt', null, label),
        h('dd', null, c[key].toLocaleString('ru-RU')),
    ];
    return h(
        'div',
        { class: 'nv-passport', role: 'group', 'aria-label': 'Полнота обработки' },
        h(
            'p',
            { class: `nv-passport-head${losses.length ? ' nv-passport-head--warn' : ''}` },
            icon(losses.length ? 'fas fa-circle-exclamation' : 'fas fa-circle-check'),
            h(
                'span',
                null,
                losses.length
                    ? 'Полнота обработки: часть загруженного не вошла в знания'
                    : 'Полнота обработки: всё загруженное обработано целиком',
            ),
        ),
        losses.length || kept.length
            ? h('dl', { class: 'nv-stats nv-passport-list' }, [...losses, ...kept].map(row))
            : null,
    );
}

/**
 * «Что понял из переписок»: частые проблемы (похожие по сути вопросы коллег — одна тема),
 * сколько раз спрашивали, лучший ответ и исходы «помогло / не помогло».
 */
function problemsView(k) {
    const list = k.problems || [];
    if (!list.length) return null;
    return section(
        'Что понял из переписок',
        h(
            'p',
            { class: 'nv-muted nv-small' },
            'Частые проблемы: похожие по смыслу вопросы из рабочих чатов собраны в темы. Ответ — подтверждённый «помогло», иначе наставника или самый полный.',
        ),
        h(
            'ul',
            { class: 'nv-problems' },
            list.map((p) =>
                h(
                    'li',
                    null,
                    h(
                        'details',
                        null,
                        h(
                            'summary',
                            null,
                            h('span', { class: 'nv-problem-label' }, p.label),
                            h(
                                'span',
                                { class: 'nv-problem-count', title: 'Сколько раз спрашивали' },
                                `×${p.count}`,
                            ),
                        ),
                        p.answer
                            ? h('p', { class: 'nv-small' }, p.answer)
                            : h(
                                  'p',
                                  { class: 'nv-muted nv-small' },
                                  'Однозначного ответа в переписках нет — хороший вопрос для наставника.',
                              ),
                        p.confirmed || p.failed
                            ? h(
                                  'p',
                                  { class: 'nv-muted nv-small' },
                                  [
                                      p.confirmed ? `помогло: ${p.confirmed}` : '',
                                      p.failed ? `не помогло: ${p.failed}` : '',
                                  ]
                                      .filter(Boolean)
                                      .join(' · '),
                              )
                            : null,
                    ),
                ),
            ),
        ),
    );
}

/** Качество модели тем (на отложенной части базы) и выученные сокращения. */
function qualityView(k) {
    const c = k.topicModel?.calibration;
    const abbr = k.abbreviations ? [...k.abbreviations] : [];
    return h(
        'div',
        { class: 'nv-qcard' },
        c
            ? h(
                  'p',
                  { class: 'nv-small' },
                  c.builtIn
                      ? `Тема обращения угадывается в ${Math.round(c.accuracy * 100)}% случаев (встроенная модель, проверка на ${c.n.toLocaleString('ru-RU')} обращениях эталонной базы). Когда в вашей базе наберётся 140 обращений с понятной темой, уверенность подстроится под неё.`
                      : `Тема обращения угадывается в ${Math.round(c.accuracy * 100)}% случаев (проверка на ${c.n.toLocaleString('ru-RU')} обращениях, отложенных при обучении). Уверенность подстроена под вашу базу.`,
              )
            : h(
                  'p',
                  { class: 'nv-small nv-muted' },
                  'Для оценки точности нужно хотя бы 140 обращений с понятной темой.',
              ),
        abbr.length
            ? h(
                  'p',
                  { class: 'nv-small nv-muted' },
                  `Известные сокращения: ${abbr
                      .slice(0, 16)
                      .map(([a, b]) => `${a} → ${b}`)
                      .join(', ')}.`,
              )
            : null,
        rankerLine(k),
        completionLine(),
        strictnessLine(),
        memoryLine(k),
        benchBlock(),
    );
}

/** Слои памяти помощника (novice-memory.js): объём каждого, без смешения между ними. */
function memoryLine(k) {
    const layers = memoryLayers(k, state.learning, { advice: state.advice }).filter(
        (l) => l.items > 0 && l.id !== 'operative',
    );
    if (!layers.length) return null;
    return h(
        'p',
        { class: 'nv-small nv-muted' },
        `Память помощника по слоям: ${layers
            .map((l) => `${l.label.toLowerCase()} — ${l.items.toLocaleString('ru-RU')}`)
            .join(', ')}. Оценки меняют только порядок подсказок, а не содержание материалов.`,
    );
}

/** Автодополнение: доля принятых и оставленных без правок (главная мера его качества). */
function completionLine() {
    const c = completionStats(state.learning);
    if (!c) return null;
    return h(
        'p',
        { class: 'nv-small nv-muted' },
        `Автодополнение: показано ${c.shown}, принято Tab ${c.accepted} (${c.acceptedPct}%), осталось без правок ${c.kept} (${c.keptPct}% принятых). Ваших формулировок в личном контуре: ${c.phrases}.`,
    );
}

/** Причины 👎, определённые помощником, и выученная строгость измерений. */
function strictnessLine() {
    const s = strictnessSummary(state.learning);
    if (!s) return null;
    const reasons = s.reasons.map((r) => `${r.label} — ${r.count}`).join(', ');
    const strict = s.strict.map((x) => `${x.label} (+${Math.round(x.value * 100)}%)`).join(', ');
    return h(
        'p',
        { class: 'nv-small nv-muted' },
        `Почему подсказки не подходили: ${reasons || 'причина не определялась'}.${strict ? ` Строже проверяется: ${strict}.` : ''}`,
    );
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

/** Проверка обученного порядка выдачи на отложенных вопросах из ваших данных. */
function rankerLine(k) {
    const r = k.ranker?.report;
    if (!r) return null;
    const pct = (x) => `${Math.round((x || 0) * 100)}%`;
    const t = r.base?.test && r.learned?.test;
    return h(
        'p',
        { class: 'nv-small nv-muted' },
        t
            ? `Порядок выдачи: проверен на ${r.test} отложенных вопросах из ваших данных — верный материал первым: ручной порядок ${pct(r.base.test.p1)}, обученный ${pct(r.learned.test.p1)}. ${r.reason[0].toUpperCase()}${r.reason.slice(1)}.`
            : `Порядок выдачи: ${r.reason}.`,
    );
}

/**
 * «Проверить движок»: эталонный набор (novice-bench.js) — вымышленные обращения с трудными
 * соседями (другое ведомство, отправка вместо получения, просроченный вместо действующего…).
 * Собирается отдельно и не трогает рабочие знания.
 */
function benchBlock() {
    const out = h('div', { class: 'nv-bench', 'aria-live': 'polite' });
    const btn = textButton('Проверить движок', 'fa-vial-circle-check', async () => {
        btn.disabled = true;
        out.replaceChildren(h('p', { class: 'nv-small nv-muted' }, 'Проверяю…'));
        try {
            const B = await import('./novice-bench.js');
            const k = await buildKnowledge(B.benchDeps());
            const r = B.runBench(k, advise);
            const dims = Object.entries(r.byDim)
                .map(([d, x]) => `${d} ${x.solved}/${x.n}`)
                .join(', ');
            out.replaceChildren(
                h(
                    'p',
                    { class: 'nv-small' },
                    icon(r.fails.length ? 'fas fa-circle-exclamation' : 'fas fa-circle-check'),
                    ` Эталонный набор: решено ${r.solved} из ${r.n} обращений (${dims}).`,
                ),
                r.fails.length
                    ? h(
                          'ul',
                          { class: 'nv-rules' },
                          r.fails.map((f) =>
                              h('li', null, `${f.dim}: «${f.q}» → ${f.got || 'ничего'}`),
                          ),
                      )
                    : h(
                          'p',
                          { class: 'nv-small nv-muted' },
                          'Ни разу не выбран материал, отличающийся от нужного одним признаком.',
                      ),
            );
        } catch (e) {
            console.warn('[novice] проверка движка не удалась:', e);
            out.replaceChildren(
                h(
                    'p',
                    { class: 'nv-small nv-muted' },
                    'Проверка не удалась — подробности в консоли.',
                ),
            );
        } finally {
            btn.disabled = false;
        }
    });
    return h('div', null, h('div', { class: 'nv-actions' }, btn), out);
}

/** Встроенные знания: работают сразу, даже на новой пустой базе. */
function builtInView(k) {
    const c = k.counts || {};
    const absorbed = k.topicModel?.absorbed || 0;
    const on = builtInEnabled();
    if (on && !absorbed && !c.builtInPhrases && !c.builtInMemos) return null;
    const n = (x) => (x || 0).toLocaleString('ru-RU');
    const box = h('input', { type: 'checkbox', class: ui('check'), checked: on });
    box.addEventListener('change', () => {
        setBuiltInEnabled(box.checked);
        // Словарь орфографии соберётся заново, с встроенными рабочими словами или без них.
        spellerPromise = null;
        spellerReady = null;
        retrainWithJob();
    });
    return h(
        'div',
        { class: 'nv-qcard' },
        h('p', { class: 'nv-q' }, 'Встроено в приложение'),
        h(
            'p',
            { class: 'nv-small' },
            on
                ? `Помощник умеет это сразу, даже на новой пустой базе: модель тем обучена на ${n(c.builtInAppeals || absorbed)} обращениях эталонной базы, эталонных формулировок наставника — ${n(c.builtInPhrases)}, ответов наставника на вопросы — ${n(c.builtInAdvice)}, памяток из рабочих чатов — ${n(c.builtInMemos)}. Ваша база и загруженные чаты дополняют эти знания. Подсказки из встроенных памяток и ответов помечены «встроено».`
                : 'Встроенные знания отключены: подсказки, модель тем, автодополнение и «Обработать» опираются только на вашу базу и загруженные файлы.',
        ),
        h(
            'label',
            { class: 'nv-opt' },
            box,
            h('span', null, 'Использовать встроенные знания в подсказках'),
        ),
    );
}

/** Памятка наставника: отмеченные слова и правила общения из рабочих чатов. */
function speechView(k) {
    const banned = k.speech?.banned || [];
    const rules = k.speech?.rules || [];
    if (!banned.length && !rules.length) return null;
    const list = (items) =>
        h(
            'ul',
            { class: 'nv-rules' },
            items.map((r) => h('li', null, r)),
        );
    return h(
        'div',
        { class: 'nv-qcard' },
        h('p', { class: 'nv-q' }, 'Памятка наставника'),
        banned.length
            ? h(
                  'p',
                  { class: 'nv-small' },
                  'Не говорить: ',
                  banned
                      .slice(0, 24)
                      .map((b) => `«${b.phrase}»${b.count > 1 ? ` ×${b.count}` : ''}`)
                      .join(', '),
                  '. «Обработать» заменяет или подсвечивает эти слова.',
              )
            : null,
        rules.length ? list(rules.slice(0, 8)) : null,
        rules.length > 8
            ? h(
                  'details',
                  { class: 'nv-more' },
                  h('summary', null, `Ещё правила: ${rules.length - 8}`),
                  list(rules.slice(8, 60)),
              )
            : null,
    );
}

/** Отзывы специалиста (👍/👎 и неявные сигналы): чему помощник научился на них. */
function feedbackView(learning) {
    const sum = feedbackSummary(learning);
    const rows = Object.entries(sum.byKind).filter(([, v]) => v.up + v.down >= 0.5);
    const label = (x) => {
        if (x.kind === 'route') return ROUTES_LABEL.get(x.item) || x.item;
        const m = state.knowledge?.byKey?.get(x.item);
        return clip(m?.title || m?.answer || m?.text || x.item, 80);
    };
    return section(
        'Обучение на ваших оценках',
        h(
            'p',
            { class: 'nv-muted nv-small' },
            '👍 поднимает подсказку выше в похожих обращениях. 👎 значит «не подходит к этому обращению»: подсказка сразу скрывается, вместо неё и похожих на неё помощник ищет другие варианты, а в похожих обращениях опускает её. В других вопросах той же темы она по-прежнему предлагается. Копирование, вставка в ответ и открытие материала считаются слабым «полезно». Старые оценки постепенно забываются — помощник подстраивается под новые правила.',
        ),
        rows.length
            ? h(
                  'dl',
                  { class: 'nv-stats' },
                  rows.map(([kind, v]) => [
                      h('dt', null, FEEDBACK_KINDS[kind] || kind),
                      h('dd', null, `👍 ${Math.round(v.up)} · 👎 ${Math.round(v.down)}`),
                  ]),
              )
            : h('p', { class: 'nv-muted nv-small' }, 'Оценок пока нет.'),
        sum.best.length
            ? h(
                  'p',
                  { class: 'nv-small' },
                  `Чаще помогает: ${sum.best.slice(0, 3).map(label).join('; ')}`,
              )
            : null,
        sum.worst.length
            ? h(
                  'p',
                  { class: 'nv-small' },
                  `Не подходило в похожих обращениях: ${sum.worst.slice(0, 3).map(label).join('; ')}`,
              )
            : null,
        learning?.assoc?.length
            ? h(
                  'p',
                  { class: 'nv-small' },
                  `Запомнено связей «вопрос → материал»: ${learning.assoc.length}. В похожем обращении помощник сразу предложит материал, который вы открыли или отметили 👍.`,
              )
            : null,
        sum.total || learning?.assoc?.length
            ? h(
                  'div',
                  { class: 'nv-actions' },
                  textButton('Забыть оценки', 'fa-eraser', async () => {
                      state.learning = await resetFeedback();
                      notify.success('Оценки забыты: порядок подсказок — как до обучения.');
                      renderLearn();
                  }),
              )
            : null,
    );
}

async function renderLearn() {
    // Идёт загрузка или переобучение — показываем прогресс, а не устаревшие цифры.
    if (job) return renderJob();
    const k = state.knowledge;
    const dialogs = await loadDialogs();
    const learning = await loadLearning();
    const parts = [];
    parts.push(
        section(
            'Чему научился помощник',
            // Только то, что уже есть: длинный список нулей ничего не говорит.
            h(
                'dl',
                { class: 'nv-stats' },
                COUNT_LABELS.filter(([key]) => k.counts[key] > 0).map(([key, label]) => [
                    h('dt', null, label),
                    h('dd', null, k.counts[key].toLocaleString('ru-RU')),
                ]),
            ),
            (() => {
                const empty = COUNT_LABELS.filter(([key]) => !(k.counts[key] > 0)).map(
                    ([, label]) => label,
                );
                // Длинный перечень того, чего нет, — свёрнут: он нужен редко и заслоняет главное.
                return empty.length
                    ? h(
                          'details',
                          { class: 'nv-more nv-stats-empty' },
                          h('summary', null, `Ещё не загружено: ${empty.length}`),
                          h(
                              'p',
                              { class: 'nv-muted nv-small' },
                              `${empty.join(', ').replace(/^./, (c) => c.toUpperCase())}.`,
                          ),
                      )
                    : null;
            })(),
            passportView(k),
            versionsView(k, learning),
            qualityView(k),
            builtInView(k),
            speechView(k),
            h(
                'p',
                { class: 'nv-muted nv-small' },
                `Обновлено: ${new Date(k.builtAt).toLocaleString('ru-RU')}. Помощник переучивается сам после изменений в базе.`,
            ),
            h(
                'div',
                { class: 'nv-actions' },
                textButton('Переобучить сейчас', 'fa-arrows-rotate', () => retrainWithJob()),
                textButton('Переработать загруженное', 'fa-recycle', () => reprocessAll()),
            ),
        ),
    );
    const problems = problemsView(k);
    if (problems) parts.push(problems);
    parts.push(deepView(dialogs));
    await neural().status();
    parts.push(neuralView());
    parts.push(feedbackView(learning));
    parts.push(profileView());
    const file = h('input', {
        type: 'file',
        accept: '.json,.html,.htm,.txt',
        multiple: true,
        class: 'nv-file',
        id: 'noviceChatFiles',
    });
    file.addEventListener('change', () => importFiles([...file.files]));
    parts.push(
        section(
            'Переписки и рабочие чаты',
            h(
                'p',
                { class: 'nv-small' },
                'Загрузите выгрузку Telegram (JSON или HTML: «Экспорт истории чата») или текст переписки. Из переписок с клиентами помощник выучит, как отвечают опытные сотрудники. Из рабочего чата с наставником — фразы для клиента, советы коллег, памятки и отметки наставника («Угу ❌»). Болтовня, личное и ругательства не сохраняются.',
            ),
            h(
                'label',
                { class: 'nv-btn nv-btn--primary nv-file-label', for: 'noviceChatFiles' },
                icon('fas fa-file-import'),
                h('span', null, 'Загрузить переписки'),
            ),
            file,
            state.importDraft ? importDraftView() : null,
            dialogs.sources.length
                ? h(
                      'ul',
                      { class: 'nv-sources' },
                      dialogs.sources
                          .slice(0, 12)
                          .map((s) =>
                              h(
                                  'li',
                                  null,
                                  h('span', null, s.name),
                                  h(
                                      'span',
                                      { class: 'nv-muted nv-small' },
                                      s.kind === 'staff'
                                          ? `${new Date(s.importedAt).toLocaleDateString('ru-RU')} · рабочий чат · советов: ${s.pairs} · фраз: ${s.replies} · памяток: ${s.tips || 0}`
                                          : `${new Date(s.importedAt).toLocaleDateString('ru-RU')} · пар: ${s.pairs} · ответов: ${s.replies}`,
                                  ),
                              ),
                          ),
                  )
                : null,
            dialogs.sources.length || dialogs.pairs.length || dialogs.replies.length
                ? h(
                      'div',
                      { class: 'nv-actions' },
                      textButton('Забыть все переписки', 'fa-trash-can', async () => {
                          if (
                              !window.confirm(
                                  'Удалить все выученные переписки? Материалы базы останутся.',
                              )
                          )
                              return;
                          await clearDialogs();
                          await forgetDeep();
                          state.knowledge = null;
                          await ensureKnowledge(true);
                          switchTab('learn');
                      }),
                  )
                : null,
            h(
                'p',
                { class: 'nv-muted nv-small' },
                'Телефоны, почта, номера карт, СНИЛС, ИНН и имена в приветствиях скрываются до сохранения; имена участников не сохраняются. Всё хранится только на этом компьютере и попадает в резервную копию.',
            ),
        ),
    );
    parts.push(await kbSection());
    body.replaceChildren(...parts);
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

/** Раздел «База знаний и документы»: импорт выгрузок с решениями ошибок и инструкций. */
async function kbSection() {
    const { loadKb } = await import('./novice-kb.js');
    const kb = await loadKb();
    const file = h('input', {
        type: 'file',
        accept: '.zip,.json,.html,.htm,.md,.txt,.csv,.tsv,.xlsx,.xls,.pdf,.docx',
        multiple: true,
        class: 'nv-file',
        id: 'noviceKbFiles',
    });
    file.addEventListener('change', () => importKbFiles([...file.files]));
    return section(
        'База знаний и документы',
        h(
            'p',
            { class: 'nv-small' },
            'Загрузите выгрузку базы знаний с решениями ошибок, инструкции или регламенты: ZIP-архив выгрузки целиком (в том числе выгрузку Confluence в Markdown и вложенные архивы), JSON (любая структура, в том числе резервная копия приложения), HTML, Markdown, TXT, CSV/XLSX (строка — «ошибка → решение»), PDF, DOCX. Помощник разобьёт их на статьи и разделы и будет находить нужную по записям в заметках. Номера поддержек из статей попадут в маршрутизацию, таблицы «как говорить нельзя → как правильно» — в «Обработать». Выгрузки чатов Telegram из архива сразу переходят к обучению на переписках.',
        ),
        h(
            'label',
            { class: 'nv-btn nv-btn--primary nv-file-label', for: 'noviceKbFiles' },
            icon('fas fa-book-medical'),
            h('span', null, 'Загрузить базу знаний'),
        ),
        file,
        kb.sources.length
            ? h(
                  'ul',
                  { class: 'nv-sources' },
                  kb.sources
                      .slice(0, 20)
                      .map((s) =>
                          h(
                              'li',
                              null,
                              h('span', null, s.name),
                              h(
                                  'span',
                                  { class: 'nv-muted nv-small' },
                                  `${new Date(s.importedAt).toLocaleDateString('ru-RU')} · статей: ${s.articles}`,
                              ),
                              kbVersionView(s),
                              conflictsView(s.conflicts),
                          ),
                      ),
              )
            : null,
        kb.articles.length
            ? h(
                  'div',
                  { class: 'nv-actions' },
                  textButton('Забыть базу знаний', 'fa-trash-can', async () => {
                      if (
                          !window.confirm(
                              'Удалить загруженную базу знаний? Материалы приложения останутся.',
                          )
                      )
                          return;
                      const { clearKb } = await import('./novice-kb.js');
                      await clearKb();
                      state.knowledge = null;
                      await ensureKnowledge(true);
                      switchTab('learn');
                  }),
              )
            : null,
        h(
            'p',
            { class: 'nv-muted nv-small' },
            'Статьи хранятся только на этом компьютере (в резервной копии приложения) и никуда не отправляются. PDF, прикреплённые к закладкам, помощник читает сам — загружать их сюда не нужно.',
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
        state.knowledge = null;
        await ensureKnowledge(true);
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
function chatCall(msg, onProgress) {
    if (chatWorker === null && typeof Worker !== 'undefined') {
        try {
            chatWorker = new Worker(new URL('./novice-chat-worker.js', import.meta.url), {
                type: 'module',
            });
        } catch {
            chatWorker = false;
        }
    }
    if (chatWorker) {
        return new Promise((resolve, reject) => {
            const onMsg = (e) => {
                const d = e.data || {};
                if (d.type === 'progress') return onProgress(d);
                chatWorker.removeEventListener('message', onMsg);
                chatWorker.removeEventListener('error', onErr);
                if (d.type === 'error') reject(new Error(d.message));
                else resolve(d);
            };
            const onErr = (err) => {
                chatWorker.removeEventListener('message', onMsg);
                chatWorker.removeEventListener('error', onErr);
                // Поток не запустился (старый браузер, политика) — работаем здесь.
                chatWorker.terminate();
                chatWorker = false;
                err.preventDefault?.();
                chatCall(msg, onProgress).then(resolve, reject);
            };
            chatWorker.addEventListener('message', onMsg);
            chatWorker.addEventListener('error', onErr);
            chatWorker.postMessage(msg);
        });
    }
    return (async () => {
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
    })();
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
        detail: `${files.length === 1 ? files[0].name : `Файлов: ${files.length}`} · ${(size / 1048576).toFixed(1)} МБ`,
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
    state.knowledge = null;
    const orig = state.stage;
    const watch = setInterval(() => {
        if (job && state.stage && state.stage !== job.detail) setJob({ detail: state.stage });
    }, 250);
    try {
        await ensureKnowledge(true);
    } finally {
        clearInterval(watch);
        state.stage = orig;
        setJob(null);
    }
    switchTab('learn');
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

function importDraftView() {
    const d = state.importDraft;
    const kinds = h(
        'div',
        { class: 'nv-seg', role: 'radiogroup', 'aria-label': 'Вид переписки' },
        [
            ['clients', 'С клиентами'],
            ['staff', 'Рабочий чат сотрудников'],
        ].map(([id, label]) => {
            const b = h(
                'button',
                {
                    type: 'button',
                    role: 'radio',
                    class: 'nv-seg-btn',
                    'aria-checked': String(d.kind === id),
                },
                label,
            );
            b.addEventListener('click', () => {
                d.kind = id;
                renderLearn();
            });
            return b;
        }),
    );
    return h(
        'div',
        { class: 'nv-qcard' },
        h(
            'p',
            null,
            `Найдено чатов: ${d.chats}, сообщений: ${d.messages.toLocaleString('ru-RU')}.`,
        ),
        h('div', { class: 'nv-row' }, kinds),
        h(
            'p',
            { class: 'nv-small' },
            'Помощник учится только на содержании: решения, формулировки, памятки. Кто, где и когда это написал, не сохраняется — имена, даты и названия чатов отбрасываются.',
        ),
        h(
            'div',
            { class: 'nv-actions' },
            textButton('Выучить', 'fa-graduation-cap', () => learnDraft(d), true),
            textButton('Отмена', 'fa-times', () => {
                state.importDraft = null;
                renderLearn();
            }),
        ),
    );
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
        },
        newCall
            ? 120
            : adviceDelay(
                  e.target.value.slice(0, e.target.selectionStart ?? undefined),
                  state.lastAdviceMs,
              ),
    );
}

/** Курсор перешёл в другое обращение заметок (щелчок, стрелки) — подсказки по нему. */
function onNotesCaret(e) {
    if (e.target?.id !== 'clientNotes' || !root || root.hidden || !state.knowledge) return;
    const f = notesField();
    if (!f) return;
    const call = currentCall(f.value, f.selectionStart);
    if (call.index === state.callIndex && call.total === state.callTotal) return;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => {
        if (state.tab === 'hints') renderHints();
        else if (state.tab === 'diag') renderDiag();
    }, 120);
}

function onRemoteWrite() {
    // Запись в соседнем окне не меняет местные версии хранилищ — знания помечаются устаревшими.
    state.signature = '';
    if (root && !root.hidden) scheduleRevalidate();
}

function scheduleRevalidate() {
    clearTimeout(revalidateTimer);
    revalidateTimer = setTimeout(async () => {
        if (!root || root.hidden || state.building || signature() === state.signature) return;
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
    document.addEventListener('keyup', onNotesCaret, true);
    document.addEventListener('mouseup', onNotesCaret, true);
    switchTab(tab || state.tab);
    if (state.knowledge && signature() !== state.signature) scheduleRevalidate();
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
    document.removeEventListener('keyup', onNotesCaret, true);
    document.removeEventListener('mouseup', onNotesCaret, true);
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
                await new Promise((r) => setTimeout(r, 0));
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
}
