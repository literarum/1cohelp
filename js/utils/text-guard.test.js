'use strict';

/**
 * Сторож обработки текста: экранирование, HTML → текст, сравнение без «ё» и регистра — только
 * через utils/text.js. У своих копий кавычка в названии ломала разметку, а «&nbsp;» попадал
 * в результаты поиска.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const files = [
    ...readdirSync(ROOT, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))
        .map((f) => [f.replaceAll('\\', '/'), join(ROOT, f)]),
    ['script.js', join(ROOT, '..', 'script.js')],
].map(([name, path]) => ({ name, code: readFileSync(path, 'utf8') }));
const using = (re, ...allowed) =>
    files
        .filter((f) => f.name !== 'utils/text.js' && !allowed.includes(f.name) && re.test(f.code))
        .map((f) => f.name);

describe('обработка текста', () => {
    it('экранирование HTML — escapeHtml()', () => {
        expect(
            using(
                /replace\(\/&\/g, ?['"]&amp;|['"]&['"]: ?['"]&amp;/,
                // XML: свой набор знаков.
                'features/xml-analyzer-model.js',
            ),
        ).toEqual([]);
    });
    it('экранирование регулярных выражений — escapeRegExp()', () => {
        expect(using(/\[\.\*\+\?\^\$\{\}\(\)\|\[\\\]\\\\\]/)).toEqual([]);
    });
    it('HTML → текст — htmlToLine(), htmlToLines(), stripTags()', () => {
        expect(using(/replace\(\/<\[\^>\][*+]/)).toEqual([]);
    });
    it('сравнение без регистра и «ё» — fold(), foldKey()', () => {
        expect(
            using(
                /\.toLowerCase\(\)\s*\.replace\(\/ё\/g/,
                // Встраивается в отдельную страницу теста, поэтому без импортов.
                'features/training-quiz-core.js',
            ),
        ).toEqual([]);
    });
    it('опечатки — editDistance()', () => {
        expect(using(/function \w*(?:editDistance|levenshtein)\w*\(/i)).toEqual([]);
    });
});
