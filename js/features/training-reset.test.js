import { describe, expect, it } from 'vitest';
import { freshCard } from './training-reset.js';
import { parseCardLines } from './training-mentor.js';
import { duplicateMentorPack, normalizeMentorQuizPack } from './training-mentor-packs.js';
import { normalizeUserTrackRecord } from './training-user-curriculum.js';
import { buildKit, parseTrainingFile } from './training-quiz-export.js';

const Q = { question: 'Цвет неба?', options: ['Синий', 'Красный'], correctIndex: 0 };
const pack = { id: 'mentor-1', title: 'Проба', questions: [Q], archivedAt: '2026-01-02T00:00:00Z' };

describe('архив, сброс и карточки списком', () => {
    it('отметка архива хранится, но не уходит в копию и в файл ученику', () => {
        const saved = normalizeMentorQuizPack(pack);
        expect(saved.archivedAt).toBe(pack.archivedAt);
        expect(duplicateMentorPack(saved).archivedAt).toBeUndefined();
        const track = normalizeUserTrackRecord({
            id: 'user-1',
            title: 'Модуль',
            archivedAt: pack.archivedAt,
            steps: [{ id: 'a', title: 'Шаг', bodyHtml: '<p>Текст</p>' }],
        });
        expect(track.archivedAt).toBe(pack.archivedAt);
        const kit = buildKit({ title: 'Копия', packs: [saved], tracks: [track] });
        expect(kit).not.toContain('archivedAt');
        expect(parseTrainingFile(kit).ok).toBe(true);
    });

    it('сброс карточки убирает расписание, но не текст', () => {
        const card = {
            id: 5,
            front: 'В',
            back: 'О',
            stability: 9,
            lapses: 3,
            dueAt: 99,
            repetitions: 4,
        };
        const fresh = freshCard(card, 1000);
        expect(fresh).toMatchObject({ id: 5, front: 'В', back: 'О', repetitions: 0, dueAt: 1000 });
        expect(fresh).not.toHaveProperty('stability');
        expect(fresh).not.toHaveProperty('lapses');
    });

    it('строки «вопрос — ответ» разбираются, строка без ответа пропускается', () => {
        expect(
            parseCardLines(
                '1. Код отчёта — 01\nКто подписывает\tРуководитель\nпросто строка\nСрок; 25 число',
            ),
        ).toEqual([
            { front: 'Код отчёта', back: '01' },
            { front: 'Кто подписывает', back: 'Руководитель' },
            { front: 'Срок', back: '25 число' },
        ]);
    });
});
