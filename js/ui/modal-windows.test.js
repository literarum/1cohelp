/** @vitest-environment jsdom */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../utils/motion-pref.js', async (importOriginal) => ({
    ...(await importOriginal()),
    isReducedMotion: () => true,
    getMotionLevel: () => 'reduce',
    motionMs: () => 0,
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

    it('окно само называет область прокрутки (data-mw-scroll): прокручивается она, а не всё окно', () => {
        // В момент открытия содержимое ещё не построено (размеры нулевые) — без подсказки
        // прокручивалось бы всё окно вместе с шапкой поверх прокрутки области: две полосы.
        const o = makeModal('scrollHintModal');
        const body = o.querySelector('.overflow-y-auto');
        body.setAttribute('data-mw-scroll', '');
        show(o);
        mw.detachModal(o, { x: 100, y: 100, w: 500, h: 400 });
        const p = mw.findPanel(o);
        expect(body.classList.contains('mw-scroll')).toBe(true);
        expect(p.classList.contains('mw-selfscroll')).toBe(false);
        mw.centerModal(o);
    });

    it('окна подтверждения остаются модальными', () => {
        const o = makeModal('appConfirmModal');
        expect(mw.isWindowableOverlay(o)).toBe(false);
        expect(mw.isWindowableOverlay(makeModal('bModal'))).toBe(true);
    });

    it('при показе к окну добавляется панель управления, «Открепить» делает его немодальным', () => {
        const o = makeModal('cModal');
        show(o);
        expect(o.querySelector('mw-frame .mw-bar .mw-max')).not.toBeNull();
        expect(o.querySelector('mw-frame .mw-bar .mw-grip')).toBeNull();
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

    it('окон столько, сколько помещается по размеру экрана; лишние уходят в док', () => {
        expect(mw.windowCapacity({ x: 0, y: 0, w: 1424, h: 812 })).toBe(6);
        expect(mw.windowCapacity({ x: 0, y: 0, w: 1904, h: 1000 })).toBe(8);
        expect(mw.windowCapacity({ x: 0, y: 0, w: 2544, h: 1340 })).toBe(15);
        expect(mw.windowCapacity({ x: 0, y: 0, w: 600, h: 300 })).toBe(1);
        const cap = mw.windowCapacity();
        const list = Array.from({ length: cap + 1 }, (_, i) => makeModal(`f${i}Modal`));
        show(list[0]);
        mw.detachModal(list[0], { x: 20, y: 60, w: 400, h: 300 });
        list.slice(1).forEach(show);
        expect(mw.isDocked(list[0])).toBe(true);
        expect(list[0].classList.contains('hidden')).toBe(true);
        expect(document.querySelectorAll('#mwDock .mw-chip').length).toBe(1);
        expect(mw.getModalWindowsSnapshot().floating.length).toBe(cap);
    });

    it('удобный для чтения размер окна задаёт, сколько окон помещается', () => {
        // В jsdom вёрстки нет — используется запасной размер.
        expect(mw.comfortSize()).toEqual({ w: mw.WINDOW_COMFORT_W, h: mw.WINDOW_COMFORT_H });
        const area = { x: 0, y: 0, w: 1424, h: 782 };
        // Шрифт крупнее — окно для чтения больше, окон помещается меньше.
        expect(mw.windowGrid(area, { w: 399, h: 341 })).toEqual({ cols: 3, rows: 2 });
        expect(mw.windowGrid(area, { w: 566, h: 443 })).toEqual({ cols: 2, rows: 1 });
        expect(mw.windowGrid({ x: 0, y: 0, w: 300, h: 200 }, { w: 399, h: 341 })).toEqual({
            cols: 1,
            rows: 1,
        });
    });

    it('окно приложения стало меньше — не уместившиеся окна уходят в док', async () => {
        const w0 = window.innerWidth;
        const h0 = window.innerHeight;
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
        const list = ['r1Modal', 'r2Modal', 'r3Modal'].map((id) => makeModal(id));
        show(list[0]);
        mw.detachModal(list[0], { x: 20, y: 60, w: 400, h: 300 });
        list.slice(1).forEach(show);
        expect(mw.getModalWindowsSnapshot().floating.length).toBe(3);
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 560 });
        window.dispatchEvent(new Event('resize'));
        await new Promise((r) => setTimeout(r, 320));
        expect(mw.getModalWindowsSnapshot().floating.length).toBe(mw.windowCapacity());
        expect(list.filter((o) => mw.isDocked(o)).length).toBe(3 - mw.windowCapacity());
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: w0 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: h0 });
        window.dispatchEvent(new Event('resize'));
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

    it('копия окна: пустой подвал без кнопок убран, ссылки-действия стали текстом', () => {
        const o = makeModal('kModal');
        const panel = o.querySelector('.bg-white');
        panel.insertAdjacentHTML(
            'beforeend',
            '<p class="kept">Файлы <a href="#" class="act">отсутствуют</a> <a href="https://e.x">сайт</a></p>' +
                '<div class="foot p-4 border-t"><button type="button">Закрыть</button></div>',
        );
        show(o);
        const copy = mw.cloneModalWindow(o);
        const cp = copy.querySelector('.mw-clone-panel');
        expect(cp.querySelector('.foot')).toBeNull();
        expect(cp.querySelector('.act')).toBeNull();
        expect(cp.querySelector('.kept').textContent).toContain('отсутствуют');
        expect(cp.querySelector('a[href="https://e.x"]')).not.toBeNull();
        // Первым блоком остаётся шапка окна, метка «Копия» — в конце.
        expect(cp.firstElementChild.classList.contains('mw-clone-badge')).toBe(false);
    });

    it('слой окна задан с приоритетом: правило «#id { z-index: … !important }» не держит его поверх активного', () => {
        const a = makeModal('zaModal');
        const b = makeModal('zbModal');
        show(a);
        show(b);
        mw.detachModal(a, { x: 10, y: 50, w: 400, h: 300 });
        mw.detachModal(b, { x: 500, y: 50, w: 400, h: 300 });
        mw.bringToFront(a);
        expect(a.style.getPropertyPriority('z-index')).toBe('important');
        expect(Number(a.style.zIndex)).toBeGreaterThan(Number(b.style.zIndex));
    });

    it('положение плавающего окна запоминается', () => {
        const o = makeModal('iModal');
        show(o);
        mw.detachModal(o, { x: 120, y: 90, w: 480, h: 320 });
        const saved = JSON.parse(localStorage.getItem('copilot.modalWindows.v1'));
        expect(saved.iModal).toMatchObject({ w: 480, h: 320 });
    });

    it('зоны прилипания: верх — развернуть, края — половины, углы — четверти', () => {
        expect(mw.zoneAt(700, 3, 1400, 900)).toBe('max');
        expect(mw.zoneAt(2, 450, 1400, 900)).toBe('left');
        expect(mw.zoneAt(1398, 450, 1400, 900)).toBe('right');
        expect(mw.zoneAt(2, 20, 1400, 900)).toBe('tl');
        expect(mw.zoneAt(1398, 890, 1400, 900)).toBe('br');
        expect(mw.zoneAt(700, 400, 1400, 900)).toBeNull();
        const area = { x: 8, y: 40, w: 1384, h: 800 };
        const l = mw.zoneRect('left', area);
        const r = mw.zoneRect('right', area);
        expect(l.x).toBe(8);
        expect(r.x + r.w).toBe(8 + 1384);
        expect(r.x - (l.x + l.w)).toBe(mw.SNAP_GAP);
        expect(mw.zoneRect('max', area)).toEqual(area);
    });

    it('развернуть и вернуть прежний размер; окно у половины тянет второе в свободную', () => {
        const a = makeModal('snapAModal');
        show(a);
        mw.detachModal(a, { x: 100, y: 100, w: 500, h: 400 });
        expect(mw.toggleMaximize(a)).toBe(true);
        expect(a.dataset.mwSnap).toBe('max');
        expect(a.querySelector('.mw-max').getAttribute('aria-pressed')).toBe('true');
        mw.toggleMaximize(a);
        expect(a.dataset.mwSnap).toBe('');
        expect(mw.findPanel(a).style.getPropertyValue('--mw-w')).toBe('500px');

        const b = makeModal('snapBModal');
        show(b);
        mw.snapTo(a, 'left', { assist: true });
        expect(a.dataset.mwSnap).toBe('left');
        expect(b.dataset.mwSnap).toBe('right');
    });

    it('новое окно встаёт в свободную половину экрана', () => {
        const a = makeModal('halfAModal');
        show(a);
        mw.snapTo(a, 'right');
        const b = makeModal('halfBModal');
        show(b);
        expect(b.dataset.mwSnap).toBe('left');
    });

    it('второе окно при открытом центрированном: старое открепляется, новое поверх', () => {
        const a = makeModal('centerAModal');
        show(a);
        expect(mw.isFloating(a)).toBe(false);
        const b = makeModal('centerBModal');
        show(b);
        expect(mw.isFloating(a)).toBe(true);
        expect(mw.isFloating(b)).toBe(true);
        expect(Number(b.style.zIndex)).toBeGreaterThan(Number(a.style.zIndex));
    });

    it('«Свернуть все» и «Закрыть все» в доке', async () => {
        const list = ['allAModal', 'allBModal'].map((id) => makeModal(id));
        list.forEach(show);
        const dock = document.getElementById('mwDock');
        expect(dock.querySelector('.mw-close-all').hidden).toBe(false);
        mw.minimizeAll();
        await new Promise((r) => setTimeout(r, 20));
        expect(list.every((o) => mw.isDocked(o))).toBe(true);
        dock.querySelector('.mw-close-all').click();
        expect(list.every((o) => o.classList.contains('hidden') && !mw.isDocked(o))).toBe(true);
    });

    it('док — только при двух окнах: открытый помощник вторым окном не считается', () => {
        const dock = document.getElementById('mwDock');
        const helper = makeModal('dockHelperWindow');
        helper.dataset.mwTool = '';
        show(helper);
        const a = makeModal('dockOneModal');
        show(a);
        expect(dock.hidden).toBe(true);
        const b = makeModal('dockTwoModal');
        show(b);
        expect(dock.hidden).toBe(false);
        expect(dock.querySelector('.mw-dock-tools').hidden).toBe(false);
    });

    it('кнопка «На весь экран» в шапке окна разворачивает его, а «Вернуть» — обратно в центр', () => {
        const o = makeModal('hdrMaxModal');
        const own = document.createElement('button');
        own.id = 'toggleFullscreenHdrMaxBtn';
        own.innerHTML = '<i class="fas fa-expand"></i>';
        own.getClientRects = () => [{}]; // в jsdom нет раскладки: кнопка «видима»
        const legacy = vi.fn();
        own.addEventListener('click', legacy);
        o.querySelector('.border-b').append(own);
        show(o);
        expect(o.querySelector('mw-frame .mw-max').hidden).toBe(true);
        own.click();
        expect(legacy).not.toHaveBeenCalled();
        expect(o.classList.contains('is-fullscreen')).toBe(false);
        expect(o.dataset.mwSnap).toBe('max');
        expect(own.getAttribute('aria-pressed')).toBe('true');
        expect(own.querySelector('i').classList.contains('fa-compress')).toBe(true);
        own.click();
        expect(o.dataset.mwSnap).toBe('');
        expect(mw.isFloating(o)).toBe(false);
        expect(own.querySelector('i').classList.contains('fa-expand')).toBe(true);
    });

    it('кнопка в шапке скрыта — разворачивает кнопка на панели', () => {
        const o = makeModal('hdrHiddenModal');
        const own = document.createElement('button');
        own.id = 'toggleFullscreenHdrHiddenBtn';
        own.className = 'hidden';
        o.querySelector('.border-b').append(own);
        show(o);
        expect(o.querySelector('mw-frame .mw-max').hidden).toBe(false);
    });

    it('Alt+Shift+стрелки: порядок зон как у Win+стрелок', () => {
        expect(mw.nextZoneForKey(null, 'ArrowUp')).toBe('max');
        expect(mw.nextZoneForKey(null, 'ArrowDown')).toBe('minimize');
        expect(mw.nextZoneForKey('max', 'ArrowDown')).toBe(null);
        expect(mw.nextZoneForKey(null, 'ArrowLeft')).toBe('left');
        expect(mw.nextZoneForKey('left', 'ArrowUp')).toBe('tl');
        expect(mw.nextZoneForKey('tl', 'ArrowRight')).toBe('tr');
        expect(mw.nextZoneForKey('right', 'ArrowDown')).toBe('br');
        expect(mw.nextZoneForKey('right', 'ArrowLeft')).toBe(null);
        expect(mw.nextZoneForKey('bl', 'ArrowDown')).toBe(undefined);

        const o = makeModal('keyModal');
        show(o);
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, shiftKey: true, bubbles: true }),
        );
        expect(o.dataset.mwSnap).toBe('left');
    });

    it('«Вернуть окна из дока» показывает последние свёрнутые', async () => {
        const list = ['retAModal', 'retBModal'].map((id) => makeModal(id));
        list.forEach(show);
        mw.minimizeAll();
        await new Promise((r) => setTimeout(r, 20));
        const btn = document.querySelector('#mwDock .mw-restore-all');
        expect(btn.hidden).toBe(false);
        mw.restoreAll();
        await new Promise((r) => setTimeout(r, 40));
        expect(list.every((o) => !mw.isDocked(o) && !o.classList.contains('hidden'))).toBe(true);
    });

    it('когда окон не осталось, «зависшая» блокировка прокрутки страницы снимается', () => {
        document.body.classList.add('modal-open', 'overflow-hidden');
        expect(mw.releaseStaleScrollLock()).toBe(true);
        expect(document.body.classList.contains('modal-open')).toBe(false);
        const o = makeModal('lockModal');
        o.getClientRects = () => [{}];
        show(o);
        document.body.classList.add('modal-open');
        expect(mw.releaseStaleScrollLock()).toBe(false);
        expect(document.body.classList.contains('modal-open')).toBe(true);
    });

    it('окно для чтения сразу открывается окном без затемнения: страница под ним доступна', () => {
        const o = makeModal('bookmarkDetailModal');
        show(o);
        expect(mw.isFloating(o)).toBe(true);
        expect(o.getAttribute('aria-modal')).toBe('false');
        // Обычные окна (формы) по-прежнему открываются по центру с затемнением.
        const f = makeModal('plainFormModal');
        f.querySelector('h2').textContent = 'Форма';
        document.querySelectorAll('[role="dialog"]').forEach((el) => el !== f && el.remove());
        show(f);
        expect(mw.isFloating(f)).toBe(false);
    });

    it('openBeside: прежняя запись остаётся рядом копией, повторное открытие убирает копию', () => {
        const o = makeModal('reglamentDetailModal');
        const title = o.querySelector('h2');
        title.textContent = 'Регламент 1';
        expect(mw.openBeside(o, 1)).toBeNull(); // первая запись — копировать нечего
        show(o);
        const copy1 = mw.openBeside(o, 2);
        title.textContent = 'Регламент 2';
        expect(copy1).not.toBeNull();
        expect(copy1.dataset.mwKey).toBe('1');
        expect(copy1.dataset.mwSource).toBe('reglamentDetailModal');
        expect(copy1.textContent).toContain('Регламент 1');
        expect(o.dataset.mwKey).toBe('2');
        // Та же запись ещё раз — без новой копии.
        expect(mw.openBeside(o, 2)).toBeNull();
        // Снова первая: живое окно покажет её, её копия закрывается, вторая уходит в копию.
        const copy2 = mw.openBeside(o, 1);
        expect(copy2.dataset.mwKey).toBe('2');
        const keys = [...document.querySelectorAll('[data-mw-clone]')].map((c) => c.dataset.mwKey);
        expect(keys).toEqual(['2']);
    });

    it('openBeside не копирует скрытое окно', () => {
        const o = makeModal('algorithmModal');
        o.dataset.mwKey = 'program:1';
        expect(mw.openBeside(o, 'program:2')).toBeNull();
        expect(document.querySelector('[data-mw-clone]')).toBeNull();
        expect(o.dataset.mwKey).toBe('program:2');
    });

    it('перетаскивание: слой-щит на время жеста, без стилей на <html>; после — убран', async () => {
        const o = makeModal('dragModal');
        show(o);
        await new Promise((r) => setTimeout(r, 20));
        const title = o.querySelector('h2');
        const fire = (target, type, x, y) =>
            target.dispatchEvent(
                new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }),
            );
        fire(title, 'pointerdown', 100, 10);
        expect(document.querySelector('.mw-gesture-shield')).toBeNull();
        fire(window, 'pointermove', 140, 30);
        await new Promise((r) => setTimeout(r, 20));
        const shield = document.querySelector('.mw-gesture-shield');
        expect(shield).not.toBeNull();
        expect(shield.dataset.kind).toBe('drag');
        expect(document.documentElement.classList.contains('mw-dragging')).toBe(true);
        fire(window, 'pointerup', 140, 30);
        expect(document.querySelector('.mw-gesture-shield')).toBeNull();
        expect(document.documentElement.classList.contains('mw-dragging')).toBe(false);
    });
});

