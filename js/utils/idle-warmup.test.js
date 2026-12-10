/** @vitest-environment jsdom */
import { describe, it, expect, vi } from 'vitest';
import { warmupAfterBoot } from './idle-warmup.js';

describe('warmupAfterBoot', () => {
    it('ждёт скрытия оверлея и грузит модули по очереди, ошибки не прерывают прогрев', async () => {
        let hide;
        const overlay = { whenHidden: () => new Promise((r) => (hide = r)) };
        const order = [];
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const done = warmupAfterBoot(overlay, [
            async () => order.push('a'),
            async () => {
                throw new Error('x');
            },
            async () => order.push('c'),
        ]);
        await new Promise((r) => setTimeout(r, 20));
        expect(order).toEqual([]);
        hide();
        await done;
        expect(order).toEqual(['a', 'c']);
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });
});
