import { describe, expect, it, vi } from 'vitest';
import * as View from './training-view.js';

const Q = { question: 'Цвет неба?', options: ['Синий', 'Красный'], correctIndex: 0 };
const pack = { id: 'mentor-1', title: 'Проба', instructionsHtml: '<p>Задание</p>', questions: [Q] };
const track = {
    id: 'user-1',
    title: 'Модуль',
    steps: [
        { id: 'a', title: 'Первый', bodyHtml: '<p>Текст</p>', quiz: [Q] },
        { id: 'b', title: 'Второй', bodyHtml: '<p>Ещё</p>' },
    ],
};
const actions = () => new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
const draw = (nodes) => {
    const el = document.createElement('div');
    el.append(...nodes.filter(Boolean));
    return el;
};
const press = (el, label) =>
    [...el.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(label)).click();

describe('экраны раздела «Обучение»', () => {
    it('тест: действия вызываются с его id, верные ответы скрыты до первой попытки', () => {
        const act = actions();
        const fresh = draw(View.packPage({ pack, result: null, answered: 0 }, act));
        expect(fresh.textContent).not.toContain('Синий');
        press(fresh, 'Начать');
        press(fresh, 'Удалить');
        expect(act.startPack).toHaveBeenCalledWith('mentor-1', 'resume');
        expect(act.deletePack).toHaveBeenCalledWith('mentor-1');
        const result = { best: 90, last: 70, attempts: 2, lastAt: '2026-01-02T10:00:00Z' };
        expect(draw(View.packPage({ pack, result, answered: 0 }, act)).textContent).toContain('Синий');
    });

    it('ученику не видны инструменты наставника', () => {
        const el = draw([
            ...View.mentor({ packs: [{ pack, result: null, answered: 0 }] }, actions()),
            ...View.packPage({ pack, result: null, answered: 0 }, actions()),
            ...View.textbook({ tracks: [], today: {} }, actions()),
        ]);
        expect(el.textContent).not.toMatch(/Новый тест|Новый модуль|Изменить|Отправить|Распечатать/);
    });

    it('зачёт: ответы закрыты и после попытки, начатый можно только продолжить', () => {
        const exam = { ...pack, rules: { mode: 'exam', attempts: 2, threshold: 80, showAnswers: false } };
        const result = { best: 50, last: 50, attempts: 2, lastAt: '2026-01-02T10:00:00Z' };
        const el = draw(View.packPage({ pack: exam, result, answered: 0 }, actions()));
        expect(el.textContent).not.toContain('Синий');
        expect(el.textContent).toContain('Попытки закончились');
        const open = draw(View.packPage({ pack: exam, result: null, answered: 1, started: true }, actions()));
        expect(open.textContent).toContain('Продолжить');
        expect(open.textContent).not.toContain('Заново');
    });

    it('модуль: закрытый шаг не открывается', () => {
        const act = actions();
        const el = draw(
            View.trackPage(
                {
                    track,
                    own: true,
                    stats: { done: 0, total: 2 },
                    stepStates: [{ done: false, locked: false }, { done: false, locked: true }],
                },
                act,
            ),
        );
        press(el, '2. Второй');
        expect(act.openStep).not.toHaveBeenCalled();
        press(el, '1. Первый');
        expect(act.openStep).toHaveBeenCalledWith('user-1', 'a');
    });

    it('прогресс: удалённый модуль назван словами, внутренний ключ не показан', () => {
        const el = draw(
            View.progress(
                {
                    quiz: { answered: 0 },
                    tracks: [],
                    weak: [{ id: 1, stepKey: 'user-x::st-y', note: 'Квиз: ошибки в вопросах: 1', createdAt: '2026-01-02T10:00:00Z' }],
                },
                actions(),
            ),
        );
        expect(el.textContent).toContain('Модуль удалён');
        expect(el.textContent).not.toMatch(/user-x|Квиз|2026-01-02T/);
    });
});
