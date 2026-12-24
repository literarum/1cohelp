#!/usr/bin/env node
/**
 * Обновляет версию активов во всех местах сразу:
 *   sw.js (ASSET_QUERY_VERSION, MAIN_CSS_QUERY_VERSION, VERSION),
 *   js/constants-pwa.js (ASSET_QUERY_VERSION),
 *   index.html (?v=... у скриптов и стилей).
 *
 *   npm run bump               → версия вида 20261116-1405
 *   npm run bump -- my-label   → 20261116-my-label
 *   npm run bump -- --check    → только проверить, что версии совпадают (для CI)
 *
 * Кроме того, вшивает в sw.js манифест precache: все файлы приложения с хешами содержимого
 * (атомарное обновление, см. комментарий в начале sw.js). --check проверяет, что манифест
 * соответствует файлам: после любой правки нужно запустить `npm run bump`.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = {
    sw: join(root, 'sw.js'),
    pwa: join(root, 'js/constants-pwa.js'),
    html: join(root, 'index.html'),
};

const read = (p) => readFileSync(p, 'utf8');

export function currentVersions() {
    const sw = read(files.sw);
    const pwa = read(files.pwa);
    const html = read(files.html);
    const pick = (re, s) => (s.match(re) || [])[1] || null;
    return {
        swAsset: pick(/const ASSET_QUERY_VERSION = '([^']+)'/, sw),
        swCss: pick(/const MAIN_CSS_QUERY_VERSION = '([^']+)'/, sw),
        swVersion: pick(/const VERSION = `([^`]+)`/, sw),
        pwa: pick(/export const ASSET_QUERY_VERSION = '([^']+)'/, pwa),
        html: [...new Set([...html.matchAll(/\?v=([\w.-]+)/g)].map((m) => m[1]))],
    };
}

/** Корневые файлы и каталоги приложения, которые загружает браузер. */
const ROOT_FILES = ['index.html', 'script.js', 'manifest.webmanifest', 'client-notes-standalone.html'];
const ROOT_DIRS = ['js', 'css', 'fonts', 'icons', 'vendor'];
/** Крупные необязательные библиотеки: кэшируются при первом использовании (vendor-кэш SW). */
const LAZY_VENDOR = [
    'vendor/xlsx/',
    'vendor/fontkit/',
    'vendor/pdf-lib/',
    'vendor/tailwind-fallback/',
    'vendor/hunspell-ru/',
    'vendor/pdfjs/',
];
const SKIP_FILE = /(\.test\.js|\.md|\.DS_Store|\.map)$/;

function walk(dir, out) {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else out.push(full);
    }
    return out;
}

/** @returns {Array<[string, string]>} [путь от корня, sha256 (16 hex)] — отсортировано */
export function computePrecacheManifest() {
    const files = [];
    for (const f of ROOT_FILES) files.push(join(root, f));
    for (const d of ROOT_DIRS) walk(join(root, d), files);
    return files
        .map((full) => relative(root, full).split(sep).join('/'))
        .filter((rel) => !SKIP_FILE.test(rel) && !LAZY_VENDOR.some((p) => rel.startsWith(p)))
        .sort()
        .map((rel) => [
            rel,
            createHash('sha256').update(readFileSync(join(root, rel))).digest('hex').slice(0, 16),
        ]);
}

/**
 * Версии алгоритмов обучения помощника. Выученное хранится между запусками, пока не изменились
 * данные или сам алгоритм. Номер сборки меняется и от правки CSS, поэтому версия каждого этапа —
 * хеш его кода: корневые модули этапа и всё, что они импортируют.
 */
const LEARN_STAGES = {
    abbr: ['novice-slang.js'],
    topics: ['novice-diagnosis.js', 'novice-slang.js', 'novice-stem.js'],
    ranker: [
        'novice-reranker.js',
        'novice-deep.js',
        'novice-facets.js',
        'novice-applicability.js',
        'novice-terminology.js',
        'novice-stem.js',
        '../semantic-engine.js',
    ],
};
const learnFile = join(root, 'js/features/novice/novice-versions.js');

