'use strict';

import { State } from '../app/state.js';
import {
    answeredInSaved,
    clearQuizSession,
    isQuizStarted,
    openQuizSession,
    PASS_THRESHOLD,
    shuffledIndices,
} from './training-quiz-session.js';
import * as View from './training-view.js';
import * as MentorView from './training-mentor-view.js';
import { createMentorActions } from './training-mentor.js';
import { loadJournal, questionIndex } from './training-journal.js';
import { listFiles } from './training-library.js';
import { answerText, buildResult, encodeResult, normalizeRules } from './training-quiz-core.js';
import { copyText } from '../utils/clipboard.js';
import { downloadFile, MIME } from '../services/files.js';
import { animatePaneSwitch } from '../ui/motion.js';
import {
    getAllFromIndexedDB,
    getFromIndexedDB,
    saveToIndexedDB,
    deleteFromIndexedDB,
} from '../db/indexeddb.js';
import { TRAINING_TRACKS, getTrackById, trainingStepKey } from './training-curriculum.js';
import {
    loadUserCurriculumTracks,
    saveUserCurriculumTrack,
    deleteUserCurriculumTrack,
    newUserTrackId,
    getUserStepById,
    setTrackArchived,
} from './training-user-curriculum.js';
import {
    freshCard,
    resetAllProgress,
    resetPackProgress,
    resetTrackProgress,
} from './training-reset.js';
import { fromAlgorithm } from './training-quiz-generate.js';
import {
    loadMentorQuizPacks,
    saveMentorQuizPack,
    deleteMentorQuizPack,
    validateMentorPackStrict,
    mentorPackToUserTrack,
    duplicateMentorPack,
    setPackArchived,
} from './training-mentor-packs.js';
import {
    loadBuiltinTrackOverrides,
    saveBuiltinTrackOverride,
    getEffectiveBuiltinTrack,
} from './training-builtin-curriculum.js';
import { intervalScaleFromPreset, srsOptionsFromProgress } from './training-srs.js';
import { setSrsFlipRevealed, getSrsFlipRevealed } from './training-srs-flip.js';
import {
    buildReviewQueue,
    countIntroducedToday,
    findDuplicateCard,
    forecastDue,
    normalizeNewPerDay,
    previewIntervals,
    scheduleReview,
    summarizeDeck,
    deckRetention,
} from './training-srs-queue.js';
import {
    loadTrainingProgress,
    saveTrainingProgress,
    normalizeTrainingProgress,
} from './training-store.js';
import { logTrainingEvent } from './training-diagnostics.js';
import {
    openTrainingPickModal,
    openTrainingManualCardModal,
    openTrainingWeakNoteModal,
    closeTrainingModal,
    openUserCurriculumEditorModal,
} from './training-ui-modals.js';
import { listenKeys } from '../services/hotkeys.js';
import { htmlToLine } from '../utils/text.js';

/** @type {{ showNotification?: function, showAppConfirm?: function }} */
let deps = {};

/** Кэш пользовательских модулей для обработчиков без лишних чтений БД между перерисовками */
let cachedUserTracks = [];

/** Переопределения встроенных треков (IndexedDB) */
let cachedBuiltinOverrides = [];

/**
 * @param {object} d
 */
export function setTrainingDependencies(d) {
    deps = { ...deps, ...d };
}

/**
 * @param {object} progress
 * @param {string} trackId
 * @returns {object}
 */
function ensureTrackProgress(progress, trackId) {
    const tp = progress.trackProgress[trackId];
    if (tp && typeof tp === 'object') {
        if (!tp.quizFeedbackByStep || typeof tp.quizFeedbackByStep !== 'object') {
            tp.quizFeedbackByStep = {};
        }
        return tp;
    }
    const fresh = {
        acknowledged: {},
        quizPassed: {},
        quizRuns: {},
        quizFeedbackByStep: {},
    };
    progress.trackProgress[trackId] = fresh;
    return fresh;
}

/**
 * Шаг считается завершённым: отметка «прочитал» и (если есть квиз) успешная попытка.
 * @param {object} tp
 * @param {import('./training-curriculum.js').TrainingStep} step
 */
function isStepComplete(tp, step) {
    const sid = String(step.id);
    if (!tp.acknowledged[sid]) return false;
    if (step.quiz && step.quiz.length > 0) {
        return !!tp.quizPassed[sid];
    }
    return true;
}

/**
 * Все шаги модуля завершены (прочитано + квиз при наличии).
 * @param {object} progress
 * @param {import('./training-curriculum.js').TrainingTrack} track
 */
export function isTrackFullyComplete(progress, track) {
    const tp = ensureTrackProgress(progress, track.id);
    if (!track.steps.length) return false;
    return track.steps.every((s) => isStepComplete(tp, s));
}

/**
 * Незавершённые пользовательские модули выше, полностью пройденные — внизу.
 * @param {object} progress
 * @param {import('./training-curriculum.js').TrainingTrack[]} tracks
 */
export function sortUserTracksForDisplay(progress, tracks) {
    return [...tracks].sort((a, b) => {
        const ca = isTrackFullyComplete(progress, a);
        const cb = isTrackFullyComplete(progress, b);
        if (ca !== cb) return ca ? 1 : -1;
        return 0;
    });
}

/**
 * @param {import('./training-curriculum.js').TrainingTrack} track
 * @param {object} tp
 * @param {number} idx
 */
function canOpenStep(track, tp, idx) {
    if (idx <= 0) return true;
    for (let j = 0; j < idx; j++) {
        if (!isStepComplete(tp, track.steps[j])) return false;
    }
    return true;
}

/**
 * Встроенные переопределения из IndexedDB имеют приоритет над TRAINING_TRACKS.
 * @param {string} trackId
 */
function resolveTrainingTrack(trackId) {
    const o = cachedBuiltinOverrides.find((t) => t.id === trackId);
    if (o) return o;
    const builtin = getTrackById(trackId);
    if (builtin) return builtin;
    return cachedUserTracks.find((t) => t.id === trackId) || null;
}

/**
 * @param {string} trackId
 * @param {string} stepId
 */
function resolveTrainingStep(trackId, stepId) {
    const track = resolveTrainingTrack(trackId);
    if (!track) return null;
    const sid = String(stepId);
    const step = track.steps.find((s) => String(s.id) === sid);
    if (step) return step;
    return getUserStepById(trackId, sid, cachedUserTracks);
}

/**
 * @param {string | null} trackId
 */
