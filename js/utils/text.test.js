import { describe, expect, it } from 'vitest';
import {
    decodeEntities,
    editDistance,
    escapeHtml,
    escapeRegExp,
    fold,
    foldKey,
    htmlToLine,
    htmlToLines,
    sentences,
    stripTags,
} from './text.js';

describe('экранирование', () => {
    it('значение с кавычками не выходит из атрибута', () => {
        const box = document.createElement('div');
        const name = `ООО "Ромашка" <i>&amp;' onclick="x()`;
        box.innerHTML = `<b title="${escapeHtml(name)}" class='${escapeHtml(name)}'>${escapeHtml(name)}</b>`;
        const b = box.firstElementChild;
        expect(b.title).toBe(name);
        expect(b.className).toBe(name);
        expect(b.textContent).toBe(name);
        expect(b.hasAttribute('onclick')).toBe(false);
    });
    it('пустое — пустая строка, число — число', () => {
        expect([escapeHtml(null), escapeHtml(undefined), escapeHtml(0)]).toEqual(['', '', '0']);
    });
    it('escapeRegExp', () => {
        expect(new RegExp(`^${escapeRegExp('1С (8.3)?')}$`).test('1С (8.3)?')).toBe(true);
    });
});

describe('HTML → текст', () => {
    it('сущности раскрываются один раз', () => {
        expect(decodeEntities('&laquo;Отчёт&raquo;&nbsp;&#8212; &#x41; &amp;lt; &foo;')).toBe(
            '«Отчёт» — A &lt; &foo;',
        );
        expect(decodeEntities('&#0; &#99999999;')).toBe('&#0; &#99999999;');
    });
    it('теги, стили и комментарии убираются, обычный текст остаётся', () => {
        expect(
            htmlToLine('<style>p{}</style><p>Раз</p><!-- нет --><p>два&nbsp;<b>три</b></p>'),
        ).toBe('Раз два три');
        expect(htmlToLine('5 < 10 и 12 > 3, поле <ИНН>, почта <a.b@site.example>')).toBe(
            '5 < 10 и 12 > 3, поле <ИНН>, почта <a.b@site.example>',
        );
        expect(stripTags('<a href="mailto:x@y.example">Пишите</a>', '')).toBe('Пишите');
    });
    it('не строка — пусто', () => {
        expect([htmlToLine({}), htmlToLine(null), htmlToLines(5)]).toEqual(['', '', '']);
    });
    it('htmlToLines сохраняет строки', () => {
        expect(htmlToLines('<p>Раз  два</p><ul><li>а</li><li>б</li></ul>в<br/>г')).toBe(
            'Раз два\nа\nб\n\nв\nг',
        );
    });
});

describe('сравнение', () => {
    it('ё, регистр, составные буквы, ударение и невидимые знаки', () => {
        expect(fold('Подпи\u0301сан Е\u0308ж и И\u0306од, серти\u00adфи\u200bкат')).toBe(
            'подписан еж и йод, сертификат',
        );
        expect(foldKey('  Счёт \n\u00a0 Фактура ')).toBe('счет фактура');
        expect(fold(null)).toBe('');
    });
    it('editDistance', () => {
        expect(editDistance('отчет', 'отчет')).toBe(0);
        expect(editDistance('отчет', 'очтет')).toBe(1);
        expect(editDistance('подпись', 'подпсь')).toBe(1);
        expect(editDistance('подпись', 'налог', 2)).toBe(3);
    });
});

describe('предложения', () => {
    it('сокращения не обрывают предложение', () => {
        expect(
            sentences('Укажите рег. номер СФР (бывш. ФСС). См. п. 3 ст. 88 НК. Затем отправьте.'),
        ).toEqual([
            'Укажите рег. номер СФР (бывш. ФСС).',
            'См. п. 3 ст. 88 НК.',
            'Затем отправьте.',
        ]);
    });
    it('единица измерения может закончить предложение', () => {
        expect(sentences('Штраф 5 тыс. руб. Оплатите до 10 мая 2026 г. включительно.')).toEqual([
            'Штраф 5 тыс. руб.',
            'Оплатите до 10 мая 2026 г. включительно.',
        ]);
    });
    it('строки и знаки препинания', () => {
        expect(sentences('Готово!\nЧто дальше? Проверьте ст.\nОтчёт\n---')).toEqual([
            'Готово!',
            'Что дальше?',
            'Проверьте ст.',
            'Отчёт',
        ]);
    });
});
