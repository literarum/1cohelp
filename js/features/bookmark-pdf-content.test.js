/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { bookmarkContentBlocks, referencedShotIds, parseCssColor } from './bookmark-pdf-content.js';

describe('разбор описания закладки для PDF', () => {
    const html =
        '<p>Начало <b>жирно</b> и <a href="https://1c.ru">ссылка</a>.</p>' +
        '<figure data-shot="5" data-width="75"><figcaption>Подпись</figcaption></figure>' +
        '<p>Между</p>' +
        '<figure data-shot="7" data-align="row" data-width="50"></figure><p><br></p>' +
        '<figure data-shot="6" data-align="row" data-width="50" data-rotate="90"></figure>' +
        '<h2>Раздел</h2><ul><li>Раз<ul><li>Вложенный</li></ul></li></ul><ol start="3"><li>Три</li></ol>' +
        '<blockquote>Цитата</blockquote><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>' +
        '<pre>a\n    b</pre><hr><p style="text-align:center"><span style="color: rgb(255,255,255)">белый</span></p>';

    it('изображения остаются на своих местах в тексте, «рядом» — одной строкой', () => {
        const blocks = bookmarkContentBlocks({ descriptionHtml: html });
        expect(blocks.map((b) => b.type)).toEqual([
            'paragraph',
            'figures',
            'paragraph',
            'figures',
            'heading',
            'list',
            'list',
            'quote',
            'table',
            'code',
            'hr',
            'paragraph',
        ]);
        expect(blocks[1].items[0]).toMatchObject({ shot: 5, width: 75, caption: 'Подпись' });
        expect(blocks[3].items.map((f) => [f.shot, f.align, f.rotate])).toEqual([
            [7, 'row', 0],
            [6, 'row', 90],
        ]);
        expect(referencedShotIds(blocks)).toEqual([5, 7, 6]);
    });

    it('оформление, ссылки, списки, таблицы и код сохраняются', () => {
        const blocks = bookmarkContentBlocks({ descriptionHtml: html });
        const runs = blocks[0].runs;
        expect(runs.find((r) => r.text === 'жирно')).toMatchObject({ bold: true });
        expect(runs.find((r) => r.text === 'ссылка')).toMatchObject({ href: 'https://1c.ru' });
        expect(blocks[5].items.map((i) => [i.runs[0].text, i.depth])).toEqual([
            ['Раз', 0],
            ['Вложенный', 1],
        ]);
        expect(blocks[6].items[0].marker).toBe('3.');
        expect(blocks[8].rows[0].header).toBe(true);
        expect(blocks[9].text).toBe('a\n    b');
        // Белый текст из тёмной темы на бумаге не теряется: цвет сбрасывается.
        expect(blocks[11]).toMatchObject({ align: 'center' });
        expect(blocks[11].runs[0].color).toBeFalsy();
    });

    it('простой текст: абзацы, переносы строк и ссылки', () => {
        const blocks = bookmarkContentBlocks({
            description: 'Первый https://example.com/a\nвторая строка\n\nВторой абзац',
        });
        expect(blocks).toHaveLength(2);
        expect(blocks[0].runs.some((r) => r.href === 'https://example.com/a')).toBe(true);
        expect(blocks[0].runs.some((r) => r.br)).toBe(true);
    });

    it('цвета CSS', () => {
        expect(parseCssColor('#fff')).toEqual([1, 1, 1]);
        expect(parseCssColor('rgba(0, 0, 0, 0)')).toBeNull();
        expect(parseCssColor('rgb(255, 0, 0)')).toEqual([1, 0, 0]);
    });

    it('размер шрифта и отступ в начале строки доходят до PDF', () => {
        const [p] = bookmarkContentBlocks({
            descriptionHtml: '<p><span style="font-size: 24px">Крупно</span> <span style="font-size:16px">обычно</span></p>',
        });
        expect(p.runs.filter((r) => r.text.trim()).map((r) => r.scale)).toEqual([1.5, undefined]);
        const [plain] = bookmarkContentBlocks({ description: 'Раз\n    два' });
        expect(plain.runs.filter((r) => r.text).map((r) => [r.text, r.pad])).toEqual([
            ['Раз', undefined],
            ['два', 4],
        ]);
    });
});
