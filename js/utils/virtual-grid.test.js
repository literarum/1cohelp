/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createVirtualGrid } from './virtual-grid.js';

describe('virtual-grid: показ скрытой вкладки не пересоздаёт карточки', () => {
    const origRO = globalThis.ResizeObserver;
    afterEach(() => {
        globalThis.ResizeObserver = origRO;
        document.body.replaceChildren();
    });

    it('ширина 0 (вкладка скрыта) и возврат ширины не перерисовывают узлы', () => {
        let fire = () => {};
        globalThis.ResizeObserver = class {
            constructor(cb) {
                fire = cb;
            }
            observe() {}
            disconnect() {}
        };
        const container = document.createElement('div');
        container.dataset.view = 'cards';
        document.body.appendChild(container);
        let width = 900;
        Object.defineProperty(container, 'clientWidth', { get: () => width });
        const renderItem = vi.fn((item) => {
            const el = document.createElement('div');
            el.className = 'view-item';
            el.textContent = item;
            return el;
        });
        const grid = createVirtualGrid({ container, renderItem });
        grid.setItems(['a', 'b', 'c']);
        const before = [...container.children];
        expect(before).toHaveLength(3);
        const calls = renderItem.mock.calls.length;

        width = 0; // вкладку скрыли
        fire();
        width = 900; // снова показали
        fire();
        expect([...container.children]).toEqual(before);
        expect(renderItem.mock.calls.length).toBe(calls);
        grid.destroy();
    });
});
