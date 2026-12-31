import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../css');

describe('стили', () => {
    // Блок, вставленный в середину списка селекторов, молча отдаёт свои стили чужим элементам:
    // так разделы помощника получили форму строки «Спросите базу».
    it('заголовок раздела стилей не разрывает список селекторов', () => {
        const broken = [];
        for (const f of readdirSync(root, { recursive: true })) {
            if (!String(f).endsWith('.css')) continue;
            const css = readFileSync(join(root, String(f)), 'utf8');
            for (const m of css.matchAll(/,\s*\/\*\s*[-=]{4,}/g))
                broken.push(`${f}:${css.slice(0, m.index).split('\n').length}`);
        }
        expect(broken).toEqual([]);
    });
});
