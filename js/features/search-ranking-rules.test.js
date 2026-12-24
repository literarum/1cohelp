import { describe, it, expect } from 'vitest';
import { applyRankingRules, evaluateRules, queryTerms } from './search-ranking-rules.js';
import { editDistance } from '../utils/text.js';

describe('правила ранжирования (words → typo → proximity → attribute → exactness)', () => {
    it('расстояние Дамерау — Левенштейна с ограничением', () => {
        expect(editDistance('рутокен', 'рутокне', 1)).toBe(1); // перестановка
        expect(editDistance('пароль', 'парль', 1)).toBe(1);
        expect(editDistance('пароль', 'сертификат', 2)).toBe(3);
    });
    it('слова запроса: служебные выброшены, последнее — префикс', () => {
        const t = queryTerms('как сменить пароль от лк');
        expect(t.map((x) => x.word)).toEqual(['сменить', 'пароль', 'лк']);
        expect(t[t.length - 1].prefix).toBe(true);
    });
    it('words: все слова запроса важнее частичного совпадения с более высокой оценкой', () => {
        const res = applyRankingRules(
            [
                { title: 'Отчёт в СФР', description: 'отправка', score: 100 },
                { title: 'Отчёт в ФНС не уходит', description: '', score: 80 },
            ],
            'отчет фнс',
        );
        expect(res[0].title).toBe('Отчёт в ФНС не уходит');
    });
    it('attribute и proximity: в заголовке и рядом — выше', () => {
        const res = applyRankingRules(
            [
                { title: 'Настройки', description: 'пароль … длинный текст … сбис', score: 50 },
                { title: 'Пароль от СБИС', description: '', score: 50 },
            ],
            'пароль сбис',
        );
        expect(res[0].title).toBe('Пароль от СБИС');
    });
    it('typo: опечатка засчитывается как найденное слово, но слабее точного', () => {
        const ev = evaluateRules(queryTerms('рутокне'), 'Драйвер Рутокен', '');
        expect(ev.words).toBe(1);
        expect(ev.typos).toBe(1);
        const exact = evaluateRules(queryTerms('рутокен'), 'Драйвер Рутокен', '');
        expect(exact.typos).toBe(0);
    });
    it('первая буква с опечаткой не засчитывается', () => {
        expect(evaluateRules(queryTerms('бутокен'), 'Рутокен', '').words).toBe(0);
    });
    it('синоним из тезауруса считается найденным словом', () => {
        const ev = evaluateRules(queryTerms('пароль лк'), 'Смена пароля', 'в личном кабинете');
        expect(ev.words).toBe(2);
    });
    it('пустой запрос и один результат не меняют порядок', () => {
        const xs = [{ title: 'a', score: 1 }, { title: 'b', score: 2 }];
        expect(applyRankingRules(xs, '')).toBe(xs);
        expect(applyRankingRules([xs[0]], 'a')).toEqual([xs[0]]);
    });
});