describe('внешнее окно в общем доке (панель помощника)', () => {
    function panel(id) {
        const el = document.createElement('aside');
        el.id = id;
        document.body.append(el);
        const calls = { show: 0, hide: 0, close: 0 };
        const win = mw.registerDockWindow(id, {
            title: 'Помощник',
            kicker: 'Панель',
            icon: 'fa-hands-helping',
            element: () => el,
            isOpen: () => !el.hidden,
            show: () => {
                calls.show++;
                el.hidden = false;
            },
            hide: () => {
                calls.hide++;
                el.hidden = true;
            },
            close: () => {
                calls.close++;
                el.hidden = true;
            },
        });
        return { el, win, calls };
    }
    const chipOf = (id) => document.querySelector(`#mwDock .mw-chip[data-ext="${id}"]`);
    const settle = () => new Promise((r) => setTimeout(r, 20));

    it('сворачивается в ярлык и разворачивается по щелчку; закрытое окно не сворачивается', async () => {
        const { el, win, calls } = panel('extA');
        el.hidden = true;
        expect(win.minimize()).toBe(false);
        el.hidden = false;
        expect(win.minimize()).toBe(true);
        await settle();
        expect(el.hidden).toBe(true);
        expect(win.isDocked()).toBe(true);
        expect(chipOf('extA').textContent).toContain('Помощник');
        chipOf('extA').querySelector('.mw-chip-main').click();
        await settle();
        expect(el.hidden).toBe(false);
        expect(win.isDocked()).toBe(false);
        expect(chipOf('extA')).toBeNull();
        expect(calls.close).toBe(0);
    });

    it('«Свернуть все» / «Вернуть» / «Закрыть все» — вместе с обычными окнами', async () => {
        const { el, win, calls } = panel('extB');
        const o = makeModal('extWithModal');
        show(o);
        mw.minimizeAll();
        await settle();
        expect(win.isDocked()).toBe(true);
        expect(mw.isDocked(o)).toBe(true);
        // Возвращаются последние свёрнутые, сколько поместится, — помощник свёрнут последним.
        mw.restoreAll();
        await new Promise((r) => setTimeout(r, 40));
        expect(el.hidden).toBe(false);
        expect(win.isDocked()).toBe(false);
        win.minimize();
        await settle();
        mw.closeAllWindows();
        expect(calls.close).toBe(1);
        expect(chipOf('extB')).toBeNull();
        expect(o.classList.contains('hidden')).toBe(true);
    });

    it('открыли другим путём — ярлык убирается (forget), повторного ярлыка не бывает', async () => {
        const { el, win } = panel('extC');
        win.minimize();
        await settle();
        el.hidden = false;
        win.forget();
        expect(chipOf('extC')).toBeNull();
        expect(win.minimize()).toBe(true);
        expect(win.minimize()).toBe(false);
        expect(document.querySelectorAll('#mwDock .mw-chip[data-ext="extC"]').length).toBe(1);
    });
});

