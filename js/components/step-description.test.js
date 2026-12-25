// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
    ensureStepDescriptionEditor,
    fillStepDescription,
    hasStepFormatting,
    readStepDescription,
    stepRichHtml,
} from './step-description.js';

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
