/** @vitest-environment jsdom */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { updateVisibleTabs, setTabsOverflowDependencies } from './tabs-overflow.js';

/** Вкладки по 100 px и кнопка «…» 40 px в панели заданной ширины. */
function layout(navWidth, count) {
    document.body.innerHTML = `<div id="staticHeader"><nav id="nav">${Array.from(
        { length: count },
        (_, i) => `<button id="t${i}Tab" class="tab-btn">Вкладка ${i}</button>`,
    ).join(
        '',
    )}<div id="moreTabsContainer" class="hidden"><button id="moreTabsBtn" class="tab-btn"></button><div id="moreTabsDropdown"></div></div></nav></div>`;
    const nav = document.getElementById('nav');
    nav.classList.add('flex', 'flex-wrap');
    const rect = (left, top, width) => () => ({
        left,
        right: left + width,
        top,
        bottom: top + 40,
        width,
        height: 40,
    });
    Object.defineProperty(nav, 'offsetWidth', { value: navWidth });
    Object.defineProperty(nav, 'clientWidth', { value: navWidth });
    nav.getBoundingClientRect = rect(0, 0, navWidth);
    const perRow = Math.max(1, Math.floor(navWidth / 100));
    [...nav.querySelectorAll('.tab-btn:not(#moreTabsBtn)')].forEach((t, i) => {
        t.getBoundingClientRect = rect((i % perRow) * 100, Math.floor(i / perRow) * 40, 100);
        Object.defineProperty(t, 'offsetWidth', { value: 100 });
    });
    const more = document.getElementById('moreTabsContainer');
    more.getBoundingClientRect = rect(0, 0, 40);
    Object.defineProperty(more, 'offsetWidth', { value: 40 });
    updateVisibleTabs();
    return {
        nav,
        hiddenTabs: nav.querySelectorAll('.tab-btn.overflow-tab').length,
        inMenu: document.getElementById('moreTabsDropdown').children.length,
    };
}

describe('меню разделов: место используется целиком', () => {
    beforeEach(() => setTabsOverflowDependencies({}));

    it('всё помещается впритык — кнопки «…» нет, строка заполнена', () => {
        const r = layout(500, 5);
        expect(r.inMenu).toBe(0);
        expect(r.nav.classList.contains('tabs-fill')).toBe(true);
    });

    it('не помещается — лишнее в меню, остальные растянуты до «…»', () => {
        const r = layout(500, 8);
        expect(r.inMenu).toBeGreaterThanOrEqual(3);
        expect(r.nav.classList.contains('tabs-fill')).toBe(true);
    });

    it('места намного больше, чем нужно, — вкладки не растягиваются', () => {
        expect(layout(1000, 4).nav.classList.contains('tabs-fill')).toBe(false);
    });
});

describe('закреплённая шапка', () => {
    it('фон шапки не зависит от скрипта: содержимое не просвечивает при быстрой прокрутке', () => {
        const css = readFileSync('css/base/base.css', 'utf8');
        expect(css).toMatch(/animation-timeline:\s*scroll/);
        expect(readFileSync('js/ui/preview-settings.js', 'utf8')).not.toMatch(
            /addEventListener\(\s*'scroll'/,
        );
    });
});
