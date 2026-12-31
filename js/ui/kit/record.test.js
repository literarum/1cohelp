import { describe, expect, it } from 'vitest';
import { groupByDue } from '../../features/context-reminders.js';
import { deleteAction, pillsHtml, recordHtml } from './record.js';

const dom = (html) => {
    const el = document.createElement('div');
    el.innerHTML = html;
    return el;
};

describe('запись раздела', () => {
    it('название и пояснение — текст, а не разметка', () => {
        const el = dom(
            recordHtml({ icon: 'fas fa-x', title: '<img src=x>', text: '<b>жирно</b>' }),
        );
        expect(el.querySelector('img, b')).toBeNull();
        expect(el.querySelector('.rec-title').textContent).toBe('<img src=x>');
        expect(el.querySelector('.rec-title').title).toBe('<img src=x>');
    });

    it('пустые части не рисуются', () => {
        const el = dom(recordHtml({ icon: 'fas fa-x', title: '', meta: [null, false, ''] }));
        expect(el.querySelector('.rec-title').textContent).toBe('Без названия');
        expect(el.querySelector('.rec-text, .rec-meta, .rec-actions')).toBeNull();
    });

    it('у кнопок и фильтров есть подпись и состояние', () => {
        expect(dom(deleteAction()).querySelector('button').getAttribute('aria-label')).toBe(
            'Удалить',
        );
        const pills = dom(
            pillsHtml(
                [
                    { id: '', label: 'Все', count: 3 },
                    { id: 'a', label: 'А', count: 1 },
                ],
                'a',
            ),
        );
        expect(
            [...pills.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed')),
        ).toEqual(['false', 'true']);
    });
});

describe('напоминания по срокам', () => {
    it('раскладывает по группам и не теряет запись без срока', () => {
        const now = new Date(2026, 4, 10, 12).getTime();
        const at = (d, h) => ({ dueAt: new Date(2026, 4, d, h).toISOString() });
        const groups = groupByDue(
            [at(10, 9), at(10, 18), at(11, 0), at(15, 9), at(30, 9), {}],
            now,
        );
        expect(groups.map(([title, items]) => [title, items.length])).toEqual([
            ['Пора сделать', 1],
            ['Сегодня', 1],
            ['Завтра', 1],
            ['Ближайшие 7 дней', 1],
            ['Позже', 2],
        ]);
    });
});
