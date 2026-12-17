'use strict';

import { describe, it, expect } from 'vitest';
import { rewriteText, ruleKey } from './novice-rewrite.js';
import { recordFeedback, rejectedItems, trustedItems } from './novice-feedback.js';
import { Speller, addWorkWords } from './novice-spell.js';
import { workLexicon } from './novice-knowledge.js';

/** Мини-словарь Hunspell: основа + флаг окончаний. */
const AFF = `SET UTF-8
SFX A Y 3
SFX A 0 а .
SFX A 0 у .
SFX A 0 ы .
`;
const DIC = `4
сертификат/A
отправка
подождать
проверить
`;

describe('обучение «Обработать» на отменах и выборе', () => {
    it('ключ правки не зависит от регистра и ё', () => {
        expect(ruleKey('Щас', 'Сейчас')).toBe('щас→сейчас');
        expect(ruleKey('всё', 'Все')).toBe('все→все');
    });

    it('отменённая правка не делается, остальные — как обычно', () => {
        const text = 'нету серта, надо скинуть';
        expect(rewriteText(text).text).toBe('Нет сертификата, необходимо отправить');
        const r = rewriteText(text, { skip: [ruleKey('нету', 'нет')] });
        expect(r.text).toBe('Нету сертификата, необходимо отправить');
        expect(r.changes.some((c) => c.from === 'нету')).toBe(false);
    });

    it('от правки слова отказались — совет по нему не показывается', () => {
        const banned = [{ phrase: 'щас', count: 3 }];
        const r = rewriteText('щас проверю', { banned, skip: [ruleKey('щас', 'сейчас')] });
        expect(r.text).toBe('Щас проверю');
        expect(r.advice.some((a) => /щас/i.test(a.found))).toBe(false);
    });

    it('после двух отмен правило уверенно отвергнуто, после трёх выборов — доверено', () => {
        const l = { feedback: {} };
        const now = Date.now();
        recordFeedback(l, { kind: 'rule', item: 'надо→необходимо', signal: 'down', now });
        expect(rejectedItems(l, 'rule', now).size).toBe(0);
        recordFeedback(l, { kind: 'rule', item: 'надо→необходимо', signal: 'down', now });
        expect([...rejectedItems(l, 'rule', now)]).toEqual(['надо→необходимо']);
        for (let i = 0; i < 3; i++)
            recordFeedback(l, { kind: 'rule', item: 'подаждать→подождать', signal: 'up', now });
        expect([...trustedItems(l, 'rule', now)]).toEqual(['подаждать→подождать']);
        // Отклонённое доверенным не становится.
        expect(trustedItems(l, 'rule', now).has('надо→необходимо')).toBe(false);
    });

    it('выбранное исправление «возможной опечатки» дальше делается сразу', () => {
        const speller = new Speller({ aff: AFF, dic: DIC });
        const doubt = rewriteText('надо подаждать', { speller });
        expect(doubt.text).toBe('Необходимо подаждать');
        expect(doubt.spelling[0]).toEqual({ found: 'подаждать', suggestions: ['подождать'] });
        const learned = rewriteText('надо подаждать', {
            speller,
            prefer: [ruleKey('подаждать', 'подождать')],
        });
        expect(learned.text).toBe('Необходимо подождать');
        expect(learned.spelling).toEqual([]);
    });
});

describe('орфография: рабочие слова базы', () => {
    it('словарь базы: слова, которые часто пишутся строчными в разных текстах', () => {
        const texts = [
            'автонастройка завершена',
            'проверьте автонастройка',
            'автонастройка не прошла',
            'Иванов звонил',
            'Иванов снова',
            'Иванов опять',
        ];
        const lex = new Map(workLexicon(texts, [['переотправить', 40]]));
        expect(lex.get('автонастройка')).toBe(3);
        expect(lex.get('переотправить')).toBe(40);
        expect(lex.has('иванов')).toBe(false);
    });

    it('частая опечатка рабочим словом не становится', () => {
        const sp = new Speller({ aff: AFF, dic: DIC, lexicon: [['отчетность', 200]] });
        const added = addWorkWords(sp, [
            ['автонастройка', 12],
            ['отчетнось', 4],
        ]);
        expect(added).toBe(1);
        expect(sp.known('автонастройка')).toBe(true);
        expect(sp.known('отчетнось')).toBe(false);
    });

    it('словоформа рабочего слова — не опечатка, пропущенная буква в середине — опечатка', () => {
        const sp = new Speller({
            aff: AFF,
            dic: DIC,
            lexicon: [
                ['отчетность', 200],
                ['автонастройка', 50],
            ],
        });
        expect(sp.known('автонастройку')).toBe(true);
        expect(sp.known('отчетности')).toBe(true);
        expect(sp.known('отчетнось')).toBe(false);
        expect(sp.check('отчетнось').suggestions[0].word).toBe('отчетность');
    });
});
