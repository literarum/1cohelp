import { describe, expect, it } from 'vitest';
import { concatBytes, jsonBytes, jsonChunks } from './json-chunks.js';

const joined = (v) => [...jsonChunks(v)].join('');

describe('jsonChunks', () => {
    it('даёт ровно ту же строку, что JSON.stringify', () => {
        const long = Array.from({ length: 173 }, (_, i) => ({
            id: i,
            t: `текст "${i}" \n`,
            u: undefined,
        }));
        for (const v of [
            null,
            0,
            'строка',
            [],
            {},
            [undefined, () => 1, null, NaN],
            { a: undefined, b: () => 1, c: [undefined], d: new Date(0), e: new Map([[1, 2]]) },
            {
                data: { rows: long, deep: { a: { b: { c: [long, { x: '\ud800' }] } } } },
                'кл"юч': 1,
            },
            [[[[[1, undefined]]]], long],
            { bytes: new Uint8Array([1, 2]) },
        ])
            expect(joined(v)).toBe(JSON.stringify(v));
    });

    it('байты совпадают с кодированием целой строки', async () => {
        const v = {
            rows: Array.from({ length: 9000 }, (_, i) => `запись ${i} 😀`),
            one: '😀'.repeat(99999),
        };
        const parts = await jsonBytes(v);
        expect(parts.length).toBeGreaterThan(1);
        expect(new TextDecoder().decode(concatBytes(parts))).toBe(JSON.stringify(v));
    });
});