describe('окно-инструмент (помощник): всегда плавающее, немодальное', () => {
    function toolWindow(id) {
        const o = document.createElement('div');
        o.id = id;
        o.className = 'fixed inset-0 hidden';
        o.setAttribute('role', 'dialog');
        o.setAttribute('aria-modal', 'false');
        o.dataset.mwTool = '';
        o.dataset.mwFloat = '';
        o.dataset.mwIcon = 'fa-hands-helping';
        o.innerHTML = `<aside class="bg-white"><div class="head"><h2>Помощник</h2>
            <button aria-label="Закрыть помощника">x</button></div><div class="overflow-y-auto">Текст</div></aside>`;
        o.querySelector('button').addEventListener('click', () => o.classList.add('hidden'));
        o.mwDefaultRect = (area) => ({ x: area.x + area.w - 360, y: area.y, w: 360, h: 500 });
        document.body.append(o);
        return o;
    }

    it('сразу открывается плавающим на месте, которое предложил модуль; «по центру» нет', () => {
        const o = toolWindow('toolA');
        show(o);
        expect(o.classList.contains('mw-floating')).toBe(true);
        const p = mw.findPanel(o);
        expect(p.style.getPropertyValue('--mw-w')).toBe('360px');
        expect(o.querySelector('mw-frame .mw-detach').hidden).toBe(true);
        expect(o.querySelector('mw-frame .mw-max')).not.toBeNull();
        expect(o.getAttribute('aria-modal')).toBe('false');
    });

    it('releaseWindow отдаёт окно модулю, adoptWindow — забирает на прежнее место', () => {
        const o = toolWindow('toolB');
        show(o);
        expect(mw.placeWindow(o, { x: 120, y: 90, w: 360, h: 480 }, { remember: true })).toBe(true);
        mw.releaseWindow(o);
        expect(o.hasAttribute('data-mw-off')).toBe(true);
        expect(o.classList.contains('mw-floating')).toBe(false);
        expect(o.querySelector('mw-frame')).toBeNull();
        expect(mw.findPanel(o).style.getPropertyValue('--mw-w')).toBe('');
        expect(mw.adoptWindow(o)).toBe(true);
        expect(o.hasAttribute('data-mw-off')).toBe(false);
        expect(mw.findPanel(o).style.getPropertyValue('--mw-x')).toBe('120px');
        expect(o.querySelector('mw-frame .mw-bar')).not.toBeNull();
    });

    it('сворачивается в док ярлыком со своим значком и закрывается «Закрыть все»', async () => {
        const o = toolWindow('toolC');
        show(o);
        expect(mw.minimizeModal(o)).toBe(true);
        await new Promise((r) => setTimeout(r, 20));
        const chip = [...document.querySelectorAll('#mwDock .mw-chip')].find((c) =>
            /Помощник/.test(c.textContent),
        );
        expect(chip).toBeTruthy();
        expect(chip.querySelector('.fa-hands-helping')).not.toBeNull();
        mw.closeAllWindows();
        await new Promise((r) => setTimeout(r, 20));
        expect(o.classList.contains('hidden')).toBe(true);
        expect(o.dataset.mwDocked).toBeUndefined();
    });
});

