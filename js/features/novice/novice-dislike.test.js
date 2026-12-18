import { describe, expect, it } from 'vitest';
import { dislikeReason, learnFromRating, strictnessSummary } from './novice-dislike.js';
import { applicability } from './novice-applicability.js';
import { caseFacets, materialFacets } from './novice-facets.js';

describe('причина 👎 определяется сама', () => {
    it('другое ведомство — измерение «ведомство» становится строже', () => {
        const l = {};
        const m = { title: 'Ошибка отправки в ФСС', mismatch: ['другое ведомство'] };
        expect(dislikeReason(m)).toEqual({ reason: 'agency', dims: ['agency'] });
        learnFromRating(l, m, 'down');
        learnFromRating(l, m, 'down');
        expect(l.strict.agency).toBeCloseTo(0.3, 5);
        expect(l.dislikeReasons.agency).toBe(2);
        // 👍 на такой же материал смягчает строгость.
        learnFromRating(l, m, 'up');
        expect(l.strict.agency).toBeCloseTo(0.2, 5);
    });

    it('устаревший и общий материал — без изменения измерений; без причины — нейтрально', () => {
        const l = {};
        expect(learnFromRating(l, { title: 'OLD Порядок отправки' }, 'down').reason).toBe('stale');
        expect(
            learnFromRating(
                l,
                { title: 'Общие сведения', suitability: { lexical: 0.1, semantic: 0.2 } },
                'down',
            ).reason,
        ).toBe('generic');
        expect(l.strict).toEqual({});
        expect(learnFromRating(l, { title: 'Инструкция' }, 'down').reason).toBeNull();
        expect(strictnessSummary(l).reasons.map((r) => r.reason)).toEqual(['stale', 'generic']);
    });

    it('выученная строгость сильнее опускает материал с тем же несовпадением', () => {
        const kase = caseFacets('Не уходит отчёт в ФНС, ошибка при отправке');
        const mat = materialFacets({
            title: 'Отчёт в СФР не отправляется',
            text: 'Порядок действий при ошибке отправки отчёта в СФР.',
        });
        const plain = applicability(kase, mat).factor;
        const strict = applicability(kase, mat, { strict: { agency: 1 } }).factor;
        expect(plain).toBeLessThan(1);
        expect(strict).toBeLessThan(plain);
    });
});

describe('перенос 👎 по предметной подписи обращения (14.1)', () => {
    it('похожие слова, но другое ведомство — отказ не переносится', async () => {
        const { recordFeedback, appealDislikes } = await import('./novice-feedback.js');
        const { contextSignature } = await import('./novice-applicability.js');
        const sig = (t) => contextSignature(caseFacets(t));
        const l = {};
        const q1 = 'не уходит отчёт ФНС ошибка отправки декларации';
        recordFeedback(l, {
            kind: 'material',
            item: 'kb:1:0',
            signal: 'down',
            query: q1,
            sig: sig('Не уходит отчёт в ФНС, ошибка при отправке декларации'),
        });
        const same = appealDislikes(l, q1, Date.now(), sig('Не уходит отчёт в ФНС'));
        const other = appealDislikes(
            l,
            q1,
            Date.now(),
            sig('Не уходит отчёт в Росстат, ошибка при отправке'),
        );
        expect(same.get('material|kb:1:0')).toBeGreaterThan(0);
        expect(other.has('material|kb:1:0')).toBe(false);
        // Старые отказы без подписи переносятся по-прежнему.
        expect(appealDislikes(l, q1).get('material|kb:1:0')).toBeGreaterThan(0);
    });
});
