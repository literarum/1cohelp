/**
 * «Начать заново» в обучении: сброс прогресса теста, модуля или всего раздела и полная очистка.
 * Сброс не трогает материалы, очистка удаляет их — эти два действия нигде не смешиваются.
 */

import { State } from '../app/state.js';
import { deleteFromIndexedDB, getAllFromIndexedDB, saveToIndexedDB } from '../db/indexeddb.js';
import { removeSettingsByPrefix } from '../services/settings-store.js';
import { trainingStepKey } from './training-curriculum.js';
import { clearQuizSession, SAVE_PREFIX } from './training-quiz-session.js';
import {
    createDefaultTrainingProgress,
    loadTrainingProgress,
    saveTrainingProgress,
} from './training-store.js';
import { deleteMentorQuizPack, loadMentorQuizPacks } from './training-mentor-packs.js';
import { deleteUserCurriculumTrack, loadUserCurriculumTracks } from './training-user-curriculum.js';
import { listFiles } from './training-library.js';

const rowsOf = async (store) => (await getAllFromIndexedDB(store).catch(() => [])) || [];

/** Результат, попытки и начатое место одного теста. */
export async function resetPackProgress(packId) {
    clearQuizSession(`pack:${packId}`);
    const progress = await loadTrainingProgress(State);
    const { [packId]: _gone, ...rest } = progress.mentorResults || {};
    progress.mentorResults = rest;
    await saveTrainingProgress(State, progress);
}

/** Отметки о прочитанном, проверки и «сложные места» одного модуля. */
export async function resetTrackProgress(track) {
    for (const step of track.steps)
        clearQuizSession(`step:${trainingStepKey(track.id, String(step.id))}`);
    const progress = await loadTrainingProgress(State);
    const { [track.id]: _gone, ...rest } = progress.trackProgress || {};
    progress.trackProgress = rest;
    await saveTrainingProgress(State, progress);
    for (const w of await rowsOf('trainingWeakSpots'))
        if (w.trackId === track.id) await deleteFromIndexedDB('trainingWeakSpots', w.id);
}

/** Карточка без истории повторений: будто её только что добавили. */
export function freshCard(card, now = Date.now()) {
    const { id, front, back, sourceType, sourceId, createdAt } = card;
    return {
        ...(id === undefined ? {} : { id }),
        front,
        back,
        sourceType,
        sourceId,
        repetitions: 0,
        easeFactor: 2.5,
        intervalDays: 1,
        dueAt: now,
        createdAt,
        updatedAt: new Date(now).toISOString(),
    };
}

/** Всё пройденное: материалы, тесты и сами карточки остаются. */
export async function resetAllProgress() {
    removeSettingsByPrefix(SAVE_PREFIX);
    const progress = await loadTrainingProgress(State);
    const clean = createDefaultTrainingProgress();
    await saveTrainingProgress(State, {
        ...progress,
        trackProgress: clean.trackProgress,
        quizStats: clean.quizStats,
        mentorResults: {},
    });
    for (const w of await rowsOf('trainingWeakSpots'))
        await deleteFromIndexedDB('trainingWeakSpots', w.id);
    for (const c of await rowsOf('trainingSrsCards'))
        await saveToIndexedDB('trainingSrsCards', freshCard(c));
}

/** Что лежит в разделе: для окна полной очистки. */
export async function trainingContents() {
    const [packs, tracks, own, received, cards, journal, progress] = await Promise.all([
        loadMentorQuizPacks(State),
        loadUserCurriculumTracks(State),
        listFiles(),
        listFiles({ received: true }),
        rowsOf('trainingSrsCards'),
        rowsOf('mentorJournal'),
        loadTrainingProgress(State),
    ]);
    return {
        packs: packs.length,
        tracks: tracks.length,
        files: own.length + received.length,
        cards: cards.length,
        journal: journal.filter((r) => r.type !== 'criteria').length,
        progress:
            Object.keys(progress.trackProgress || {}).length +
            Object.keys(progress.mentorResults || {}).length +
            (progress.quizStats?.sessions || 0),
    };
}

/** Удаление по частям; порядок важен только для прогресса: он сбрасывается последним. */
const ERASE = {
    packs: async () => {
        for (const p of await loadMentorQuizPacks(State)) await deleteMentorQuizPack(State, p.id);
    },
    tracks: async () => {
        for (const t of await loadUserCurriculumTracks(State))
            await deleteUserCurriculumTrack(State, t.id);
    },
    files: async () => {
        for (const f of await rowsOf('mentorLibrary'))
            await deleteFromIndexedDB('mentorLibrary', f.id);
    },
    cards: async () => {
        for (const c of await rowsOf('trainingSrsCards'))
            await deleteFromIndexedDB('trainingSrsCards', c.id);
    },
    journal: async () => {
        for (const r of await rowsOf('mentorJournal'))
            await deleteFromIndexedDB('mentorJournal', r.id);
    },
    progress: resetAllProgress,
};

/** @param {Iterable<string>} parts ключи trainingContents */
export async function eraseTraining(parts) {
    const chosen = new Set(parts);
    for (const [part, erase] of Object.entries(ERASE)) if (chosen.has(part)) await erase();
}
