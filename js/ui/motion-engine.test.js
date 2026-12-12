import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import postcss from 'postcss';
import {
    applyMotionMode,
    MOTION_DISTANCE,
    MOTION_DURATION,
    MOTION_DURATION_CALM,
    MOTION_EASE,
    MOTION_SCALE_FROM,
} from '../utils/motion-pref.js';
import Motion, {
    collapse,
    duration,
    easing,
    enter,
    exit,
    presetFrom,
    shake,
    stagger,
    transition,
} from './motion-engine.js';

const ROOT = process.cwd();
const motionCss = () =>
    postcss.parse(readFileSync(resolve(ROOT, 'css/components/motion.css'), 'utf8'));

/** Значения custom properties из первого правила с данным селектором. */
function tokensOf(selector) {
    const out = {};
    motionCss().walkRules((rule) => {
        if (rule.selector !== selector) return;
        rule.walkDecls((d) => {
            if (d.prop.startsWith('--')) out[d.prop] = d.value.trim();
        });
    });
    return out;
}

const norm = (v) => v.replace(/\s+/g, '');

function fakeEl() {
    const el = document.createElement('div');
    el.animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
    return el;
}

afterEach(() => {
    applyMotionMode('auto', { persistMirror: false });
    vi.restoreAllMocks();
});

describe('токены CSS и JS — один источник правды', () => {
    it('длительности, кривые, сдвиги и масштаб в motion.css совпадают с motion-pref.js', () => {
        const t = tokensOf(':root');
        for (const [name, ms] of Object.entries(MOTION_DURATION)) {
            expect(t[`--motion-${name}`], name).toBe(`${ms}ms`);
        }
        const cssEase = {
            standard: 'standard',
            out: 'out',
            in: 'in',
            emphasized: 'emph',
            spring: 'spring',
        };
        for (const [name, css] of Object.entries(cssEase)) {
            expect(norm(t[`--ease-${css}`]), name).toBe(norm(MOTION_EASE[name]));
        }
        expect(t['--motion-distance-sm']).toBe(`${MOTION_DISTANCE.sm}px`);
        expect(t['--motion-distance']).toBe(`${MOTION_DISTANCE.md}px`);
        expect(t['--motion-distance-lg']).toBe(`${MOTION_DISTANCE.lg}px`);
        expect(t['--motion-scale-from']).toBe(String(MOTION_SCALE_FROM));
    });

    it('«Спокойный» режим в CSS короче и без сдвигов — как в JS', () => {
        const t = tokensOf("html[data-motion='calm']");
        for (const [name, ms] of Object.entries(MOTION_DURATION_CALM)) {
            expect(t[`--motion-${name}`], name).toBe(`${ms}ms`);
            expect(ms).toBeLessThan(MOTION_DURATION[name]);
        }
        expect(t['--motion-distance']).toBe('0px');
        expect(t['--motion-scale-from']).toBe('1');
        expect(t['--ease-spring']).toBe('var(--ease-out)');
    });

    it('кривые объявлены один раз — только в motion.css', () => {
        const files = ['css/components/motion-premium.css'];
        for (const f of files) {
            const css = postcss.parse(readFileSync(resolve(ROOT, f), 'utf8'));
            css.walkDecls((d) => {
                expect(
                    d.prop.startsWith('--ease-') ||
                        /^--motion-(instant|fast|base|slow|slower)$/.test(d.prop),
                    `${f} ${d.prop}`,
                ).toBe(false);
            });
        }
    });
});

