'use strict';

/**
 * Квиз-пакеты наставника: локальный банк + переносимый JSON для другого экземпляра Copilot 1СО.
 * Двойной контур: IndexedDB + зеркало localStorage (как у пользовательских модулей учебника).
 */

import { TRAINING_MENTOR_QUIZ_PACKS_BACKUP_KEY } from '../constants.js';
import { getAllFromIndexedDB, saveToIndexedDB, deleteFromIndexedDB } from '../db/indexeddb.js';
import {
    sanitizeTrainingBodyHtml,
    newUserTrackId,
    newUserStepId,
} from './training-user-curriculum.js';
import { isDefaultRules, normalizeQuestion, normalizeRules, typeOf } from './training-quiz-core.js';
import { readJsonSetting } from '../services/settings-store.js';
import { createMirror } from './training-mirror.js';

export const MENTOR_QUIZ_EXPORT_KIND = 'mentorQuizPack';
export const MENTOR_QUIZ_SCHEMA_VERSION = 2;

/**
 * @typedef {import('./training-curriculum.js').TrainingQuizItem} TrainingQuizItem
 */

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   subtitle?: string,
 *   instructionsHtml: string,
 *   questions: TrainingQuizItem[],
 *   createdAt: string,
 *   updatedAt: string,
 * }} MentorQuizPack
 */

/**
 * @returns {string}
 */
