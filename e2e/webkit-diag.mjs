// Временная диагностика: от чего падает страница в WebKit.
import * as playwright from 'playwright';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './static-server.mjs';
const server = await startStaticServer(join(dirname(fileURLToPath(import.meta.url)), '..'));
const base = `http://127.0.0.1:${server.address().port}/index.html`;
const V = {
    base: {},
    noSW: { ctx: { serviceWorkers: 'block' } },
    reduced: { ctx: { reducedMotion: 'reduce' } },
    noWebGL: { init: () => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return /webgl/.test(t) ? null : g.call(this, t, ...a); }; } },
    noCanvas: { init: () => { HTMLCanvasElement.prototype.getContext = () => null; } },
    noWorker: { init: () => { delete window.Worker; } },
    noFilter: { css: '*,*::before,*::after{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;filter:none!important}' },
    noAnim: { css: '*,*::before,*::after{animation:none!important;transition:none!important}' },
};
const pick = process.env.ONLY?.split(',') || Object.keys(V);
for (const n of pick) {
    const v = V[n];
    const b = await playwright.webkit.launch();
    const t0 = Date.now();
    let crashed = 0;
    let shown = 0;
    try {
        const c = await b.newContext({ viewport: { width: 1440, height: 900 }, ...v.ctx });
        await c.addInitScript(() => { window.__COPILOT_TEST_FAST_OVERLAY__ = true; localStorage.setItem('copilot1co:onboardingAutoOffered_v1', '1'); });
        if (v.init) await c.addInitScript(v.init);
        if (v.css) await c.addInitScript((css) => document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); }), v.css);
        await c.route('**/script.google.com/**', (r) => r.abort());
        const p = await c.newPage();
        p.on('crash', () => (crashed = Date.now() - t0));
        p.on('console', (m) => m.type() === 'error' && console.log(`   [${n}]`, m.text().slice(0, 200)));
        await p.goto(base);
        await p.waitForFunction(() => { const o = document.getElementById('custom-loading-overlay'); return typeof window.setActiveTab === 'function' && (!o || getComputedStyle(o).display === 'none'); }, null, { timeout: 40000 });
        shown = Date.now() - t0;
        for (let i = 0; i < 16 && !crashed; i++) await new Promise((r) => setTimeout(r, 500));
        if (!crashed) await p.evaluate(() => 1);
        console.log(`${n}: ${crashed ? `УПАЛ на ${crashed} мс` : 'жив'}; показан на ${shown} мс`);
    } catch (e) {
        console.log(`${n}: ${crashed ? `УПАЛ на ${crashed} мс` : 'ошибка'}; показан ${shown}; ${String(e.message).split('\n')[0]}`);
    }
    await b.close().catch(() => {});
}
server.close();
