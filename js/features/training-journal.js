/**
 * Журнал наставника: результаты учеников, оценки разговоров и заметки — и выводы из них.
 * Имя ученик пишет сам, когда отправляет результат; журнал хранится только в базе наставника.
 */

import { deleteFromIndexedDB, getAllFromIndexedDB, saveToIndexedDB } from '../db/indexeddb.js';
import { foldKey } from '../utils/text.js';
import { normalizeResult, questionKey, responseText } from './training-quiz-core.js';

const STORE = 'mentorJournal';
const CRITERIA_ID = 'criteria';
export const DEFAULT_CRITERIA = Object.freeze([
    'Поздоровался и представился',
    'Уточнил, что именно происходит',
    'Верно определил причину',
    'Решил вопрос или назвал следующий шаг',
    'Говорил понятно и спокойно',
    'Записал обращение',
]);

const cut = (x, max) =>
    String(x ?? '')
        .trim()
        .slice(0, max);
export const studentKey = (name) => foldKey(cut(name, 80));
const uid = (p) => `${p}-${crypto.randomUUID()}`;

export async function loadJournal() {
    const all = (await getAllFromIndexedDB(STORE)) || [];
    const byDate = (a, b) => String(b.at).localeCompare(String(a.at));
    return {
        results: all
            .filter((r) => r?.type === 'result')
            .map(normalizeResult)
            .filter(Boolean)
            .sort(byDate),
        reviews: all.filter((r) => r?.type === 'review').sort(byDate),
        students: all.filter((r) => r?.type === 'student'),
        criteria: all.find((r) => r?.id === CRITERIA_ID)?.list || [...DEFAULT_CRITERIA],
    };
}

/** Повторно вставленный код ничего не добавляет. */
export async function addResults(list) {
    const known = new Set(((await getAllFromIndexedDB(STORE)) || []).map((r) => r.id));
    let added = 0;
    for (const raw of list) {
        const r = normalizeResult(raw);
        if (!r || known.has(r.id)) continue;
        known.add(r.id);
        await saveToIndexedDB(STORE, { ...r, type: 'result' });
        added += 1;
    }
    return added;
}

export async function saveReview({ id, student, at, topic, scores, comment }) {
    const record = {
        id: id || uid('review'),
        type: 'review',
        student: cut(student, 80),
        at: at || new Date().toISOString(),
        topic: cut(topic, 300),
        scores: scores.map((s) => ({ name: cut(s.name, 200), value: s.value })),
        comment: cut(comment, 3000),
    };
    await saveToIndexedDB(STORE, record);
    return record;
}

export async function saveStudent({ student, note = '' }) {
    const key = studentKey(student);
    if (!key) throw new Error('Не указано имя');
    await saveToIndexedDB(STORE, {
        id: `student-${key}`,
        type: 'student',
        student: cut(student, 80),
        note: cut(note, 5000),
        updatedAt: new Date().toISOString(),
    });
}

export const saveCriteria = (list) =>
    saveToIndexedDB(STORE, {
        id: CRITERIA_ID,
        type: 'criteria',
        list: list
            .map((x) => cut(x, 200))
            .filter(Boolean)
            .slice(0, 20),
    });

export const deleteEntry = (id) => deleteFromIndexedDB(STORE, id);

/** Переименовать ученика во всех записях: так же объединяются две записи одного человека. */
export async function renameStudent(from, to) {
    const key = studentKey(from);
    const target = studentKey(to);
    if (!target) throw new Error('Не указано имя');
    const all = (await getAllFromIndexedDB(STORE)) || [];
    const cardOf = (k) => all.find((r) => r.type === 'student' && studentKey(r.student) === k);
    const card = cardOf(key);
    const other = target === key ? null : cardOf(target);
    for (const r of all) {
        if (r.type === 'student' || studentKey(r.student) !== key) continue;
        await saveToIndexedDB(STORE, { ...r, student: cut(to, 80) });
    }
    await saveStudent({
        student: to,
        note: [other?.note, card?.note].filter(Boolean).join('\n'),
    });
    if (card && target !== key) await deleteEntry(card.id);
}

