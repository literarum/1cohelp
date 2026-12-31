#!/usr/bin/env node
/**
 * Сквозные проверки в настоящем Chromium (Playwright). Запуск: npm run e2e
 * Проверяет то, что юнит-тесты не видят: запуск страницы целиком, разделы, сохранение заметок,
 * откат/сохранение оформления, контраст (axe) в тёмной и светлой теме.
 */
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './static-server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const axeSource = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
const results = [];
let failed = 0;

/** Только нужные проверки: E2E_ONLY="помощник" npm run e2e */
const only = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY, 'i') : null;

async function check(name, fn) {
    if (only && !only.test(name)) return;
    const t0 = Date.now();
    try {
        await fn();
        results.push(`✓ ${name} (${Date.now() - t0} мс)`);
    } catch (e) {
        failed += 1;
        results.push(`✗ ${name}: ${e?.message || e}`);
    }
}
const assert = (cond, msg) => {
    if (!cond) throw new Error(msg);
};

const server = await startStaticServer(root);
const base = `http://127.0.0.1:${server.address().port}/index.html`;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => {
    window.__COPILOT_TEST_FAST_OVERLAY__ = true;
    try {
        localStorage.setItem('copilot1co:onboardingAutoOffered_v1', '1');
    } catch {
        /* ignore */
    }
});
await context.route('**/script.google.com/**', (r) => r.abort());

async function openApp() {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await page.goto(base);
    await page.waitForFunction(
        () => {
            const o = document.getElementById('custom-loading-overlay');
            return !o || getComputedStyle(o).display === 'none';
        },
        null,
        { timeout: 60000 },
    );
    await page.waitForTimeout(1200);
    const later = page.locator('#appConfirmModal:not(.hidden) button', { hasText: 'Позже' });
    if (await later.count()) await later.first().click();
    // Google заблокирован в тестовой сети: закрепляется карточка «нет связи» — закрываем уведомления.
    await page.evaluate(() => window.NotificationService?.clearAll?.(false));
    await page.evaluate(() =>
        document.querySelectorAll('.app-toast .app-toast__close, .app-toast [aria-label*="Закрыть"]').forEach((b) => b.click()),
    );
    await page.waitForTimeout(300);
    return { page, errors };
}

let app = await openApp();

await check('запуск без ошибок JavaScript', async () => {
    assert(app.errors.length === 0, app.errors.join(' | '));
    assert(await app.page.locator('#appContent').isVisible(), '#appContent не виден');
});

await check('все разделы открываются без ошибок', async () => {
    const tabs = await app.page.evaluate(() =>
        Array.from(document.querySelectorAll('.tab-content')).map((e) => e.id.replace(/Content$/, '')),
    );
    assert(tabs.length >= 10, `разделов: ${tabs.length}`);
    for (const t of tabs) {
        await app.page.evaluate((n) => window.setActiveTab(n), t);
        await app.page.waitForTimeout(250);
    }
    assert(app.errors.length === 0, app.errors.join(' | '));
});

await check('Избранное: список появляется один раз — без «Загрузка…» и повторного проявления', async () => {
    const p = app.page;
    await p.evaluate(async () => {
        const db = await import('/js/db/indexeddb.js');
        const { State } = await import('/js/app/state.js');
        const { loadInitialFavoritesCache } = await import('/js/features/favorites.js');
        window.__fav = [];
        for (let i = 0; i < 4; i++) {
            const id = await db.saveToIndexedDB('links', { title: `Ссылка ${i}`, link: `https://example.com/${i}` });
            window.__fav.push(id);
            await db.saveToIndexedDB('favorites', {
                itemType: 'link', originalItemId: String(id), title: `Ссылка ${i}`,
                originalItemSection: 'links', dateAdded: new Date().toISOString(),
            });
        }
        await loadInitialFavoritesCache?.();
        void State;
        window.setActiveTab('main');
    });
    await p.waitForTimeout(500);
    const seen = await p.evaluate(async () => {
        const panel = document.getElementById('favoritesContent');
        const out = { loading: 0, faded: 0, cards: 0, frames: 0 };
        window.setActiveTab('favorites');
        const until = performance.now() + 1200;
        while (performance.now() < until) {
            await new Promise(requestAnimationFrame);
            if (panel.classList.contains('hidden')) continue;
            out.frames++;
            if (/Загрузка избранного/.test(panel.textContent)) out.loading++;
            const cards = [...panel.querySelectorAll('#favoritesContainer > *')];
            out.cards = Math.max(out.cards, cards.length);
            // Прозрачность бывает только у панели целиком — карточки сами не гаснут.
            if (cards.some((c) => Number(getComputedStyle(c).opacity) < 0.95)) out.faded++;
        }
        return out;
    });
    assert(seen.cards >= 4, `карточек: ${JSON.stringify(seen)}`);
    assert(!seen.loading && !seen.faded, `мелькание: ${JSON.stringify(seen)}`);
    assert(app.errors.length === 0, app.errors.join(' | '));
});

