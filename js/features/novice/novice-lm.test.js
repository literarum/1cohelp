import { describe, expect, it } from 'vitest';
import { PhraseModel } from './novice-lm.js';
import {
    completionStats,
    currentContour,
    recordCompletion,
    sentenceAt,
} from './novice-lm-context.js';

// Вымышленные формулировки.
const GENERAL = [
    'Проверьте, пожалуйста, настройки программы и перезапустите её.',
    'Проверьте, пожалуйста, подключение к интернету.',
    'Проверьте, пожалуйста, подключение к интернету и повторите отправку.',
];

describe('автодополнение: Кнезер — Ней и контуры', () => {
    it('интерполированный Кнезер — Ней — распределение вероятностей (сумма 1)', () => {
        const m = new PhraseModel();
        m.smoothing = 'kn';
        for (const t of GENERAL) m.learn(t);
        const vocab = new Set();
        for (const next of m.next.values()) for (const w of next.keys()) vocab.add(w);
        for (const h of [['\u0002'], ['\u0002', 'проверьте'], ['\u0002', 'неизвестно']]) {
            let sum = 0;
            for (const w of vocab) sum += m.knProb(w, h);
            expect(sum).toBeCloseTo(1, 6);
        }
    });

    it('stupid backoff остаётся по умолчанию и не копит счётчики продолжения', () => {
        const m = new PhraseModel();
        for (const t of GENERAL) m.learn(t);
        expect(m.smoothing).toBe('sb');
        expect(m.cont.size).toBe(0);
        expect(m.suggest('Проверьте, пожалуйста, ')?.completion).toMatch(/подключение/);
    });

    it('текущий контур подсказывает формулировку из материалов этого обращения', () => {
        const m = new PhraseModel();
        // Общая модель знает оба продолжения поровну; контур обращения решает, какое уместно.
        m.learn('Проверьте, пожалуйста, настройки программы.');
        m.learn('Проверьте, пожалуйста, настройки межсетевого экрана.');
        const ctx = currentContour({
            advice: {
                materials: [
                    {
                        key: 'kb:1',
                        text: 'Проверьте, пожалуйста, настройки межсетевого экрана на рабочем месте.',
                    },
                ],
            },
        });
        const plain = m.suggest('Проверьте, пожалуйста, настройки ');
        const withCtx = m.suggest('Проверьте, пожалуйста, настройки ', { context: ctx });
        expect(plain?.completion || '').not.toMatch(/межсетевого/);
        expect(currentContour({ advice: { materials: [] } })).toBeNull();
        expect(withCtx?.completion).toMatch(/межсетевого/);
    });

    it('учитывает показанные, принятые и оставленные без правок; личные данные не хранит', () => {
        const l = {};
        recordCompletion(l, 'shown');
        recordCompletion(l, 'shown');
        recordCompletion(l, 'accepted');
        recordCompletion(l, 'kept', 'Перезапустите программу и повторите отправку.');
        recordCompletion(l, 'kept', 'Ваш ИНН 7700000000 указан верно.');
        expect(completionStats(l)).toMatchObject({
            shown: 2,
            accepted: 1,
            kept: 2,
            acceptedPct: 50,
            phrases: 1,
        });
    });

    it('прямые кавычки прилегают к слову внутри, а не отбиваются пробелами', () => {
        const m = new PhraseModel();
        for (let i = 0; i < 6; i++) m.learn('Проверьте папку "Спам" в почте организации.');
        const got = m.suggest('Проверьте папку ', { minConfidence: 0, maxWords: 6 });
        const text = `Проверьте папку ${got?.completion ?? ''}`;
        expect(text).toContain('"Спам" в');
        expect(text).not.toContain('" Спам');
    });

    it('предложение вокруг позиции', () => {
        const t = 'Здравствуйте. Проверьте подключение к интернету. Спасибо.';
        expect(sentenceAt(t, t.indexOf('интернету'))).toBe('Проверьте подключение к интернету.');
    });
});
