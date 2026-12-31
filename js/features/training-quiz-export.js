/**
 * Выдача тестов ученикам:
 *  - файл для приложения (один тест или комплект: тесты, модули, файлы);
 *  - самостоятельная страница: один .html, открывается в любом браузере, даже без интернета;
 *  - версия для печати с ключом.
 * Страница собирается из тех же исходников, что и тренажёр приложения: вопросы, проверка и
 * вид совпадают, отдельной копии проигрывателя нет.
 */

import { escapeHtml as esc } from '../utils/text.js';
import { answerText, DEFAULT_RULES, typeOf } from './training-quiz-core.js';
import { normalizeMentorQuizPack, parseMentorPackImport } from './training-mentor-packs.js';
import { normalizeUserTrackRecord } from './training-user-curriculum.js';

export const KIT_KIND = 'mentorKit';
const CORE = 'js/features/training-quiz-core.js';
const PLAYER = 'js/features/training-quiz-session.js';
const STYLE = 'css/components/quiz-player.css';

/** Имя файла без опасных символов. */
export const fileTitle = (title) =>
    String(title || 'test')
        .replace(/[^\w\-\u0400-\u04FF]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 72) || 'test';

// ---------------------------------------------------------------------------
// Комплект
// ---------------------------------------------------------------------------
const forStudent = (pack) => {
    const { draft: _draft, received: _received, archivedAt: _archived, ...rest } = pack;
    return rest;
};

export function buildKit({ title, message = '', packs = [], tracks = [], files = [] }) {
    return `${JSON.stringify(
        {
            copilot1coExport: true,
            kind: KIT_KIND,
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            generator: 'Copilot1CO',
            title,
            message,
            packs: packs.filter((p) => p.questions.length).map(forStudent),
            tracks: tracks.map(({ archivedAt: _archived, ...t }) => t),
            files,
        },
        null,
        1,
    )}\n`;
}

/**
 * Любой файл от наставника → единый вид.
 * @returns {{ ok: true, title: string, message: string, packs: object[], tracks: object[], files: object[] } | { ok: false, message: string }}
 */
export function parseTrainingFile(source) {
    // Самостоятельную страницу теста тоже можно загрузить в приложение.
    const page = /<script type="application\/octet-stream" id="quiz-data">([^<]+)<\/script>/.exec(source);
    const text = page ? decodePayload(page[1]) : source;
    let o = null;
    try {
        o = JSON.parse(text);
    } catch {
        return { ok: false, message: 'Это не файл с тестом: приложение не может его прочитать.' };
    }
    if (o?.copilot1coExport === true && o.kind === KIT_KIND) {
        if (Number(o.schemaVersion) !== 1)
            return {
                ok: false,
                message: 'Файл создан в более новой версии приложения — обновите Copilot 1СО.',
            };
        const list = (x) => (Array.isArray(x) ? x : []);
        const kit = {
            ok: true,
            title: String(o.title || '').slice(0, 300),
            message: String(o.message || '').slice(0, 3000),
            packs: list(o.packs).map(normalizeMentorQuizPack).filter(Boolean),
            tracks: list(o.tracks)
                .map(normalizeUserTrackRecord)
                .filter((t) => t?.steps.length),
            files: list(o.files),
        };
        if (!kit.packs.length && !kit.tracks.length && !kit.files.length)
            return { ok: false, message: 'В файле нет ни тестов, ни модулей, ни материалов.' };
        return kit;
    }
    const one = parseMentorPackImport(text);
    if (!one.ok) return one;
    return {
        ok: true,
        title: one.pack.title,
        message: '',
        packs: [one.pack],
        tracks: [],
        files: Array.isArray(o.files) ? o.files : [],
    };
}

// ---------------------------------------------------------------------------
// Самостоятельная страница
// ---------------------------------------------------------------------------
function encodePayload(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}
const decodePayload = (b64) => {
    try {
        return new TextDecoder().decode(Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0)));
    } catch {
        return '';
    }
};

/** Модуль → обычный код: без импортов (их заменяет заготовка страницы) и без export. */
export const inlineModule = (source) =>
    source
        .replace(/^import\s[^;]*?;[^\S\n]*$/gm, '')
        .replace(/^export (?=const|let|function|async|class)/gm, '')
        // Закрывающий тег внутри строки оборвал бы скрипт страницы.
        .replace(/<\/(?=script)/gi, '<\\/');

async function readAsset(path) {
    const res = await fetch(new URL(`../../${path}`, import.meta.url));
    if (!res.ok) throw new Error(`Не удалось прочитать ${path}`);
    return res.text();
}

