'use strict';

/**
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest';
import { extractPdfContent } from './export.js';

describe('extractPdfContent', () => {
    it('includes data-URL images from bookmark-style .export-pdf-image-container', () => {
        const root = document.createElement('div');
        root.innerHTML = `
      <h1>Title</h1>
      <div class="bookmark-screenshots">
        <div class="export-pdf-image-container">
          <img alt="" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" />
        </div>
      </div>
    `;

        const blocks = extractPdfContent(root);
        const withImages = blocks.filter((b) => b.type === 'block' && b.images?.length);
        expect(withImages.length).toBe(1);
        expect(withImages[0].images[0]).toMatch(/^data:image\/png;/);
    });

    it('still collects images inside .algorithm-step without duplicate blocks from inner container', () => {
        const root = document.createElement('div');
        const step = document.createElement('div');
        step.className = 'algorithm-step';
        const h = document.createElement('h4');
        h.textContent = 'Шаг 1';
        step.appendChild(h);
        const container = document.createElement('div');
        container.className = 'export-pdf-image-container';
        const img = document.createElement('img');
        img.src =
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        container.appendChild(img);
        step.appendChild(container);
        root.appendChild(step);

        const blocks = extractPdfContent(root);
        const imageBlocks = blocks.filter((b) => b.type === 'block' && b.images?.length);
        expect(imageBlocks.length).toBe(1);
        expect(imageBlocks[0].images.length).toBe(1);
    });
});

describe('оформленное описание шага в PDF', () => {
    it('абзацы, списки и начертания не склеиваются', () => {
        const root = document.createElement('div');
        root.innerHTML = `<div class="algorithm-step"><h3>Шаг</h3><div>Над шагом</div>
            <div class="rich-text-view"><p>обычный <strong>жирный</strong></p><ul><li>первый</li><li>второй</li></ul></div>
            <div>Под шагом</div></div>`;
        const blocks = extractPdfContent(root);
        expect(blocks.map((b) => b.type)).toEqual(['heading', 'block', 'rich', 'block']);
        const [p, a, b] = blocks[2].lines;
        expect(p.runs.map((r) => [r.text, !!r.bold])).toEqual([
            ['обычный ', false],
            ['жирный', true],
        ]);
        expect([a.marker, a.runs[0].text, b.runs[0].text]).toEqual(['•', 'первый', 'второй']);
    });

    it('соседние блоки шага — отдельные строки, угловые скобки остаются текстом', () => {
        const root = document.createElement('div');
        root.innerHTML =
            '<div class="algorithm-step copyable-step-active"><h3>Шаг</h3><p>Уточните ИНН.</p><p>Пример:</p><ul><li>один</li><li>два &lt;Модуль&gt;</li></ul></div>';
        const [heading, body] = extractPdfContent(root);
        expect(heading.text).toBe('Шаг');
        expect(body.text).toBe('Уточните ИНН.\nПример:\n• один\n• два <Модуль>');
    });

    it('не склеивает строки: <br>, <div>, <pre>; оформленный текст и таблицы — построчно', () => {
        const root = document.createElement('div');
        root.innerHTML =
            '<p>Раз<br>два</p><pre>три<br>четыре</pre><ul><li>пункт<br>дальше</li></ul>' +
            '<div class="rich-text-view"><div>Строка <b>жирная</b></div><div>вторая</div>' +
            '<table><tr><th>А</th><th>Б</th></tr><tr><td>1</td><td>2</td></tr></table></div>';
        const blocks = extractPdfContent(root);
        const plain = blocks.filter((b) => b.type !== 'rich').map((b) => b.text);
        expect(plain.join('|')).toMatch(/Раз\nдва.*три\nчетыре.*пункт\nдальше/s);
        const lines = blocks
            .find((b) => b.type === 'rich')
            .lines.map((l) => l.runs.map((r) => r.text).join(''));
        expect(lines).toEqual(['Строка жирная', 'вторая', 'А | Б', '1 | 2']);
    });
});