await check('заметки сохраняются и переживают перезагрузку', async () => {
    await app.page.evaluate(() => window.setActiveTab('main'));
    await app.page.fill('#clientNotes', 'E2E: ИНН 7707083893');
    await app.page.locator('#clientNotes').press('End');
    await app.page.waitForTimeout(1500);
    await app.page.close();
    app = await openApp();
    const value = await app.page.inputValue('#clientNotes');
    assert(value === 'E2E: ИНН 7707083893', `после перезагрузки: ${JSON.stringify(value)}`);
});

await check('поле со ссылками: нет плавающей кнопки «Ссылка», выбор открывают «[[» и Ctrl+Shift+K', async () => {
    const p = app.page;
    await p.evaluate(() => window.setActiveTab('reglaments'));
    await p.evaluate(() => {
        const ta = document.createElement('textarea');
        ta.id = 'e2eAppLinkField';
        ta.dataset.appLinks = '';
        ta.style.cssText = 'width:400px;height:80px';
        document.getElementById('reglamentsContent').prepend(ta);
    });
    await p.focus('#e2eAppLinkField');
    await p.waitForTimeout(300);
    const fab = await p.evaluate(() => Boolean(document.querySelector('.al-fab')));
    assert(!fab, 'у поля снова появилась плавающая кнопка «Ссылка»');
    const pickerOpen = () => p.evaluate(() => Boolean(document.querySelector('.al-picker')?.getClientRects().length));
    await p.keyboard.type('см. [[');
    await p.waitForTimeout(300);
    assert(await pickerOpen(), '«[[» не открыл выбор объекта');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(200);
    assert(!(await pickerOpen()), 'Escape не закрыл выбор объекта');
    await p.focus('#e2eAppLinkField');
    await p.keyboard.press('Control+Shift+K');
    await p.waitForTimeout(300);
    assert(await pickerOpen(), 'Ctrl+Shift+K не открыл выбор объекта');
    await p.keyboard.press('Escape');
    await p.evaluate(() => document.getElementById('e2eAppLinkField')?.remove());
});