/** Чем заменены службы приложения вне его. Имена — как в импортах training-quiz-session.js. */
const SHIMS = `
const activateModalFocus = () => {};
const deactivateModalFocus = () => {};
const isReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = (fn, or) => { try { return fn(); } catch { return or; } };
const readJsonSetting = (k) => store(() => JSON.parse(localStorage.getItem(k)), null);
const writeJsonSetting = (k, v) => store(() => localStorage.setItem(k, JSON.stringify(v)));
const removeSetting = (k) => store(() => localStorage.removeItem(k));
const listenKeys = (run) => { addEventListener('keydown', run, true); return () => removeEventListener('keydown', run, true); };
const pushEscape = () => () => {};
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
`;

/** Запуск страницы. Выполняется в браузере ученика, внешних зависимостей нет. */
const BOOT = `
const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(document.getElementById('quiz-data').textContent.trim()), (c) => c.charCodeAt(0))));
const pack = data.pack;
const rules = normalizeRules(pack.rules);
const key = 'page:' + pack.id + ':' + pack.updatedAt;
const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {
        const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select();
        const ok = document.execCommand('copy'); t.remove(); return ok;
    }
}
const attempts = () => Number(readJsonSetting(key + ':attempts')) || 0;
const spent = () => rules.attempts > 0 && attempts() >= rules.attempts;
const start = document.getElementById('start');
function refresh() {
    const open = isQuizStarted(key, pack.questions);
    start.textContent = open ? 'Продолжить' : attempts() ? 'Пройти ещё раз' : 'Начать';
    start.disabled = !open && spent();
    document.getElementById('spent').hidden = !start.disabled;
}
start.addEventListener('click', () => openQuizSession({
    title: pack.title, questions: pack.questions, threshold: rules.threshold / 100, rules, saveKey: key,
    noRestart: spent,
    onFinish: (sum, session, partial) => { if (!partial) writeJsonSetting(key + ':attempts', attempts() + 1); },
    onClose: refresh,
    share: {
        name: readJsonSetting('page:student') || '',
        code: (name, sum, session) => { writeJsonSetting('page:student', name); return encodeResult(buildResult({ pack, session, sum, student: name })); },
        copy,
        save: (code, name) => save(new Blob([code], { type: 'text/plain' }), 'Результат ' + name.replace(/[^\\wа-яё -]+/gi, '_') + '.txt'),
    },
}));
for (const b of document.querySelectorAll('[data-file]')) b.addEventListener('click', () => {
    const f = data.files[Number(b.dataset.file)];
    save(new Blob([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], { type: f.type }), f.name);
});
refresh();
`;

/** Условия словами — на странице ученика, в приложении и на печати. */
export function rulesText(pack) {
    const r = { ...DEFAULT_RULES, ...pack.rules };
    const n = r.take > 0 ? Math.min(r.take, pack.questions.length) : pack.questions.length;
    return [
        `Вопросов: ${n}`,
        `нужно ${r.threshold}\u00a0% верных${r.mode === 'exam' ? '' : ' с первого раза'}`,
        r.mode === 'exam' ? 'зачёт, ответы сразу не показываются' : null,
        r.mode === 'exam' && r.minutes ? `время: ${r.minutes} мин` : null,
        r.attempts ? `попыток: ${r.attempts}` : null,
    ].filter(Boolean);
}

const PAGE_CSS = `
:root{--motion-fast:.12s;--motion-base:.2s;--motion-slow:.35s;--ease-standard:ease;--ease-out:ease-out;--color-primary:#7c3aed;--color-text-on-primary:#fff;--ui-focus-ring-width:2px;--ui-focus-ring-color:#7c3aed;--ui-disabled-opacity:.6;--page:#f4f4f7;--card:#fff;--text:#111216;--text-2:#55565c;--line:rgba(15,23,42,.12)}
html.dark{--page:#12151d;--card:#1e2330;--text:#f3f4f6;--text-2:#a9adb8;--line:rgba(255,255,255,.12)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;font:1rem/1.55 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:var(--text);background:var(--page)}
.page{max-width:44rem;margin:0 auto;padding:2.5rem 1rem;display:grid;gap:1.25rem}.page h1{margin:0;font-size:1.75rem;line-height:1.25}.page p{margin:0}
.muted{color:var(--text-2)}.box{padding:1.125rem 1.25rem;border:1px solid var(--line);border-radius:1rem;background:var(--card);overflow-wrap:anywhere}.box img{max-width:100%;height:auto}
.box table{border-collapse:collapse}.box :is(td,th){padding:.375rem .625rem;border:1px solid var(--line)}
.page button{min-height:2.75rem;padding:.5rem 1.25rem;border:0;border-radius:.75rem;font:inherit;font-weight:600;cursor:pointer;color:var(--text);background:color-mix(in srgb,var(--text) 9%,transparent)}
.page #start{justify-self:start;color:#fff;background:var(--color-primary)}.page button:disabled{opacity:.55;cursor:default}.files{display:flex;flex-wrap:wrap;gap:.5rem}
.fas{font-style:normal}.fa-times::before{content:'✕'}.fa-check::before,.fa-circle-check::before{content:'✓'}.fa-circle-xmark::before{content:'✕'}.fa-circle-info::before{content:'i'}.fa-rotate-left::before,.fa-rotate::before{content:'↻'}.fa-chevron-up::before{content:'↑'}.fa-chevron-down::before{content:'↓'}.fa-crosshairs::before{content:'◎'}
`;