async function openUserCurriculumEditorFlow(trackId) {
    const userTracks = await loadUserCurriculumTracks(State);
    const initial = trackId ? userTracks.find((t) => t.id === trackId) : null;
    if (trackId && !initial) {
        deps.showNotification?.('Модуль не найден', 'error');
        return;
    }
    openUserCurriculumEditorModal({
        initialTrack: initial || null,
        onSave: async (track) => {
            const merged = {
                ...track,
                id: track.id && String(track.id).startsWith('user-') ? track.id : newUserTrackId(),
                mode: 'textbook',
                createdAt: initial?.createdAt || track.createdAt || new Date().toISOString(),
            };
            await saveUserCurriculumTrack(State, merged);
            logTrainingEvent('info', 'USER_CURRICULUM_SAVE', merged.id);
            deps.showNotification?.('Модуль сохранён', 'success', { duration: 2500 });
            await renderTrainingPage();
        },
        onDelete: initial
            ? async (id) => {
                  const confirmed =
                      typeof deps.showAppConfirm === 'function'
                          ? await deps.showAppConfirm({
                                title: 'Удалить модуль?',
                                message:
                                    'Содержимое модуля будет удалено. Прогресс по шагам в общей статистике может сохраниться.',
                                confirmText: 'Удалить',
                                cancelText: 'Отмена',
                                tone: 'danger',
                            })
                          : window.confirm('Удалить модуль?');
                  if (!confirmed) return;
                  await deleteUserCurriculumTrack(State, id);
                  closeTrainingModal();
                  logTrainingEvent('info', 'USER_CURRICULUM_DELETE', id);
                  deps.showNotification?.('Модуль удалён', 'info', { duration: 2500 });
                  await renderTrainingPage();
              }
            : undefined,
    });
}

async function openBuiltinTrackEditorFlow(trackId) {
    const base = getTrackById(trackId);
    if (!base) {
        deps.showNotification?.('Модуль не найден', 'error');
        return;
    }
    let overrides = [];
    try {
        overrides = await loadBuiltinTrackOverrides(State);
    } catch (e) {
        logTrainingEvent('error', 'BUILTIN_OVERRIDE_LOAD', String(e));
        overrides = [];
    }
    const initial = getEffectiveBuiltinTrack(trackId, overrides);
    if (!initial) return;
    openUserCurriculumEditorModal({
        mode: 'builtin',
        initialTrack: initial,
        onSave: async (track) => {
            const merged = {
                ...track,
                id: trackId,
                title: track.title?.trim() || base.title,
                mode: 'textbook',
                updatedAt: new Date().toISOString(),
                createdAt: track.createdAt || base.createdAt || new Date().toISOString(),
            };
            await saveBuiltinTrackOverride(State, merged);
            logTrainingEvent('info', 'BUILTIN_CURRICULUM_SAVE', trackId);
            deps.showNotification?.('Встроенный модуль сохранён', 'success', { duration: 2500 });
            await renderTrainingPage();
        },
    });
}

/**
 * Запись в «Слабые места» при ошибках мини-квиза (обновление по stepKey).
 * @param {string} trackId
 * @param {string} stepId
 * @param {number[]} wrongIndices
 */
async function upsertWeakQuizNote(trackId, stepId, wrongIndices) {
    if (!wrongIndices.length) return;
    const stepKey = trainingStepKey(trackId, stepId);
    const note = `Ошибки в вопросах ${wrongIndices.map((i) => i + 1).join(', ')}.`;
    let list = [];
    try {
        list = await getAllFromIndexedDB('trainingWeakSpots');
    } catch (e) {
        logTrainingEvent('error', 'WEAK_QUIZ_LIST', String(e));
        return;
    }
    const existing = list.find((w) => w && w.stepKey === stepKey);
    const row = existing
        ? { ...existing, note, updatedAt: new Date().toISOString() }
        : {
              stepKey,
              trackId,
              stepId,
              note,
              createdAt: new Date().toISOString(),
          };
    try {
        await saveToIndexedDB('trainingWeakSpots', row);
        logTrainingEvent('info', 'WEAK_QUIZ_UPSERT', stepKey);
    } catch (e) {
        logTrainingEvent('error', 'WEAK_QUIZ_UPSERT_FAIL', String(e));
    }
}

/** Проверка пройдена без ошибок — прежняя автоматическая отметка больше не нужна. */
async function dropWeakQuizNote(trackId, stepId) {
    const stepKey = trainingStepKey(trackId, stepId);
    const list = (await getAllFromIndexedDB('trainingWeakSpots')) || [];
    for (const w of list) {
        if (w?.stepKey === stepKey && /^(Квиз: о|О)шибки в вопросах/.test(w.note || '')) {
            await deleteFromIndexedDB('trainingWeakSpots', w.id);
        }
    }
}

async function confirmDeleteUserTrack(trackId) {
    const confirmed =
        typeof deps.showAppConfirm === 'function'
            ? await deps.showAppConfirm({
                  title: 'Удалить модуль?',
                  message: 'Материал и вопросы модуля будут удалены. Сделанные из них карточки останутся.',
                  confirmText: 'Удалить',
                  cancelText: 'Отмена',
                  tone: 'danger',
              })
            : window.confirm('Удалить пользовательский учебный модуль?');
    if (!confirmed) return;
    try {
        await deleteUserCurriculumTrack(State, trackId);
        leave();
        logTrainingEvent('info', 'USER_CURRICULUM_DELETE', trackId);
        deps.showNotification?.('Модуль удалён', 'info', { duration: 2500 });
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'USER_CURRICULUM_DELETE_FAIL', String(e));
        deps.showNotification?.('Не удалось удалить', 'error');
    }
}

/**
 * Скрыть встроенный (стандартный) модуль из списка «Учебник».
 * @param {string} trackId
 */
async function confirmHideBuiltinTrack(trackId) {
    const tid = String(trackId || '').trim();
    if (!TRAINING_TRACKS.some((tr) => tr.id === tid)) return;
    const confirmed =
        typeof deps.showAppConfirm === 'function'
            ? await deps.showAppConfirm({
                  title: 'Убрать из списка?',
                  message:
                      'Стандартный модуль скроется из раздела «Учебник». Локальный прогресс по шагам сохранится. Продолжить?',
                  confirmText: 'Убрать',
                  cancelText: 'Отмена',
                  tone: 'warning',
              })
            : window.confirm('Убрать стандартный модуль из списка?');
    if (!confirmed) return;
    try {
        const progress = await loadTrainingProgress(State);
        const hid = new Set(progress.hiddenBuiltinTrackIds || []);
        hid.add(tid);
        progress.hiddenBuiltinTrackIds = [...hid];
        await saveTrainingProgress(State, progress);
        leave();
        logTrainingEvent('info', 'BUILTIN_HIDE', tid);
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'BUILTIN_HIDE_FAIL', String(e));
        deps.showNotification?.('Не удалось сохранить', 'error');
    }
}

/**
 * @param {object} progress
 * @param {string} trackId
 * @param {string} stepId
 */
async function persistAck(progress, trackId, stepId) {
    const tp = ensureTrackProgress(progress, trackId);
    tp.acknowledged[String(stepId)] = true;
    try {
        await saveTrainingProgress(State, progress);
    } catch (err) {
        logTrainingEvent('error', 'PERSIST_ACK', String(err), { trackId, stepId });
        throw err;
    }
}

let trainingInitDone = false;

