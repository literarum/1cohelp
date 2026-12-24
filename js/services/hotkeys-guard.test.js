'use strict';

/**
 * Сторож движка клавиатуры: на уровне страницы клавиши слушает только hotkeys.js. Иначе порядок
 * снова решала бы очередь регистрации, и один Esc закрывал бы два окна.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { HOTKEYS } from './hotkeys-registry.js';

const ROOT = join(__dirname, '..');
/** Работают до движка или только отмечают активность вместе с мышью и прокруткой. */
const DIRECT = new Set(['search-startup.js', 'utils/user-idle.js', 'features/new-year-mode.js']);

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
const app = files.filter((f) => f.name !== 'services/hotkeys.js' && !DIRECT.has(f.name));

describe('движок горячих клавиш', () => {
    it('никто не слушает клавиши страницы в обход', () => {
        const bypass = app
            .filter(
                ({ code }) =>
                    /\b(?:document|window|globalThis|document\.body|document\.documentElement)\.addEventListener\(\s*['"`]key(?:down|up|press)/.test(
                        code,
                    ) ||
                    /\bon(?:keydown|keyup|keypress)\s*=/.test(code) ||
                    /\[[^\]]*['"]key(?:down|up|press)['"][^\]]*\]\s*(?:\.forEach|;)[\s\S]{0,120}(?:document|window)\.addEventListener/.test(
                        code,
                    ),
            )
            .map((f) => f.name);
        expect(bypass).toEqual([]);
    });

    it('каждое сочетание реестра назначено ровно один раз, и лишних нет', () => {
        const bound = [];
        for (const { code } of app) {
            for (const m of code.matchAll(/\b(?:bindHotkey|bind)\(\s*'([a-z]+\.[A-Za-z]+)'/g))
                bound.push(m[1]);
            for (const m of code.matchAll(/for \(const id of \[([^\]]+)\]\) \{\s*bindHotkey\(id/g))
                bound.push(...[...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
        }
        const expected = Object.keys(HOTKEYS).filter((id) => !HOTKEYS[id].local);
        expect(bound.sort()).toEqual(expected.sort());
    });

    it('Esc в общем перехвате не разбирают — для него слои', () => {
        const wrong = app
            .filter(({ code }) =>
                /listenKeys\(\s*\(?\w+\)?\s*=>\s*\{\s*if \(\w+\.key [!=]== 'Escape'/.test(code),
            )
            .map((f) => f.name);
        expect(wrong).toEqual([]);
    });
});
