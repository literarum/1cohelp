import { afterEach, describe, expect, it, vi } from 'vitest';
import * as V from './novice-learn-view.js';

const pages = () => ({
    overview: [
        V.group('Группа', [
            V.row({ title: 'Строка', value: '5', key: 'a', details: V.text('Подробно') }),
        ]),
    ],
    sources: [V.filePicker({ id: 'f', label: 'Загрузить', accept: '.json', onFiles: () => {} })],
    control: [V.button('Начать', () => {})],
});

describe('вкладка «Обучение»: компоненты', () => {
    afterEach(() => {
        V.setLearnPage('overview');
        document.body.replaceChildren();
    });

    it('страницы переключаются мышью и стрелками; скрытые остаются в документе', () => {
        const el = V.learnLayout(pages());
        document.body.append(el);
        const tabs = [...el.querySelectorAll('[role="tab"]')];
        const visible = () =>
            [...el.querySelectorAll('.nvl-page')].filter((p) => !p.hidden).map((p) => p.id);
        expect(visible()).toEqual(['nvl-overview']);
        expect(el.querySelector('#f')).not.toBeNull();
        tabs[2].click();
        expect(visible()).toEqual(['nvl-control']);
        tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(visible()).toEqual(['nvl-overview']);
        expect(document.activeElement).toBe(tabs[0]);
    });

    it('перерисовка сохраняет страницу и раскрытые подробности', async () => {
        const first = V.learnLayout(pages());
        document.body.append(first);
        first.querySelector('details').open = true;
        await vi.waitFor(() => {
            expect(V.learnLayout(pages()).querySelector('details').open).toBe(true);
        });
        first.querySelectorAll('[role="tab"]')[1].click();
        expect(V.learnLayout(pages()).querySelector('#nvl-sources').hidden).toBe(false);
    });

    it('пустая группа не рисуется, дата без значения — пустая строка', () => {
        expect(V.group('Пусто', [null, undefined])).toBeNull();
        expect(V.when(undefined)).toBe('');
        expect(V.when('не дата')).toBe('');
        const now = new Date(2026, 4, 12, 15, 0).getTime();
        expect(V.when(new Date(2026, 4, 12, 9, 5), now)).toBe('сегодня в 9:05');
        expect(V.when(new Date(2026, 4, 11, 9, 5), now)).toBe('вчера в 9:05');
        expect(V.when(new Date(2026, 2, 8), now)).toBe('8 марта');
        expect(V.when(new Date(2025, 2, 8), now)).toContain('2025');
    });

    it('переключатель и ход работы доступны с клавиатуры и программам чтения', () => {
        const on = vi.fn();
        const sw = V.toggle('Встроенные знания', true, on);
        document.body.append(sw);
        const input = sw.querySelector('input');
        expect(input.checked).toBe(true);
        input.click();
        expect(on).toHaveBeenCalledWith(false);
        const bar = V.bar(1.7, 'Ход').getAttribute('aria-valuenow');
        expect(bar).toBe('100');
    });
});