export function initTrainingSystem() {
    if (trainingInitDone) return;
    trainingInitDone = true;
    const root = document.getElementById('trainingMount');
    if (!root) return;

    document.addEventListener('copilot1co:tabShown', (e) => {
        const id = /** @type {CustomEvent} */ (e).detail?.tabId;
        if (id && id !== 'training') {
            void studioActs.flush();
            closeTrainingModal();
        }
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) void studioActs.flush();
    });
    acceptDroppedFiles(root);

    // Горячие клавиши повторения: 1–4 — оценка, пробел — показать ответ (только пока видна карточка)
    listenKeys((e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
        const mount = document.getElementById('trainingMount');
        if (!mount || mount.offsetParent === null) return;
        const flip = mount.querySelector('[data-srs-flip-root]');
        if (!flip) return;
        const a = document.activeElement;
        if (
            a instanceof HTMLElement &&
            (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))
        ) {
            return;
        }
        if (document.querySelector('.fixed.inset-0:not(.hidden)[role="dialog"]:not([data-mw-tool])')) return;
        const map = { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' };
        if (map[e.key]) {
            // Оценка до ответа ничего не говорит о памяти: первое нажатие показывает ответ.
            if (!getSrsFlipRevealed(flip)) return revealAnswer();
            const btn = mount.querySelector(`[data-srs-grade="${map[e.key]}"]`);
            if (btn instanceof HTMLElement) {
                e.preventDefault();
                btn.click();
            }
        } else if (e.key === ' ' && !(a instanceof HTMLButtonElement)) {
            e.preventDefault();
            revealAnswer();
        }
    });

    root.addEventListener('click', (e) => {
        if (e.target instanceof Element && e.target.closest('[data-srs-flip-hit]')) revealAnswer();
    });
    root.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        if (!(e.target instanceof Element) || !e.target.closest('[data-srs-flip-hit]')) return;
        e.preventDefault();
        revealAnswer();
    });
}

/** Файлы можно перетащить в любое место раздела; чьи они — решает текущий экран. */
function acceptDroppedFiles(root) {
    const withFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    root.addEventListener('dragover', (e) => {
        if (!withFiles(e)) return;
        e.preventDefault();
        root.classList.add('is-drop');
    });
    root.addEventListener('dragleave', (e) => {
        if (!root.contains(/** @type {Node} */ (e.relatedTarget))) root.classList.remove('is-drop');
    });
    root.addEventListener('drop', (e) => {
        root.classList.remove('is-drop');
        if (!withFiles(e) || e.defaultPrevented) return;
        e.preventDefault();
        const files = [...e.dataTransfer.files];
        if (!files.length || trail.some((p) => p.kind === 'studio')) return;
        if (place.role === 'mentor' && place.segment === 'library') studioActs.addFiles(files);
        else studioActs.importFiles(files);
    });
}

/** Переворот карточки; оценки появляются вместе с ответом. */
function revealAnswer() {
    const flip = document.querySelector('#trainingMount [data-srs-flip-root]');
    if (!flip) return;
    const shown = !getSrsFlipRevealed(flip);
    setSrsFlipRevealed(flip, shown);
    if (shown) flip.closest('.training-review')?.classList.add('is-answered');
}

/** Настройка карточек: сохранить и перерисовать. */
async function saveCardSetting(change) {
    try {
        const progress = await loadTrainingProgress(State);
        change(progress);
        await saveTrainingProgress(State, progress);
        await renderTrainingPage();
    } catch (err) {
        logTrainingEvent('error', 'SRS_SETTING', String(err));
        deps.showNotification?.('Не удалось сохранить настройку', 'error');
    }
}

/**
 * Где находится пользователь внутри раздела: экран модуля, шага или теста поверх списка.
 * Живёт до перезагрузки страницы; сам раздел (activeSegment) хранится в прогрессе.
 * @type {Array<{ kind: 'track' | 'step' | 'pack' | 'studio' | 'student', trackId?: string, stepId?: string, packId?: string, pack?: object, key?: string }>}
 */
let trail = [];
/** Что показано сейчас: режим и раздел. */
let place = { role: 'student', segment: 'textbook' };

function go(place) {
    trail.push(place);
    return show();
}

/** Уйти с экрана, которого больше нет (модуль или тест удалён). */
function leave() {
    studioActs.closeStudio();
    trail = [];
}

async function show() {
    await renderTrainingPage();
    const mount = document.getElementById('trainingMount');
    animatePaneSwitch(mount?.querySelector('.training-body'));
    if (mount && mount.getBoundingClientRect().top < 0) mount.scrollIntoView({ block: 'start' });
}

const studioActs = createMentorActions({
    State,
    notify: (text, tone) => deps.showNotification?.(text, tone),
    confirm: async (o) =>
        typeof deps.showAppConfirm === 'function'
            ? deps.showAppConfirm({ cancelText: 'Отмена', tone: 'danger', ...o })
            : window.confirm(o.title),
    go,
    /** Из конструктора — на страницу теста: оттуда его отправляют. */
    back: (packId) => {
        trail = [{ kind: 'pack', packId }];
        void show();
    },
    replacePlace: (p) => {
        trail[trail.length - 1] = p;
    },
    render: () => renderTrainingPage(),
    /** После полной очистки: открытых экранов поверх списка больше нет. */
    restart: async () => {
        trail = [];
        await show();
    },
    addCards: (list) => addCardsInBulk(list, 'manual', null),
    role: () => place.role,
    preview: (pack) =>
        openQuizSession({
            title: `${pack.title} · проверка`,
            questions: pack.questions,
            threshold: normalizeRules(pack.rules).threshold / 100,
            rules: normalizeRules(pack.rules),
        }),
});

