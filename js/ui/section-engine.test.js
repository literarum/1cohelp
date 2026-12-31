/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSection, PREPARE_BUDGET } from './section-engine.js';

const anim = () => vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function page() {
    document.body.innerHTML =
        '<div id="a" class="tab-content">Старый</div>' +
        '<div id="b" class="tab-content hidden"><div data-section-id="b"></div></div>';
    const b = document.getElementById('b');
    b.animate = anim();
    return { a: document.getElementById('a'), b, host: b.firstElementChild };
}
const card = () => {
    const el = document.createElement('div');
    el.className = 'view-item';
    el.animate = anim();
    return el;
};
const fades = (el) => el.animate.mock.calls.filter(([frames]) => 'opacity' in frames[0]).length;

afterEach(() => document.body.replaceChildren());

describe('движок переходов между разделами', () => {
    it('раздел собирается, пока виден прежний; карточки отдельно не проявляются', async () => {
        const { a, b, host } = page();
        const el = card();
        let during;
        await openSection({
            panel: b,
            prepare: true,
            render: async () => {
                during = [a.classList.contains('hidden'), b.classList.contains('hidden')];
                await wait(5);
                host.append(el);
            },
        });
        expect(during).toEqual([false, true]);
        expect(a.classList.contains('hidden')).toBe(true);
        expect(b.classList.contains('hidden')).toBe(false);
        expect(fades(b)).toBe(1);
        expect(fades(el)).toBe(0);
    });

    it('долгая сборка не держит переход; опоздавшая карточка проявляется один раз', async () => {
        const { a, b, host } = page();
        const el = card();
        const done = openSection({
            panel: b,
            prepare: true,
            render: async () => {
                await wait(PREPARE_BUDGET + 120);
                host.append(el);
            },
        });
        await wait(PREPARE_BUDGET + 40);
        expect(a.classList.contains('hidden')).toBe(true);
        await done;
        expect(fades(el)).toBe(1);
    });

    it('перерисовка уже показанного списка ничего не проявляет заново', async () => {
        const { b, host } = page();
        host.append(card());
        const el = card();
        await openSection({
            panel: b,
            render: async () => {
                await wait(30);
                host.replaceChildren(el);
            },
        });
        expect(fades(el)).toBe(0);
    });

    it('отменённый переход не показывает раздел, сбой сборки не оставляет пустой экран', async () => {
        const { a, b } = page();
        const onSwap = vi.fn();
        const shown = await openSection({
            panel: b,
            prepare: true,
            render: () => {},
            isCurrent: () => false,
            onSwap,
        });
        expect([shown, a.classList.contains('hidden'), onSwap.mock.calls.length]).toEqual([
            false,
            false,
            0,
        ]);
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        await openSection({
            panel: b,
            prepare: true,
            render: () => {
                throw new Error('x');
            },
        });
        expect(b.classList.contains('hidden')).toBe(false);
        log.mockRestore();
    });

    it('панели показывает и анимирует только движок', () => {
        const users = execSync("git ls-files -co --exclude-standard 'js/*.js' script.js", {
            encoding: 'utf8',
        })
            .split('\n')
            .filter((f) => f && !f.endsWith('.test.js'))
            .filter((f) => /\banimateSectionEntrance\b/.test(readFileSync(f, 'utf8')));
        expect(users.sort()).toEqual(['js/ui/motion.js', 'js/ui/section-engine.js']);
    });
});
