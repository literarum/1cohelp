import { afterEach, describe, expect, it, vi } from 'vitest';
import { animateSectionEntrance, animateFreshItems, __resetAnimatedItemsForTests } from './motion.js';
import { applyMotionMode, MOTION_DURATION_CALM } from '../utils/motion-pref.js';

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); applyMotionMode('auto', { persistMirror: false }); });

function panel() {
    document.body.innerHTML = '<section id="old"><div class="view-item">Old</div></section><section id="new"><div data-section-id="items">'+Array.from({ length: 20 }, (_, i) => `<div class="view-item">${i}</div>`).join('')+'</div></section>';
    const incoming = document.getElementById('new');
    document.querySelectorAll('section, .view-item').forEach(el => {
        el.animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
    });
    return incoming;
}

describe('section entrances', () => {
    it('animates the whole incoming panel (header, toolbars) plus a transform-only card cascade; old panel untouched', async () => {
        const incoming = panel();
        applyMotionMode('auto', { persistMirror: false });
        await animateSectionEntrance(incoming);
        expect(document.getElementById('old').animate).not.toHaveBeenCalled();
        expect(document.querySelector('#old .view-item').animate).not.toHaveBeenCalled();
        expect(incoming.animate).toHaveBeenCalledTimes(1);
        expect(incoming.animate.mock.calls[0][0][0]).toEqual(expect.objectContaining({ opacity: 0 }));
        const animatedCards = [...incoming.querySelectorAll('.view-item')].filter(el => el.animate.mock.calls.length);
        expect(animatedCards).toHaveLength(16);
        // Карточки — только transform: без «двойной» прозрачности с панелью.
        animatedCards.forEach(el => {
            const frames = el.animate.mock.calls[0][0];
            frames.forEach(f => expect(f).not.toHaveProperty('opacity'));
        });
        expect(incoming.querySelectorAll('.view-item')).toHaveLength(20);
    });
    it('late-rendered cards fade in once; already shown cards never re-animate', async () => {
        __resetAnimatedItemsForTests();
        const incoming = panel();
        applyMotionMode('auto', { persistMirror: false });
        await animateSectionEntrance(incoming);
        const host = incoming.querySelector('[data-section-id]');
        const fresh = document.createElement('div');
        fresh.className = 'view-item';
        fresh.animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
        host.appendChild(fresh);
        expect(animateFreshItems(incoming)).toBe(1);
        expect(fresh.animate).toHaveBeenCalledTimes(1);
        expect(animateFreshItems(incoming)).toBe(0);
    });
    it('uses a short opacity entrance in calm mode and leaves reduce mode static', async () => {
        const incoming = panel();
        applyMotionMode('calm', { persistMirror: false });
        await animateSectionEntrance(incoming);
        expect(incoming.animate).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ transform: 'none' })]), expect.objectContaining({ duration: MOTION_DURATION_CALM.base }));
        incoming.animate.mockClear();
        applyMotionMode('reduce', { persistMirror: false });
        await animateSectionEntrance(incoming);
        expect(incoming.animate).not.toHaveBeenCalled();
        expect(animateFreshItems(incoming)).toBe(0);
    });
    it('does not block callers forever if the browser suspends an animation', async () => {
        vi.useFakeTimers();
        const incoming = panel();
        applyMotionMode('calm', { persistMirror: false });
        const finish = vi.fn();
        incoming.animate = vi.fn(() => ({ finished: new Promise(() => {}), cancel: vi.fn(), finish }));
        let settled = false;
        void animateSectionEntrance(incoming).then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(700);
        expect(settled).toBe(true);
        expect(finish).toHaveBeenCalled();
    });
});