/** Действия экранов (training-view.js, training-mentor-view.js). */
const act = {
    ...studioActs,
    setRole: (role) => void setPlace({ role }),
    openSegment: (id) => void setPlace({ activeSegment: id }),
    back: () => {
        trail.pop();
        void show();
    },
    openTrack: (trackId) => {
        const track = resolveTrainingTrack(trackId);
        // Модуль из одного шага открывается сразу на материале.
        if (track?.steps.length === 1 && place.role !== 'mentor') act.openStep(trackId, track.steps[0].id);
        else void go({ kind: 'track', trackId });
    },
    openStep: (trackId, stepId) => {
        // Соседние шаги сменяют друг друга: «назад» ведёт к модулю, а не по всем шагам.
        const top = trail[trail.length - 1];
        if (top?.kind === 'step' && top.trackId === trackId) trail.pop();
        void go({ kind: 'step', trackId, stepId: String(stepId) });
    },
    openPack: (packId) => void go({ kind: 'pack', packId }),
    newModule: () => void openUserCurriculumEditorFlow(null),
    editTrack: (id) =>
        void (id.startsWith('user-') ? openUserCurriculumEditorFlow(id) : openBuiltinTrackEditorFlow(id)),
    deleteTrack: (id) => void confirmDeleteUserTrack(id),
    hideTrack: (id) => void confirmHideBuiltinTrack(id),
    markRead: (trackId, stepId) => void handleAck(trackId, stepId),
    markWeak: (trackId, stepId) => void openWeakNotePrompt(trackId, stepId),
    startStepQuiz: (trackId, stepId, mode) => void handleStepQuiz(trackId, stepId, mode),
    publishPack: (id) => void handleMentorPublishPack(id),
    copyPack: (id) => void handleMentorDuplicatePack(id),
    deletePack: (id) => void handleMentorDeletePack(id),
    startPack: (id, mode) => void handleMentorRunPack(id, mode),
    copyWork: async (work, name) => {
        void rememberName(name);
        const ok = await copyText(encodeResult({ ...work, student: name }));
        deps.showNotification?.(
            ok ? 'Код скопирован — вставьте его в сообщение наставнику' : 'Не удалось скопировать',
            ok ? 'success' : 'error',
        );
    },
    flip: revealAnswer,
    grade: (id, g) => void handleSrsGrade(id, g),
    addCard: () => handleAddManualCard(),
    editCard: (card) => handleEditCard(card),
    deleteCard: (card) => void handleDeleteCard(card),
    cardFromReglament: () => void handleImportReglamentPrompt(),
    cardFromBookmark: () => void handleImportBookmarkPrompt(),
    cardsFromPack: () => void pickCards('pack'),
    cardsFromAlgorithm: () => void pickCards('algorithm'),
    openArchive: () => {
        libraryShow = 'archive';
        act.openSegment('library');
    },
    showLibrary: (id) => {
        libraryShow = id;
        void renderTrainingPage();
    },
    archivePack: (id, on) => void archive(() => setPackArchived(State, id, on), 'Тест', on),
    archiveTrack: (id, on) => void archive(() => setTrackArchived(State, id, on), 'Модуль', on),
    resetPack: (pack) =>
        void startOver({
            title: 'Пройти тест заново?',
            message: `«${pack.title}»: результаты, попытки и начатые ответы будут сброшены. Сам тест останется.`,
            run: () => resetPackProgress(pack.id),
        }),
    resetTrack: (track) =>
        void startOver({
            title: 'Пройти модуль заново?',
            message: `«${track.title}»: отметки о прочитанном и результаты проверок будут сброшены. Материал останется.`,
            run: () => resetTrackProgress(track),
        }),
    resetAll: () =>
        void startOver({
            title: 'Сбросить весь прогресс?',
            message:
                'Все модули и тесты станут непройденными, статистика обнулится, карточки начнут повторение сначала. Сами материалы, карточки и журнал учеников останутся. Отменить сброс нельзя.',
            run: resetAllProgress,
        }),
    setPreset: (v) =>
        void saveCardSetting((p) => {
            p.srsPreset = v;
            p.intervalScale = intervalScaleFromPreset(v);
        }),
    setNewPerDay: (v) =>
        void saveCardSetting((p) => {
            p.srsNewPerDay = normalizeNewPerDay(v);
        }),
    deleteWeak: (id) => void deleteWeakSpot(id),
};

/** Что показывает библиотека: текущее, архив или всё. */
let libraryShow = 'active';

async function archive(run, what, on) {
    try {
        await run();
        deps.showNotification?.(
            on ? `${what} в архиве. Найти его можно в «Библиотеке»` : `${what} снова в списке`,
            'success',
        );
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'ARCHIVE', String(e));
        deps.showNotification?.('Не удалось переместить', 'error');
    }
}

async function startOver({ title, message, run }) {
    const ok = await deps.showAppConfirm?.({
        title,
        message,
        confirmText: 'Сбросить',
        cancelText: 'Отмена',
        tone: 'danger',
    });
    if (!ok) return;
    try {
        await run();
        deps.showNotification?.('Прогресс сброшен — можно начинать заново', 'success');
    } catch (e) {
        logTrainingEvent('error', 'RESET', String(e));
        deps.showNotification?.('Не удалось сбросить прогресс', 'error');
    }
    await renderTrainingPage();
}

/** Подпись ученика: нужна только в коде результата, хранится в его же браузере. */
async function rememberName(name) {
    const progress = await loadTrainingProgress(State);
    if (progress.studentName === name) return;
    progress.studentName = name;
    await saveTrainingProgress(State, progress);
}

/** Сменить режим или раздел. Каждый режим помнит, где его оставили. */
async function setPlace(change) {
    try {
        await studioActs.flush();
        const progress = await loadTrainingProgress(State);
        progress.segments = { ...progress.segments, [place.role]: place.segment };
        Object.assign(progress, change);
        if (change.role) progress.activeSegment = progress.segments[change.role] || '';
        await saveTrainingProgress(State, progress);
        leave();
        await show();
    } catch (err) {
        logTrainingEvent('error', 'SET_SEGMENT', String(err), change);
        deps.showNotification?.('Не удалось переключить раздел', 'error');
    }
}

async function handleAck(trackId, stepId) {
    try {
        const progress = await loadTrainingProgress(State);
        const step = resolveTrainingStep(trackId, String(stepId));
        if (!step) {
            logTrainingEvent('error', 'HANDLE_ACK_NO_STEP', '', { trackId, stepId });
            deps.showNotification?.('Не удалось найти шаг модуля', 'error');
            return;
        }
        await persistAck(progress, trackId, String(step.id));
        const track = resolveTrainingTrack(trackId);
        const next = track?.steps[track.steps.findIndex((s) => String(s.id) === String(step.id)) + 1];
        if (next) act.openStep(trackId, next.id);
        else await renderTrainingPage();
    } catch (err) {
        logTrainingEvent('error', 'HANDLE_ACK', String(err), { trackId, stepId });
        deps.showNotification?.('Не удалось сохранить прогресс', 'error');
    }
}

/**
 * Ошибки теста → карточки интервального повторения (одной пачкой, без дублей).
 * @param {object[]} missed
 * @param {string} sourceType
 * @param {string | null} sourceId
 */
function addQuizMistakesToSrs(missed, sourceType, sourceId) {
    return addCardsInBulk(
        missed.map((q) => ({
            front: q.question,
            back: `${answerText(q)}${q.explanation ? `\n\n${q.explanation}` : ''}`,
        })),
        sourceType,
        sourceId,
    );
}

/** Много карточек сразу: повторы пропускаются, сообщение одно. */
async function addCardsInBulk(list, sourceType, sourceId) {
    let existing = [];
    try {
        existing = (await getAllFromIndexedDB('trainingSrsCards')) || [];
    } catch (e) {
        logTrainingEvent('error', 'SRS_DUP_CHECK', String(e));
    }
    const now = Date.now();
    let added = 0;
    for (const { front, back } of list) {
        const card = { front, back, sourceType, sourceId };
        // Повтор — тот же вопрос; общий источник (один тест на много карточек) повтором не считается.
        if (findDuplicateCard(existing, { front })) continue;
        const row = freshCard({ ...card, createdAt: new Date(now).toISOString() }, now);
        try {
            await saveToIndexedDB('trainingSrsCards', row);
            existing.push(row);
            added++;
        } catch (e) {
            logTrainingEvent('error', 'SRS_CARD_ADD_FAIL', String(e));
        }
    }
    deps.showNotification?.(
        added ? `Добавлено карточек: ${added}. Они появятся в разделе «Карточки».` : 'Эти вопросы уже есть в карточках повторения',
        added ? 'success' : 'info',
    );
    if (place.segment === 'srs') await renderTrainingPage();
}

