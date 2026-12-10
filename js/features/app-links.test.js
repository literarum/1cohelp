/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import {
    buildAppLinkHref,
    parseAppLinkHref,
    buildAppLinkToken,
    splitAppLinkTokens,
    stripAppLinkTokens,
    appLinkRefFromSearchResult,
    appLinkTargetModalId,
    sanitizeAppLinkLabel,
} from './app-links.js';
import { linkify } from '../utils/html.js';
import { sanitizeBookmarkHtml, bookmarkLink } from './bookmark-rich-text.js';
import { tokenize } from './search.js';

describe('внутренние ссылки: адрес', () => {
    it('собирает и разбирает адрес с уточнениями', () => {
        const href = buildAppLinkHref({ type: 'main', section: 'main', id: 'main', stepIndex: 3 });
        expect(href).toBe('#app/main/main/main?s=3');
        expect(parseAppLinkHref(href)).toEqual({ type: 'main', section: 'main', id: 'main', stepIndex: 3 });
    });

    it('кодирует кириллицу и спецсимволы в id', () => {
        const href = buildAppLinkHref({ type: 'algorithm', section: 'program', id: 'алг 1/2' });
        expect(href).not.toMatch(/[\s"'<>]/);
        expect(parseAppLinkHref(href).id).toBe('алг 1/2');
    });

    it('отклоняет неизвестные типы и мусор', () => {
        expect(buildAppLinkHref({ type: 'clientNote', id: 1 })).toBeNull();
        expect(parseAppLinkHref('#app/evil/x/1')).toBeNull();
        expect(parseAppLinkHref('javascript:alert(1)')).toBeNull();
        expect(parseAppLinkHref('#app/bookmark/bookmarks/1"onclick=x')).toBeNull();
    });

    it('из результата поиска берёт тип, раздел, id и шаг', () => {
        const ref = appLinkRefFromSearchResult({
            type: 'algorithm',
            section: 'skzi',
            id: 'skzi2',
            title: 'T',
            stepIndex: 1,
            score: 5,
        });
        expect(ref).toEqual({ type: 'algorithm', section: 'skzi', id: 'skzi2', stepIndex: 1 });
        expect(appLinkRefFromSearchResult({ type: 'clientNote', id: 'current' })).toBeNull();
    });

    it('знает, в каком окне откроется объект', () => {
        expect(appLinkTargetModalId({ type: 'bookmark' })).toBe('bookmarkDetailModal');
        expect(appLinkTargetModalId({ type: 'main', stepIndex: 2 })).toBeNull();
        expect(appLinkTargetModalId({ type: 'link' })).toBeNull();
    });
});

describe('внутренние ссылки в простом тексте', () => {
    const href = '#app/bookmark/bookmarks/12';

    it('текст ссылки очищается от скобок и переводов строки', () => {
        expect(sanitizeAppLinkLabel(' Шаг [1]\nдалее ')).toBe('Шаг (1) далее');
        expect(buildAppLinkToken('Проверка [ИНН]', href)).toBe(`[Проверка (ИНН)](${href})`);
    });

    it('делит текст на куски и убирает адреса для превью', () => {
        const text = `Проверить по [Алгоритм](${href}), потом https://its.1c.ru`;
        expect(splitAppLinkTokens(text).map((p) => p.type)).toEqual(['text', 'link', 'text']);
        expect(stripAppLinkTokens(text)).toBe('Проверить по Алгоритм, потом https://its.1c.ru');
    });

    it('linkify делает внутреннюю ссылку и не ломает обычные URL', () => {
        const html = linkify(`См. [<b>Закладка</b>](${href}) и https://a.ru`);
        const div = document.createElement('div');
        div.innerHTML = html;
        const a = div.querySelector('a.app-link');
        expect(a.getAttribute('href')).toBe(href);
        expect(a.textContent).toBe('<b>Закладка</b>');
        expect(div.querySelector('b')).toBeNull();
        expect(a.hasAttribute('target')).toBe(false);
        expect(div.querySelector('a[href="https://a.ru"]')).not.toBeNull();
    });

    it('поддельная ссылка остаётся текстом', () => {
        const html = linkify('[X](#app/evil/x/1) и [Y](#app/bookmark/b/1" onmouseover="x)');
        expect(html).not.toContain('class="app-link"');
        expect(html).not.toMatch(/<a[^>]*onmouseover/);
    });

    it('адрес ссылки не попадает в поисковый индекс', () => {
        const tokens = tokenize(`Смотри [Регистрация ЭЦП](${href})`);
        expect(tokens).toContain('регистрация');
        expect(tokens).not.toContain('bookmarks');
        expect(tokens).not.toContain('app');
    });
});

describe('внутренние ссылки в оформленном тексте закладок', () => {
    it('санитайзер сохраняет внутреннюю ссылку без target', () => {
        const out = sanitizeBookmarkHtml(
            '<p><a href="#app/reglament/reglaments/7" target="_blank" onclick="x()">Регламент</a></p>',
        );
        expect(out).toBe('<p><a href="#app/reglament/reglaments/7">Регламент</a></p>');
        expect(sanitizeBookmarkHtml(out)).toBe(out);
    });

    it('bookmarkLink принимает внутренний адрес и отклоняет подделку', () => {
        expect(bookmarkLink('#app/bookmark/bookmarks/1')).toBe('#app/bookmark/bookmarks/1');
        expect(bookmarkLink('#app/evil/x/1')).toBeNull();
    });
});
