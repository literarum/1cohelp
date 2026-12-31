import { describe, expect, it } from 'vitest';
import { stems } from './novice-text.js';
import {
    ANSWER,
    LEAD,
    SURE,
    answerChance,
    errorTexts,
    leadChance,
    queryStemShare,
    queryStemsOf,
    relevanceChance,
    selectSuitable,
    suitability,
    titleCoverage,
    unknownError,
    windowShare,
} from './novice-suitability.js';

// Вымышленная мини-база: df слов и число материалов.
const index = {
    N: 200,
    df: new Map([
        ['отчет', 60],
        ['сертификат', 12],
        ['контейнер', 4],
        ['ключ', 9],
    ]),
    idf(st) {
        const df = this.df.get(st) || 0;
        return df ? Math.log(1 + (this.N - df + 0.5) / (df + 0.5)) : 0;
    },
};
const MAT = {
    kind: 'kb',
    title: 'Не найден контейнер закрытого ключа',
    text: 'Проверьте, что носитель с контейнером ключа вставлен, и переустановите сертификат в хранилище. '.repeat(
        4,
    ),
};

describe('абсолютная пригодность подсказки', () => {
    it('частые слова базы не считаются, неизвестные весят как редкие', () => {
        const qs = queryStemsOf('отчёт: не найден контейнер ключа, испечь пирог', index);
        const names = qs.map((x) => x.st);
        expect(names.some((s) => s.startsWith('отч'))).toBe(false);
        expect(names.some((s) => s.startsWith('контейнер'))).toBe(true);
        const pie = qs.find((x) => x.st.startsWith('пирог'));
        expect(pie.w).toBeCloseTo(Math.log(201), 5);
    });

    it('материал по делу пригоден, вопрос не по теме — нет', () => {
        const good = suitability(MAT, {
            queryStems: queryStemsOf('не найден контейнер ключа', index),
            semantic: 0.7,
        });
        const off = suitability(MAT, {
            queryStems: queryStemsOf('как испечь пирог с яблоками', index),
            semantic: 0.1,
        });
        expect(good.score).toBeGreaterThan(0.5);
        expect(off.score).toBeLessThan(0.05);
    });

    it('точный код ошибки из заметок перевешивает несовпадение слов', () => {
        const s = suitability(
            { ...MAT, text: `${MAT.text} Код ошибки 0x8009001a.` },
            { queryStems: queryStemsOf('ошибка 0x8009001A', index), codes: ['0x8009001A'] },
        );
        expect(s.code).toBe(true);
        expect(s.relevance).toBe(1);
    });

    it('несовместимый с обращением материал и устаревший — ниже', () => {
        const ctx = { queryStems: queryStemsOf('не найден контейнер ключа', index), semantic: 0.7 };
        const base = suitability(MAT, ctx).score;
        expect(suitability(MAT, { ...ctx, applicability: { factor: 0.3 } }).score).toBeLessThan(
            base / 3,
        );
        expect(suitability(MAT, { ...ctx, freshness: 0.25 }).score).toBeLessThan(base / 3);
    });

    it('слабая выдача целиком — молчание; сильная — без слабого хвоста', () => {
        const mk = (score, extra = {}) => ({
            suitability: { score, hasSemantic: true, code: false, ...extra },
        });
        expect(selectSuitable([mk(0.2), mk(0.1)]).kept).toEqual([]);
        // Точный код ошибки отменяет молчание; материал выше порога остаётся рядом.
        expect(selectSuitable([mk(0.2), mk(0.05, { code: true })]).kept).toHaveLength(2);
        expect(selectSuitable([mk(0.1), mk(0.05, { code: true })]).kept).toHaveLength(1);
        const strong = selectSuitable([mk(0.6), mk(0.3), mk(0.05)]);
        expect(strong.kept).toHaveLength(2);
        expect(strong.withheld).toHaveLength(1);
    });
});

describe('слабое обращение без опоры в названиях', () => {
    const [lic] = stems('лицензии');
    const [ext] = stems('продление');
    const qs = [
        { st: lic, w: 3 },
        { st: ext, w: 2 },
    ];
    const mat = (title, score) => ({
        title,
        suitability: { score, hasSemantic: true, code: false },
    });

    it('titleCoverage — доля значимых слов заметок в названии с весом редкости', () => {
        expect(titleCoverage({ title: 'Продление лицензии' }, qs)).toBeCloseTo(1);
        expect(titleCoverage({ title: 'Лицензии на сервис' }, qs)).toBeCloseTo(0.6);
        expect(titleCoverage({ title: 'Настройка прокси' }, qs)).toBe(0);
        expect(titleCoverage({ title: 'Что угодно' }, [])).toBe(0);
    });

    it('лучший материал слабый и названия не о том — молчание', () => {
        const list = [mat('Настройка прокси', 0.37), mat('Обновление программы', 0.3)];
        const cov = (m) => titleCoverage(m, qs);
        const r = selectSuitable(list, { coverage: cov });
        expect(r.kept).toEqual([]);
        expect(r.weak).toBe(true);
        // Без проверки покрытия — как раньше (проходит общий порог).
        expect(selectSuitable(list).kept.length).toBe(2);
    });

    it('название о том же или материал достаточно сильный — показывается', () => {
        const cov = (m) => titleCoverage(m, qs);
        expect(
            selectSuitable([mat('Продление лицензии', 0.37)], { coverage: cov }).kept.length,
        ).toBe(1);
        expect(selectSuitable([mat('Настройка прокси', 0.6)], { coverage: cov }).kept.length).toBe(
            1,
        );
    });
});

