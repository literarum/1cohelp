#!/usr/bin/env node
/**
 * Приводит классы элементов index.html с атрибутом data-ui к рецептам UI-ядра
 * (js/ui/kit/recipes.js). Правите рецепт — запускаете синхронизацию, и все кнопки, поля,
 * плитки разметки меняются вместе с теми, что создаёт JS.
 *
 *   npm run ui:sync            → переписать index.html
 *   npm run ui:sync -- --check → только проверить (для CI); код 1, если разметка разошлась
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncHtml } from '../js/ui/kit/sync.js';

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html');
const check = process.argv.includes('--check');
const source = readFileSync(file, 'utf8');
const { html, changed, total, errors } = syncHtml(source);

if (errors.length) {
    console.error(`Ошибки в data-ui (${errors.length}):\n  ${errors.join('\n  ')}`);
    process.exit(1);
}
if (check) {
    if (changed) {
        console.error(
            `Разметка разошлась с рецептами UI-ядра: ${changed} из ${total} элементов. Запустите \`npm run ui:sync\`.`,
        );
        process.exit(1);
    }
    console.log(`Разметка согласована с рецептами UI-ядра: ${total} элементов.`);
} else {
    if (changed) writeFileSync(file, html);
    console.log(`UI-ядро: обновлено ${changed} из ${total} элементов с data-ui.`);
}
