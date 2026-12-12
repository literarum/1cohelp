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

describe('virtual-grid: скрытый контейнер строит только начало списка', () => {
    const origRAF = globalThis.requestAnimationFrame;
    afterEach(() => {
        globalThis.requestAnimationFrame = origRAF;
        document.body.replaceChildren();
    });

    it('нулевые размеры не принимаются за высоты строк — карточки всего списка не строятся', () => {
        const queue = [];
        globalThis.requestAnimationFrame = (cb) => {
            queue.push(cb);
            return queue.length;
        };
        const container = document.createElement('div');
        container.dataset.view = 'list';
        document.body.appendChild(container);
        const renderItem = vi.fn((item) => {
            const el = document.createElement('div');
            el.className = 'view-item';
            el.textContent = String(item);
            return el;
        });
        const grid = createVirtualGrid({ container, renderItem });
        grid.setItems(Array.from({ length: 400 }, (_, i) => i));
        // догоняющие проходы (раньше второй проход строил все 400 узлов)
        for (let k = 0; k < 5 && queue.length; k++) queue.shift()(performance.now());
        expect(container.children.length).toBeGreaterThan(0);
        expect(container.children.length).toBeLessThan(40);
        grid.destroy();
    });
});

describe('virtual-grid: ResizeObserver не меняет DOM внутри колбэка', () => {
    const origRO = globalThis.ResizeObserver;
    const origRAF = globalThis.requestAnimationFrame;
    afterEach(() => {
        globalThis.ResizeObserver = origRO;
        globalThis.requestAnimationFrame = origRAF;
        document.body.replaceChildren();
    });

    it('показ скрытой вкладки: окно уточняется в ближайшем кадре, а не в колбэке (иначе «ResizeObserver loop»)', () => {
        let fire = () => {};
        globalThis.ResizeObserver = class {
            constructor(cb) {
                fire = cb;
            }
            observe() {}
            disconnect() {}
        };
        const queue = [];
        globalThis.requestAnimationFrame = (cb) => {
            queue.push(cb);
            return queue.length;
        };
        const flush = () => {
            while (queue.length) queue.shift()(performance.now());
        };
        const container = document.createElement('div');
        container.dataset.view = 'list';
        document.body.appendChild(container);
        let width = 900;
        Object.defineProperty(container, 'clientWidth', { get: () => width });
        const onRender = vi.fn();
        const grid = createVirtualGrid({
            container,
            onRender,
            renderItem: (item) => {
                const el = document.createElement('div');
                el.textContent = String(item);
                return el;
            },
        });
        grid.setItems(Array.from({ length: 400 }, (_, i) => i));
        flush();
        width = 0; // вкладку скрыли
        fire();
        flush();
        width = 900; // показали
        onRender.mockClear();
        const mo = new MutationObserver(() => {});
        mo.observe(container, { childList: true, attributes: true });
        fire();
        expect(mo.takeRecords()).toHaveLength(0); // в колбэке — ни одной правки DOM
        expect(onRender).not.toHaveBeenCalled();
        expect(queue.length).toBe(1);
        fire(); // повторные уведомления в том же кадре склеиваются
        expect(queue.length).toBe(1);
        flush();
        expect(onRender).toHaveBeenCalled();
        mo.disconnect();
        grid.destroy();
    });

    it('destroy отменяет отложенную обработку', () => {
        let fire = () => {};
        globalThis.ResizeObserver = class {
            constructor(cb) {
                fire = cb;
            }
            observe() {}
            disconnect() {}
        };
        const cancelled = [];
        const origCancel = globalThis.cancelAnimationFrame;
        globalThis.requestAnimationFrame = () => 42;
        globalThis.cancelAnimationFrame = (id) => cancelled.push(id);
        const container = document.createElement('div');
        document.body.appendChild(container);
        const grid = createVirtualGrid({ container, renderItem: () => document.createElement('div') });
        fire();
        grid.destroy();
        expect(cancelled).toContain(42);
        globalThis.cancelAnimationFrame = origCancel;
    });
});
