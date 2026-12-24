import { afterEach, describe, expect, it } from 'vitest';
import { applyScaleToBreakpoints } from './scale-breakpoints.js';

describe('пороги вёрстки вслед за масштабом', () => {
    afterEach(() => {
        applyScaleToBreakpoints(80);
        document.head.innerHTML = '';
    });

    it('при увеличении растут, при возврате восстанавливаются, при уменьшении прежние', () => {
        const style = document.createElement('style');
        style.textContent =
            '@media (min-width: 768px) and (max-width: 1099.98px) { .a { color: red } }' +
            '@media print { .b { color: red } }';
        document.head.append(style);
        const text = (i) => style.sheet.cssRules[i].media.mediaText;
        const initial = text(0);

        applyScaleToBreakpoints(120);
        expect(text(0)).toContain('1152px');
        expect(text(0)).toContain('1649.97px');
        expect(text(1)).toBe('print');

        applyScaleToBreakpoints(50);
        expect(text(0)).toBe(initial);
    });
});