/** Выбор теста или алгоритма, все вопросы которого станут карточками. */
async function pickCards(kind) {
    let items = [];
    if (kind === 'pack') {
        items = (await loadMentorQuizPacks(State))
            .filter((p) => p.questions.length)
            .map((p) => ({ id: p.id, label: p.title, questions: () => p.questions, n: p.questions.length }));
    } else {
        const data = (await getFromIndexedDB('algorithms', 'all').catch(() => null))?.data || {};
        items = Object.values(data)
            .flat()
            .filter((a) => Array.isArray(a?.steps))
            .map((a) => ({ id: a.id, label: a.title, questions: () => fromAlgorithm(a), n: fromAlgorithm(a).length }))
            .filter((x) => x.n);
    }
    if (!items.length) {
        deps.showNotification?.(
            kind === 'pack' ? 'Тестов с вопросами пока нет' : 'Нет алгоритмов, где хватает шагов для вопросов',
            'info',
        );
        return;
    }
    openTrainingPickModal({
        title: kind === 'pack' ? 'Выберите тест' : 'Выберите алгоритм',
        items: items.map((x) => ({ ...x, subtitle: `Карточек: ${x.n}` })),
        onPick: (x) =>
            void addQuizMistakesToSrs(x.questions(), kind === 'pack' ? 'mentorQuiz' : 'algorithm', x.id),
    });
}

/**
 * Итог сессии тренажёра → общая статистика квизов.
 * @param {object} progress
 * @param {{ total: number, firstTry: number }} sum
 */
function addQuizStats(progress, sum) {
    progress.quizStats.sessions += 1;
    progress.quizStats.answered += sum.total;
    progress.quizStats.correct += sum.firstTry;
}

/**
 * Открыть тест. mode: 'resume' — с того же места, 'fresh' — с начала, 'sample' — 10 случайных
 * вопросов для разминки: они идут в общую статистику, но не в результат теста.
 */
function startQuiz({ key, title, questions, mode, onFull, sourceType, sourceId, rules, ...more }) {
    const sample = mode === 'sample';
    if (mode === 'fresh') clearQuizSession(key);
    openQuizSession({
        title: sample ? `${title} · разминка` : title,
        questions: sample
            ? shuffledIndices(questions.length).slice(0, 10).map((i) => questions[i])
            : questions,
        threshold: rules ? rules.threshold / 100 : PASS_THRESHOLD,
        rules: sample ? undefined : rules,
        ...(sample ? {} : more),
        saveKey: sample ? undefined : key,
        onFinish: async (sum, session, partial) => {
            if (!sample && !partial) more.onDone?.();
            try {
                const progress = await loadTrainingProgress(State);
                addQuizStats(progress, sum);
                // Разминка и повтор одних ошибок — тренировка, а не результат всего теста.
                if (!sample && !partial) await onFull(progress, sum, session);
                await saveTrainingProgress(State, progress);
            } catch (e) {
                logTrainingEvent('error', 'QUIZ_SAVE', String(e), { key });
                deps.showNotification?.('Не удалось сохранить результат теста', 'error');
            }
        },
        onAddCards: (missed) => addQuizMistakesToSrs(missed, sourceType, sourceId),
        onClose: () => void renderTrainingPage(),
    });
}

const packKey = (packId) => `pack:${packId}`;
const stepKeyOf = (trackId, stepId) => `step:${trainingStepKey(trackId, stepId)}`;

/**
 * Пройти тест наставника (без публикации в учебник).
 * @param {string} packId
 * @param {'resume' | 'fresh' | 'sample'} mode
 */
async function handleMentorRunPack(packId, mode) {
    let pack;
    try {
        pack = (await loadMentorQuizPacks(State)).find((p) => p.id === packId);
    } catch (e) {
        logTrainingEvent('error', 'MENTOR_RUN_LOAD', String(e));
    }
    if (!pack || !pack.questions?.length) {
        deps.showNotification?.('Тест не найден или в нём нет вопросов', 'error');
        return;
    }
    const rules = normalizeRules(pack.rules);
    const { mentorResults, studentName } = await loadTrainingProgress(State);
    let attempts = mentorResults?.[packId]?.attempts || 0;
    const started = isQuizStarted(packKey(packId), pack.questions);
    if (rules.attempts && attempts >= rules.attempts && !started) {
        deps.showNotification?.('Попытки закончились', 'info');
        return;
    }
    const result = (sum, session, student) => buildResult({ pack, session, sum, student });
    startQuiz({
        key: packKey(packId),
        title: pack.title,
        questions: pack.questions,
        rules,
        onDone: () => {
            attempts += 1;
        },
        noRestart: () => rules.attempts > 0 && attempts >= rules.attempts,
        share: {
            name: studentName || '',
            code: (name, sum, session) => {
                void rememberName(name);
                return encodeResult(result(sum, session, name));
            },
            copy: copyText,
            save: (code, name) => downloadFile(code, `Результат ${name}.txt`, MIME.text),
        },
        mode: rules.mode === 'exam' ? 'resume' : mode,
        sourceType: 'mentorQuiz',
        sourceId: packId,
        onFull: (progress, sum, session) => {
            const prev = progress.mentorResults?.[packId] || {};
            const pct = Math.round(sum.score * 100);
            progress.mentorResults = {
                ...(progress.mentorResults || {}),
                [packId]: {
                    attempts: (prev.attempts || 0) + 1,
                    best: Math.max(prev.best || 0, pct),
                    last: pct,
                    lastAt: new Date().toISOString(),
                    passed: !!prev.passed || sum.passed,
                    work: result(sum, session, ''),
                },
            };
        },
    });
}

/**
 * Проверка шага: по одному вопросу, с разбором; при результате не ниже порога шаг засчитан.
 * @param {string} trackId
 * @param {string} stepId
 * @param {'resume' | 'fresh' | 'sample'} mode
 */
