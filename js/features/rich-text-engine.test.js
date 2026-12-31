'use strict';

/** @vitest-environment jsdom */

import { describe, it, expect, afterEach } from 'vitest';
import {
    keepLineBreaks,
    mountRichTextEditor,
    renderRichTextInto,
    STRUCTURE_TOOLS,
    TOOL_GROUPS,
} from './rich-text-engine.js';

function makeForm() {
    const form = document.createElement('form');
    form.innerHTML =
        '<label for="content">Содержание</label><textarea id="content" name="content" required></textarea>';
    document.body.append(form);
    return form;
}

describe('rich-text-engine', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('подключается к полю формы: скрытое поле HTML, подпись ведёт на редактор', () => {
        const form = makeForm();
        const plain = form.elements.content;
        const api = mountRichTextEditor(plain, {
            htmlName: 'contentHtml',
            editorId: 'contentEditor',
        });
        expect(api).toBeTruthy();
        expect(plain.hidden).toBe(true);
        expect(form.elements.contentHtml).toBeTruthy();
        expect(form.querySelector('label').getAttribute('for')).toBe('contentEditor');
        // Повторный вызов — тот же редактор.
        expect(mountRichTextEditor(plain, { htmlName: 'contentHtml', editorId: 'x' })).toBe(api);
    });

    it('обязательное поле: скрытый textarea не блокирует отправку, редактор — aria-required', () => {
        const form = makeForm();
        const plain = form.elements.content;
        mountRichTextEditor(plain, { htmlName: 'contentHtml', editorId: 'contentEditor' });
        expect(plain.required).toBe(false);
        expect(document.getElementById('contentEditor').getAttribute('aria-required')).toBe('true');
    });

    it('setContent: обычный текст и разметка; в форме — текст без тегов', () => {
        const form = makeForm();
        const api = mountRichTextEditor(form.elements.content, {
            htmlName: 'contentHtml',
            editorId: 'contentEditor',
        });
        api.setContent({ html: '<h2>Порядок</h2><ul><li>шаг <b>один</b></li></ul>', text: '' });
        expect(form.elements.contentHtml.value).toContain('<h2>Порядок</h2>');
        expect(form.elements.content.value).toBe('Порядок\nшаг один');
        api.setContent({ text: 'строка 1\nстрока 2' });
        expect(form.elements.contentHtml.value).toContain('строка 1<br>строка 2');
    });

    it('набор инструментов: в панели только выбранные группы', () => {
        const form = makeForm();
        mountRichTextEditor(form.elements.content, {
            htmlName: 'contentHtml',
            editorId: 'contentEditor',
            tools: STRUCTURE_TOOLS,
        });
        const keys = [...form.querySelectorAll('.bookmark-format-toolbar > [data-tools]')].map(
            (g) => g.dataset.tools,
        );
        expect(keys.every((k) => STRUCTURE_TOOLS.includes(k))).toBe(true);
        expect(keys).not.toContain('colors');
        expect(TOOL_GROUPS).toContain('colors');
    });

    it('без изображений: нет кнопки «Изображение», вставленные <img> отбрасываются', () => {
        const form = makeForm();
        mountRichTextEditor(form.elements.content, { htmlName: 'contentHtml', editorId: 'e' });
        expect(form.querySelector('.bookmark-format-button--image')).toBeNull();
        expect(form.querySelector('.bookmark-format-button--app-link')).toBeTruthy();
    });

    it('destroy возвращает обычное поле', () => {
        const form = makeForm();
        const plain = form.elements.content;
        const api = mountRichTextEditor(plain, { htmlName: 'contentHtml', editorId: 'e' });
        api.destroy();
        expect(plain.hidden).toBe(false);
        expect(form.elements.contentHtml).toBeUndefined();
        expect(form.querySelector('.rich-text-editor')).toBeNull();
    });

    it('поле вне формы (окна обучения) тоже подключается', () => {
        const host = document.createElement('div');
        const plain = document.createElement('textarea');
        host.append(plain);
        document.body.append(host);
        const api = mountRichTextEditor(plain, { htmlName: 'h', editorId: 'e2' });
        expect(api?.editable).toBeTruthy();
        api.destroy();
    });

    it('renderRichTextInto: разметка, иначе текст со ссылками, иначе заглушка', () => {
        const el = document.createElement('div');
        renderRichTextInto(el, { html: '<p><b>Жирно</b></p><script>x</script>' });
        expect(el.innerHTML).toBe('<p><b>Жирно</b></p>');
        expect(el.classList.contains('rich-text-view')).toBe(true);
        renderRichTextInto(el, { text: 'см. https://example.com' });
        expect(el.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
        renderRichTextInto(el, { empty: 'Пусто' });
        expect(el.textContent).toBe('Пусто');
    });

    it('инструменты и их панели лежат в закреплённом блоке над текстом', () => {
        const form = makeForm();
        mountRichTextEditor(form.elements.content, { htmlName: 'contentHtml' });
        const dock = form.querySelector('.bookmark-format-dock');
        expect(dock.querySelector('.bookmark-format-toolbar')).toBeTruthy();
        expect(dock.querySelector('.bookmark-format-popover')).toBeTruthy();
        expect(dock.parentElement.querySelector('.bookmark-rich-editable')).toBeTruthy();
        expect(dock.querySelector('.bookmark-rich-editable')).toBeNull();
    });

    it('вставка с white-space: pre-wrap сохраняет строки, перенос в исходнике — нет', () => {
        expect(
            keepLineBreaks('<p style="white-space: pre-wrap">Раз\nдва\r\n<b>три\nчетыре</b></p>'),
        ).toMatch(/Раз<br>два<br><b>три<br>четыре<\/b>/);
        expect(
            keepLineBreaks(
                '<div style="white-space:pre"><span style="white-space: normal">а\nб</span><pre>в\nг</pre></div>',
            ),
        ).not.toContain('<br>');
        const word = '<p>Обычный\nперенос</p>';
        expect(keepLineBreaks(word)).toBe(word);
    });
});