function closure(entry, seen) {
    if (seen.has(entry)) return seen;
    seen.add(entry);
    for (const m of read(entry).matchAll(/^(?:import|export)\b[^;'"]*?from\s+'(\.[^']+)'/gm))
        closure(join(dirname(entry), m[1]), seen);
    return seen;
}

/** @returns {Record<string, string>} этап → версия его кода */
export function computeLearnVersions() {
    const out = {};
    for (const [stage, roots] of Object.entries(LEARN_STAGES)) {
        const seen = new Set();
        for (const r of roots) closure(join(dirname(learnFile), r), seen);
        // Номер сборки не часть алгоритма.
        seen.delete(files.pwa);
        const h = createHash('sha256');
        for (const f of [...seen].sort()) h.update(relative(root, f)).update(readFileSync(f));
        out[stage] = h.digest('hex').slice(0, 12);
    }
    return out;
}

function learnSource(v = computeLearnVersions()) {
    const lines = Object.entries(v).map(([k, x]) => `    ${k}: '${x}',`);
    return `'use strict';

/**
 * Версии алгоритмов обучения помощника (создаётся командой npm run bump, вручную не править).
 * Меняются, только когда изменился код этапа: обновление вида приложения не стирает выученное.
 */
export const LEARN_VERSIONS = Object.freeze({
${lines.join('\n')}
});
`;
}

const MANIFEST_RE = /(\/\/ <precache-manifest>[^\n]*\n)[\s\S]*?(\/\/ <\/precache-manifest>)/;

function manifestSource(entries) {
    const lines = entries.map(([p, h]) => `    [${JSON.stringify(p)}, '${h}'],`);
    return `const PRECACHE_MANIFEST = [\n${lines.join('\n')}\n];\n`;
}

/** Вшивает манифест в текст sw.js (sw.js сам в манифест не входит). */
export function withManifest(swText, entries = computePrecacheManifest()) {
    if (!MANIFEST_RE.test(swText)) throw new Error('В sw.js нет маркеров <precache-manifest>');
    return swText.replace(MANIFEST_RE, (_, open, close) => `${open}${manifestSource(entries)}${close}`);
}

function check() {
    const v = currentVersions();
    const all = [v.swAsset, v.swCss, v.swVersion, v.pwa, ...v.html];
    const ok = all.every((x) => x && x === v.swAsset) && v.html.length === 1;
    if (!ok) {
        console.error('Версии активов расходятся:', JSON.stringify(v, null, 2));
        process.exit(1);
    }
    if (read(learnFile) !== learnSource()) {
        console.error(
            'novice-versions.js не соответствует коду обучения — запустите `npm run bump`.',
        );
        process.exit(1);
    }
    const sw = read(files.sw);
    if (withManifest(sw) !== sw) {
        console.error(
            'Манифест precache в sw.js не соответствует файлам приложения — запустите `npm run bump`.',
        );
        process.exit(1);
    }
    console.log(`Версия активов согласована: ${v.swAsset}`);
}

function bump(label) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    // Время — UTC (одинаково на любой машине); в интерфейсе показывается в местном времени.
    const date = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
    const suffix = label
        ? label.replace(/[^\w.-]+/g, '-')
        : `${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
    const next = `${date}-${suffix}`;
    const v = currentVersions();
    let sw = read(files.sw)
        .replace(/(const ASSET_QUERY_VERSION = ')[^']+(')/, `$1${next}$2`)
        .replace(/(const MAIN_CSS_QUERY_VERSION = ')[^']+(')/, `$1${next}$2`)
        .replace(/(const VERSION = `)[^`]+(`)/, `$1${next}$2`);
    writeFileSync(files.sw, sw);
    writeFileSync(
        files.pwa,
        read(files.pwa).replace(/(export const ASSET_QUERY_VERSION = ')[^']+(')/, `$1${next}$2`),
    );
    let html = read(files.html);
    for (const old of v.html) html = html.split(`?v=${old}`).join(`?v=${next}`);
    writeFileSync(files.html, html);
    writeFileSync(learnFile, learnSource());
    // Манифест — после всех правок (index.html и constants-pwa.js уже с новой версией).
    const entries = computePrecacheManifest();
    writeFileSync(files.sw, withManifest(read(files.sw), entries));
    console.log(`Версия активов: ${v.swAsset} → ${next} (файлов в манифесте: ${entries.length})`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
    const args = process.argv.slice(2);
    if (args.includes('--check')) check();
    else bump(args.find((a) => !a.startsWith('-')));
}
