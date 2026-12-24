import { describe, it, expect } from 'vitest';
import {
    CAUSES,
    INTERVIEW,
    REASK,
    SITUATIONS,
    SKIP,
    interview,
    interviewSummary,
    interviewTerms,
    likelyWord,
} from './novice-interview.js';

const top = (iv, n = 3) => iv.causes.slice(0, n).map((c) => c.id);

describe('данные диагностики', () => {
    it('веса ссылаются только на существующие причины и ситуации', () => {
        for (const q of INTERVIEW)
            for (const o of q.options || [])
                for (const k of Object.keys(o.w))
                    expect(
                        k[0] === '@' ? SITUATIONS[k.slice(1)] : CAUSES[k],
                        `${q.id}:${k}`,
                    ).toBeTruthy();
        for (const c of Object.values(CAUSES)) {
            expect(c.check && c.fix.length).toBeTruthy();
            for (const s of Object.keys(c.sc)) expect(SITUATIONS[s]).toBeTruthy();
        }
    });

    it('каждую причину может выявить хотя бы один вопрос', () => {
        for (const id of Object.keys(CAUSES))
            expect(
                INTERVIEW.some((q) => q.options?.some((o) => (o.w[id] || 0) > 0.4)),
                id,
            ).toBe(true);
    });
});

describe('ход опроса', () => {
    it('без сведений — сначала спрашивает, что происходит', () => {
        const iv = interview({ notes: 'клиент звонит, у него проблема' });
        expect(iv.next.id).toBe('symptom');
        expect(iv.ready).toBe(false);
    });

    it('ошибка есть, текста нет — просит прочитать дословно', () => {
        const iv = interview({ notes: '', answers: { symptom: 'error' } });
        expect(iv.next.id).toBe('errtext');
    });

    it('ответы сужают круг: токен не виден — причина носитель', () => {
        const answers = {
            errkind: 'cert',
            step: 'sign',
            certseen: 'no',
            token: 'out',
            certdate: 'ok',
        };
        const iv = interview({ notes: 'не подписывается отчёт в ФНС', answers });
        expect(iv.causes[0].id).toBe('tokenOut');
        expect(iv.ready).toBe(true);
    });

    it('«не помогло» исключает причину, разговор продолжается', () => {
        const answers = { step: 'sign', certseen: 'no', token: 'out' };
        const notes = 'не подписывается отчёт';
        const iv = interview({ notes, answers: { ...answers, 'fix:tokenOut': 'no' } });
        expect(iv.causes[0].id).not.toBe('tokenOut');
        expect(iv.causes.find((c) => c.id === 'tokenOut').failed).toBe(true);
        expect(iv.next).not.toBeNull();
    });

    it('«помогло» завершает опрос', () => {
        const iv = interview({ notes: 'не уходит отчёт', answers: { 'fix:network': 'yes' } });
        expect(iv.solved.id).toBe('network');
        expect(iv.next).toBeNull();
    });

    it('вопросы не повторяются и опрос всегда заканчивается', () => {
        const notes = 'не отправляется отчёт';
        for (const pick of [() => SKIP, (q) => q.options?.at(-1).id || SKIP]) {
            const answers = {};
            let n = 0;
            for (; n < 60; n++) {
                const iv = interview({ notes, answers });
                if (!iv.next) break;
                expect(answers[iv.next.id]).toBeUndefined();
                answers[iv.next.id] = pick(iv.next);
            }
            expect(n).toBeGreaterThan(4);
            expect(n).toBeLessThan(45);
        }
    });

    it('известное из заметок не спрашивается; «спросить клиента» возвращает вопрос', () => {
        const notes = 'Отчёт в ФНС не отправляется после обновления программы';
        const iv = interview({ notes });
        expect(iv.known).toMatchObject({ agency: 'fns', changed: 'program' });
        expect(['agency', 'changed']).not.toContain(iv.next.id);
        expect(interview({ notes, answers: { changed: REASK } }).next.id).toBe('changed');
    });

    it('вопросы зависят от ситуации', () => {
        const ids = (notes) => {
            const answers = {};
            const seen = [];
            for (let i = 0; i < 40; i++) {
                const iv = interview({ notes, answers });
                if (!iv.next) break;
                seen.push(iv.next.id);
                answers[iv.next.id] = SKIP;
            }
            return seen;
        };
        const incoming = ids('не приходят входящие запросы СЭДО от фонда');
        expect(incoming).toEqual(expect.arrayContaining(['secondapp', 'exchange']));
        expect(incoming).not.toContain('partnerop');
        const login = ids('не может войти в личный кабинет, пароль не подходит');
        expect(login).not.toContain('protocol');
        expect(login).not.toContain('mchd');
    });

    it('истёкший сертификат из заметок — сразу первая версия', () => {
        expect(top(interview({ notes: 'не подписывает отчёт, сертификат истёк' }), 1)).toEqual([
            'certExpired',
        ]);
    });

    it('решение из базы — отдельная версия, вопрос её подтверждает или исключает', () => {
        const causes = [
            {
                id: 'a#1',
                symptom: 'сервис временно остановлен для обслуживания',
                cause: 'Плановые работы',
                actions: ['Повторить после окончания работ'],
                score: 0.9,
                why: ['текст ошибки'],
            },
        ];
        const notes = 'не отправляется отчёт';
        const p = (a) =>
            interview({ notes, causes, answers: a }).causes.find((c) => c.id === 'own:a#1').p;
        expect(p({ 'own:a#1': 'yes' })).toBeGreaterThan(p({}));
        expect(p({ 'own:a#1': 'no' })).toBeLessThan(p({}));
    });
});

describe('итог', () => {
    it('ответы становятся словами поиска', () => {
        expect(interviewTerms({ token: 'out', certdate: 'ok' })).toBe('не видит токен носитель');
    });

    it('в заметки идут ответы, неудачные шаги и чего клиент не знает', () => {
        const answers = { token: 'out', release: SKIP, 'fix:csp': 'no' };
        const iv = interview({ notes: 'не подписывается', answers });
        const text = interviewSummary(iv, answers);
        expect(text).toMatch(/^Диагностика: /);
        expect(text).toMatch(/Носитель: на токене/);
        expect(text).toMatch(/Не помогло: Криптопровайдер/);
        expect(text).toMatch(/Клиент не знает: Релиз/);
    });

    it('уверенность — словами', () => {
        expect(likelyWord(0.7, 5)).toBe('скорее всего');
        expect(likelyWord(0.7, 1.2)).toBe('вероятно');
        expect(likelyWord(0.01)).toBe('маловероятно');
    });
});