await check('режим новичка: выключен по умолчанию; помощник подсказывает, «Обработать» правит выделение', async () => {
    const p = app.page;
    assert(!(await p.isVisible('#noviceAssistantBtn')), 'кнопка помощника видна при выключенном режиме');
    await p.evaluate(async () => (await import('/js/features/novice/novice-mode.js')).applyNoviceMode(true));
    await p.evaluate(() => window.setActiveTab('main'));
    await p.fill('#clientNotes', 'Клиент не может подписать отчёт, рутокен не видит сертификат');
    await p.click('#noviceAssistantBtn');
    await p.waitForSelector('#noviceAssistantPanel .nv-topic', { timeout: 30000 });
    const topic = await p.textContent('#noviceAssistantPanel .nv-topic-title');
    assert(/подпись/i.test(topic || ''), `тема не распознана: ${topic}`);
    // Ctrl+Enter — новое обращение: подсказки по прошлому уходят и возвращаются, когда курсор снова в нём.
    const aboutOld = () => /подпис|рутокен/i.test(document.querySelector('#noviceAssistantPanel .nv-topic')?.textContent || '');
    await p.locator('#clientNotes').press('Control+End');
    await p.keyboard.press('Control+Enter');
    await p.waitForFunction(
        () => !/подпис|рутокен/i.test(document.querySelector('#noviceAssistantPanel .nv-topic')?.textContent || ''),
        null,
        { timeout: 5000 },
    );
    await p.click('#clientNotes', { position: { x: 60, y: 12 } });
    await p.waitForFunction(aboutOld, null, { timeout: 5000 });
    await p.keyboard.press('Control+End');
    await p.waitForFunction(
        () => !/подпис|рутокен/i.test(document.querySelector('#noviceAssistantPanel .nv-topic')?.textContent || ''),
        null,
        { timeout: 5000 },
    );
    await p.keyboard.press('Control+Alt+H');
    await p.waitForTimeout(200);
    assert(await p.evaluate(() => document.getElementById('noviceAssistantPanel').hidden), 'Ctrl+Alt+H не закрыл панель');
    await p.fill('#clientNotes', 'щас гляну че у вас с прогой');
    await p.focus('#clientNotes');
    await p.keyboard.press('Control+A');
    await p.keyboard.press('Control+Alt+P');
    await p.waitForSelector('#noviceProcessPopover', { timeout: 5000 });
    await p.click('#noviceProcessPopover .nv-btn--primary');
    const fixed = await p.inputValue('#clientNotes');
    // Как пишет наставник: запятая перед «что», «вы» строчными, без точки в конце реплики.
    assert(fixed === 'Сейчас проверю, что у вас с программой', `после «Обработать»: ${JSON.stringify(fixed)}`);
    await p.evaluate(async () => (await import('/js/features/novice/novice-mode.js')).applyNoviceMode(false));
    await p.fill('#clientNotes', '');
    assert(!(await p.isVisible('#noviceAssistantBtn')), 'кнопка помощника осталась после выключения');
    assert(app.errors.length === 0, app.errors.join(' | '));
});

await check('помощник: подсказки не пропадают, пока он переобучается', async () => {
    const p = app.page;
    // Окно «Что нового» после обновления (проверка запущена отдельно) — закрыть.
    await p.keyboard.press('Escape');
    await p.waitForTimeout(400);
    await p.evaluate(async () => (await import('/js/features/novice/novice-mode.js')).applyNoviceMode(true));
    await p.evaluate(() => window.setActiveTab('main'));
    await p.fill('#clientNotes', 'Клиент не может подписать отчёт, рутокен не видит сертификат');
    await p.click('#noviceAssistantBtn');
    await p.waitForSelector('#noviceAssistantPanel .nv-topic', { timeout: 30000 });
    // Каждая перерисовка записывается: был ли экран ожидания вместо подсказок.
    await p.evaluate(() => {
        const panel = document.getElementById('noviceAssistantPanel');
        window.__nvSeen = { draws: 0, gaps: 0, stop: null };
        const look = new MutationObserver(() => {
            if (!panel.querySelector('#nvTab-hints[aria-selected="true"]')) return;
            window.__nvSeen.draws++;
            if (panel.querySelector('.nv-loading') || !panel.querySelector('.nv-topic')) window.__nvSeen.gaps++;
        });
        look.observe(panel, { childList: true, subtree: true });
        window.__nvSeen.stop = () => look.disconnect();
    });
    // Новая закладка при открытом помощнике: знания пересобираются в фоне сами.
    await p.evaluate(async () => {
        const { saveToIndexedDB } = await import('/js/db/indexeddb.js');
        await saveToIndexedDB('bookmarks', {
            title: 'Рутокен не видит сертификат: проверка кварцевого разъёма',
            description: 'Клиент не может подписать отчёт — проверьте кварцевый разъём рутокена.',
            dateAdded: '2026-01-01T00:00:00.000Z',
        });
    });
    await p.type('#clientNotes', ' на новом компьютере');
    await p.waitForFunction(
        () => /кварцев/i.test(document.querySelector('#noviceAssistantPanel')?.textContent || ''),
        null,
        { timeout: 30000 },
    );
    // Полное переобучение вручную: специалист сразу вернулся к подсказкам — они на месте, и по
    // окончании его не уводят на «Обучение».
    await p.click('#nvTab-learn');
    await p.click('#nvlTab-control');
    await p.evaluate(() => {
        const b = [...document.querySelectorAll('#nvl-control button')].find(
            (x) => x.textContent.trim() === 'Обновить',
        );
        b.click();
        document.getElementById('nvTab-hints').click();
    });
    await p.waitForTimeout(4000);
    const seen = await p.evaluate(() => {
        window.__nvSeen.stop();
        const panel = document.getElementById('noviceAssistantPanel');
        return {
            ...window.__nvSeen,
            stop: null,
            hints: !!panel.querySelector('#nvTab-hints[aria-selected="true"]'),
            topic: !!panel.querySelector('.nv-topic'),
        };
    });
    assert(seen.draws > 0, 'подсказки ни разу не обновились');
    assert(seen.gaps === 0, `вместо подсказок показан экран ожидания (${seen.gaps} из ${seen.draws})`);
    assert(seen.hints && seen.topic, 'после переобучения специалиста увели с подсказок');
    await p.evaluate(async () => (await import('/js/features/novice/novice-mode.js')).applyNoviceMode(false));
    await p.fill('#clientNotes', '');
});