describe('уверенность в материале', () => {
    const m = (o) => ({ suitability: { lexical: 0, semantic: 0, neural: 0, ...o } });
    it('близкий по смыслу с совпавшим названием — «подходит», случайный — нет', () => {
        const near = relevanceChance(m({ neural: 0.7, lexical: 0.6 }), { ratio: 1, coverage: 0.6 });
        const far = relevanceChance(m({ neural: 0.2, lexical: 0.2 }), { ratio: 0.6, coverage: 0 });
        expect(near).toBeGreaterThan(SURE);
        expect(far).toBeLessThan(SURE);
    });
    it('точный код ошибки и подтверждённая польза — достаточная опора', () => {
        const at = { ratio: 0.6, coverage: 0 };
        expect(relevanceChance(m({ code: true }), at)).toBeGreaterThan(0.9);
        expect(relevanceChance({ ...m({}), learned: true }, at)).toBeGreaterThan(SURE);
    });
    it('доля слов обращения: «до сих пор» — не предмет обращения', () => {
        const index = { idf: () => 1, N: 1 };
        const qs = queryStemsOf('до сих пор нет протокола', index);
        expect(qs.map((x) => x.st).join(' ')).not.toMatch(/сих|пор/);
        expect(queryStemShare('протокол не пришёл', qs)).toBeGreaterThan(0);
    });
});

describe('есть ли ответ вообще', () => {
    const row = (lexical, score, more = {}) => ({
        title: 'Отчёт',
        score,
        neural: 0,
        suitability: { lexical, code: false },
        ...more,
    });
    const chance = (list, neural = true) => answerChance(list, { neural, precision: () => 0 });

    it('пусто — 0; слабое совпадение ниже порогов, сильное — выше', () => {
        expect(chance([])).toBe(0);
        expect(chance([row(0, 1), row(0, 1)])).toBeLessThan(ANSWER.none);
        expect(chance([row(1, 6, { neural: 0.9 }), row(0.2, 2)])).toBeGreaterThan(ANSWER.near);
        expect(chance([row(0, 1), row(0, 1)], false)).toBeLessThan(ANSWER.none);
        expect(ANSWER.none).toBeLessThan(ANSWER.near);
    });

    it('код ошибки или прошлая помощь — прямое подтверждение', () => {
        expect(chance([row(0, 1, { suitability: { lexical: 0, code: true } })])).toBe(0.95);
        expect(chance([row(0, 1), row(0, 1, { learned: true })])).toBe(0.95);
    });

    it('errorTexts: кавычки, «ошибка: …», строка сообщения; пересказ — не ошибка', () => {
        expect(errorTexts('пишет «Не найден маршрут к складу выгрузки»')).toEqual([
            'Не найден маршрут к складу выгрузки',
        ]);
        expect(errorTexts('Ошибка: лоток выгрузки занят другим процессом')).toHaveLength(1);
        expect(errorTexts('Клиент ждёт\nНе удалось открыть лоток выгрузки')).toEqual([
            'Не удалось открыть лоток выгрузки',
        ]);
        expect(errorTexts('клиент спрашивает, как продлить подпись')).toEqual([]);
        expect(errorTexts(null)).toEqual([]);
    });

    const q = (t) => [...new Set(stems(t))].map((st) => ({ st, w: 1 }));

    it('windowShare: слова рядом считаются, разбросанные по длинному тексту — нет', () => {
        const words = 'лоток выгрузки занят процессом';
        expect(windowShare(`Если ${words}, закройте программу`, q(words))).toBe(1);
        const gap = ' прочий текст раздела'.repeat(30);
        expect(
            windowShare(`лоток${gap} выгрузки${gap} занят${gap} процессом`, q(words)),
        ).toBeLessThan(0.6);
        expect(windowShare('текст', [])).toBe(0);
    });

    it('unknownError: текста нет в базе — он и возвращается; есть или короткий — пусто', () => {
        const notes = 'пишет «Лоток выгрузки занят другим процессом»';
        const base = (text) => ({ stemsOf: q, find: () => [{ title: 'Статья', text }] });
        expect(unknownError(notes, base('Как продлить подпись'))).toBe(
            'Лоток выгрузки занят другим процессом',
        );
        expect(unknownError(notes, base('Если лоток выгрузки занят другим процессом'))).toBe('');
        expect(unknownError('пишет «Неизвестный лоток»', base('Подпись'))).toBe('');
        expect(unknownError('как продлить подпись', base('Подпись'))).toBe('');
    });

    it('leadChance: метку получает подсказка с отрывом и редкими словами, а не общая тема', () => {
        expect(leadChance({ margin: 3, share: 1, mass: 25 })).toBeGreaterThan(LEAD);
        // Почти равный сосед: выбор ненадёжен, даже если название целиком об обращении.
        expect(leadChance({ margin: 0.1, share: 1, mass: 12 })).toBeLessThan(LEAD);
        // Отрыв есть, но совпало одно общее слово.
        expect(leadChance({ margin: 1.5, share: 1, mass: 5 })).toBeLessThan(LEAD);
    });
});
