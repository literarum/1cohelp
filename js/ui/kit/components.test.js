import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

vi.mock('../../services/notification.js', () => ({ showNotification: vi.fn() }));

import { showNotification } from '../../services/notification.js';
import { restyle } from './recipe.js';
import { overlay, panel, segment, tab, ui } from './recipes.js';
import { Tabs } from './tabs.js';
import { Segmented } from './segmented.js';
import { Checkbox } from './checkbox.js';
import { Chip, EmptyState, Spinner } from './feedback.js';
import { notify } from './notify.js';
import { Dialog } from './dialog.js';
import { Collection } from './collection.js';
import UI, * as kit from './index.js';

const ROOT = resolve(__dirname, '../../..');

afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
});

describe('restyle', () => {
    it('снимает все классы рецепта и ставит классы нового состояния, чужие классы не трогает', () => {
        const el = document.createElement('button');
        el.className = ui('segment', 'view-toggle');
        restyle(el, segment, { state: 'on' });
        expect(el.classList.contains('view-toggle')).toBe(true);
        expect(el.classList.contains('bg-primary')).toBe(true);
        expect(el.classList.contains('bg-white')).toBe(false);
        expect(el.classList.contains('ui-segment--on')).toBe(true);
        restyle(el, segment, { state: 'off' });
        expect(el.classList.contains('bg-primary')).toBe(false);
        expect(el.classList.contains('ui-segment--on')).toBe(false);
        expect(el.classList.contains('bg-white')).toBe(true);
        expect(el.classList.contains('view-toggle')).toBe(true);
    });

    it('не падает без элемента', () => {
        expect(() => restyle(null, tab, {})).not.toThrow();
    });
});

describe('Tabs', () => {
    it('mark: кнопка навигации по разделам получает aria-current, а не aria-selected', () => {
        const b = document.createElement('button');
        b.className = ui('tab', 'tab-btn');
        Tabs.mark(b, true);
        expect(b.classList.contains('tab-active')).toBe(true);
        expect(b.classList.contains('border-transparent')).toBe(false);
        expect(b.getAttribute('aria-current')).toBe('page');
        expect(b.hasAttribute('aria-selected')).toBe(false);
        Tabs.mark(b, false);
        expect(b.classList.contains('tab-active')).toBe(false);
        expect(b.classList.contains('border-transparent')).toBe(true);
        expect(b.hasAttribute('aria-current')).toBe(false);
        expect(b.classList.contains('tab-btn')).toBe(true);
    });

    it('create/select: role=tab, aria-selected и «бегающий» tabindex, onChange', () => {
        const onChange = vi.fn();
        const tabs = Tabs.create({
            items: [
                { id: 'a', label: 'А' },
                { id: 'b', label: 'Б', icon: 'fas fa-star' },
            ],
            label: 'Режимы',
            onChange,
        });
        document.body.append(tabs.el);
        expect(tabs.el.getAttribute('role')).toBe('tablist');
        expect(tabs.value).toBe('a');
        const [a, b] = tabs.tabs;
        expect(a.getAttribute('aria-selected')).toBe('true');
        expect(a.tabIndex).toBe(0);
        expect(b.tabIndex).toBe(-1);
        b.click();
        expect(onChange).toHaveBeenCalledWith('b', expect.any(Event));
        expect(tabs.value).toBe('b');
        expect(a.getAttribute('aria-selected')).toBe('false');
    });
});

describe('Segmented', () => {
    it('select переключает aria-pressed и сохраняет вид outline', () => {
        const group = document.createElement('div');
        group.innerHTML = `
            <button data-view="cards" class="${ui('segment outline on')}"></button>
            <button data-view="list" class="${ui('segment outline')}"></button>`;
        const s = Segmented.of(group).select('list', 'data-view');
        expect(s.value('data-view')).toBe('list');
        const [cards, list] = group.querySelectorAll('button');
        expect(list.classList.contains('ui-segment--outline')).toBe(true);
        expect(list.classList.contains('bg-primary')).toBe(true);
        expect(cards.classList.contains('bg-primary')).toBe(false);
        expect(cards.getAttribute('aria-pressed')).toBe('false');
    });
});