await check('оформление: «Отменить» откатывает, «Сохранить» сохраняет', async () => {
    const p = app.page;
    const primaryOf = (page) =>
        page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim());
    const primary = () => primaryOf(p);
    const before = await primary();
    await p.click('#customizeUIBtn');
    await p.waitForTimeout(400);
    await p.click('#openAppCustomizationModalBtn');
    await p.waitForTimeout(500);
    await p.click('[data-look="ocean"]');
    await p.waitForTimeout(300);
    assert((await primary()) !== before, 'образ не применился в предпросмотре');
    await p.click('#appCustomizationCancelBtn');
    await p.waitForTimeout(500);
    assert((await primary()) === before, 'отмена не вернула акцент');
    await p.click('[data-look="ocean"]');
    await p.waitForTimeout(300);
    await p.click('#appCustomizationSaveBtn');
    await p.waitForTimeout(800);
    const saved = await primary();
    await p.close();
    app = await openApp();
    assert((await primaryOf(app.page)) === saved, 'акцент не сохранился после перезагрузки');
    // вернуть стандартный образ для следующих проверок
    await app.page.click('#customizeUIBtn');
    await app.page.waitForTimeout(400);
    await app.page.click('#openAppCustomizationModalBtn');
    await app.page.waitForTimeout(500);
    await app.page.click('[data-look="classic"]');
    await app.page.click('#appCustomizationSaveBtn');
    await app.page.waitForTimeout(800);
    for (let i = 0; i < 2; i++) await app.page.keyboard.press('Escape');
});

for (const theme of ['dark', 'light']) {
    await check(`контраст WCAG AA (axe), тема ${theme}`, async () => {
        const p = app.page;
        await p.evaluate(async (t) => {
            const m = await import('/js/components/theme.js');
            m.setTheme(t);
        }, theme);
        await p.waitForTimeout(700);
        await p.evaluate(axeSource);
        const bad = [];
        for (const t of ['main', 'bookmarks', 'links', 'reglaments', 'clientAnalytics', 'xmlAnalyzer']) {
            await p.evaluate((n) => window.setActiveTab(n), t);
            await p.waitForTimeout(350);
            const r = await p.evaluate(async () =>
                (await window.axe.run(document.getElementById('appContent'), { runOnly: ['color-contrast'] })).violations.flatMap((v) =>
                    v.nodes.map((n) => n.target.join(' ')),
                ),
            );
            bad.push(...r.map((s) => `${t}: ${s}`));
        }
        assert(bad.length === 0, `${bad.length} нарушений: ${bad.slice(0, 5).join('; ')}`);
    });
}