async function handleStepQuiz(trackId, stepId, mode) {
    const step = resolveTrainingStep(trackId, stepId);
    if (!step?.quiz?.length) return;
    const sid = String(step.id);
    startQuiz({
        key: stepKeyOf(trackId, sid),
        title: step.title,
        questions: step.quiz,
        mode,
        sourceType: 'stepQuiz',
        sourceId: `${trackId}:${sid}`,
        onFull: async (progress, sum, session) => {
            const tp = ensureTrackProgress(progress, trackId);
            // Материал стоит на экране над проверкой: дошёл до проверки — значит, прочитал.
            tp.acknowledged[sid] = true;
            tp.quizRuns[sid] = (tp.quizRuns[sid] || 0) + 1;
            tp.quizLast = { ...(tp.quizLast || {}), [sid]: Math.round(sum.score * 100) };
            if (!tp.quizFeedbackByStep || typeof tp.quizFeedbackByStep !== 'object') {
                tp.quizFeedbackByStep = {};
            }
            const wrong = [...sum.confidentWrong, ...sum.wrong]
                .map((qi) => step.quiz.indexOf(session.questions[qi]))
                .filter((i) => i >= 0)
                .sort((a, b) => a - b);
            if (sum.passed) tp.quizPassed[sid] = true;
            if (wrong.length) {
                tp.quizFeedbackByStep[sid] = wrong;
                await upsertWeakQuizNote(trackId, stepId, wrong);
            } else {
                delete tp.quizFeedbackByStep[sid];
                await dropWeakQuizNote(trackId, stepId);
            }
        },
    });
}

async function handleAddManualCard() {
    openTrainingManualCardModal({
        onSubmit: async ({ front, back }) => {
            await addSrsCard({
                front,
                back,
                sourceType: 'manual',
                sourceId: null,
            });
        },
    });
}

function handleEditCard(card) {
    openTrainingManualCardModal({
        initial: card,
        onSubmit: async ({ front, back }) => {
            try {
                await saveToIndexedDB('trainingSrsCards', {
                    ...card,
                    front,
                    back,
                    updatedAt: new Date().toISOString(),
                });
                await renderTrainingPage();
            } catch (e) {
                logTrainingEvent('error', 'SRS_CARD_EDIT', String(e));
                deps.showNotification?.('Не удалось сохранить карточку', 'error');
            }
        },
    });
}

async function handleDeleteCard(card) {
    const confirmed = await deps.showAppConfirm?.({
        title: 'Удалить карточку?',
        message: `«${String(card.front || '').slice(0, 120)}» и история её повторений будут удалены.`,
        confirmText: 'Удалить',
        cancelText: 'Отмена',
        tone: 'danger',
    });
    if (!confirmed) return;
    try {
        await deleteFromIndexedDB('trainingSrsCards', card.id);
        logTrainingEvent('info', 'SRS_CARD_DELETE', String(card.id));
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'SRS_CARD_DELETE_FAIL', String(e));
        deps.showNotification?.('Не удалось удалить карточку', 'error');
    }
}

async function handleImportReglamentPrompt() {
    let list = [];
    try {
        list = await getAllFromIndexedDB('reglaments');
    } catch (e) {
        logTrainingEvent('error', 'IMPORT_REGL_LOAD', String(e));
        deps.showNotification?.('Не удалось загрузить регламенты', 'error');
        return;
    }
    if (!list.length) {
        deps.showNotification?.('Нет регламентов в базе', 'info');
        return;
    }
    const items = list.map((r) => ({
        id: r.id,
        label: r.title || 'Без названия',
        subtitle: htmlToLine(r.content).slice(0, 100),
        _raw: r,
    }));
    openTrainingPickModal({
        title: 'Выберите регламент',
        items,
        onPick: async (it) => {
            const r = it._raw;
            const excerpt = htmlToLine(r.content).slice(0, 400);
            await addSrsCard({
                front: r.title || 'Регламент',
                back: excerpt || '(нет текста)',
                sourceType: 'reglament',
                sourceId: r.id,
            });
        },
    });
}

async function handleImportBookmarkPrompt() {
    let list = [];
    try {
        list = await getAllFromIndexedDB('bookmarks');
    } catch (e) {
        logTrainingEvent('error', 'IMPORT_BM_LOAD', String(e));
        deps.showNotification?.('Не удалось загрузить закладки', 'error');
        return;
    }
    if (!list.length) {
        deps.showNotification?.('Нет закладок', 'info');
        return;
    }
    const items = list.map((b) => ({
        id: b.id,
        label: b.title || 'Без названия',
        subtitle: (b.description || b.url || '').toString().slice(0, 100),
        _raw: b,
    }));
    openTrainingPickModal({
        title: 'Выберите закладку',
        items,
        onPick: async (it) => {
            const b = it._raw;
            await addSrsCard({
                front: b.title || 'Закладка',
                back: (b.description || b.url || '').toString().slice(0, 600),
                sourceType: 'bookmark',
                sourceId: b.id,
            });
        },
    });
}

/**
 * @param {object} card
 */
async function addSrsCard(card) {
    const now = Date.now();
    try {
        const existing = (await getAllFromIndexedDB('trainingSrsCards')) || [];
        const dup = findDuplicateCard(existing, card);
        if (dup) {
            deps.showNotification?.('Такая карточка уже есть в колоде — дубликат не добавлен', 'warning', {
                duration: 3500,
            });
            return;
        }
    } catch (e) {
        logTrainingEvent('error', 'SRS_DUP_CHECK', String(e));
    }
    const row = {
        front: card.front,
        back: card.back,
        sourceType: card.sourceType,
        sourceId: card.sourceId,
        repetitions: 0,
        easeFactor: 2.5,
        intervalDays: 1,
        dueAt: now,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    try {
        await saveToIndexedDB('trainingSrsCards', row);
        logTrainingEvent('info', 'SRS_CARD_ADD', String(card.sourceType));
        deps.showNotification?.('Карточка добавлена', 'success');
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'SRS_CARD_ADD_FAIL', String(e));
        deps.showNotification?.('Ошибка сохранения карточки', 'error');
    }
}

/**
 * @param {number} cardId
 * @param {string} grade
 */
async function handleSrsGrade(cardId, grade) {
    const progress = await loadTrainingProgress(State);
    const scale = srsOptionsFromProgress(progress);
    let card;
    try {
        card = await getFromIndexedDB('trainingSrsCards', cardId);
    } catch (e) {
        logTrainingEvent('error', 'SRS_GRADE_LOAD', String(e));
        return;
    }
    if (!card) return;
    const now = Date.now();
    // scheduleReview: FSRS-6 — стабильность и сложность карточки, срок под желаемую удерживаемость
    // пресета; «Заново» возвращает карточку в очередь через 10 минут.
    const next = scheduleReview(card, /** @type {any} */ (grade), scale, now);
    const updated = {
        ...card,
        ...next,
        updatedAt: new Date(now).toISOString(),
    };
    try {
        await saveToIndexedDB('trainingSrsCards', updated);
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'SRS_GRADE_SAVE', String(e));
        deps.showNotification?.('Не удалось сохранить ответ', 'error');
    }
}

/**
 * @param {number} id
 */
async function deleteWeakSpot(id) {
    const confirmed =
        typeof deps.showAppConfirm === 'function'
            ? await deps.showAppConfirm({
                  title: 'Убрать отметку?',
                  message: 'Отметка пропадёт из списка «К чему вернуться». Сам материал останется.',
                  confirmText: 'Убрать',
                  cancelText: 'Отмена',
              })
            : window.confirm('Убрать отметку?');
    if (!confirmed) return;
    try {
        await deleteFromIndexedDB('trainingWeakSpots', id);
        logTrainingEvent('info', 'WEAK_DELETE', String(id));
        deps.showNotification?.('Запись удалена', 'info', { duration: 2000 });
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'WEAK_DELETE_FAIL', String(e));
        deps.showNotification?.('Не удалось удалить', 'error');
    }
}