export function newMentorPackId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `mentor-${crypto.randomUUID()}`;
    }
    return `mentor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Копия пакета с новым id и пометкой в названии (для быстрой подготовки вариантов теста).
 * @param {MentorQuizPack} pack
 * @returns {MentorQuizPack | null}
 */
export function duplicateMentorPack(pack) {
    const n = normalizeMentorQuizPack(pack);
    if (!n) return null;
    const now = new Date().toISOString();
    const base = n.title.replace(/\s*\(копия(?: \d+)?\)$/u, '');
    return {
        ...n,
        id: newMentorPackId(),
        received: undefined,
        archivedAt: undefined,
        sourceId: undefined,
        title: `${base} (копия)`.slice(0, 500),
        questions: n.questions.map((q) => JSON.parse(JSON.stringify(q))),
        createdAt: now,
        updatedAt: now,
    };
}

/**
 * @param {unknown} raw
 * @returns {MentorQuizPack | null}
 */
export function normalizeMentorQuizPack(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const o = /** @type {Record<string, unknown>} */ (raw);
    const id = String(o.id || '').trim();
    if (!id.startsWith('mentor-')) return null;
    const title = String(o.title || '')
        .trim()
        .slice(0, 500);
    if (title.length < 1) return null;
    const subtitle = o.subtitle != null ? String(o.subtitle).trim().slice(0, 500) : undefined;
    const instructionsHtml = sanitizeTrainingBodyHtml(String(o.instructionsHtml || ''));
    const qRaw = Array.isArray(o.questions) ? o.questions : [];
    const questions = qRaw.map(normalizeQuestion).filter(Boolean);
    // Черновик конструктора: недописанные вопросы хранятся как есть, ученику не показываются.
    const draft = Array.isArray(o.draft) && o.draft.length ? o.draft.slice(0, 500) : null;
    if (questions.length < 1 && !draft) return null;
    const rules = normalizeRules(o.rules);
    const materials = (Array.isArray(o.materials) ? o.materials : [])
        .filter((m) => /^file-[\w-]+$/.test(String(m?.id)) && m.name)
        .map((m) => ({ id: String(m.id), name: String(m.name).slice(0, 300) }))
        .slice(0, 50);
    const createdAt = String(o.createdAt || new Date().toISOString()).slice(0, 40);
    const updatedAt = String(o.updatedAt || createdAt).slice(0, 40);
    return {
        id,
        title,
        ...(subtitle ? { subtitle } : {}),
        instructionsHtml,
        questions,
        ...(isDefaultRules(rules) ? {} : { rules }),
        ...(materials.length ? { materials } : {}),
        ...(draft ? { draft } : {}),
        ...(o.received ? { received: true } : {}),
        ...(o.archivedAt ? { archivedAt: String(o.archivedAt).slice(0, 40) } : {}),
        ...(String(o.sourceId || '').startsWith('mentor-') ? { sourceId: String(o.sourceId) } : {}),
        createdAt,
        updatedAt,
    };
}

/** Зеркало — запасная копия текста: картинки в localStorage не поместятся. */
const withoutImages = (list) => list.map((q) => (q?.image ? { ...q, image: undefined } : q));

const mirror = createMirror(TRAINING_MENTOR_QUIZ_PACKS_BACKUP_KEY, (full) => ({
    schemaVersion: 1,
    packs: full.map((p) => ({
        ...p,
        questions: withoutImages(p.questions),
        ...(p.draft ? { draft: withoutImages(p.draft) } : {}),
    })),
    updatedAt: new Date().toISOString(),
}));

/** Проверка сотен вопросов при каждой перерисовке заметна: запись той же версии берётся готовой. */
const checked = new Map();
function readRecord(raw) {
    const version = [raw?.updatedAt, raw?.archivedAt, raw?.questions?.length, raw?.draft?.length].join('|');
    const known = checked.get(raw?.id);
    if (known?.version === version) return known.pack;
    const pack = normalizeMentorQuizPack(raw);
    if (pack && raw.updatedAt) checked.set(raw.id, { version, pack });
    return pack;
}
async function readAll() {
    const all = await getAllFromIndexedDB('mentorQuizPackages');
    return (Array.isArray(all) ? all : []).map(readRecord).filter(Boolean);
}

function readMirrorPacks() {
    const saved = readJsonSetting(TRAINING_MENTOR_QUIZ_PACKS_BACKUP_KEY);
    const list = Array.isArray(saved?.packs) ? saved.packs : [];
    return list.map(normalizeMentorQuizPack).filter(Boolean);
}

/**
 * @param {MentorQuizPack[]} a
 * @param {MentorQuizPack[]} b
 * @returns {MentorQuizPack[]}
 */
export function reconcileMentorPackLists(a, b) {
    const map = new Map();
    const ingest = (list, preferNewer) => {
        for (const t of list) {
            const n = normalizeMentorQuizPack(t);
            if (!n) continue;
            const prev = map.get(n.id);
            if (!prev) {
                map.set(n.id, n);
                continue;
            }
            const tp = Date.parse(prev.updatedAt || '') || 0;
            const tn = Date.parse(n.updatedAt || '') || 0;
            if (preferNewer ? tn >= tp : tp >= tn) {
                map.set(n.id, tn >= tp ? n : prev);
            }
        }
    };
    ingest(a, false);
    ingest(b, true);
    return [...map.values()].sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
}

/**
 * @param {import('../app/state.js').State} State
 * @returns {Promise<MentorQuizPack[]>}
 */
export async function loadMentorQuizPacks(State) {
    let fromDb = [];
    try {
        if (State?.db) fromDb = await readAll();
    } catch (e) {
        console.warn('[training-mentor-packs] IndexedDB read failed', e);
    }
    if (fromDb.length) {
        if (!mirror.isKnown(fromDb)) mirror.later(readAll);
        return fromDb;
    }
    const fromMirror = readMirrorPacks();
    if (fromMirror.length && State?.db) {
        try {
            for (const t of fromMirror) {
                await saveToIndexedDB('mentorQuizPackages', t);
            }
        } catch (e) {
            console.warn('[training-mentor-packs] rehydrate from mirror failed', e);
        }
    }
    return fromMirror;
}

/**
 * @param {import('../app/state.js').State} State
 * @param {MentorQuizPack} pack
 * @param {{ keepDate?: boolean }} [opts] keepDate — оставить дату автора (загрузка из файла)
 */
export async function saveMentorQuizPack(State, pack, { keepDate = false } = {}) {
    const n = normalizeMentorQuizPack(pack);
    if (!n) throw new Error('Некорректный пакет');
    if (!State?.db) throw new Error('База данных недоступна');
    const payload = keepDate ? n : { ...n, updatedAt: new Date().toISOString() };
    await saveToIndexedDB('mentorQuizPackages', payload);
    checked.delete(payload.id);
    mirror.later(readAll);
}

/** В архив и обратно. Дата правки не меняется: содержание теста то же. */
export async function setPackArchived(State, id, on) {
    const pack = (await loadMentorQuizPacks(State)).find((p) => p.id === id);
    if (!pack) throw new Error('Тест не найден');
    const { archivedAt: _was, ...rest } = pack;
    await saveMentorQuizPack(
        State,
        on ? { ...rest, archivedAt: new Date().toISOString() } : rest,
        { keepDate: true },
    );
}

/**
 * @param {import('../app/state.js').State} State
 * @param {string} id
 */
export async function deleteMentorQuizPack(State, id) {
    if (!State?.db) throw new Error('База данных недоступна');
    const sid = String(id || '').trim();
    if (!sid.startsWith('mentor-')) throw new Error('Некорректный идентификатор');
    await deleteFromIndexedDB('mentorQuizPackages', sid);
    checked.delete(sid);
    mirror.now(await readAll());
}

/**
 * @param {MentorQuizPack} pack
 * @returns {string}
 */
export function buildMentorPackExportJson(pack, files = []) {
    const n = normalizeMentorQuizPack(pack);
    if (!n) throw new Error('Некорректный пакет для экспорта');
    const { draft: _draft, received: _received, archivedAt: _archived, ...clean } = n;
    if (!clean.questions.length) throw new Error('В тесте нет готовых вопросов');
    // Обычный тест остаётся в прежнем формате — его прочитает и старая версия приложения.
    const plain =
        !clean.rules && !files.length && clean.questions.every((q) => typeOf(q) === 'single' && !q.image);
    const envelope = {
        copilot1coExport: true,
        kind: MENTOR_QUIZ_EXPORT_KIND,
        schemaVersion: plain ? 1 : MENTOR_QUIZ_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        generator: 'Copilot1CO',
        pack: clean,
        ...(files.length ? { files } : {}),
    };
    return `${JSON.stringify(envelope, null, 2)}\n`;
}

/**
 * @param {string} text
 * @returns {{ ok: true, pack: MentorQuizPack } | { ok: false, message: string }}
 */
export function parseMentorPackImport(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, message: 'Файл не является корректным JSON.' };
    }
    if (!parsed || typeof parsed !== 'object') {
        return { ok: false, message: 'Корень документа должен быть объектом.' };
    }
    const o = /** @type {Record<string, unknown>} */ (parsed);
    if (o.copilot1coExport !== true) {
        return {
            ok: false,
            message: 'Отсутствует признак copilot1coExport — отказ из соображений безопасности.',
        };
    }
    if (o.kind !== MENTOR_QUIZ_EXPORT_KIND) {
        return { ok: false, message: `Ожидался kind="${MENTOR_QUIZ_EXPORT_KIND}".` };
    }
    if (![1, MENTOR_QUIZ_SCHEMA_VERSION].includes(Number(o.schemaVersion))) {
        return {
            ok: false,
            message: 'Файл создан в более новой версии приложения — обновите Copilot 1СО.',
        };
    }
    const inner = normalizeMentorQuizPack(o.pack);
    if (!inner) {
        return {
            ok: false,
            message: 'Поле pack не прошло проверку (заголовок, id mentor-*, вопросы).',
        };
    }
    return { ok: true, pack: inner };
}

/**
 * Повторная нормализация после parse (двойной контур проверки).
 * @param {MentorQuizPack} pack
 * @returns {MentorQuizPack | null}
 */
export function validateMentorPackStrict(pack) {
    const once = normalizeMentorQuizPack(pack);
    if (!once) return null;
    const twice = normalizeMentorQuizPack(JSON.parse(JSON.stringify(once)));
    return twice;
}

/**
 * Публикация в «Учебник»: один шаг с телом-инструкцией и всеми вопросами в quiz[].
 * @param {MentorQuizPack} pack
 * @returns {import('./training-curriculum.js').TrainingTrack}
 */
export function mentorPackToUserTrack(pack) {
    const n = normalizeMentorQuizPack(pack);
    if (!n) throw new Error('Некорректный пакет');
    const body =
        n.instructionsHtml && n.instructionsHtml.replace(/\s/g, '').length
            ? n.instructionsHtml
            : '<p class="mb-2">Ответьте на все вопросы ниже. После успешной проверки шаг будет засчитан.</p>';
    const stepId = newUserStepId();
    return {
        id: newUserTrackId(),
        title: n.title,
        ...(n.subtitle ? { subtitle: n.subtitle } : { subtitle: 'Квиз от наставника' }),
        mode: 'textbook',
        steps: [
            {
                id: stepId,
                title: 'Проверка знаний',
                bodyHtml: body,
                quiz: n.questions.map((q) => ({ ...q })),
            },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
}