await check('оверлей загрузки: кадры по стадиям (непустые, гамма, вспышка, затухание)', async () => {
    const page = await context.newPage();
    await page.goto(base.replace('index.html', 'sw.js'));
    const origin = base.replace('/index.html', '');
    const stats = await page.evaluate(async (origin) => {
        document.documentElement.dataset.motion = 'full';
        document.body.innerHTML = '<canvas id="c" style="width:960px;height:600px;display:block"></canvas>';
        document.body.style.margin = '0';
        const { createSphereRenderer } = await import(`${origin}/js/features/loading-overlay/sphere-renderer.js`);
        const out = {};
        for (const theme of ['dark', 'light']) {
            document.documentElement.dataset.loadingOverlayTheme = theme;
            const canvas = document.getElementById('c');
            const r = createSphereRenderer(canvas);
            r.start();
            r.stop();
            const ctx = canvas.getContext('2d');
            const measure = (t, e) => {
                const t0 = performance.now();
                r.renderAt(t, e);
                const ms = performance.now() - t0;
                const { width: w, height: h } = canvas;
                const data = ctx.getImageData(0, 0, w, h).data;
                let lit = 0;
                let sum = 0;
                let inGamut = 0;
                let colored = 0;
                for (let i = 0; i < data.length; i += 16) {
                    const R = data[i];
                    const G = data[i + 1];
                    const B = data[i + 2];
                    const A = data[i + 3] / 255;
                    const l = (0.2126 * R + 0.7152 * G + 0.0722 * B) * A;
                    sum += l;
                    if (A > 0.05) lit += 1;
                    const max = Math.max(R, G, B);
                    const min = Math.min(R, G, B);
                    if (A > 0.05 && max - min > 25) {
                        colored += 1;
                        // Гамма «синий → фиолетовый → маджента»: синий канал не слабее зелёного.
                        if (B >= G) inGamut += 1;
                    }
                }
                const n = data.length / 16;
                const cx = Math.round(w / 2);
                const cy = Math.round(h * 0.44);
                const c = ctx.getImageData(cx - 2, cy - 2, 4, 4).data;
                return {
                    ms,
                    coverage: lit / n,
                    mean: sum / n,
                    gamut: colored ? inGamut / colored : 1,
                    center: (c[0] + c[1] + c[2]) / 3,
                };
            };
            out[theme] = {
                steady: measure(5, null),
                flash: measure(6, 0.3),
                burst: measure(6, 0.6),
                end: measure(6, 1),
            };
        }
        return out;
    }, origin);
    await page.close();
    for (const theme of ['dark', 'light']) {
        const s = stats[theme];
        assert(s.steady.coverage > 0.3, `${theme}: кадр почти пустой (${s.steady.coverage.toFixed(2)})`);
        assert(s.steady.gamut > 0.9, `${theme}: цвета вне гаммы (${s.steady.gamut.toFixed(2)})`);
        assert(s.steady.center > 150, `${theme}: ядро не светится (${s.steady.center})`);
        for (const [k, v] of Object.entries(s)) assert(v.ms < 120, `${theme}/${k}: кадр ${v.ms.toFixed(0)} мс`);
    }
    const d = stats.dark;
    assert(d.flash.mean > d.steady.mean * 2, `вспышка не ярче покоя (${d.flash.mean.toFixed(1)} / ${d.steady.mean.toFixed(1)})`);
    assert(d.end.mean < d.burst.mean, 'к концу финала кадр не гаснет');
    assert(d.end.coverage < 0.05, `после финала на холсте остались частицы (${d.end.coverage.toFixed(2)})`);
});

