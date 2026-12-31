import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachMotion } from './motion-attach.js';

const rect = (x, y, w = 100, h = 40) => ({
    left: x,
    top: y,
    width: w,
    height: h,
    right: x + w,
    bottom: y + h,
});
const animate = vi.fn(() => ({ finished: new Promise(() => {}) }));

beforeEach(() => {
    document.documentElement.dataset.motion = 'full';
    Element.prototype.animate = animate;
    Element.prototype.getAnimations = () => [];
    animate.mockClear();
    // Строки по 40 px одна под другой.
    Element.prototype.getBoundingClientRect = function () {
        if (this.matches('[data-row]')) {
            const rows = [...this.parentElement.querySelectorAll(':scope > [data-row]')];
            return rect(0, rows.indexOf(this) * 40);
        }
        return rect(0, 0, 300, 400);
    };
    attachMotion();
});
afterEach(() => document.body.replaceChildren());

const list = (...ids) => {
    const el = document.createElement('div');
    el.className = 'set-list';
    fill(el, ids);
    document.body.append(el);
    return el;
};
const fill = (el, ids) => {
    el.innerHTML = ids.map((id) => `<div data-row data-id="${id}">${id}</div>`).join('');
};
const press = (el) => el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
const settle = () => new Promise((r) => setTimeout(r));

describe('движение подключается само', () => {
    it('после удаления остальные строки переезжают, удалённая растворяется', async () => {
        const el = list('a', 'b', 'c');
        press(el.firstElementChild);
        el.firstElementChild.remove();
        await settle();
        const frames = animate.mock.calls.map(([f]) => f[0].transform);
        expect(frames.filter((t) => t === 'translate(0px, 40px)')).toHaveLength(2);
        const ghost = el.querySelector('[data-motion-ghost]');
        expect(ghost.textContent).toBe('a');
        expect(ghost.dataset.id).toBeUndefined();
        expect(ghost.getAttribute('aria-hidden')).toBe('true');
    });
    it('узнаёт строки, даже если список собран заново', async () => {
        const el = list('a', 'b', 'c');
        press(el);
        fill(el, ['c', 'a', 'b']);
        await settle();
        expect(animate.mock.calls.map(([f]) => f[0].transform)).toEqual([
            'translate(0px, 80px)',
            'translate(0px, -40px)',
            'translate(0px, -40px)',
        ]);
    });
    it('другое содержимое и фоновые обновления не анимирует', async () => {
        const el = list('a', 'b', 'c');
        press(el);
        fill(el, ['x', 'y', 'z']);
        await settle();
        const quiet = list('a', 'b', 'c');
        quiet.firstElementChild.remove();
        await settle();
        expect(animate).not.toHaveBeenCalled();
    });
    it('в спокойном режиме ничего не двигает', async () => {
        document.documentElement.dataset.motion = 'calm';
        const el = list('a', 'b', 'c');
        press(el);
        el.firstElementChild.remove();
        await settle();
        expect(animate).not.toHaveBeenCalled();
    });
});

describe('один набор появлений на всё приложение', () => {
    it('стили разделов не заводят своих копий', () => {
        const dir = 'css/components/';
        const own = [];
        for (const f of readdirSync(dir).filter((n) => n.endsWith('.css') && !/^motion/.test(n)))
            for (const [, name] of readFileSync(dir + f, 'utf8').matchAll(
                /@keyframes\s+([\w-]*(?:fade|rise|spin|slide|-in))\s/g,
            ))
                own.push(`${f}: ${name}`);
        // Сдвиг панели у картинки зависит от стороны, с которой она открылась.
        // Бегущая полоса хода работы — не появление, а показатель процесса.
        expect(own).toEqual([
            'bookmark-inline-images.css: bm-hud-in',
            'novice.css: nv-job-slide',
        ]);
    });
});