/**
 * @param {string} trackId
 * @param {string} stepId
 */
async function openWeakNotePrompt(trackId, stepId) {
    openTrainingWeakNoteModal({
        onSubmit: async (note) => {
            const row = {
                stepKey: trainingStepKey(trackId, stepId),
                trackId,
                stepId,
                note: note.trim(),
                createdAt: new Date().toISOString(),
            };
            try {
                await saveToIndexedDB('trainingWeakSpots', row);
                logTrainingEvent('info', 'WEAK_ADD', trainingStepKey(trackId, stepId));
                deps.showNotification?.('Добавлено в «Прогресс» — к чему вернуться', 'success');
                await renderTrainingPage();
            } catch (e) {
                logTrainingEvent('error', 'WEAK_ADD_FAIL', String(e));
                deps.showNotification?.('Не удалось сохранить', 'error');
            }
        },
    });
}

/**
 * @param {string} packId
 */
async function handleMentorDuplicatePack(packId) {
    try {
        const packs = await loadMentorQuizPacks(State);
        const src = packs.find((p) => p.id === packId);
        const copy = src ? duplicateMentorPack(src) : null;
        if (!copy) throw new Error('Тест не найден');
        await saveMentorQuizPack(State, copy);
        trail = [{ kind: 'pack', packId: copy.id }];
        logTrainingEvent('info', 'MENTOR_PACK_DUPLICATE', packId, { newId: copy.id });
        deps.showNotification?.('Копия создана', 'success', { duration: 2200 });
        await show();
    } catch (e) {
        logTrainingEvent('error', 'MENTOR_DUPLICATE_FAIL', String(e));
        deps.showNotification?.('Не удалось создать копию', 'error');
    }
}

async function handleMentorDeletePack(packId) {
    const confirmed =
        typeof deps.showAppConfirm === 'function'
            ? await deps.showAppConfirm({
                  title: 'Удалить тест?',
                  message:
                      place.role === 'mentor'
                          ? 'Вопросы и задание будут удалены. Присланные результаты учеников останутся.'
                          : 'Тест исчезнет из списка. Чтобы пройти его снова, понадобится файл от наставника.',
                  confirmText: 'Удалить',
                  cancelText: 'Отмена',
                  tone: 'danger',
              })
            : window.confirm('Удалить тест?');
    if (!confirmed) return;
    try {
        await deleteMentorQuizPack(State, packId);
        clearQuizSession(packKey(packId));
        leave();
        logTrainingEvent('info', 'MENTOR_PACK_DELETE', packId);
        deps.showNotification?.('Тест удалён', 'info', { duration: 2000 });
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'MENTOR_DELETE_FAIL', String(e));
        deps.showNotification?.('Не удалось удалить', 'error');
    }
}

/**
 * @param {string} packId
 */
async function handleMentorPublishPack(packId) {
    let packs = [];
    try {
        packs = await loadMentorQuizPacks(State);
    } catch (e) {
        logTrainingEvent('error', 'MENTOR_PUBLISH_LOAD', String(e));
        deps.showNotification?.('Не удалось загрузить тест', 'error');
        return;
    }
    const p = packs.find((x) => x.id === packId);
    if (!p) {
        deps.showNotification?.('Тест не найден', 'error');
        return;
    }
    const strict = validateMentorPackStrict(p);
    if (!strict) {
        logTrainingEvent('error', 'MENTOR_PUBLISH_VALIDATE', packId);
        deps.showNotification?.('В тесте есть ошибки — откройте его и сохраните заново', 'error');
        return;
    }
    try {
        const track = mentorPackToUserTrack(strict);
        await saveUserCurriculumTrack(State, track);
        logTrainingEvent('info', 'MENTOR_PUBLISH_TEXTBOOK', `${packId}->${track.id}`);
        deps.showNotification?.('Модуль готов: он в разделе «Модули»', 'success', { duration: 2800 });
        await renderTrainingPage();
    } catch (e) {
        logTrainingEvent('error', 'MENTOR_PUBLISH_FAIL', String(e));
        deps.showNotification?.('Не удалось добавить в учебник', 'error');
    }
}

/**
 * Сводка по модулю: сколько шагов завершено и в каком он состоянии.
 * @param {object} progress
 * @param {{ id: string, steps: Array<{ id: string }> }} track
 * @returns {{ done: number, total: number, pct: number, status: 'new' | 'progress' | 'done' }}
 */
export function computeTrackStats(progress, track) {
    const tp = ensureTrackProgress(progress, track.id);
    const total = Array.isArray(track.steps) ? track.steps.length : 0;
    let done = 0;
    for (const step of track.steps || []) if (isStepComplete(tp, step)) done++;
    const pct = total === 0 ? 100 : Math.round((done / total) * 100);
    const status = total > 0 && done === total ? 'done' : done > 0 ? 'progress' : 'new';
    return { done, total, pct, status };
}

/** Прочитать раздел базы; сбой одного хранилища не должен прятать весь экран. */
async function read(label, load, fallback) {
    try {
        return (await load()) || fallback;
    } catch (e) {
        logTrainingEvent('error', label, String(e));
        return fallback;
    }
}

const visibleTracks = (progress) => {
    const hidden = new Set(progress.hiddenBuiltinTrackIds || []);
    return [
        ...sortUserTracksForDisplay(
            progress,
            cachedUserTracks.filter((t) => !t.archivedAt),
        ),
        ...TRAINING_TRACKS.filter((t) => !hidden.has(t.id))
            .map((t) => getEffectiveBuiltinTrack(t.id, cachedBuiltinOverrides))
            .filter(Boolean),
    ].map((track) => ({ track, stats: computeTrackStats(progress, track) }));
};

/** С чего продолжить: сначала начатые модули, затем новые; шаг — первый незавершённый. */
export function nextStep(progress, tracks) {
    const pick =
        tracks.find((t) => t.stats.status === 'progress' && t.stats.total) ||
        tracks.find((t) => t.stats.status === 'new' && t.stats.total);
    if (!pick) return null;
    const tp = ensureTrackProgress(progress, pick.track.id);
    const step = pick.track.steps.find((s) => !isStepComplete(tp, s));
    const started =
        pick.stats.done > 0 ||
        answeredInSaved(stepKeyOf(pick.track.id, step.id), step.quiz || []) > 0;
    return { track: pick.track, step, started };
}

