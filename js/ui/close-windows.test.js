/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pushEscape } from '../services/hotkeys.js';
import { closeAll, hasOpenWindow, setupCloseWindows, stepBack } from './close-windows.js';
import { registerModalDirtyCheck } from './unsaved-changes-registry.js';

let offs = [];
const back = vi.fn(() => false);
const shown = (el) => el.isConnected && !el.classList.contains('hidden');
const plain = () =>
    [...document.querySelectorAll('[id$="Modal"]')].filter(
        (el) => !el.classList.contains('hidden'),
    );

function add(id, z, layer) {
    const el = document.createElement('div');
    el.id = id;
    el.style.cssText = `position:fixed;z-index:${z}`;
    document.body.append(el);
    if (layer) offs.push(pushEscape(layer(el), { element: el }));
    return el;
}

/** Окно с несохранённым: закрывается после ответа «да». */
function addDirty(id, z, log) {
    registerModalDirtyCheck(id, () => true);
    const el = add(id, z, () => () => {
        const q = document.createElement('div');
        document.body.append(q);
        log.push(id);
        const off = pushEscape(() => answer(false), { element: q, level: 'question' });
        const answer = (yes) => {
            off();
            q.remove();
            if (yes) el.classList.add('hidden');
        };
        el.answer = answer;
    });
    return el;
}

beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
    setupCloseWindows({ getVisibleModals: plain, backOnPage: back });
});
afterEach(() => {
    offs.forEach((off) => off());
    offs = [];
    vi.useRealTimers();
});

describe('закрытие окон', () => {
    it('Esc закрывает все: со своим слоем, без слоя и уже исчезающее не трогает', () => {
        const run = vi.fn();
        const a = add('aModal', 50);
        const b = add('panel', 90, (el) => () => el.remove());
        const gone = add('gone', 95, () => run);
        gone._animatedModalCloseOnTransitionEnd = () => {};
        expect(hasOpenWindow()).toBe(true);
        expect(closeAll()).toBe(true);
        expect([shown(a), shown(b)]).toEqual([false, false]);
        expect(run).not.toHaveBeenCalled();
        gone.remove();
        expect(closeAll()).toBe(false);
    });

    it('несохранённые спрашивают по одному, чистые закрываются сразу', async () => {
        const log = [];
        const clean = add('cleanModal', 10);
        const one = addDirty('oneModal', 90, log);
        const two = addDirty('twoModal', 50, log);
        closeAll();
        await vi.advanceTimersByTimeAsync(3000);
        expect(shown(clean)).toBe(false);
        expect(log).toEqual(['oneModal']);
        one.answer(true);
        await vi.advanceTimersByTimeAsync(200);
        expect(log).toEqual(['oneModal', 'twoModal']);
        two.answer(true);
        await vi.advanceTimersByTimeAsync(200);
        expect([shown(one), shown(two)]).toEqual([false, false]);
    });

    it('«Остаться» останавливает закрытие, следующий Esc спрашивает заново', async () => {
        const log = [];
        const one = addDirty('oneModal', 90, log);
        const two = addDirty('twoModal', 50, log);
        closeAll();
        one.answer(false);
        await vi.advanceTimersByTimeAsync(3000);
        expect(log).toEqual(['oneModal']);
        expect([shown(one), shown(two)]).toEqual([true, true]);
        closeAll();
        expect(log).toEqual(['oneModal', 'oneModal']);
    });

    it('окно с несохранённым внутри чистого: внешнее ждёт ответа', async () => {
        const log = [];
        const outer = add('outerModal', 50, (el) => () => el.classList.add('hidden'));
        const inner = addDirty('innerModal', 1, log);
        outer.append(inner);
        closeAll();
        expect(shown(outer)).toBe(true);
        inner.answer(true);
        await vi.advanceTimersByTimeAsync(200);
        expect(shown(outer)).toBe(false);
    });

    it('шаг назад — только верхнее; без окон — назад на странице', () => {
        const low = add('lowModal', 50);
        const high = add('highModal', 90);
        expect(stepBack()).toBe(true);
        expect([shown(low), shown(high)]).toEqual([true, false]);
        stepBack();
        expect(shown(low)).toBe(false);
        expect(back).not.toHaveBeenCalled();
        stepBack();
        expect(back).toHaveBeenCalledTimes(1);
    });
});
