#!/usr/bin/env node
/**
 * Основные действия в разных движках: BROWSER=chromium|firefox|webkit npm run e2e:browsers
 * WebKit — движок Safari. Подробные проверки — в smoke.mjs (Chromium).
 */
import * as playwright from 'playwright';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './static-server.mjs';

const name = process.env.BROWSER || 'chromium';
const server = await startStaticServer(join(dirname(fileURLToPath(import.meta.url)), '..'));
const base = `http://127.0.0.1:${server.address().port}/index.html`;
const browser = await playwright[name].launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => {
    window.__COPILOT_TEST_FAST_OVERLAY__ = true;
    localStorage.setItem('copilot1co:onboardingAutoOffered_v1', '1');
});
await context.route('**/script.google.com/**', (r) => r.abort());

const errors = [];
let failed = 0;
const assert = (cond, msg) => {
    if (!cond) throw new Error(msg);
};
async function check(title, fn) {
    const t0 = Date.now();
    errors.length = 0;
    try {
        await fn();
        assert(!errors.length, errors.join(' | '));
        console.log(`✓ ${title} (${Date.now() - t0} мс)`);
    } catch (e) {
        failed += 1;
        console.log(
            `✗ ${title}: ${e?.message || e}${errors.length ? ` | ошибки: ${errors.join(' | ')}` : ''}`,
        );
    }
}

const page = await context.newPage();
page.setDefaultTimeout(15000);
page.on('pageerror', (e) => errors.push(String(e.message || e)));
async function open() {
    await page.goto(base);
    await page.waitForFunction(
        () => {
            const o = document.getElementById('custom-loading-overlay');
            return (
                typeof window.setActiveTab === 'function' &&
                (!o || getComputedStyle(o).display === 'none')
            );
        },
        null,
        { timeout: 90000 },
    );
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.NotificationService?.clearAll?.(false));
}
const notes = (text) => page.fill('#clientNotes', text);
const warning = () =>
    page.evaluate(() => {
        const b = document.getElementById('clientNotesInnWarnings');
        return b.hidden ? '' : b.textContent.trim();
    });

await check('приложение запускается', async () => {
    await open();
    assert(await page.isVisible('#appContent'), 'экран приложения не показан');
});

await check('все разделы открываются', async () => {
    const tabs = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.tab-content'), (e) => e.id.replace(/Content$/, '')),
    );
    assert(tabs.length >= 10, `разделов: ${tabs.length}`);
    for (const t of tabs) {
        await page.evaluate((n) => window.setActiveTab(n), t);
        await page.waitForTimeout(250);
        // «Чёрный список» сначала спрашивает согласие
        const accept = page.locator('#acceptBlacklistWarningBtn');
        if (await accept.count()) await accept.click();
        assert(await page.isVisible(`#${t}Content`), `раздел ${t} не показан`);
    }
    await page.evaluate(() => window.setActiveTab('main'));
});

await check(
    'ИНН и телефон в заметках; после Ctrl+Enter прошлое обращение не проверяется',
    async () => {
        await notes('1) ИНН 7707083893 89161234567');
        await page.waitForTimeout(700);
        assert((await warning()) === '', `телефон принят за ИНН: ${await warning()}`);
        await notes('1) ИНН 7707083894 не входит');
        await page.waitForTimeout(700);
        assert(/7707083894/.test(await warning()), 'опечатка в ИНН не показана');
        await page.locator('#clientNotes').press('End');
        await page.keyboard.press('Control+Enter');
        await page.waitForTimeout(700);
        assert(
            /─{3,}\n2\) $/.test(await page.inputValue('#clientNotes')),
            'нет линии нового обращения',
        );
        assert(
            (await warning()) === '',
            `предупреждение по прошлому обращению осталось: ${await warning()}`,
        );
        // щелчок в старое обращение его не возвращает
        await page.evaluate(() => document.getElementById('clientNotes').setSelectionRange(3, 3));
        await page.keyboard.type(' ');
        await page.waitForTimeout(700);
        assert((await warning()) === '', 'предупреждение вернулось от курсора в старом обращении');
    },
);

await check('заметки переживают перезагрузку', async () => {
    await notes('проверка сохранения');
    await page.waitForTimeout(1500);
    await open();
    assert(
        (await page.inputValue('#clientNotes')) === 'проверка сохранения',
        'заметки не сохранились',
    );
    await notes('');
});

await check('закладка: добавить, открыть, закрыть', async () => {
    await page.evaluate(() => window.setActiveTab('bookmarks'));
    await page.evaluate(() => window.showAddBookmarkModal());
    await page.waitForSelector('#bookmarkModal:not(.hidden) #bookmarkDescriptionEditor');
    await page.fill('#bookmarkTitle', 'Проверка браузера');
    await page.click('#bookmarkDescriptionEditor');
    await page.keyboard.type('Текст закладки');
    await page.click('#saveBookmarkBtn');
    await page.waitForSelector('#bookmarkModal', { state: 'hidden' });
    const saved = await page.evaluate(async () => {
        const { getAllFromIndexedDB } = await import('/js/db/indexeddb.js');
        return (await getAllFromIndexedDB('bookmarks')).find(
            (b) => b.title === 'Проверка браузера',
        );
    });
    assert(saved?.description === 'Текст закладки', `сохранено: ${JSON.stringify(saved)}`);
    await page.evaluate((id) => window.showBookmarkDetailModal(id), saved.id);
    await page.waitForSelector('#bookmarkDetailModal', { state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#bookmarkDetailModal', { state: 'hidden' });
});

await check('поиск находит закладку', async () => {
    await page.fill('#searchInput', 'Проверка браузера');
    await page.waitForFunction(() =>
        /Проверка браузера/i.test(document.getElementById('searchResults')?.innerText || ''),
    );
    await page.fill('#searchInput', '');
});

await check('настройки открываются и закрываются', async () => {
    await page.evaluate(() => window.setActiveTab('main'));
    await page.click('#customizeUIBtn');
    await page.waitForFunction(() =>
        document.querySelector(
            '[role="dialog"]:not(.hidden), .customization-studio, #customizeUIModal:not(.hidden)',
        ),
    );
    await page.keyboard.press('Escape');
});

await browser.close();
server.close();
if (failed) {
    console.error(`\n${name}: провалено проверок — ${failed}`);
    process.exit(1);
}
console.log(`\n${name}: все проверки пройдены`);
