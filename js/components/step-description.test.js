// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
    ensureStepDescriptionEditor,
    exampleRichHtml,
    fillStepDescription,
    fillStepExample,
    hasStepFormatting,
    readStepDescription,
    readStepDescriptionForSave,
    readStepExample,
    readStepExampleForSave,
    stepRichHtml,
} from './step-description.js';
import {
    additionalInfoEditorHtml,
    additionalInfoHtml,
    fillAdditionalInfoEditor,
    normalizeAdditionalInfoFields,
    readAdditionalInfoEditor,
} from './step-additional-info.js';

function stepDiv() {
    const div = document.createElement('div');
    div.className = 'edit-step';
    div.innerHTML = '<textarea class="step-desc"></textarea>';
    document.body.append(div);
    return div;
}
afterEach(() => (document.body.innerHTML = ''));

describe('описание шага с оформлением', () => {
    it('без правок возвращает ровно то, что было в записи', () => {
        const step = { description: 'Строка 1\nСтрока 2' };
        const div = stepDiv();
        fillStepDescription(div, step);
        ensureStepDescriptionEditor(div);
        expect(readStepDescription(div)).toEqual({ description: step.description });
    });

    it('оформленное описание сохраняется вместе с простым текстом', () => {
        const step = {
            description: 'Важно проверить',
            descriptionHtml: '<p><strong>Важно</strong> проверить</p>',
        };
        const div = stepDiv();
        fillStepDescription(div, step);
        ensureStepDescriptionEditor(div);
        expect(readStepDescription(div)).toEqual(step);
        expect(stepRichHtml(step)).toContain('<strong>Важно</strong>');
        expect(hasStepFormatting('<p>просто текст</p>')).toBe(false);
    });

    it('опасная разметка из чужой базы не выводится', () => {
        const html = stepRichHtml({
            description: 'x',
            descriptionHtml: '<p><b>x</b><img src=x onerror=alert(1)><script>1</script></p>',
        });
        expect(html).not.toMatch(/onerror|script/i);
    });
});

/** Полная форма шага: описание, пример и оба поля дополнительной информации. */
function fullStepDiv() {
    const div = document.createElement('div');
    div.className = 'edit-step';
    div.innerHTML =
        '<textarea class="step-desc"></textarea><textarea class="step-example"></textarea>' +
        additionalInfoEditorHtml('');
    document.body.append(div);
    return div;
}
const parse = (text) => (text ? { parsed: text } : undefined);
const edit = (div, selector, html) => {
    const state = div._richFields[selector];
    state.api.editable.innerHTML = html;
    state.api.editable.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('пример и дополнительная информация с оформлением', () => {
    const step = {
        description: { type: 'list', intro: 'Уточните', items: ['раз', 'два'] },
        example: { type: 'list', intro: 'Скажите', items: ['первое', 'второе'] },
        additionalInfoTopText: 'сверху',
        additionalInfoBottomText: 'снизу',
        additionalInfoBottomHtml: '<p><b>снизу</b></p>',
        additionalInfoBottomLevel: 'strong',
    };
    const opened = () => {
        const div = fullStepDiv();
        fillStepDescription(div, step);
        fillStepExample(div, step);
        fillAdditionalInfoEditor(div, step);
        ensureStepDescriptionEditor(div);
        return div;
    };

    it('у всех полей один движок, а сохранение без правок ничего не меняет', () => {
        const div = opened();
        expect(div.querySelectorAll('.bookmark-rich-editable').length).toBe(4);
        expect(div._richFields['.step-example'].api.editable.querySelectorAll('li').length).toBe(2);
        expect(readStepDescriptionForSave(div)).toEqual({ description: step.description });
        expect(readStepExampleForSave(div, parse)).toEqual({ example: step.example });
        expect(readStepExample(div)).toEqual({ example: 'Скажите\n- первое\n- второе' });
        const info = readAdditionalInfoEditor(div);
        expect(info).toMatchObject({
            additionalInfoTopText: 'сверху',
            additionalInfoBottomHtml: step.additionalInfoBottomHtml,
            additionalInfoBottomLevel: 'strong',
        });
        expect(info).not.toHaveProperty('additionalInfoTopHtml');
    });

    it('простой список остаётся списком без лишней разметки', () => {
        const div = opened();
        edit(div, '.step-example', '<p>Спросите</p><ul><li>ИНН</li><li>КПП</li></ul>');
        expect(readStepExample(div)).toEqual({ example: 'Спросите\n- ИНН\n- КПП' });
    });

    it('оформление примера и пояснения сохраняется рядом с текстом', () => {
        const div = opened();
        edit(div, '.step-example', '<p>Назовите <b>ИНН</b></p>');
        edit(div, '.step-additional-info-top', '<p><i>важно</i></p>');
        const saved = readStepExampleForSave(div, (t) => t);
        expect(saved.example).toBe('Назовите ИНН');
        expect(saved.exampleHtml).toMatch(/<(b|strong)>ИНН/);
        expect(exampleRichHtml(saved)).toContain('ИНН');
        const info = readAdditionalInfoEditor(div);
        expect(info.additionalInfoTopText).toBe('важно');
        const view = additionalInfoHtml('важно', 'normal', 'top', null, info.additionalInfoTopHtml);
        expect(view).toMatch(/<(i|em)>важно/);
        expect(normalizeAdditionalInfoFields(info)).toEqual(info);
    });

    it('очищенное поле очищается вместе с оформлением', () => {
        const div = opened();
        edit(div, '.step-example', '<p><br></p>');
        edit(div, '.step-additional-info-bottom', '<p><br></p>');
        expect(readStepExampleForSave(div, parse)).toEqual({});
        expect(readAdditionalInfoEditor(div)).not.toHaveProperty('additionalInfoBottomHtml');
    });
});
