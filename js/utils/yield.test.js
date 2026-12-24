import { afterEach, describe, expect, it, vi } from 'vitest';
import { slicer, yieldToMain } from './yield.js';

afterEach(() => vi.unstubAllGlobals());

describe('yieldToMain', () => {
    it('одновременные ожидания не теряют друг друга', async () => {
        vi.stubGlobal('scheduler', undefined);
        vi.stubGlobal('setImmediate', undefined);
        let served = 0;
        vi.stubGlobal(
            'MessageChannel',
            class {
                constructor() {
                    this.port1 = { onmessage: null };
                    this.port2 = {
                        postMessage: () => setTimeout(() => (served++, this.port1.onmessage()), 0),
                    };
                }
            },
        );
        await Promise.all([yieldToMain(), yieldToMain(), yieldToMain()]);
        expect(served).toBe(3);
    });

    it('slicer уступает не чаще, чем раз в срез', async () => {
        const y = vi.fn(async () => {});
        vi.stubGlobal('scheduler', { yield: y });
        const tick = slicer(20);
        await tick();
        expect(y).not.toHaveBeenCalled();
        const t = performance.now();
        while (performance.now() - t < 25);
        await tick();
        expect(y).toHaveBeenCalledTimes(1);
    });
});
