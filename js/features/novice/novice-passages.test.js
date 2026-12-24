// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
    backgroundOf,
    passageScale,
    passageScores,
    passageSet,
    splitPassages,
    withoutBackground,
} from './novice-passages.js';
import { spellOutSlang } from './novice-slang.js';

const cos = (a, b) => a.reduce((s, x, j) => s + x * b[j], 0);

describe('отрывки материалов', () => {
    it('делит по предложениям, ничего не теряя, и не больше предела', () => {
        const text = Array.from(
            { length: 12 },
            (_, i) => `Шаг ${i}: откройте раздел настроек.`,
        ).join(' ');
        const parts = splitPassages(text, { chars: 100, max: 20 });
        expect(parts.every((p) => p.length <= 160)).toBe(true);
        expect(parts.join(' ')).toBe(text);
        expect(splitPassages(text, { chars: 40, max: 3 })).toHaveLength(3);
        expect(splitPassages('')).toEqual([]);
        expect(splitPassages('а'.repeat(500), { chars: 100, max: 9 }).join('')).toHaveLength(500);
    });

    it('без фона: далёкие тексты, похожие только общим направлением, расходятся', () => {
        const D = 32;
        const vec = (i) => {
            const v = new Float32Array(D).fill(1);
            v[i % D] += 2;
            const n = Math.hypot(...v);
            return v.map((x) => x / n);
        };
        const vecs = Array.from({ length: 300 }, (_, i) => vec(i));
        expect(cos(vecs[0], vecs[1])).toBeGreaterThan(0.7);
        const bg = backgroundOf(vecs, { directions: 0 });
        const a = withoutBackground(vecs[0], bg.mean, bg.dirs);
        expect(cos(a, withoutBackground(vecs[1], bg.mean, bg.dirs))).toBeLessThan(0.1);
        expect(cos(a, withoutBackground(vecs[32], bg.mean, bg.dirs))).toBeCloseTo(1, 4);
    });

    it('главные направления убираются полностью', () => {
        let s = 3;
        const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296 - 0.5;
        const vecs = Array.from({ length: 400 }, () => {
            const v = Float32Array.from({ length: 16 }, rnd);
            v[3] += rnd() * 12;
            const n = Math.hypot(...v);
            return v.map((x) => x / n);
        });
        const bg = backgroundOf(vecs, { directions: 1 });
        expect(Math.abs(bg.dirs[0][3])).toBeGreaterThan(0.99);
        expect(
            Math.abs(cos(withoutBackground(vecs[5], bg.mean, bg.dirs), bg.dirs[0])),
        ).toBeLessThan(1e-5);
    });

    it('близость материала — по лучшему отрывку, с добавкой за название', () => {
        const e = (i) => Float32Array.from({ length: 4 }, (_, j) => (j === i ? 1 : 0));
        const bg = { mean: new Float32Array(4), dirs: [] };
        const set = passageSet(['а', 'б'], [0, 0, 0, 1, 1], [e(0), e(1), e(2), e(2), e(3)], bg);
        const s = passageScores(set, e(2));
        expect(s[0]).toBeCloseTo(1 / 1.2, 5);
        expect(s[1]).toBeCloseTo(1, 5);
        expect(passageScale(0)).toBe(0);
        expect(passageScale(0.55)).toBeCloseTo(1, 5);
    });
});

it('сокращения для нейросети — полными словами на месте', () => {
    expect(spellOutSlang('Серт рукля не виден')).toBe('сертификат руководителя не виден');
    expect(spellOutSlang('код 0100200009')).toBe('код 0100200009');
});
