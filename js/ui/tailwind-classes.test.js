import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const walk = (dir, ext) =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return walk(path, ext);
        return path.endsWith(ext) && !path.endsWith('.test.js') ? [path] : [];
    });

/** Класс-утилита Tailwind, действие которого целиком зависит от собранного CSS. */
const UTILITY =
    /^(?:(?:sm|md|lg|xl|2xl|hover|focus|dark|disabled|group-hover|focus-visible|active|last|first):)*(?:(?:z|min-w|min-h|max-w|max-h|opacity|p[xytblr]?|m[xytblr]?|w|h|gap(?:-[xy])?|space-[xy]|inset|top|left|right|bottom)-(?:\[[^\s\]]+\]|\d[\d./]*)|(?:bg|border|text|ring)-[a-z]+(?:-\d+)?\/\d+)$/;

describe('классы Tailwind в разметке', () => {
    it('каждый используемый класс есть в CSS (иначе он молча не действует)', () => {
        const css = walk('css', '.css')
            .map((path) => readFileSync(join(root, path), 'utf8'))
            .join('\n');
        const missing = new Set();
        for (const path of ['index.html', ...walk('js', '.js')]) {
            const source = readFileSync(join(root, path), 'utf8');
            const lists = source.matchAll(
                /(?:class(?:Name)?\s*=\s*|class:\s*|classList\.\w+\(|ui\([^)]*?,\s*)(["'`])([\s\S]*?)\1/g,
            );
            for (const [, , list] of lists) {
                for (const name of list.split(/\s+/)) {
                    if (!UTILITY.test(name)) continue;
                    // Запятая в сборке записана как «\2c », поэтому сверяются оба вида.
                    const escaped = name.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
                    const hex = escaped.replaceAll('\\,', '\\2c ');
                    if (!css.includes(`.${escaped}`) && !css.includes(`.${hex}`)) {
                        missing.add(`${name} (${path})`);
                    }
                }
            }
        }
        expect([...missing]).toEqual([]);
    });
});