describe('закрытие плавающего окна', () => {
    const tick = () => new Promise((r) => setTimeout(r, 0));
    /** Окно с растворением: getAnimations отдаёт незавершённый переход. */
    async function leavingWindow(id) {
        const o = makeModal(id);
        let end;
        const finished = new Promise((r) => (end = r));
        show(o);
        await tick();
        mw.detachModal(o, { x: 40, y: 90, w: 640, h: 480 });
        o.getAnimations = () => [{ finished }];
        o.classList.add('hidden');
        await tick();
        return { o, end };
    }

    it('вид окна не сбрасывается, пока оно растворяется', async () => {
        const { o, end } = await leavingWindow('leaveOneModal');
        expect(o.classList.contains('mw-floating')).toBe(true);
        expect(o.querySelector('.mw-panel')).toBeTruthy();
        end();
        await tick();
        expect(o.classList.contains('mw-floating')).toBe(false);
        expect(o.querySelector('.mw-panel')).toBeNull();
    });

    it('открытое снова до конца растворения окно остаётся рабочим', async () => {
        const { o, end } = await leavingWindow('leaveTwoModal');
        show(o);
        await tick();
        expect(o.classList.contains('mw-floating')).toBe(true);
        end();
        await tick();
        expect(o.classList.contains('mw-floating')).toBe(true);
    });

    it('свёрнутое в док окно закрывается, не показываясь', async () => {
        const o = makeModal('leaveDockModal');
        show(o);
        await tick();
        expect(mw.minimizeModal(o)).toBe(true);
        await tick();
        mw.closeAllWindows();
        expect(o.classList.contains('hidden')).toBe(true);
        expect(o.classList.contains('modal-gone')).toBe(true);
    });
});