function cardsView(progress, all, now) {
    const newPerDay = normalizeNewPerDay(progress.srsNewPerDay);
    const queue = buildReviewQueue({
        cards: all,
        now,
        newPerDay,
        newIntroducedToday: countIntroducedToday(all, now),
    });
    const options = srsOptionsFromProgress(progress);
    return {
        all,
        queue,
        deck: summarizeDeck(all, now),
        forecast: forecastDue(all, now, 7),
        newPerDay,
        preset: String(progress.srsPreset || 'balanced'),
        previews: queue.queue[0] ? previewIntervals(queue.queue[0], options, now) : null,
        retention: deckRetention(all, now),
    };
}

const packState = (progress, pack) => ({
    pack,
    result: progress.mentorResults?.[pack.id],
    answered: answeredInSaved(packKey(pack.id), pack.questions),
    started: isQuizStarted(packKey(pack.id), pack.questions),
});

/** Режим и раздел из сохранённого прогресса. */
function placeOf(progress) {
    const role = progress.role === 'mentor' ? 'mentor' : 'student';
    const known = View.SEGMENTS[role].some(([id]) => id === progress.activeSegment);
    // «Слабые места» раньше были отдельным разделом — теперь это часть «Прогресса».
    const old = role === 'student' && progress.activeSegment === 'weak' ? 'stats' : '';
    return { role, segment: known ? progress.activeSegment : old || View.SEGMENTS[role][0][0] };
}

/** Экран поверх списка: модуль, шаг или тест. null — такого больше нет. */
function placeBody(at, { progress, packs, journal, files }) {
    const { role } = place;
    if (at.kind === 'student') {
        return MentorView.student({ key: at.key, journal, index: questionIndex(packs) }, act);
    }
    if (at.kind === 'studio') {
        const pack = packs.find((p) => p.id === at.packId) || at.pack;
        return pack ? [studioActs.studioFor(pack).el] : null;
    }
    if (at.kind === 'pack') {
        const pack = packs.find((p) => p.id === at.packId);
        if (!pack) return null;
        if (role === 'mentor') return MentorView.pack({ pack, journal, files }, act);
        return View.packPage(
            {
                ...packState(progress, pack),
                name: progress.studentName,
                materials: (pack.materials || []).filter((m) => files.some((f) => f.id === m.id)),
            },
            act,
        );
    }
    const track = resolveTrainingTrack(at.trackId);
    if (!track) return null;
    const tp = ensureTrackProgress(progress, track.id);
    const own = String(track.id).startsWith('user-');
    const stepStates = track.steps.map((step, i) => ({
        done: isStepComplete(tp, step),
        locked: !canOpenStep(track, tp, i),
    }));
    if (at.kind === 'track') {
        return View.trackPage(
            {
                track,
                stats: computeTrackStats(progress, track),
                own,
                role,
                stepStates,
                touched: Object.values(tp.acknowledged).some(Boolean) || Object.keys(tp.quizRuns).length > 0,
            },
            act,
        );
    }
    const index = track.steps.findIndex((s) => String(s.id) === at.stepId);
    if (index < 0) return null;
    const step = track.steps[index];
    const sid = at.stepId;
    return View.stepPage(
        {
            track,
            stepStates,
            step,
            index,
            own,
            role,
            done: isStepComplete(tp, step),
            read: !!tp.acknowledged[sid],
            passed: !!tp.quizPassed[sid],
            tried: (tp.quizRuns?.[sid] || 0) > 0,
            wrong: tp.quizFeedbackByStep?.[sid] || [],
            last: tp.quizLast?.[sid],
            answered: answeredInSaved(stepKeyOf(track.id, sid), step.quiz || []),
            nextId: track.steps[index + 1]?.id,
        },
        act,
    );
}

/**
 * @returns {Promise<void>}
 */
export async function renderTrainingPage() {
    const mount = document.getElementById('trainingMount');
    if (!mount) return;

    const [userTracks, overrides, stored, weakRows, cards, packs] = await Promise.all([
        read('USER_CURRICULUM_LOAD', () => loadUserCurriculumTracks(State), []),
        read('BUILTIN_OVERRIDE_LOAD_PAGE', () => loadBuiltinTrackOverrides(State), []),
        loadTrainingProgress(State),
        read('WEAK_LOAD', () => getAllFromIndexedDB('trainingWeakSpots'), []),
        read('SRS_LOAD', () => getAllFromIndexedDB('trainingSrsCards'), null),
        read('MENTOR_PACKS_PAGE_LOAD', () => loadMentorQuizPacks(State), []),
    ]);
    cachedUserTracks = userTracks;
    cachedBuiltinOverrides = overrides;
    const progress = normalizeTrainingProgress(stored);
    place = placeOf(progress);
    const { role, segment } = place;
    const mentor = role === 'mentor';
    const [journal, files] = await Promise.all([
        mentor
            ? read('JOURNAL_LOAD', loadJournal, { results: [], reviews: [], students: [], criteria: [] })
            : null,
        mentor || ['mentor', 'library'].includes(segment)
            ? read('LIBRARY_LOAD', () => listFiles({ received: !mentor }), [])
            : [],
    ]);
    const tracks = visibleTracks(progress);
    const current = packs.filter((p) => !p.archivedAt);

    let body = null;
    while (trail.length && !body) {
        body = placeBody(trail[trail.length - 1], { progress, packs, journal, files });
        if (!body) trail.pop();
    }
    if (body) {
        // экран поверх списка уже готов
    } else if (segment === 'tests') {
        body = MentorView.tests({ packs: current, journal, archived: packs.length - current.length }, act);
    } else if (segment === 'modules') {
        body = MentorView.modules({ tracks }, act);
    } else if (segment === 'library') {
        body = MentorView.library(
            { files, packs, tracks: cachedUserTracks, show: libraryShow, mentor },
            act,
        );
    } else if (segment === 'students') {
        body = MentorView.students({ journal }, act);
    } else if (segment === 'mentor') {
        const own = new Set(current.flatMap((p) => (p.materials || []).map((m) => m.id)));
        body = View.mentor(
            {
                packs: current.filter((p) => p.questions.length).map((p) => packState(progress, p)),
                files: files.filter((f) => !own.has(f.id)),
            },
            act,
        );
    } else if (segment === 'srs') {
        body = View.srs(cards && cardsView(progress, cards, Date.now()), act);
    } else if (segment === 'stats') {
        const weak = weakRows
            .map((w) => {
                const track = w.trackId ? resolveTrainingTrack(w.trackId) : null;
                const step = track?.steps.find((s) => String(s.id) === String(w.stepId));
                return { ...w, track: step ? track : null, step };
            })
            .sort((a, b) =>
                String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)),
            );
        body = View.progress({ quiz: progress.quizStats, tracks, weak }, act);
    } else {
        const queue = cards ? cardsView(progress, cards, Date.now()).queue.queue : [];
        const alive = weakRows.filter((w) => w.trackId && resolveTrainingStep(w.trackId, w.stepId));
        body = View.textbook(
            {
                tracks,
                today: { next: nextStep(progress, tracks), due: queue.length, weak: alive.length },
            },
            act,
        );
    }
    const wide = trail.at(-1)?.kind === 'studio';
    mount.replaceChildren(View.shell({ role, segment, wide }, body, act));
}