describe('Checkbox', () => {
    it('создаёт флажок с подписью и тоном', () => {
        const onChange = vi.fn();
        const box = Checkbox.create({ label: 'Понимаю', tone: 'danger', id: 'x', onChange });
        document.body.append(box.root);
        expect(box.input.type).toBe('checkbox');
        expect(box.input.classList.contains('ui-check--danger')).toBe(true);
        expect(box.root?.textContent).toContain('Понимаю');
        box.input.click();
        expect(onChange).toHaveBeenCalledWith(true, expect.any(Event));
        expect(box.checked).toBe(true);
    });

    it('радиокнопка без подписи', () => {
        const r = Checkbox.create({ type: 'radio', name: 'lvl', value: 2 });
        expect(r.input.type).toBe('radio');
        expect(r.input.value).toBe('2');
        expect(r.root).toBeNull();
    });
});

describe('Chip / EmptyState / Spinner', () => {
    it('html экранирует текст', () => {
        const evil = '<img src=x onerror=alert(1)>';
        for (const html of [
            Chip.html({ label: evil }),
            EmptyState.html({ title: evil, text: evil }),
        ]) {
            const host = document.createElement('div');
            host.innerHTML = html;
            expect(host.querySelector('img')).toBeNull();
            expect(host.textContent).toContain(evil);
        }
    });

    it('EmptyState.create — role=status и классы рецепта', () => {
        const el = EmptyState.create({ title: 'Пусто', icon: 'fa-bookmark', place: 'list' });
        expect(el.getAttribute('role')).toBe('status');
        expect(el.classList.contains('ui-empty--list')).toBe(true);
        expect(el.textContent).toContain('Пусто');
    });

    it('Spinner — значок Font Awesome с анимацией', () => {
        const host = document.createElement('div');
        host.innerHTML = Spinner.html({ class: 'mr-1' });
        const i = host.firstElementChild;
        expect(i?.classList.contains('fa-spinner')).toBe(true);
        expect(i?.classList.contains('fa-spin')).toBe(true);
        expect(i?.classList.contains('mr-1')).toBe(true);
    });
});

describe('notify', () => {
    it('передаёт тип в общий сервис уведомлений без ручной длительности', () => {
        notify.success('ok');
        notify.error('fail', { important: true });
        expect(showNotification).toHaveBeenNthCalledWith(1, 'ok', 'success', undefined);
        expect(showNotification).toHaveBeenNthCalledWith(2, 'fail', 'error', { important: true });
        expect(Object.isFrozen(notify)).toBe(true);
    });
});

describe('overlay / panel', () => {
    it('слои и затемнение задаются системой, а не числами в каждом файле', () => {
        expect(overlay()).toContain('z-50');
        expect(overlay()).toContain('bg-opacity-50');
        expect(overlay({ layer: 'system', dim: 'deep' })).toContain('z-[100]');
        expect(overlay({ layer: 'system', dim: 'deep' })).toContain('bg-opacity-75');
        expect(overlay({ place: 'flow' })).not.toContain('items-center');
        expect(panel({ size: 'lg' })).toContain('max-w-2xl');
    });
});

