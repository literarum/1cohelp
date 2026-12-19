import { describe, expect, it } from 'vitest';
import { applicability } from './novice-applicability.js';
import { readContext } from './novice-context.js';
import { caseFacets, facetsOf, materialFacets } from './novice-facets.js';
import { learnAbbreviationSenses, expandSlang } from './novice-slang.js';
import { currentProblem, readTimeline, resolvedParts } from './novice-temporal.js';
import { learnTerms, termMatches, termIndex, termsIn, termRelations } from './novice-terminology.js';

describe('многомерная классификация', () => {
    it('одно обращение — несколько независимых измерений', () => {
        const f = facetsOf('ЕФС-1 подписывается, но при отправке появляется ошибка 401');
        expect([...f.doc]).toContain('efs1');
        expect([...f.agency]).toContain('pfr');
        expect([...f.stage]).toContain('send');
        expect([...f.symptom]).toContain('error');
        expect([...f.codes]).toContain('401');
    });

    it('«Требования СФР» — не требование ФНС', () => {
        const f = facetsOf('Требования и уведомления СФР (бывш. ФСС)');
        expect(f.doc.has('claim')).toBe(false);
        expect(f.agency.has('fss')).toBe(true);
    });

    it('принятый документ не определяет текущую проблему', () => {
        const f = caseFacets('ЕФС-1 уже принят, сейчас проблема с больничным в СЭДО');
        expect([...f.agency]).toEqual(['fss']);
        expect(f.doc.has('eln')).toBe(true);
        expect(f.doc.has('efs1')).toBe(false);
    });

    it('направление: прямо названное действие главнее вида документа', () => {
        expect(caseFacets('отправляла ответ на входящий запрос, статус не меняется').direction).toBe(
            'out',
        );
        expect(caseFacets('не видят извещения от СФР').direction).toBe('in');
    });
});

describe('применимость материала', () => {
    const kase = caseFacets('Не уходит ЕФС-1 в СФР, ошибка при отправке');
    it('другое ведомство — жёсткое противоречие, никакое сходство его не перекрывает', () => {
        const ap = applicability(
            kase,
            materialFacets({ title: 'Ошибка отправки 6-НДФЛ в ФНС', text: 'Отправка отчёта в ФНС…' }),
        );
        expect(ap.conflict).toBe(true);
        expect(ap.factor).toBeLessThan(0.5);
        expect(ap.reasons).toContain('другое ведомство');
    });
    it('тот же документ — выше, общий материал — без изменений', () => {
        const same = applicability(kase, materialFacets({ title: 'Ошибки отправки ЕФС-1', text: '' }));
        expect(same.factor).toBeGreaterThan(1);
        const general = applicability(
            kase,
            materialFacets({ title: 'Как перезагрузить компьютер', text: 'Нажмите «Пуск».' }),
        );
        expect(general.factor).toBe(1);
    });
    it('отправка ↔ получение — мягкое противоречие', () => {
        const ap = applicability(
            caseFacets('Не получается отправить отчёт в ФНС'),
            materialFacets({ title: 'Не приходят входящие документы из ФНС', text: '' }),
        );
        expect(ap.factor).toBeLessThan(1);
        expect(ap.conflict).toBe(false);
    });
    it('совпадение кода ошибки — сильный признак', () => {
        const ap = applicability(
            caseFacets('При подписании ошибка 0x80090016'),
            materialFacets({ title: 'Ошибка 0x80090016 при подписании', text: '' }),
        );
        expect(ap.matches).toContain('тот же код ошибки');
        expect(ap.factor).toBeGreaterThan(1.2);
    });
    it('строгость измерения, выученная по отзывам, усиливает штраф', () => {
        const m = materialFacets({ title: 'Ошибка отправки 6-НДФЛ в ФНС', text: '' });
        const plain = applicability(kase, m);
        const strict = applicability(kase, m, { strict: { agency: 1 } });
        expect(strict.factor).toBeLessThan(plain.factor);
    });
});

