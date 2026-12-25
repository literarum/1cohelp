'use strict';

/**
 * Сторож: файлы, буфер обмена, даты, размеры и склонения — только через общие модули.
 * В обход возвращались оборванные загрузки, «Invalid Date» и разные виды одной величины.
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
].map(([name, path]) => ({
    name,
    code: readFileSync(path, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, ''),
}));
const using = (re, ...allowed) =>
    files.filter((f) => !allowed.includes(f.name) && re.test(f.code)).map((f) => f.name);

describe('единые модули файлов, буфера, дат и размеров', () => {
    it('скачивание и чтение файлов — services/files.js', () => {
        expect(
            using(
                /\.download\s*=[^=]|\bdownload:|showSaveFilePicker\(|new FileReader/,
                'services/files.js',
                // Код страницы ученика: она работает отдельно от приложения, его модулей там нет.
                'features/training-quiz-export.js',
            ),
        ).toEqual([]);
    });

    it('буфер обмена — utils/clipboard.js', () => {
        expect(
            using(
                /clipboard\??\.(?:writeText|readText|write|read)\s*\(|execCommand\??\.?\(\s*['"]copy/,
                'utils/clipboard.js',
                'features/training-quiz-export.js',
            ),
        ).toEqual([]);
    });

    it('даты — utils/datetime.js', () => {
        expect(
            using(
                /toLocale(?:Date|Time)String\(|new Date\([^;]{0,80}?\)\s*\.toLocaleString\(|dateStyle:|new Date\([^;]{0,40}?\)\.toISOString\(\)\.slice\(0, ?10\)/,
                'utils/datetime.js',
                // Номера дней аналитики — уже календарные дни, часовой пояс в них не участвует.
                'features/client-analytics-insights.js',
                'features/client-analytics-frogs.js',
            ),
        ).toEqual([]);
    });

    it('размеры — utils/format.js, склонения — utils/plural.js', () => {
        expect(using(/\/ ?(?:1024|1048576)\)[^;\n]{0,40}\} ?(?:КБ|МБ)/, 'utils/format.js')).toEqual(
            [],
        );
        expect(
            using(/% 100\b[\s\S]{0,160}% 10\b|% 10\b[\s\S]{0,60}% 100\b/, 'utils/plural.js'),
        ).toEqual([]);
    });
});
