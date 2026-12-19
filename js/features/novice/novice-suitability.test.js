import { describe, expect, it } from 'vitest';
import { stems } from './novice-text.js';
import { queryStemsOf, selectSuitable, suitability, titleCoverage } from './novice-suitability.js';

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