/**
 * Страница теста одним файлом.
 * @param {object} pack
 * @param {object[]} files материалы (packFiles)
 * @param {(path: string) => Promise<string>} [read]
 */
export async function buildStandalonePage(pack, files = [], read = readAsset) {
    const [core, player, style] = await Promise.all([read(CORE), read(PLAYER), read(STYLE)]);
    const clean = forStudent(pack);
    const payload = encodePayload(
        JSON.stringify({
            copilot1coExport: true,
            kind: 'mentorQuizPack',
            schemaVersion: 2,
            pack: clean,
            files,
        }),
    );
    return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob: https:">
<title>${esc(pack.title)}</title>
<style>${PAGE_CSS}${style}</style>
<script>if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark');</script>
</head>
<body>
<main class="page">
<h1>${esc(pack.title)}</h1>
${pack.subtitle ? `<p class="muted">${esc(pack.subtitle)}</p>` : ''}
<p class="muted">${esc(rulesText(pack).join(' · '))}</p>
${pack.instructionsHtml ? `<div class="box">${pack.instructionsHtml}</div>` : ''}
${files.length ? `<div class="box"><p><b>Материалы</b></p><div class="files">${files.map((f, i) => `<button type="button" data-file="${i}">${esc(f.name)}</button>`).join('')}</div></div>` : ''}
<button type="button" id="start">Начать</button>
<p id="spent" class="muted" hidden>Попытки закончились.</p>
<noscript><p>Для теста нужен JavaScript. Откройте файл в обычном браузере.</p></noscript>
</main>
<script type="application/octet-stream" id="quiz-data">${payload}</script>
<script type="module">
${SHIMS}
${inlineModule(core)}
${inlineModule(player)}
${BOOT}
</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// Печать
// ---------------------------------------------------------------------------
function printQuestion(q, i) {
    const li = (x, mark = '☐') => `<li><span>${mark}</span>${esc(x)}</li>`;
    let body = '<p class="line"></p>';
    const type = typeOf(q);
    if (type === 'single' || type === 'multi')
        body = `<ul>${q.options.map((o) => li(o, type === 'multi' ? '☐' : '○')).join('')}</ul>`;
    // По алфавиту: на бумаге порядок не должен подсказывать ответ.
    const mixed = (list) => [...list].sort((a, b) => a.localeCompare(b, 'ru'));
    if (type === 'order') body = `<ul>${mixed(q.options).map((o) => li(o, '___')).join('')}</ul>`;
    if (type === 'match')
        body = `<table><tr><td><ol>${q.pairs.map(([a]) => `<li>${esc(a)} — ____</li>`).join('')}</ol></td><td><ol type="А">${mixed(q.pairs.map((p) => p[1])).map((b) => `<li>${esc(b)}</li>`).join('')}</ol></td></tr></table>`;
    const hint = { multi: 'Отметьте все верные', order: 'Поставьте номера по порядку', match: 'Впишите буквы' }[type];
    return `<section><h3>${i + 1}. ${esc(q.question)}</h3>${q.image ? `<img src="${esc(q.image)}" alt="">` : ''}${hint ? `<p class="hint">${hint}</p>` : ''}${body}</section>`;
}

export function buildPrintPage(pack) {
    return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>${esc(pack.title)}</title><style>
body{font:11.5pt/1.45 Georgia,'Times New Roman',serif;color:#000;margin:0}h1{font-size:18pt;margin:0 0 4pt}h2{font-size:15pt;margin:0 0 10pt}h3{font-size:12pt;margin:0 0 4pt}
section{margin:0 0 14pt;break-inside:avoid}ul{list-style:none;margin:0;padding:0}ul li{display:flex;gap:8pt;margin:2pt 0}ol{margin:0;padding-left:18pt}table{width:100%}td{width:50%;vertical-align:top}
.who{margin:10pt 0 16pt}.hint{margin:0 0 4pt;font-style:italic}.line{border-bottom:1px solid #000;height:18pt;margin:0}.key{break-before:page}.key p{margin:0 0 6pt;white-space:pre-line}img{max-width:100%;max-height:8cm}@page{margin:18mm}
</style></head><body><h1>${esc(pack.title)}</h1><p>${esc(rulesText({ ...pack, rules: { ...pack.rules, take: 0 } }).join(' · '))}</p>
<p class="who">Имя ______________________________ Дата ______________</p>
${pack.instructionsHtml || ''}${pack.questions.map(printQuestion).join('')}
<div class="key"><h2>Ответы для наставника</h2>${pack.questions.map((q, i) => `<p><b>${i + 1}.</b> ${esc(answerText(q))}</p>`).join('')}</div></body></html>`;
}
