/** @vitest-environment jsdom */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import {
    computeBodyFlags,
    initStyleFlags,
    isOverlayShown,
    isSectionHead,
    markSectionHeads,
    syncHtmlMirror,
} from './style-flags.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

function modal(id, cls = '') {
    const el = document.createElement('div');
    el.id = id;
    el.className = `fixed inset-0 ${cls}`.trim();
    return el;
}

describe('style-flags: условия как у прежних :has()', () => {
    afterEach(() => {
        document.body.replaceChildren();
        document.body.className = '';
        document.documentElement.className = '';
    });

    it('окно показано: без .hidden и без display: none', () => {
        const el = modal('xModal');
        expect(isOverlayShown(el)).toBe(true);
        el.classList.add('hidden');
        expect(isOverlayShown(el)).toBe(false);
        el.classList.remove('hidden');
        el.setAttribute('style', 'display: none;');
        expect(isOverlayShown(el)).toBe(false);
    });

    it('учитываются дети и внуки body, но не глубже; id должен оканчиваться на Modal', () => {
        const deep = document.createElement('div');
        const mid = document.createElement('div');
        mid.appendChild(modal('deepModal'));
        deep.appendChild(mid);
        document.body.appendChild(deep);
        document.body.appendChild(modal('notAWindow'));
        expect(computeBodyFlags(document.body).open).toBe(false);

        const wrap = document.createElement('div');
        wrap.appendChild(modal('grandModal'));
        document.body.appendChild(wrap);
        expect(computeBodyFlags(document.body).open).toBe(true);
    });

    it('отчёт о здоровье: только видимый и с display flex', () => {
        const h = modal('healthReportModal');
        document.body.appendChild(h);
        expect(computeBodyFlags(document.body).health).toBe(false);
        h.setAttribute('style', 'display: flex;');
        expect(computeBodyFlags(document.body).health).toBe(true);
        h.classList.add('hidden');
        expect(computeBodyFlags(document.body).health).toBe(false);
    });

    it('зеркало классов body на html', () => {
        document.body.classList.add('modal-open', 'mw-free');
        syncHtmlMirror();
        const html = document.documentElement;
        expect(html.classList.contains('is-body-modal-open')).toBe(true);
        expect(html.classList.contains('is-body-mw-free')).toBe(true);
        expect(html.classList.contains('is-body-ac-studio-open')).toBe(false);
        document.body.classList.remove('modal-open');
        syncHtmlMirror();
        expect(html.classList.contains('is-body-modal-open')).toBe(false);
    });

    it('шапка раздела: первый div (не .grid) с h2 у себя или во вложенном div', () => {
        document.body.innerHTML = `
            <div id="appContent"><div class="tab-content"><div>
                <div id="a"><div><h2>Раздел</h2></div></div>
                <div id="b"><h2>Не первый</h2></div>
            </div><div>
                <div id="c" class="grid"><h2>Сетка</h2></div>
            </div><div>
                <div id="d"><div><div><h2>Слишком глубоко</h2></div></div></div>
            </div></div></div>`;
        const ids = (id) => document.getElementById(id);
        expect(isSectionHead(ids('a'))).toBe(true);
        expect(isSectionHead(ids('b'))).toBe(false);
        expect(isSectionHead(ids('c'))).toBe(false);
        expect(isSectionHead(ids('d'))).toBe(false);
        markSectionHeads(ids('appContent'));
        expect([...document.querySelectorAll('.section-head')].map((e) => e.id)).toEqual(['a']);
    });
});

describe('style-flags: наблюдение', () => {
    let stop = () => {};
    afterEach(() => {
        stop();
        document.body.replaceChildren();
        document.body.className = '';
        document.documentElement.className = '';
    });

    it('открытие/закрытие окна и смена классов body обновляют флаги', async () => {
        document.body.innerHTML =
            '<div id="appContent"><div class="tab-content"><div></div></div></div>';
        stop = initStyleFlags(document);
        expect(document.body.classList.contains('has-open-modal')).toBe(false);

        const m = modal('addModal', 'hidden');
        document.body.appendChild(m);
        await flush();
        expect(document.body.classList.contains('has-open-modal')).toBe(false);
        m.classList.remove('hidden');
        await flush();
        expect(document.body.classList.contains('has-open-modal')).toBe(true);
        m.remove();
        await flush();
        expect(document.body.classList.contains('has-open-modal')).toBe(false);

        document.body.classList.add('ac-studio-open');
        await flush();
        expect(document.documentElement.classList.contains('is-body-ac-studio-open')).toBe(true);
    });

    it('шапка, вставленная в раздел позже, получает .section-head', async () => {
        document.body.innerHTML =
            '<div id="appContent"><div class="tab-content"><div id="blk"></div></div></div>';
        stop = initStyleFlags(document);
        const head = document.createElement('div');
        head.innerHTML = '<h2>Регламенты</h2>';
        document.getElementById('blk').appendChild(head);
        await flush();
        expect(head.classList.contains('section-head')).toBe(true);
    });

    it('повторный запуск не создаёт второго набора наблюдателей', () => {
        stop = initStyleFlags(document);
        const again = initStyleFlags(document);
        expect(again).not.toBe(stop);
        again();
        // первый остаётся рабочим: остановка не бросает
        expect(() => stop()).not.toThrow();
    });
});

describe('style-flags: широкие :has() не вернулись в CSS', () => {
    const files = [];
    const walk = (dir) => {
        for (const n of readdirSync(dir)) {
            const p = join(dir, n);
            if (statSync(p).isDirectory()) walk(p);
            else if (n.endsWith('.css') && n !== 'tailwind.generated.css') files.push(p);
        }
    };
    walk('css');
    const css = files
        .map((f) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
        .join('\n');

    it.each([
        ['html:has(', /\bhtml:has\(/],
        ['body:has(', /\bbody:has\(/],
        ['div:has(', /(^|[\s,>+~(])div(\.[\w-]+)*:has\(/m],
        ['div:first-child…:has(', /div:first-child[^{]*:has\(/],
        ['.win-hblock :has(', /\.win-hblock\s+:has\(/],
        [':is(button, a):not(:has(', /:is\(button, a\):not\(:has\(/],
    ])('нет %s', (_label, re) => {
        expect(css).not.toMatch(re);
    });
});