export async function deleteStudent(name) {
    const key = studentKey(name);
    for (const r of (await getAllFromIndexedDB(STORE)) || [])
        if (r.student && studentKey(r.student) === key) await deleteEntry(r.id);
}

// ---------------------------------------------------------------------------
// Выводы
// ---------------------------------------------------------------------------
const mean = (list) =>
    list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null;

/** Оценка разговора в процентах; критерии «не применимо» (null) не считаются. */
export function reviewScore(review) {
    const used = review.scores.filter((s) => s.value !== null && s.value !== undefined);
    return used.length
        ? Math.round((used.reduce((n, s) => n + s.value, 0) / (used.length * 2)) * 100)
        : null;
}

export function groupStudents({ results, reviews, students }) {
    const map = new Map();
    const at = (name) => {
        const key = studentKey(name);
        if (!map.has(key)) map.set(key, { key, name, note: '', results: [], reviews: [] });
        return map.get(key);
    };
    for (const s of students) Object.assign(at(s.student), { name: s.student, note: s.note || '' });
    for (const r of results) at(r.student).results.push(r);
    for (const r of reviews) at(r.student).reviews.push(r);
    return [...map.values()]
        .map((s) => ({
            ...s,
            average: mean(s.results.map((r) => r.score)),
            last: s.results[0] || null,
            seen: [s.results[0]?.at, s.reviews[0]?.at].filter(Boolean).sort().pop() || '',
        }))
        .sort((a, b) => b.seen.localeCompare(a.seen) || a.name.localeCompare(b.name, 'ru'));
}

/** Вопросы всех тестов по ключу из результата. */
export function questionIndex(packs) {
    const map = new Map();
    for (const p of packs)
        for (const q of p.questions) if (!map.has(questionKey(q))) map.set(questionKey(q), q);
    return map;
}

/** По каждому вопросу теста: доля верных, частая ошибка. Самые трудные — первыми. */
export function hardQuestions(pack, results) {
    const stat = new Map(
        pack.questions.map((q) => [questionKey(q), { q, asked: 0, ok: 0, wrong: new Map() }]),
    );
    for (const r of results)
        for (const a of r.answers) {
            const s = stat.get(a.q);
            if (!s) continue;
            s.asked += 1;
            if (a.ok) s.ok += 1;
            else {
                const said = responseText(s.q, a.given);
                if (said && !said.includes('\n')) s.wrong.set(said, (s.wrong.get(said) || 0) + 1);
            }
        }
    return [...stat.values()]
        .filter((s) => s.asked)
        .map((s) => {
            const top = [...s.wrong].sort((a, b) => b[1] - a[1])[0];
            return {
                q: s.q,
                asked: s.asked,
                share: s.ok / s.asked,
                often: top ? { text: top[0], n: top[1] } : null,
            };
        })
        .sort((a, b) => a.share - b.share || b.asked - a.asked);
}

/** Что ученик не знает сейчас: по каждому вопросу смотрим только последний ответ. */
export function openGaps(results, index) {
    const seen = new Set();
    const out = [];
    for (const r of [...results].sort((a, b) => b.at.localeCompare(a.at)))
        for (const a of r.answers) {
            if (seen.has(a.q)) continue;
            seen.add(a.q);
            const q = index.get(a.q);
            if (q && !a.ok) out.push({ q, said: responseText(q, a.given), at: r.at });
        }
    return out;
}

/** Таблица для Excel. Ячейка, похожая на формулу, получает апостроф: имя пришло извне. */
export function resultsCsv(results) {
    const cell = (x) => {
        const s = String(x ?? '');
        return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
    };
    const rows = results.map((r) => [
        r.student,
        r.title,
        r.at.slice(0, 10).split('-').reverse().join('.'),
        r.score,
        r.passed ? 'да' : 'нет',
        r.mode === 'exam' ? 'зачёт' : 'тренировка',
        Math.round(r.ms / 60000),
    ]);
    return `\ufeff${[
        ['Ученик', 'Тест', 'Дата', 'Результат, %', 'Пройден', 'Режим', 'Минут'],
        ...rows,
    ]
        .map((r) => r.map(cell).join(';'))
        .join('\r\n')}\r\n`;
}
