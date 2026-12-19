import { describe, it, expect } from 'vitest';
import {
    clampRect,
    resizeRect,
    clampDockWidth,
    reserveSpace,
    loadFrame,
    attachPanelFrame,
} from './novice-panel-frame.js';

describe('окно помощника: геометрия', () => {
    it('clampRect держит окно в пределах экрана и не меньше минимума', () => {
        expect(clampRect({ x: -50, y: -20, w: 100, h: 100 }, 1920, 1080)).toEqual({
            x: 8,
            y: 8,
            w: 300,
            h: 320,
        });
        const r = clampRect({ x: 1900, y: 1000, w: 400, h: 500 }, 1920, 1080);
        expect(r.x + r.w).toBeLessThanOrEqual(1912);
        expect(r.y + r.h).toBeLessThanOrEqual(1072);
        expect(clampRect({ x: 0, y: 0, w: 5000, h: 5000 }, 1280, 720)).toEqual({
            x: 8,
            y: 8,
            w: 1264,
            h: 704,
        });
    });

    it('resizeRect: правый нижний угол растит окно, левый край сдвигает x', () => {
        const start = { x: 500, y: 100, w: 400, h: 600 };
        expect(resizeRect(start, 'se', 50, 40, 1920, 1080)).toEqual({
            x: 500,
            y: 100,
            w: 450,
            h: 640,
        });
        expect(resizeRect(start, 'w', -100, 0, 1920, 1080)).toEqual({
            x: 400,
            y: 100,
            w: 500,
            h: 600,
        });
        // Левый край нельзя утянуть правее минимальной ширины: правый край стоит на месте.
        const narrow = resizeRect(start, 'w', 1000, 0, 1920, 1080);
        expect(narrow.w).toBe(300);
        expect(narrow.x + narrow.w).toBe(900);
        // Верхний край не уходит за экран.
        expect(resizeRect(start, 'n', 0, -500, 1920, 1080).y).toBe(8);
        // Правый край не выходит за экран.
        expect(resizeRect(start, 'e', 5000, 0, 1920, 1080).w).toBe(1920 - 8 - 500);
    });

    it('clampDockWidth: от минимума до 60% экрана', () => {
        expect(clampDockWidth(100, 1920)).toBe(300);
        expect(clampDockWidth(5000, 1920)).toBe(1152);
        expect(clampDockWidth(480, 1920)).toBe(480);
    });
});

describe('закреплённый помощник: место на странице', () => {
    it('сдвигает страницу, только если ей остаётся не меньше 1024 px', () => {
        const root = document.documentElement;
        reserveSpace(384, 1440);
        expect(root.classList.contains('novice-docked')).toBe(true);
        expect(root.style.getPropertyValue('--nv-dock-w')).toBe('384px');
        reserveSpace(384, 1280);
        expect(root.classList.contains('novice-docked')).toBe(false);
        expect(root.style.getPropertyValue('--nv-dock-w')).toBe('');
        reserveSpace(null, 2560);
        expect(root.classList.contains('novice-docked')).toBe(false);
    });
});

describe('свободное окно помощника в оконном движке', () => {
    const setup = (mode) => {
        localStorage.setItem(
            'copilot.novicePanel.frame.v1',
            JSON.stringify({ mode, dockW: null, rect: { x: 10, y: 10, w: 400, h: 500 } }),
        );
        const panel = document.createElement('aside');
        const head = document.createElement('div');
        const dockButton = document.createElement('button');
        panel.append(head, dockButton);
        document.body.append(panel);
        const calls = [];
        const frame = attachPanelFrame(panel, head, {
            dockButton,
            engine: {
                mode: (m, rect) => calls.push(['mode', m, rect]),
                move: (rect) => calls.push(['move', rect]),
                end: () => calls.push(['end']),
            },
        });
        return { panel, head, dockButton, frame, calls };
    };

    it('по умолчанию помощник — свободное окно', () => {
        localStorage.removeItem('copilot.novicePanel.frame.v1');
        expect(loadFrame().mode).toBe('float');
    });

    it('свободным окном управляет движок: своих координат и ручек нет', () => {
        const { panel, head, frame, calls } = setup('float');
        expect(panel.classList.contains('is-engine')).toBe(true);
        expect(panel.style.left).toBe('');
        expect(panel.style.width).toBe('');
        // Двойной щелчок по заголовку свободного окна — «развернуть» движка, не закрепление.
        head.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(frame.state().mode).toBe('float');
        expect(calls).toEqual([]);
        frame.destroy();
        panel.remove();
    });

    it('«Закрепить справа» отпускает окно, двойной щелчок по закреплённому — снова окно', () => {
        const { panel, head, dockButton, frame, calls } = setup('float');
        expect(dockButton.hidden).toBe(false);
        dockButton.click();
        expect(frame.state().mode).toBe('dock');
        expect(panel.classList.contains('is-engine')).toBe(false);
        expect(dockButton.hidden).toBe(true);
        expect(calls).toEqual([['mode', 'dock', null]]);
        head.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(frame.state().mode).toBe('float');
        expect(calls[1]).toEqual(['mode', 'float', null]);
        frame.destroy();
        panel.remove();
    });
});
