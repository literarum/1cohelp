/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import {
    applyCase,
    changeCase,
    nextCase,
    nextListSize,
    parsePt,
    pxToPt,
    readFormat,
    sizeStyle,
    stepSize,
    styleRuns,
    tidyRuns,
} from './rich-text-format.js';
import { insertHtmlAt, normalizePastedHtml } from './rich-text-paste.js';
import { cleanFontName, fontStack, sanitizeBookmarkHtml } from './bookmark-rich-text.js';

const field = (html) => {
    const el = document.createElement('div');
    el.innerHTML = html;
    document.body.replaceChildren(el);
    return el;
};
const all = (el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return r;
};
afterEach(() => document.body.replaceChildren());

describe('кегль и шрифт', () => {
    it('ввод с десятыми, запятой и подписью; пределы', () => {
        expect(['10,5', '10.5 пт', '11', '500', 'abc', '0'].map(parsePt)).toEqual([
            10.5,
            10.5,
            11,
            96,
            null,
            null,
        ]);
        expect(pxToPt(14.67)).toBe(11);
        expect([nextListSize(11, 1), nextListSize(12, -1), nextListSize(80, 1)]).toEqual([
            12, 11, 90,
        ]);
    });
    it('шрифт вставленного текста сохраняется с запасным, опасное и служебное — нет', () => {
        expect(fontStack('"Calibri Light", sans-serif')).toBe('"Calibri Light", sans-serif');
        expect(fontStack('Arial')).toBe('Arial');
        expect(cleanFontName('sans-serif')).toBe('');
        expect(cleanFontName('x;background:url(1)')).toBe('');
        expect(sanitizeBookmarkHtml('<p style="font-size:11pt">а</p>')).toContain('14.67px');
    });
    it('разный кегль в выделении — «разный», а шаг меняет каждый кусок от своего', () => {
        const el = field(
            '<p><span style="font-size:16px">а</span><span style="font-size:32px">б</span></p>',
        );
        expect(readFormat(all(el), el).size).toBeNull();
        styleRuns(all(el), el, stepSize(el, 1));
        expect(
            [...el.querySelectorAll('span')].map((s) => pxToPt(parseFloat(s.style.fontSize))),
        ).toEqual([13, 25]);
    });
    it('стиль ложится только на выделенную часть слова', () => {
        const el = field('<p>абвгд</p>');
        const r = document.createRange();
        r.setStart(el.querySelector('p').firstChild, 1);
        r.setEnd(el.querySelector('p').firstChild, 3);
        const next = styleRuns(r, el, () => sizeStyle(12));
        expect(el.innerHTML).toBe('<p>а<span style="font-size: 16px;">бв</span>гд</p>');
        expect(next.toString()).toBe('бв');
    });
    it('порядок в разметке: вложенные и соседние обёртки сливаются', () => {
        expect(
            tidyRuns(
                '<p><span style="color: red;"><span style="font-size: 12px;">а</span></span><span style="font-size: 12px; color: red;">б</span><span>\u200b</span></p>',
            ),
        ).toBe('<p><span style="font-size: 12px; color: red;">аб</span></p>');
    });
});

describe('регистр', () => {
    it('слово из кусков с разным оформлением считается одним', () => {
        const el = field('<p>пЕРв<b>ое СЛОВО. второе</b></p>');
        applyCase(all(el), el, 'sentence');
        expect(el.innerHTML).toBe('<p>Перв<b>ое слово. Второе</b></p>');
    });
    it('круг Shift+F3', () => {
        expect([nextCase('слово'), nextCase('СЛОВО'), nextCase('Слово')]).toEqual([
            'sentence',
            'lower',
            'upper',
        ]);
        expect(changeCase('иван-да марья', 'title')).toBe('Иван-да Марья');
    });
});

describe('вставка', () => {
    const WORD = `<html><head><style>@list l0:level1 {mso-level-number-format:bullet;} @list l0:level2 {mso-level-text:"%2.";}</style></head><body>
<h1>Тема</h1><p class=MsoNormal style="font-size:11.0pt;font-family:Calibri;color:black">Текст</p>
<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">· </span>Раз</p>
<p style="mso-list:l0 level2 lfo1"><span style="mso-list:Ignore">1. </span>Внутри</p>
<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">· </span>Два</p></body></html>`;
    it('Word: списки настоящие и вложенные, маркеры убраны, кегль на тексте, чёрный — авто', () => {
        const out = normalizePastedHtml(WORD).replace(/\s*\n\s*/g, '');
        expect(out).toContain('<ul><li>Раз<ol><li>Внутри</li></ol></li><li>Два</li></ul>');
        expect(out).toContain('<h2>Тема</h2>');
        expect(out).toMatch(/<p><span style="[^"]*14\.67px[^"]*">Текст<\/span><\/p>/);
        expect(out).not.toContain('color');
    });
    it('«Как в документе»: остаётся только смысловое оформление', () => {
        const out = normalizePastedHtml(
            '<p style="font-size:20px;color:red"><span style="font-weight:700">Важно</span> текст</p>',
            'merge',
        );
        expect(out).toBe('<p><span style="font-weight: bold;">Важно</span> текст</p>');
    });
    it('блоки встают между половинами абзаца, пункты — в список', () => {
        const el = field('<p>началоконец</p><ul><li>один</li></ul>');
        const r = document.createRange();
        r.setStart(el.querySelector('p').firstChild, 6);
        r.collapse(true);
        insertHtmlAt(r, el, '<h2>Тема</h2><p>текст</p>');
        expect(el.innerHTML).toContain('<p>начало</p><h2>Тема</h2><p>текст</p><p>конец</p>');
        const li = document.createRange();
        li.setStart(el.querySelector('li').firstChild, 4);
        li.collapse(true);
        insertHtmlAt(li, el, '<ul><li>два</li><li>три</li></ul>');
        expect(el.querySelectorAll('ul > li')).toHaveLength(3);
        expect(el.querySelectorAll('ul ul')).toHaveLength(0);
    });
});