describe('движок: режимы движения', () => {
    it('full: шкала полной длительности, пресеты со сдвигом', () => {
        applyMotionMode('auto', { persistMirror: false });
        document.documentElement.setAttribute('data-motion', 'full');
        expect(duration('fast')).toBe(MOTION_DURATION.fast);
        expect(duration('slow')).toBe(MOTION_DURATION.slow);
        expect(easing('spring')).toBe(MOTION_EASE.spring);
        expect(presetFrom('rise')).toEqual({
            opacity: 0,
            transform: `translateY(${MOTION_DISTANCE.md}px)`,
        });
        expect(transition('opacity', 'base', 'out')).toBe(
            `opacity ${MOTION_DURATION.base}ms ${MOTION_EASE.out}`,
        );
    });

    it('calm: короче, только прозрачность, без перелёта и каскада', () => {
        applyMotionMode('calm', { persistMirror: false });
        expect(duration('base')).toBe(MOTION_DURATION_CALM.base);
        expect(easing('spring')).toBe(MOTION_EASE.out);
        expect(presetFrom('pop')).toEqual({ opacity: 0 });
        const els = [fakeEl(), fakeEl(), fakeEl()];
        stagger(els, 'rise');
        els.forEach((el) => expect(el.animate.mock.calls[0][1].delay).toBe(0));
        expect(shake(fakeEl())).toBeNull();
    });

    it('reduce: ничего не анимируется, выход разрешается сразу', async () => {
        applyMotionMode('reduce', { persistMirror: false });
        const el = fakeEl();
        expect(duration('slow')).toBe(0);
        expect(transition('transform')).toBe('none');
        expect(enter(el, 'pop')).toBeNull();
        await expect(exit(el)).resolves.toBeNull();
        await expect(collapse(el)).resolves.toBeUndefined();
        expect(el.animate).not.toHaveBeenCalled();
    });

    it('появление — кривая out (окна — emphasized), исчезновение — in и короче', async () => {
        applyMotionMode('auto', { persistMirror: false });
        document.documentElement.setAttribute('data-motion', 'full');
        const el = fakeEl();
        enter(el, 'rise');
        expect(el.animate.mock.calls[0][1]).toMatchObject({
            duration: MOTION_DURATION.base,
            easing: MOTION_EASE.out,
        });
        enter(el, 'pop');
        expect(el.animate.mock.calls[1][1].easing).toBe(MOTION_EASE.emphasized);
        await exit(el, 'rise');
        const [frames, opts] = el.animate.mock.calls[2];
        expect(opts).toMatchObject({
            duration: MOTION_DURATION.fast,
            easing: MOTION_EASE.in,
            fill: 'forwards',
        });
        expect(frames[1].transform).toBe(`translateY(${MOTION_DISTANCE.md / 2}px)`);
    });

    it('stagger ограничивает число и шаг каскада', () => {
        applyMotionMode('auto', { persistMirror: false });
        document.documentElement.setAttribute('data-motion', 'full');
        const els = Array.from({ length: 40 }, fakeEl);
        const anims = stagger(els, 'rise', { step: 20, max: 5, limit: 10 });
        expect(anims).toHaveLength(10);
        expect(els[9].animate.mock.calls[0][1].delay).toBe(100);
        expect(els[10].animate).not.toHaveBeenCalled();
    });

    it('единый объект Motion по умолчанию', () => {
        expect(Object.isFrozen(Motion)).toBe(true);
        expect(Motion.enter).toBe(enter);
    });
});

/* ---------- Сторож: в стилях нет «своих» длительностей и кривых ---------- */

function cssFiles(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) out.push(...cssFiles(p));
        else if (p.endsWith('.css') && !/tailwind/.test(name)) out.push(p);
    }
    return out;
}
const OVERLAY = /custom-loading-overlay|overlayPreviewLayer|loading-overlay/;
const PROP = /^(transition|animation)(-duration|-timing-function)?$/;

describe('сторож единой шкалы', () => {
    it('transition/animation во всех CSS используют токены (кроме декоративных циклов и долгих эффектов)', () => {
        const offenders = [];
        for (const file of cssFiles(resolve(ROOT, 'css'))) {
            const css = postcss.parse(readFileSync(file, 'utf8'));
            css.walkDecls((d) => {
                if (!PROP.test(d.prop)) return;
                const sel = [];
                for (let n = d.parent; n; n = n.parent) if (n.selector) sel.push(n.selector);
                if (OVERLAY.test(sel.join(' '))) return;
                if (d.parent?.parent?.type === 'atrule' && /keyframes/.test(d.parent.parent.name))
                    return;
                for (const item of postcss.list.comma(d.value)) {
                    if (/\binfinite\b/.test(item)) continue;
                    const times = item.match(/(?<![\w-])\d*\.?\d+m?s\b/g) || [];
                    const first = times[0];
                    if (first) {
                        const ms = first.endsWith('ms')
                            ? parseFloat(first)
                            : parseFloat(first) * 1000;
                        if (ms >= 10 && ms <= 700)
                            offenders.push(`${file.slice(ROOT.length)}: ${d.prop}: ${item}`);
                    }
                    if (/(^|\s)ease(-in|-out|-in-out)?(\s|$)/.test(item))
                        offenders.push(`${file.slice(ROOT.length)}: ${d.prop}: ${item}`);
                }
            });
        }
        expect(offenders).toEqual([]);
    });

    it('JS-анимации берут длительности из движка (нет литералов в .animate и style.transition)', () => {
        const files = [
            'js/ui/motion.js',
            'js/ui/modal-windows.js',
            'js/ui/background-status-hud.js',
            'js/ui/touch-gestures.js',
            'js/features/blacklist.js',
            'js/features/db-merge.js',
        ];
        for (const f of files) {
            const src = readFileSync(resolve(ROOT, f), 'utf8');
            // 2–3 цифры — длительность анимации; 4+ — время жизни уведомления, это не анимация.
            expect(src.match(/duration:\s*(motionMs\()?\d{2,3}(?!\d)/), f).toBeNull();
            expect(src.match(/style\.transition\s*=\s*['`][^'`]*\d+m?s/), f).toBeNull();
            expect(src.match(/cubic-bezier\(/), f).toBeNull();
        }
    });
});