describe('Dialog.create', () => {
    it('собирает доступную оболочку окна', () => {
        const el = Dialog.create({
            id: 'demoModal',
            title: 'Заголовок <b>',
            size: 'md',
            layer: 'stacked',
            panelClass: 'max-h-[90vh]',
            headerActions: '<button id="undo" type="button"></button>',
            body: '<form id="f"></form>',
            footer: document.createElement('footer'),
        });
        expect(el.id).toBe('demoModal');
        expect(el.classList.contains('hidden')).toBe(true);
        expect(el.classList.contains('z-[60]')).toBe(true);
        expect(el.getAttribute('role')).toBe('dialog');
        expect(el.getAttribute('aria-modal')).toBe('true');
        const title = el.querySelector('#demoModalTitle');
        expect(el.getAttribute('aria-labelledby')).toBe('demoModalTitle');
        expect(title?.textContent).toBe('Заголовок <b>');
        expect(title?.querySelector('b')).toBeNull();
        expect(el.querySelector('.ui-panel--md')?.classList.contains('max-h-[90vh]')).toBe(true);
        const close = el.querySelector('.close-modal');
        expect(close?.getAttribute('aria-label')).toBe('Закрыть');
        expect(close?.getAttribute('type')).toBe('button');
        // порядок: инструменты шапки перед кнопкой «Закрыть», затем тело и подвал
        expect(close?.previousElementSibling?.id).toBe('undo');
        expect(el.querySelector('#f')?.nextElementSibling?.tagName).toBe('FOOTER');
    });

    it("layout: 'window' — шапка, прокручиваемое тело и подвал — отдельные части карточки", () => {
        const el = Dialog.create({
            id: 'winModal',
            title: 'Окно',
            size: 'lg',
            layout: 'window',
            headerClass: 'my-head',
            contentClass: 'my-body',
            footerClass: 'my-foot',
            body: '<p id="b">текст</p>',
            footer: '<button id="ok" type="button">OK</button>',
        });
        const card = el.querySelector('.ui-panel--lg');
        expect(card?.classList.contains('flex-col')).toBe(true);
        const [head, body, foot] = Array.from(card?.children ?? []);
        expect(card?.children.length).toBe(3);
        // шапка — первый ребёнок карточки: за неё оконный менеджер перетаскивает окно
        expect(head.classList.contains('my-head')).toBe(true);
        expect(head.querySelector('#winModalTitle')?.textContent).toBe('Окно');
        expect(head.querySelector('.close-modal')).not.toBeNull();
        expect(body.classList.contains('my-body')).toBe(true);
        expect(body.classList.contains('overflow-y-auto')).toBe(true);
        expect(body.querySelector('#b')).not.toBeNull();
        expect(foot.classList.contains('my-foot')).toBe(true);
        expect(foot.querySelector('#ok')).not.toBeNull();
        // окно не исключено из оконного менеджера
        expect(el.hasAttribute('data-mw-off')).toBe(false);
    });
});

describe('Collection владеет контейнером', () => {
    it('убирает заглушку «Загрузка…» без data-key', () => {
        const host = document.createElement('div');
        host.innerHTML = '<div class="loading">Загрузка…</div>';
        document.body.append(host);
        Collection.of(host).render([{ id: 1 }], {
            key: (x) => x.id,
            create: () => document.createElement('div'),
        });
        expect(host.querySelector('.loading')).toBeNull();
        expect(host.children).toHaveLength(1);
    });
});

describe('экспорт ядра', () => {
    it('новые компоненты доступны из index.js', () => {
        for (const name of [
            'Tabs',
            'Segmented',
            'Checkbox',
            'Chip',
            'EmptyState',
            'Spinner',
            'notify',
            'restyle',
        ]) {
            expect(kit[name], name).toBeDefined();
            expect(UI[name], `UI.${name}`).toBeDefined();
        }
    });
});

describe('уведомления без локальных обёрток', () => {
    const walk = (dir, out = []) => {
        for (const name of readdirSync(dir)) {
            const p = join(dir, name);
            if (statSync(p).isDirectory()) walk(p, out);
            else if (p.endsWith('.js') && !p.endsWith('.test.js')) out.push(p);
        }
        return out;
    };

    it('нет локальных функций showNotification, подменяющих длительность всех типов', () => {
        const offenders = walk(join(ROOT, 'js')).filter((p) => {
            const src = readFileSync(p, 'utf8');
            return /function\s+showNotification\s*\([^)]*duration\s*=\s*\d+/.test(src);
        });
        expect(offenders.map((p) => p.slice(ROOT.length + 1))).toEqual([]);
    });
});
