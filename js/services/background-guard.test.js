'use strict';

/**
 * Сторож фоновой работы: периодические проверки, потоки и уступка управления — через
 * services/background.js и utils/yield.js. В обход терялись ожидания, копии делались в каждой
 * вкладке, а потоки оставались в памяти.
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

describe('фоновая работа', () => {
    it('периодические проверки — every()', () => {
        expect(
            using(
                /\bsetInterval\(/,
                'services/background.js',
                'vendor-loader.js',
                // Анимация и секундомеры: живут, пока видно то, что они рисуют.
                'ui/overlay-scrollbar.js',
                'features/new-year-mode.js',
                'features/timer.js',
                'features/training-quiz-session.js',
                'features/novice/novice-panel.js',
            ),
        ).toEqual([]);
    });

    it('потоки — callWorker() и openWorker()', () => {
        expect(
            using(
                /new Worker\(/,
                'services/background.js',
                // Постоянные потоки со своим протоколом: снег и нейросеть.
                'features/new-year-mode.js',
                'features/novice/novice-neural.js',
            ),
        ).toEqual([]);
    });

    it('уступка управления — yieldToMain()', () => {
        expect(
            using(
                /scheduler\??\.yield|await new Promise\(\((\w+)\) => setTimeout\(\1, 0\)\)|port1\.onmessage = \(\) =>/,
                'utils/yield.js',
                'app/pwa-register.js',
                // Ждёт, пока щелчок поставит курсор.
                'features/client-data-init.js',
            ),
        ).toEqual([]);
        expect(
            using(
                /requestIdleCallback\(/,
                'utils/idle-warmup.js',
                // Дорисовка строк видимой таблицы.
                'features/blacklist.js',
            ),
        ).toEqual([]);
    });
});
