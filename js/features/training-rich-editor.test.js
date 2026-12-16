/** @vitest-environment jsdom */
'use strict';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mountTrainingRichEditor } from './training-rich-editor.js';

describe('training-rich-editor', () => {
    /** @type {HTMLDivElement} */
    let host;

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
    });

    afterEach(() => {
        host.remove();
    });

    it('getHtml returns sanitized HTML without script', () => {
        const ed = mountTrainingRichEditor(host, { ariaLabel: 'Тест' });
        ed.setHtml('<p>Hi</p><script>x</script>');
        const h = ed.getHtml();
        expect(h).not.toMatch(/script/i);
        expect(h).toMatch(/Hi/);
        ed.destroy();
    });

    it('setHtml empty yields valid default block', () => {
        const ed = mountTrainingRichEditor(host, {});
        ed.setHtml('');
        expect(ed.getHtml().length).toBeGreaterThan(0);
        ed.destroy();
    });

    it('сохраняет изображения и выделение маркером при загрузке и чтении', () => {
        const ed = mountTrainingRichEditor(host, {});
        const img = 'data:image/png;base64,iVBORw0KGgo=';
        ed.setHtml(`<p><mark>важно</mark> <small>мелко</small></p><p><img src="${img}" alt="схема"></p>`);
        const h = ed.getHtml();
        expect(h).toContain('<mark>важно</mark>');
        expect(h).toContain('<small>мелко</small>');
        expect(h).toContain(img);
        ed.destroy();
    });

    it('панель — единый движок с набором «структура»: без цветов, шрифтов и выравнивания', () => {
        const ed = mountTrainingRichEditor(host, {});
        const toolbar = host.querySelector('.bookmark-format-toolbar');
        expect(toolbar).toBeTruthy();
        const keys = [...toolbar.querySelectorAll('[data-tools]')].map((g) => g.dataset.tools);
        expect(keys).toContain('inline');
        expect(keys).toContain('lists');
        expect(keys).not.toContain('colors');
        expect(keys).not.toContain('font');
        expect(keys).not.toContain('align');
        ed.destroy();
        expect(host.querySelector('.bookmark-format-toolbar')).toBeNull();
    });
});