describe('временной контекст и смысловые противопоставления', () => {
    it('вчера не подписывал, сегодня подписывает — решённая предыстория', () => {
        const tl = readTimeline('Вчера не подписывал отчёт, сегодня подписывает, но не отправляет');
        expect(resolvedParts(tl).size).toBe(2);
        const cp = currentProblem('Вчера не подписывал отчёт, сегодня подписывает, но не отправляет');
        expect(cp.text).toMatch(/не отправляет/);
        expect(cp.text).not.toMatch(/подписыва/);
    });
    it('проблема без прошлого не трогается', () => {
        expect(currentProblem('Не подписывает отчёт').text).toBe('Не подписывает отчёт');
    });
    it('исправная часть — наблюдение, а не проблема', () => {
        expect(readContext('СЭДО работает, ЕФС-1 не уходит').query).toBe('ЕФС-1 не уходит');
        const q = readContext('Отчёт подписывает, но не отправляет').query;
        expect(q).toMatch(/Отчёт/);
        expect(q).not.toMatch(/подписывает/);
        expect(q).toMatch(/не отправляет/);
    });
    it('«сертификат действующий» не попадает в запрос, код ошибки — попадает', () => {
        const cx = readContext('Сертификат действующий, носитель видит. При отправке ошибка 0x80090016.');
        expect(cx.query).not.toMatch(/действующ/);
        expect(cx.query).toMatch(/0x80090016/);
        expect(cx.ok.length).toBeGreaterThan(0);
    });
    it('попытка с отрицательным исходом остаётся попыткой', () => {
        const cx = readContext('КриптоПро переустановили — не помогло');
        expect(cx.tried).toHaveLength(1);
        expect(cx.tried[0].failed).toBe(true);
    });
    it('код из начала длинных заметок не теряется', () => {
        const cx = readContext(`Ошибка 0x80090016. ${'Клиент рассказал подробности. '.repeat(3)}`);
        expect(cx.ids).toContain('0x80090016');
    });
});

describe('предметный словарь', () => {
    const texts = [
        'Проверьте контейнер закрытого ключа на носителе.',
        'Если контейнер закрытого ключа повреждён, скопируйте его заново.',
        'Контейнер закрытого ключа не найден на компьютере.',
        'Протокол входного контроля приходит после отправки.',
        'Отрицательный протокол входного контроля означает ошибку в файле.',
        'Получите протокол входного контроля в разделе документооборота.',
        'Ключ сертификата и пароль хранятся у клиента.',
        'Компьютер перезагрузите, носитель вставьте заново.',
    ];
    const terms = learnTerms(texts, { minCount: 3, minPmi: 0.5 });
    it('выучивает устойчивые выражения из своей базы', () => {
        const surf = [...terms.values()].map((t) => t.surface);
        expect(surf.some((s) => /контейнер закрытого ключа/.test(s))).toBe(true);
        expect(surf.some((s) => /протокол входного контроля/.test(s))).toBe(true);
    });
    it('выражение находится в любой словоформе', () => {
        const found = termsIn('у клиента повреждён контейнер закрытого ключа', terms);
        expect(found.size).toBeGreaterThan(0);
    });
    it('совпадение выражения — сигнал для материала', () => {
        const mats = [
            { key: 'a', title: 'Контейнер закрытого ключа', text: 'Как восстановить контейнер закрытого ключа' },
            { key: 'b', title: 'Ключ и пароль', text: 'Пароль ключа хранится у клиента' },
        ];
        const tm = termMatches('не найден контейнер закрытого ключа', terms, termIndex(mats, terms));
        expect(tm.get('a')).toBeGreaterThan(0);
        expect(tm.has('b')).toBe(false);
    });
    it('связи типизированы: противопоставление не подменяет слово', () => {
        const t = new Map([
            ['приня отчет', { surface: 'принят отчёт', count: 5 }],
            ['не приня отчет', { surface: 'не принят отчёт', count: 4 }],
        ]);
        const rel = termRelations({ abbreviations: new Map([['скзи', 'средство']]), terms: t });
        expect(rel.find((r) => r.type === 'opposite')).toBeTruthy();
        expect(rel.find((r) => r.type === 'abbr')).toBeTruthy();
    });
});

describe('многозначные сокращения', () => {
    const texts = [];
    for (let i = 0; i < 6; i++) {
        texts.push('опер отправил отчёт оператору связи, оператор подтвердил получение отчёта');
        texts.push('оператор электронного документооборота принял отчёт от оператора');
        texts.push('опер провёл операции по счёту, операции банка отражены в выписке');
        texts.push('банковские операции и операции по счёту проверены, выписка банка');
    }
    const senses = learnAbbreviationSenses(texts);
    it('одно сокращение — несколько значений с контекстом', () => {
        const s = senses.get('опер');
        expect(s?.length).toBeGreaterThanOrEqual(2);
        expect(s.map((x) => x.expansion)).toEqual(
            expect.arrayContaining(['оператору', 'операции'].map((x) => expect.stringMatching(new RegExp(x.slice(0, 6))))),
        );
    });
    it('значение выбирается по словам текущего текста', () => {
        expect(expandSlang('опер не принял отчёт, документооборот', null, senses)).toMatch(/операт/);
        expect(expandSlang('опер по счёту банка, выписка', null, senses)).toMatch(/операц/);
    });
});
