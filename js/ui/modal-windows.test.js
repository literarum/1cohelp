/** @vitest-environment jsdom */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../utils/motion-pref.js', () => ({
    isReducedMotion: () => true,
    motionMs: () => 0,
    MOTION_EASE: { out: 'ease-out', in: 'ease-in', standard: 'ease', emphasized: 'ease-out' },
}));

let mw;

function makeModal(id, { role = true } = {}) {
    const o = document.createElement('div');
    o.id = id;
    o.className = 'fixed inset-0 bg-black bg-opacity-50 hidden z-50 p-4';
    if (role) o.setAttribute('role', 'dialog');
    o.innerHTML = `<div class="flex items-center justify-center min-h-full">
        <div class="bg-white rounded-lg max-w-3xl w-full">
            <div class="p-4 border-b"><h2 id="${id}Title">Окно ${id}</h2>
                <button id="close${id}Btn" aria-label="Закрыть">x</button></div>
            <div class="p-4 overflow-y-auto">Текст</div>
        </div></div>`;
    o.querySelector(`#close${id}Btn`).addEventListener('click', () => o.classList.add('hidden'));
    document.body.append(o);
    return o;
}

function show(o) {
    o.classList.remove('hidden');
    document.dispatchEvent(new CustomEvent('app:modal-visibility', { detail: { modal: o, shown: true } }));
}

beforeAll(async () => {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 0);
    mw = await import('./modal-windows.js');
    mw.initModalWindows();
});

// Дать завершиться кадрам «следования рамки» до разрушения окружения jsdom.
afterAll(() => new Promise((r) => setTimeout(r, 700)));

beforeEach(() => {
    document.querySelectorAll('[role="dialog"], .fixed.inset-0').forEach((el) => el.remove());
    localStorage.clear();
});

describe('оконный режим модалок', () => {
    it('находит карточку окна под прозрачными обёртками', () => {
        const o = makeModal('aModal');
        expect(mw.findPanel(o)).toBe(o.querySelector('.bg-white'));
    });

    it('окна подтверждения остаются модальными', () => {
        const o = makeModal('appConfirmModal');
        expect(mw.isWindowableOverlay(o)).toBe(false);
        expect(mw.isWindowableOverlay(makeModal('bModal'))).toBe(true);
    });

    it('при показе к окну добавляется панель управления, «Открепить» делает его немодальным', () => {
        const o = makeModal('cModal');
        show(o);
        expect(o.querySelector('mw-frame .mw-bar .mw-grip')).not.toBeNull();
        expect(mw.detachModal(o, { x: 100, y: 100, w: 500, h: 400 })).toBe(true);
        expect(o.classList.contains('mw-floating')).toBe(true);
        expect(o.getAttribute('aria-modal')).toBe('false');
        const p = mw.findPanel(o);
        expect(p.style.getPropertyValue('--mw-w')).toBe('500px');
        mw.centerModal(o);
        expect(o.classList.contains('mw-floating')).toBe(false);
    });

    it('пока есть плавающее окно, новое открывается рядом тоже плавающим', () => {
        const a = makeModal('dModal');
        show(a);
        mw.detachModal(a, { x: 20, y: 60, w: 400, h: 300 });
        const b = makeModal('eModal');
        show(b);
        expect(mw.isFloating(b)).toBe(true);
        expect(Number(b.style.zIndex)).toBeGreaterThan(Number(a.style.zIndex));
    });

    it('не больше трёх плавающих окон: самое давнее уходит в док', () => {
        const list = ['f1Modal', 'f2Modal', 'f3Modal', 'f4Modal'].map((id) => makeModal(id));
        show(list[0]);
        mw.detachModal(list[0], { x: 20, y: 60, w: 400, h: 300 });
        list.slice(1).forEach(show);
        expect(mw.isDocked(list[0])).toBe(true);
        expect(list[0].classList.contains('hidden')).toBe(true);
        expect(document.querySelectorAll('#mwDock .mw-chip').length).toBe(1);
        expect(mw.getModalWindowsSnapshot().floating.length).toBe(3);
    });

    it('свернуть и развернуть из дока: состояние окна сохраняется', () => {
        const o = makeModal('gModal');
        show(o);
        o.querySelector('.p-4.overflow-y-auto').textContent = 'черновик';
        expect(mw.minimizeModal(o)).toBe(true);
        expect(mw.isDocked(o)).toBe(true);
        expect(o.classList.contains('hidden')).toBe(true);
        document.querySelector('#mwDock .mw-chip-main').click();
        expect(mw.isDocked(o)).toBe(false);
        expect(o.classList.contains('hidden')).toBe(false);
        expect(o.textContent).toContain('черновик');
    });

    it('закрытие из дока нажимает штатную кнопку закрытия окна', () => {
        const o = makeModal('hModal');
        show(o);
        mw.minimizeModal(o);
        document.querySelector('#mwDock .mw-chip-close').click();
        expect(o.classList.contains('hidden')).toBe(true);
        expect(mw.isDocked(o)).toBe(false);
        expect(document.querySelectorAll('#mwDock .mw-chip').length).toBe(0);
    });

    it('копия окна: без кнопок и id, с пометкой «Копия»', () => {
        const o = makeModal('bookmarkDetailModal');
        show(o);
        const copy = mw.cloneModalWindow(o);
        expect(copy.id).toMatch(/^mwCopy\d+Modal$/);
        expect(copy.querySelector('.mw-clone-panel button')).toBeNull();
        expect(copy.querySelector('.mw-clone-panel [id]')).toBeNull();
        expect(copy.textContent).toContain('Копия');
        expect(mw.isFloating(o)).toBe(true);
    });

    it('положение плавающего окна запоминается', () => {
        const o = makeModal('iModal');
        show(o);
        mw.detachModal(o, { x: 120, y: 90, w: 480, h: 320 });
        const saved = JSON.parse(localStorage.getItem('copilot.modalWindows.v1'));
        expect(saved.iModal).toMatchObject({ w: 480, h: 320 });
    });
});
