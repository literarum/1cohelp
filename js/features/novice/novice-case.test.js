import { describe, it, expect } from 'vitest';
import { readCase, caseAsks, caseSummary, errorTextOf } from './novice-case.js';
import {
    diagnose,
    checklistFor,
    askKnown,
    articleQuestions,
    missingFacts,
} from './novice-diagnosis.js';
import { interview } from './novice-interview.js';

/** Равномерная априорная оценка тем — модель тем в этих тестах не нужна. */
const prior = (ids = ['fns', 'sfr', 'send', 'sign', 'edo', 'claims', 'errors']) =>
    ids.map((id) => ({ id, label: id, p: 1 / ids.length }));

const asksOf = (notes, topic) => caseAsks(readCase(notes), topic).map((a) => a.id);

describe('карточка случая: что уже известно из заметок', () => {
    it('ЕФС-1 — СФР по каналу бывш. ПФР, СЭДО и больничные — бывш. ФСС', () => {
        expect(readCase('Клиент: не уходит ЕФС-1 за март, отклонён').agency).toBe('pfr');
        expect(readCase('не приходят запросы из СЭДО по больничному').agency).toBe('fss');
        expect(readCase('отчёт в налоговую, декларация НДС не отправляется').agency).toBe('fns');
    });

    it('ошибка уже записана — не просим текст ошибки', () => {
        const notes =
            'ЕФС-1 за март отклонён, ошибка: «СНИЛС застрахованного лица не найден в базе»';
        const c = readCase(notes);
        expect(c.errorText).toMatch(/СНИЛС/);
        expect(asksOf(notes, 'sfr')).not.toContain('errtext');
        expect(askKnown('Уточните текст ошибки', c)).toBe(true);
        expect(caseSummary(c).map(([k]) => k)).toContain('Текст ошибки');
    });

    it('ошибка упомянута без текста — просим текст', () => {
        expect(asksOf('при отправке декларации в ФНС выдаёт ошибку', 'send')).toContain('errtext');
    });

    it('СЭДО и больничные: не спрашиваем «какой отчёт и за какой период»', () => {
        const ids = asksOf('не приходят запросы из СЭДО по больничному листу', 'sfr');
        expect(ids).not.toContain('period');
        expect(ids).not.toContain('report');
    });

    it('известное по заметкам не уточняется ещё раз', () => {
        expect(missingFacts('ИНН 7700000000, отчёт за 3 кв 2026', 'send')).toEqual([]);
    });
});

describe('диагностика: ПФР и ФСС — разные направления', () => {
    it('ЕФС-1: чек-лист бывш. ПФР, без пунктов СЭДО', () => {
        const dx = diagnose(prior(), 'ЕФС-1 за март отклонён, ошибка в СНИЛС сотрудника', {});
        const sfr = dx.posterior.find((x) => x.id === 'sfr');
        expect(sfr.channel).toBe('pfr');
        expect(sfr.label).toMatch(/ПФР/);
        const list = checklistFor(sfr, dx.case).join(' ');
        expect(list).toMatch(/ЕФС/);
        expect(list).not.toMatch(/СЭДО/);
    });

    it('СЭДО: чек-лист бывш. ФСС, без пунктов ЕФС-1', () => {
        const dx = diagnose(prior(), 'не приходят запросы из СЭДО по больничному', {});
        const sfr = dx.posterior.find((x) => x.id === 'sfr');
        expect(sfr.channel).toBe('fss');
        const list = checklistFor(sfr, dx.case).join(' ');
        expect(list).toMatch(/СЭДО/);
        // Действия по каналу бывш. ПФР не предлагаются (есть лишь пометка, что ЕФС-1 — туда).
        expect(list).not.toMatch(/000-000-000000|протокол проверки СФР|ДСВ-3/);
    });

    it('общая тема «Отправка»: чек-лист ведомства из заметок, без уже известного', () => {
        const dx = diagnose(
            prior(),
            'ЕФС-1 за март отклонён, ошибка: «СНИЛС застрахованного лица не найден»',
            {},
        );
        const list = checklistFor({ id: 'send' }, dx.case).join(' ');
        expect(list).toMatch(/000-000-000000/);
        expect(list).not.toMatch(/какой отч[её]т|Уточните форму|текст ошибки|СЭДО/);
    });

    it('ФНС: в чек-листе нет пунктов СФР', () => {
        const dx = diagnose(prior(), 'декларация в ФНС не отправляется, ошибка', {});
        const top = { ...dx.posterior.find((x) => x.id === 'fns') };
        expect(checklistFor(top, dx.case).join(' ')).not.toMatch(/СФР|ЕФС|СЭДО/);
    });

    it('ведомство и цель понятны из заметок — диагностика их не спрашивает', () => {
        const dx = diagnose(prior(), 'ЕФС-1 не отправляется, ошибка «Сертификат не найден»', {});
        const { next } = interview({ kase: dx.case });
        expect(['agency', 'symptom', 'errtext']).not.toContain(next?.id);
    });
});

