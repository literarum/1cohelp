#!/usr/bin/env node
/**
 * Основные действия в разных движках: BROWSER=chromium|firefox|webkit npm run e2e:browsers
 * WebKit — движок Safari. Подробные проверки — в smoke.mjs (Chromium).
 */
import * as playwright from 'playwright';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

await check('док появляется только при двух окнах, помощник не в счёт', async () => {
    const dock = () => page.isVisible('#mwDock');
    await page.evaluate(async () =>
        (await import('./js/features/novice/novice-panel.js')).openNovicePanel(),
    );
    await page.waitForSelector('#noviceAssistantWindow', { state: 'visible' });
    await page.click('#customizeUIBtn');
    await page.waitForSelector('#customizeUIModal', { state: 'visible' });
    await page.waitForTimeout(500);
    assert(!(await dock()), 'док показан при одном окне');
    await page.evaluate(() => window.showAddBookmarkModal());
    await page.waitForSelector('#mwDock', { state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#customizeUIModal', { state: 'hidden' });
    await page.waitForSelector('#mwDock', { state: 'hidden' });
    await page.evaluate(async () =>
        (await import('./js/features/novice/novice-panel.js')).closeNovicePanel(),
    );
});

await check('«Оформление» при закрытии гаснет один раз', async () => {
    await page.evaluate(() => document.getElementById('openAppCustomizationModalBtn').click());
    await page.waitForSelector('#appCustomizationModal', { state: 'visible' });
    await page.waitForTimeout(1000);
    const rise = await page.evaluate(
        () =>
            new Promise((resolve) => {
                const modal = document.getElementById('appCustomizationModal');
                let low = 1;
                let worst = 0;
                const started = performance.now();
                const frame = () => {
                    if (modal.getClientRects().length) {
                        const opacity = Number(getComputedStyle(modal).opacity);
                        low = Math.min(low, opacity);
                        worst = Math.max(worst, opacity - low);
                    }
                    if (performance.now() - started < 900) requestAnimationFrame(frame);
                    else resolve(worst);
                };
                document.getElementById('closeAppCustomizationModalBtn').click();
                requestAnimationFrame(frame);
            }),
    );
    assert(rise < 0.1, `окно проявилось снова: ${rise.toFixed(2)}`);
    await page.waitForSelector('#appCustomizationModal', { state: 'hidden' });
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
    await page.waitForSelector('#customizeUIModal', { state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#customizeUIModal', { state: 'hidden' });
});

await check(
    'наставник: тест собран, отправлен страницей, пройден, результат в журнале',
    async () => {
        const root = page.locator('#trainingMount');
        const press = (name) => root.getByRole('button', { name, exact: true }).first().click();
        const tab = (name) => root.getByRole('tab', { name, exact: true }).click();
        const save = async (from, button, file) => {
            const [d] = await Promise.all([from.waitForEvent('download'), button.click()]);
            const path = join(tmp, file);
            await d.saveAs(path);
            return path;
        };
        const tmp = mkdtempSync(join(tmpdir(), 'mentor-'));
        await page.evaluate(() => window.setActiveTab('training'));
        // «Нет связи» (тестовая сеть) закрепляется справа вверху, над переключателем режима.
        await page.evaluate(() => window.NotificationService?.clearAll?.(false));
        await page.evaluate(() =>
            document.querySelectorAll('.app-toast .app-toast__close').forEach((b) => b.click()),
        );
        await page.waitForTimeout(400);
        await tab('Наставник');
        await press('Новый тест');
        await root.locator('.tst-title').fill('Проверка наставника');
        await press('Вставить списком');
        await page
            .locator('#trainingPasteModal textarea')
            .fill('1. Цвет неба?\nа) Синий *\nб) Красный\n\n2. Столица России\nОтвет: Москва');
        await page.locator('#trainingPasteModal .nvl-btn--primary').click();
        await root.getByRole('tab', { name: 'Правила', exact: true }).click();
        await tab('Зачёт');
        await press('Отправить');
        const file = await save(
            page,
            page.locator('#trainingSendModal .nvl-btn--primary').first(),
            'test.html',
        );
        await page.keyboard.press('Escape');
        await page.waitForSelector('#trainingSendModal', { state: 'detached' });

        const student = await context.newPage();
        student.on('pageerror', (e) => errors.push(`страница ученика: ${e.message}`));
        await student.goto(pathToFileURL(file).href);
        await student.click('#start');
        for (let i = 0; i < 2; i++) {
            const question = await student.locator('.tq-question').innerText();
            if (/неба/.test(question))
                await student.locator('.tq-opt', { hasText: 'Красный' }).click();
            else await student.locator('.tq-card .tq-input').fill('москва');
            await student.locator('.tq-card .tq-btn--primary').last().click();
        }
        await student.fill('[data-role="student"]', 'Мария Тестовая');
        const code = await save(student, student.locator('[data-tq="save"]'), 'result.txt');
        await student.close();

        await press('Готово');
        await tab('Ученики');
        await page.setInputFiles('#trainingResultFile', code);
        await root.getByRole('button', { name: /Мария Тестовая/ }).click();
    await root.getByText('Что пока не знает').waitFor();
        const text = await root.innerText();
        assert(
            /50\s%/.test(text) && /Цвет неба/.test(text),
            `страница ученика: ${text.slice(0, 300)}`,
        );
        await tab('Ученик');
    },
);

await browser.close();
server.close();
if (failed) {
    console.error(`\n${name}: провалено проверок — ${failed}`);
    process.exit(1);
}
console.log(`\n${name}: все проверки пройдены`);
