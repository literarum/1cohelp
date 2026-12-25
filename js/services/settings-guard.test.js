'use strict';

/**
 * Сторож движка настроек: память браузера — только через settings-store.js, а каждая запись
 * описана в settings-registry.js (иначе она не попадёт в копию, перенос и очистку).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PREFERENCE_RECORDS, SESSION_ENTRIES, describeLocalKey } from './settings-registry.js';

const ROOT = join(__dirname, '..');
/** Работают до загрузки приложения или проверяют само хранилище. */
const DIRECT = new Set([
    'services/settings-store.js',
    'features/loading-overlay/manager.js',
    'features/loading-overlay/overlay-settings.js',
    'features/loading-overlay/theme-resolver.js',
    'features/platform-health-probes.js',
    'features/health-localstorage-probe.js',
    // Код страницы ученика: она работает отдельно от приложения, его модулей там нет.
    'features/training-quiz-export.js',
]);

const files = readdirSync(ROOT, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))
    .map((f) => {
        const text = readFileSync(join(ROOT, f), 'utf8');
        // Комментарии убираем: в них имена хранилищ допустимы.
        const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        return { name: relative('.', f).replaceAll('\\', '/'), code };
    });

/** Значение константы: сначала в самом файле, затем во всех остальных. */
function constant(name, code) {
    const re = new RegExp(`\\b${name}\\s*=\\s*['"]([^'"]+)['"]`);
    return (code.match(re) || files.map((f) => f.code.match(re)).find(Boolean))?.[1];
}

/** Первый аргумент вызова → ключ (или начало ключа для «ПРЕФИКС + имя»). */
function keyOf(arg, code) {
    const literal = arg.match(/^['"]([^'"]+)['"]/);
    if (literal) return literal[1];
    const id = arg.match(/^[A-Z][A-Z0-9_]*/);
    return id ? constant(id[0], code) : null;
}

const callsOf = (code, names) =>
    [...code.matchAll(new RegExp(`(?<!function )\\b(?:${names})\\(\\s*([^,)]+)`, 'g'))].map((m) =>
        m[1].trim(),
    );

describe('движок настроек', () => {
    it('никто не обращается к памяти браузера в обход', () => {
        const direct = files
            .filter((f) => !DIRECT.has(f.name))
            .filter((f) => /\b(?:local|session)Storage\s*(?:\??\.|\[|\)|;|,)/.test(
                f.code.replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, "''"),
            ))
            .map((f) => f.name);
        expect(direct).toEqual([]);
    });

    it('каждая запись localStorage описана в реестре', () => {
        const unknown = [];
        let seen = 0;
        for (const { name, code } of files) {
            if (name === 'services/settings-store.js' || name === 'features/training-quiz-export.js')
                continue;
            const calls = callsOf(
                code,
                'readSetting|writeSetting|readJsonSetting|writeJsonSetting|readNumberSetting|onSettingRestored',
            );
            for (const arg of calls) {
                const key = keyOf(arg, code);
                if (!key) continue; // ключ пришёл параметром — его описывает вызывающий
                seen += 1;
                if (!describeLocalKey(key)) unknown.push(`${name}: ${key}`);
            }
        }
        expect(unknown).toEqual([]);
        expect(seen).toBeGreaterThan(50);
    });

    it('каждая запись sessionStorage описана в реестре', () => {
        const unknown = files
            .filter((f) => f.name !== 'services/settings-store.js')
            .flatMap(({ name, code }) =>
                callsOf(code, 'readSession|writeSession')
                    .map((arg) => keyOf(arg, code))
                    .filter((key) => !Object.hasOwn(SESSION_ENTRIES, key))
                    .map((key) => `${name}: ${key}`),
            );
        expect(unknown).toEqual([]);
    });

    it('каждая запись хранилища preferences отнесена к виду', () => {
        const unknown = [];
        let seen = 0;
        for (const { name, code } of files) {
            const args = [
                ...code.matchAll(/(?:IndexedDB|getOne|save)(?:\?\.)?\(\s*['"]preferences['"],\s*(?:\{\s*id:\s*)?(['"][^'"]+['"]|[A-Z][A-Z0-9_]+)/g),
            ].map((m) => m[1]);
            for (const arg of args) {
                const key = keyOf(arg, code);
                seen += 1;
                if (!key || !Object.hasOwn(PREFERENCE_RECORDS, key)) unknown.push(`${name}: ${arg} → ${key}`);
            }
        }
        expect(unknown).toEqual([]);
        expect(seen).toBeGreaterThan(30);
    });
});