describe('вопросы из статей базы', () => {
    it('фразы из писем в ведомство и хвост нумерации не становятся вопросами клиенту', () => {
        const text = [
            'Подскажите, было ли наше заявление от 7 апреля обработано вами?',
            'Уточните у клиента, какой криптопровайдер установлен? 2.',
        ].join('\n');
        expect(articleQuestions(text, 3)).toEqual([
            'Уточните у клиента, какой криптопровайдер установлен?',
        ]);
    });

    it('вопрос, ответ на который уже в заметках, не задаётся', () => {
        const c = readCase('ИНН 7700000000, декларация за 3 квартал 2026 не уходит в ФНС');
        expect(askKnown('Уточните ИНН организации', c)).toBe(true);
        expect(askKnown('Уточните, за какой период отчёт', c)).toBe(true);
        expect(askKnown('Уточните, какой криптопровайдер установлен', c)).toBe(false);
    });

    it('текст ошибки берётся из заметок', () => {
        expect(errorTextOf('пишет: «Не удалось построить цепочку сертификатов»')).toMatch(
            /цепочку/,
        );
    });
});

describe('предыстория и текущее действие', () => {
    it('продление в прошлом — предыстория: клиент отправляет отчёт, сертификат сменился', () => {
        const c = readCase(
            'Не может отправить ЕФС-1 в СФР, ошибка «Сертификат подписи недействителен». Сертификат продлевали на прошлой неделе.',
        );
        expect(c.stage).toBe('send');
        expect(c.cert).toBe('changed');
    });

    it('просьба продлить — по-прежнему продление', () => {
        expect(readCase('Нужно продлить сертификат, заканчивается через неделю').stage).toBe(
            'renew',
        );
    });
});

// Три сценария из аудита PR №21: меньше вопросов полезно, только когда не пропадают нужные.
describe('карточка: предыстория, названия в кавычках, даты звонков', () => {
    it('ЕФС-1 уже принят, а проблема — больничный в СЭДО: канал бывш. ФСС', () => {
        const c = readCase('ЕФС-1 уже принят, сейчас проблема с больничным в СЭДО — не приходит ЭЛН');
        expect(c.agency).toBe('fss');
        expect(c.channel).toBe('fss');
        expect(c.doc.id).toBe('eln');
        expect(c.resolvedDocs).toEqual(['ЕФС-1']);
        expect(caseSummary(c).join(' ')).not.toMatch(/ПФР/);
        expect(caseSummary(c)).toContainEqual(['Уже в порядке', 'ЕФС-1']);
    });

    it('принятый документ рядом с непринятым не решает; один документ «сдан, но висит» — решает', () => {
        expect(readCase('ЕФС-1 принят, СЗВ-ТД не уходит, ошибка').doc.id).toBe('szv');
        expect(readCase('РСВ принят, ЕФС-1 не принят — отказ').doc.id).toBe('efs1');
        const one = readCase('ЕФС-1 сдан, но статус не меняется');
        expect(one.doc.id).toBe('efs1');
        expect(one.resolvedDocs).toEqual([]);
    });

    it('название организации в кавычках — не текст ошибки, текст ошибки спрашивается', () => {
        const c = readCase('ООО «Северный ветер» не может отправить декларацию по НДС, ошибка при отправке');
        expect(c.errorText).toBeNull();
        expect(caseAsks(c).map((a) => a.id)).toContain('errtext');
        expect(errorTextOf('клиент «Альфа Строй Сервис», ошибка при отправке')).toBeNull();
        // Сообщение в кавычках после названия по-прежнему находится.
        expect(errorTextOf('АО «Сбербанк-АСТ» пишет «Не удалось расшифровать сообщение»')).toBe(
            'Не удалось расшифровать сообщение',
        );
        expect(errorTextOf('выходит ошибка «Ключевой носитель не обнаружен»')).toBe(
            'Ключевой носитель не обнаружен',
        );
    });

    it('дата прошлого звонка — не отчётный период, вопрос о периоде остаётся', () => {
        for (const notes of [
            'клиент звонил 15 марта, не может отправить 6-НДФЛ, выходит ошибка',
            'прошлый звонок 12.02.2025, сейчас не отправляется 6-НДФЛ',
            'в марте уже звонили, не уходит 6-НДФЛ',
        ]) {
            const c = readCase(notes);
            expect(c.period, notes).toBe(false);
            expect(c.date, notes).toBe(true);
            expect(caseAsks(c).map((a) => a.id), notes).toContain('period');
        }
        // Настоящий период по-прежнему понимается.
        for (const notes of ['6-НДФЛ за март не уходит', '6-НДФЛ за 2024 год', '6-НДФЛ 4 квартал'])
            expect(readCase(notes).period, notes).toBe(true);
    });
});
