/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import {
    resolveAdditionalInfo,
    buildAdditionalInfoFields,
    normalizeAdditionalInfoFields,
    additionalInfoHtml,
    additionalInfoEditorHtml,
    fillAdditionalInfoEditor,
    readAdditionalInfoEditor,
    additionalInfoPlainParts,
} from './step-additional-info.js';

describe('доп. информация шага: два поля и уровни заметности', () => {
    it('старый формат «вверху и внизу» — тот же текст в обоих местах (как раньше)', () => {
        const r = resolveAdditionalInfo({ additionalInfoText: 'X', additionalInfoShowTop: true, additionalInfoShowBottom: true });
        expect(r.top.text).toBe('X');
        expect(r.bottom.text).toBe('X');
        expect(r.top.level).toBe('normal');
    });

    it('старый формат без отметки позиции — текст не теряется, показывается под шагом', () => {
        const r = resolveAdditionalInfo({ additionalInfoText: 'забыли галку', additionalInfoShowTop: false, additionalInfoShowBottom: false });
        expect(r.top.text).toBe('');
        expect(r.bottom.text).toBe('забыли галку');
    });

    it('новый формат: разные тексты сверху и снизу, без дублирования', () => {
        const f = buildAdditionalInfoFields({ topText: 'Верх', bottomText: 'Низ', topLevel: 'strong', bottomLevel: 'subtle' });
        const r = resolveAdditionalInfo(f);
        expect(r).toEqual({ top: { text: 'Верх', level: 'strong' }, bottom: { text: 'Низ', level: 'subtle' } });
    });

    it('очищенное поле в новом формате не воскрешает старый текст', () => {
        const step = { additionalInfoText: 'старое', additionalInfoShowTop: true, additionalInfoTopText: '', additionalInfoBottomText: '' };
        const r = resolveAdditionalInfo(step);
        expect(r.top.text).toBe('');
        expect(r.bottom.text).toBe('');
    });

    it('зеркало старых полей для прежних версий приложения', () => {
        expect(buildAdditionalInfoFields({ bottomText: 'Низ' })).toMatchObject({ additionalInfoText: 'Низ', additionalInfoShowTop: false, additionalInfoShowBottom: true });
        expect(buildAdditionalInfoFields({ topText: 'Верх', bottomText: 'Низ' })).toMatchObject({ additionalInfoText: 'Верх', additionalInfoShowTop: true, additionalInfoShowBottom: false });
    });

    it('неизвестный уровень → «Заметно»', () => {
        expect(normalizeAdditionalInfoFields({ additionalInfoTopText: 'a', additionalInfoTopLevel: 'mega' }).additionalInfoTopLevel).toBe('normal');
    });

    it('нормализация идемпотентна (для проверки несохранённых изменений)', () => {
        const once = normalizeAdditionalInfoFields({ additionalInfoText: 'X', additionalInfoShowBottom: true });
        expect(normalizeAdditionalInfoFields(once)).toEqual(once);
    });

    it('разметка: уровень в классе, «Важно» — с ролью note и текстом для экранных читалок; экранирование', () => {
        const h = additionalInfoHtml('<b>x</b>', 'strong', 'top');
        expect(h).toContain('step-addinfo--strong');
        expect(h).toContain('additional-info-top');
        expect(h).toContain('role="note"');
        expect(h).toContain('Важно: ');
        expect(h).toContain('&lt;b&gt;');
        expect(additionalInfoHtml('y', 'subtle', 'bottom')).not.toContain('role="note"');
    });

    it('поиск видит оба текста, одинаковые — один раз', () => {
        expect(additionalInfoPlainParts(buildAdditionalInfoFields({ topText: 'a', bottomText: 'b' }))).toEqual(['a', 'b']);
        expect(additionalInfoPlainParts({ additionalInfoText: 'X', additionalInfoShowTop: true, additionalInfoShowBottom: true })).toEqual(['X']);
    });

    it('редактор: заполнение и чтение туда-обратно', () => {
        const div = document.createElement('div');
        div.innerHTML = additionalInfoEditorHtml('cls');
        fillAdditionalInfoEditor(div, buildAdditionalInfoFields({ topText: 'Верх', bottomText: 'Низ', topLevel: 'strong', bottomLevel: 'subtle' }));
        expect(div.querySelector('.step-additional-info-top').value).toBe('Верх');
        const back = readAdditionalInfoEditor(div);
        expect(back).toMatchObject({ additionalInfoTopText: 'Верх', additionalInfoTopLevel: 'strong', additionalInfoBottomText: 'Низ', additionalInfoBottomLevel: 'subtle' });
    });

    it('редактор: две формы шагов не делят одну группу переключателей', () => {
        const a = document.createElement('div');
        const b = document.createElement('div');
        a.innerHTML = additionalInfoEditorHtml('');
        b.innerHTML = additionalInfoEditorHtml('');
        const na = a.querySelector('.step-additional-info-top-level').name;
        const nb = b.querySelector('.step-additional-info-top-level').name;
        expect(na).not.toBe(nb);
    });
});
