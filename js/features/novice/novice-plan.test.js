import { describe, it, expect } from 'vitest';
import { readCase } from './novice-case.js';
import {
    caseSteps,
    caseChecklist,
    itemApplies,
    splitSteps,
    CAUSE_STEP_MIN,
} from './novice-diagnosis.js';

// Все обращения и решения здесь вымышлены.
const texts = (list) => list.map((x) => x.text);
const plan = (notes, topicId, causes = []) =>
    caseChecklist({ id: topicId, p: 0.9 }, readCase(notes), { causes });

describe('план по обращению: шаги из фактов в заметках', () => {
    it('истёкший сертификат даёт шаги о перевыпуске, а не общий список темы', () => {
        const steps = texts(caseSteps(readCase('при отправке декларации ошибка — серт истек')));
        expect(steps[0]).toMatch(/Сертификат истёк/);
        expect(steps.join(' ')).not.toMatch(/КПП/);
    });

    it('«перевыпустили серт» — уже сделано: выбрать новый, а не «скоро истекает»', () => {
        const steps = texts(
            caseSteps(readCase('перевыпустили серт, теперь не может отправить отчёт')),
        );
        expect(steps.join(' ')).toMatch(/перевыпустили/);
        expect(steps.join(' ')).not.toMatch(/скоро истекает/);
    });

    it('квитанция о приёме — только к пришедшему требованию', () => {
        const got = texts(caseSteps(readCase('пришло требование из налоговой, что делать')));
        expect(got.join(' ')).toMatch(/квитанция о приёме требования/);
        for (const notes of [
            'не уходит ответ на требование',
            'сдали декларацию, не приходит требование',
            'увидели уведомление о требовании, но в программе его нет',
        ])
            expect(texts(caseSteps(readCase(notes))).join(' ')).not.toMatch(/квитанция о приёме/);
    });

    it('статус давно не меняется — обновить статусы и передать идентификатор', () => {
        const steps = texts(caseSteps(readCase('отправили отчёт вчера, статус не меняется')));
        expect(steps.join(' ')).toMatch(/Статус давно не меняется/);
    });
});

describe('план по обращению: пункты темы проходят проверку применимости', () => {
    it('пункты о подключении — только когда речь о подключении, оплате или доступе', () => {
        const t = 'Уточните ИНН организации, для которой нужно подключение или продление.';
        expect(itemApplies(t, readCase('нужно подключить нового сотрудника'))).toBe(true);
        expect(itemApplies(t, readCase('ошибка в заявлении о возмещении выплаты'))).toBe(false);
    });

    it('справка о каналах (РСВ, травматизм) — только когда о них речь', () => {
        const t = 'РСВ сдаётся в ФНС, а сведения о травматизме — в ЕФС-1.';
        expect(itemApplies(t, readCase('пришёл запрос из фонда по старым сведениям'))).toBe(false);
        expect(itemApplies(t, readCase('куда сдавать сведения о травматизме'))).toBe(true);
    });

    it('пункты СЭДО не выпадают на вопрос о форме доверенности', () => {
        const got = texts(plan('при формировании доверенности для фонда не видно поля', 'fss'));
        expect(got.join(' ')).not.toMatch(/Найдите сообщение в СЭДО/);
    });

    it('повтор шага плана другими словами не добавляется', () => {
        const got = texts(
            plan('отчёт отправлен давно, до сих пор нет результата обработки', 'send'),
        );
        const periods = got.filter((t) => /период/.test(t));
        expect(periods.length).toBeLessThanOrEqual(1);
    });
});

describe('план по обращению: решения из базы знаний', () => {
    const cause = (over) => ({
        id: 'c1',
        score: 0.9,
        symptom: 'Ошибка «Файл повреждён при обмене»',
        why: ['слова симптома'],
        actions: ['Проверьте вложения на нулевой размер 2. Переотправьте документ'],
        ...over,
    });

    it('уверенное решение идёт в план отдельными шагами со ссылкой на источник', () => {
        const got = plan('при отправке ошибка файл повреждён при обмене', 'errors', [cause()]);
        const fromBase = got.filter((x) => x.kind === 'cause');
        expect(texts(fromBase)).toEqual([
            'Проверьте вложения на нулевой размер',
            'Переотправьте документ',
        ]);
        expect(fromBase[0].src).toMatch(/решение из базы/);
        // Ошибку уже узнали — просить прочитать её дословно незачем.
        expect(texts(got).join(' ')).not.toMatch(/текст ошибки дословно/);
    });

    it('слабое совпадение и «симптом»-вопрос из чата в план не идут', () => {
        const weak = cause({ score: CAUSE_STEP_MIN - 0.1 });
        const question = cause({ symptom: 'как настроить обмен во фреше?' });
        const got = plan('при отправке ошибка', 'errors', [weak, question]);
        expect(got.some((x) => x.kind === 'cause')).toBe(false);
    });

    it('совпадение по тексту ошибки уверенное при любом балле', () => {
        const exact = cause({ score: 0.5, why: ['текст ошибки'] });
        const got = plan('ошибка: файл повреждён при обмене', 'errors', [exact]);
        expect(got.some((x) => x.kind === 'cause')).toBe(true);
    });

    it('слитые шаги статьи делятся по номерам', () => {
        expect(splitSteps(['Откройте настройки 2. Нажмите «Проверить» 3) Перезапустите'])).toEqual([
            'Откройте настройки',
            'Нажмите «Проверить»',
            'Перезапустите',
        ]);
    });
});