await check('оверлей «Сверхновая»: кадры по стадиям (свет, вспышка, ударные волны, затухание)', async () => {
    const page = await context.newPage();
    await page.goto(base.replace('index.html', 'sw.js'));
    const origin = base.replace('/index.html', '');
    const s = await page.evaluate(async (origin) => {
        document.documentElement.dataset.motion = 'full';
        document.body.innerHTML = '<canvas id="c" style="width:960px;height:600px;display:block"></canvas>';
        document.body.style.margin = '0';
        const { createNovaRenderer } = await import(`${origin}/js/features/loading-overlay/nova-renderer.js`);
        const canvas = document.getElementById('c');
        const r = createNovaRenderer(canvas);
        r.start();
        r.stop();
        r.setProgress(60);
        const ctx = canvas.getContext('2d');
        const measure = (t, e) => {
            const t0 = performance.now();
            r.renderAt(t, e);
            const ms = performance.now() - t0;
            const { width: w, height: h } = canvas;
            const data = ctx.getImageData(0, 0, w, h).data;
            let lit = 0;
            let sum = 0;
            let bright = 0;
            for (let i = 0; i < data.length; i += 16) {
                const A = data[i + 3] / 255;
                const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * A;
                sum += l;
                if (A > 0.05) lit += 1;
                if (l > 200) bright += 1;
            }
            const n = data.length / 16;
            const c = ctx.getImageData(Math.round(w / 2) - 2, Math.round(h * 0.44) - 2, 4, 4).data;
            return { ms, coverage: lit / n, mean: sum / n, bright: bright / n, center: (c[0] + c[1] + c[2]) / 3 };
        };
        return {
            steady: measure(5, null),
            flash: measure(6, 0.3),
            burst: measure(6, 0.6),
            end: measure(6, 1),
        };
    }, origin);
    await page.close();
    assert(s.steady.coverage > 0.5, `кадр почти пустой (${s.steady.coverage.toFixed(2)})`);
    assert(s.steady.center > 200, `ядро не светится (${s.steady.center})`);
    assert(s.steady.bright > 0.01, `мало света (${s.steady.bright.toFixed(3)})`);
    for (const [k, v] of Object.entries(s)) assert(v.ms < 120, `${k}: кадр ${v.ms.toFixed(0)} мс`);
    assert(s.flash.mean > s.steady.mean * 2, `вспышка не ярче покоя (${s.flash.mean.toFixed(1)} / ${s.steady.mean.toFixed(1)})`);
    assert(s.end.mean < s.burst.mean, 'к концу финала кадр не гаснет');
    assert(s.end.coverage < 0.05, `после финала на холсте остались частицы (${s.end.coverage.toFixed(2)})`);
});

await check('закладка: изображение между строками — вставка, кадр, сохранение, просмотр, удаление', async () => {
    const { page: p, errors } = await openApp();
    await p.evaluate(() => window.setActiveTab('bookmarks'));
    await p.evaluate(() => window.showAddBookmarkModal());
    await p.waitForSelector('#bookmarkModal:not(.hidden) #bookmarkDescriptionEditor');
    await p.fill('#bookmarkTitle', 'E2E: изображение в тексте');
    await p.click('#bookmarkDescriptionEditor');
    await p.keyboard.type('Первая строка');
    await p.keyboard.press('Enter');
    await p.keyboard.type('Вторая строка');
    await p.evaluate(async () => {
        const p1 = document.querySelector('#bookmarkDescriptionEditor p');
        const r = document.createRange();
        r.selectNodeContents(p1);
        r.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        const c = document.createElement('canvas');
        c.width = 800;
        c.height = 450;
        c.getContext('2d').fillRect(0, 0, 800, 450);
        const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
        const dt = new DataTransfer();
        dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
        document
            .querySelector('#bookmarkDescriptionEditor')
            .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await p.waitForFunction(() => document.querySelector('#bookmarkDescriptionEditor figure img')?.naturalWidth > 0, null, { timeout: 10000 });
    const order = await p.evaluate(() => Array.from(document.querySelector('#bookmarkDescriptionEditor').children, (n) => n.tagName).join(','));
    assert(order === 'P,FIGURE,P', `изображение не между строками: ${order}`);
    assert(await p.isVisible('.bm-fig-hud'), 'нет панели настроек изображения');
    await p.click('[aria-label="Справа, текст обтекает слева"]');
    await p.click('[aria-label="Кадрировать"]');
    await p.waitForSelector('.bm-crop-overlay');
    await p.keyboard.press('Alt+ArrowLeft');
    await p.keyboard.press('Escape');
    assert(!(await p.isVisible('.bm-crop-overlay')), 'Esc не закрыл кадрирование');
    // Форма с правками спрашивает, и фокус — в вопросе, а не в редакторе под ним.
    await p.waitForFunction(() => document.activeElement?.closest('#unsavedConfirmModal'), null, { timeout: 5000 });
    await p.keyboard.press('Escape');
    await p.waitForSelector('#unsavedConfirmModal', { state: 'hidden', timeout: 5000 });
    assert(await p.isVisible('#bookmarkModal'), 'ответ «Остаться» закрыл форму');
    await p.click('#saveBookmarkBtn');
    await p.waitForFunction(() => document.getElementById('bookmarkModal').classList.contains('hidden'), null, { timeout: 10000 });
    const saved = await p.evaluate(async () => {
        const { getAllFromIndexedDB } = await import('/js/db/indexeddb.js');
        const bm = (await getAllFromIndexedDB('bookmarks')).find((b) => b.title === 'E2E: изображение в тексте');
        const shots = (await getAllFromIndexedDB('screenshots')).filter((s) => s.parentId === bm.id);
        return { id: bm.id, html: bm.descriptionHtml, shots: shots.length };
    });
    assert(/<figure data-shot="\d+" data-align="right"/.test(saved.html) && saved.shots === 1, `сохранено: ${JSON.stringify(saved)}`);
    await p.evaluate((id) => window.showBookmarkDetailModal(id), saved.id);
    await p.waitForFunction(() => document.querySelector('#bookmarkDetailTextContent figure img')?.naturalWidth > 0, null, { timeout: 10000 });
    await p.keyboard.press('Escape');
    await p.evaluate((id) => window.showEditBookmarkModal(id), saved.id);
    await p.waitForFunction(() => document.querySelector('#bookmarkDescriptionEditor figure img')?.naturalWidth > 0, null, { timeout: 10000 });
    await p.click('#bookmarkDescriptionEditor figure .bm-fig-frame');
    await p.keyboard.press('Delete');
    await p.click('#saveBookmarkBtn');
    await p.waitForFunction(() => document.getElementById('bookmarkModal').classList.contains('hidden'), null, { timeout: 10000 });
    const left = await p.evaluate(async (id) => {
        const { getAllFromIndexedDB } = await import('/js/db/indexeddb.js');
        return (await getAllFromIndexedDB('screenshots')).filter((s) => s.parentId === id).length;
    }, saved.id);
    assert(left === 0, 'удалённое из текста изображение осталось в базе');
    assert(errors.length === 0, errors.join(' | '));
    await p.close();
});

await check('многооконность: вторая закладка открывается рядом, Backspace закрывает переднее окно, Esc — все', async () => {
    const { page: p, errors } = await openApp();
    const ids = await p.evaluate(async () => {
        const db = await import('/js/db/indexeddb.js');
        const out = [];
        for (const title of ['E2E окно 1', 'E2E окно 2']) {
            out.push(await db.saveToIndexedDB('bookmarks', { title, description: `Текст: ${title}`, url: '', folder: null }));
        }
        return out;
    });
    await p.reload();
    await p.waitForFunction(() => {
        const o = document.getElementById('custom-loading-overlay');
        return !o || getComputedStyle(o).display === 'none';
    }, null, { timeout: 60000 });
    await p.evaluate(() => window.NotificationService?.clearAll?.(false));
    await p.evaluate(() => window.setActiveTab('bookmarks'));
    const card = (id) => p.locator(`#bookmarksContainer .bookmark-item[data-id="${id}"] h3`).first();
    await card(ids[0]).waitFor({ state: 'visible', timeout: 10000 });
    await card(ids[0]).click();
    await p.waitForFunction(() => /окно 1/.test(document.getElementById('bookmarkDetailTitle')?.textContent || ''), null, { timeout: 10000 });
    const floating = await p.evaluate(() => document.getElementById('bookmarkDetailModal').classList.contains('mw-floating'));
    assert(floating, 'окно закладки открылось модалкой с затемнением — страница под ним недоступна');
    // Окно появляется с анимацией масштаба: пока она идёт, панель меньше итоговой, и точка,
    // свободная сейчас, после анимации может оказаться под окном (так падало на медленном CI).
    await p.evaluate(() => {
        const m = document.getElementById('bookmarkDetailModal');
        return Promise.all(
            document
                .getAnimations()
                .filter((a) => m.contains(a.effect?.target))
                .map((a) => a.finished.catch(() => {})),
        );
    });
    // Щелчок мышью по видимой части второй карточки — окно первой закладки не модальное.
    // Окно открывается по центру и может накрыть карточку: тогда его отодвигают за заголовок.
    const freePoint = () => p.evaluate((id) => {
        const el = document.querySelector(`#bookmarksContainer .bookmark-item[data-id="${id}"]`);
        el.scrollIntoView({ block: 'nearest' });
        const r = el.getBoundingClientRect();
        for (let y = r.top + 6; y < r.bottom; y += 8) {
            for (let x = r.left + 6; x < r.right; x += 12) {
                const hit = document.elementFromPoint(x, y);
                if (hit && el.contains(hit) && !hit.closest('button, a, input')) return { x, y };
            }
        }
        return null;
    }, ids[1]);
    let point = await freePoint();
    if (!point) {
        const t = await p.locator('#bookmarkDetailTitle').boundingBox();
        const y = t.y + t.height / 2;
        await p.mouse.move(t.x + 20, y);
        await p.mouse.down();
        await p.mouse.move(t.x + 200, y + 60, { steps: 6 });
        await p.mouse.move(t.x + 420, y + 120, { steps: 6 });
        await p.mouse.up();
        await p.waitForTimeout(400);
        point = await freePoint();
    }
    assert(point, 'вторая карточка закрыта окном, даже когда его отодвинули, — щёлкнуть по ней нельзя');
    await p.mouse.click(point.x, point.y);
    await p.waitForFunction(() => /окно 2/.test(document.getElementById('bookmarkDetailTitle')?.textContent || ''), null, { timeout: 10000 });
    const layout = await p.evaluate(() => {
        const live = document.getElementById('bookmarkDetailModal');
        const copy = document.querySelector('[data-mw-clone]:not(.hidden)');
        const r = (o) => o?.querySelector('.mw-panel, .mw-clone-panel')?.getBoundingClientRect();
        const a = r(live);
        const b = r(copy);
        return {
            copyText: copy?.textContent || '',
            overlap: a && b ? Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) : -1,
            front: live.classList.contains('mw-front'),
        };
    });
    assert(/окно 1/.test(layout.copyText), 'первая закладка не осталась на экране рядом со второй');
    assert(layout.overlap === 0, `окна перекрываются на ${layout.overlap}px`);
    assert(layout.front, 'впереди не окно с новой закладкой');
    const windows = () =>
        p.evaluate(() => ({
            live: !document.getElementById('bookmarkDetailModal').classList.contains('hidden'),
            copies: document.querySelectorAll('[data-mw-clone]:not(.hidden)').length,
        }));
    await p.keyboard.press('Backspace');
    await p.waitForTimeout(500);
    const after = await windows();
    assert(!after.live && after.copies === 1, `Backspace закрыл не переднее окно: ${JSON.stringify(after)}`);
    await card(ids[1]).evaluate((el) => el.click());
    await p.waitForFunction(() => !document.getElementById('bookmarkDetailModal').classList.contains('hidden'), null, { timeout: 10000 });
    await p.waitForTimeout(500);
    const both = await windows();
    assert(both.live && both.copies === 1, `снова открыты не оба окна: ${JSON.stringify(both)}`);
    await p.keyboard.press('Escape');
    await p.waitForFunction(
        () => !document.querySelector('#bookmarkDetailModal:not(.hidden), [data-mw-clone]:not(.hidden)'),
        null,
        { timeout: 5000 },
    );
    assert(errors.length === 0, errors.join(' | '));
    await p.evaluate(async (list) => {
        const db = await import('/js/db/indexeddb.js');
        for (const id of list) await db.deleteFromIndexedDB('bookmarks', id);
    }, ids);
    await p.close();
});

await browser.close();
server.close();
console.log(results.join('\n'));
if (failed) {
    console.error(`\nE2E: провалено проверок — ${failed}`);
    process.exit(1);
}
console.log('\nE2E: все проверки пройдены');
