'use strict';

/**
 * Единый движок анимаций приложения.
 *
 * Все анимации в JS идут через этот модуль (или берут значения из js/utils/motion-pref.js):
 * одинаковые длительности, кривые, сдвиги и одинаковое поведение в режимах движения.
 *
 *   full   — полные анимации: сдвиг/масштаб + прозрачность, каскады;
 *   calm   — «Спокойные»: только прозрачность, короче, без каскадов и перелётов;
 *   reduce — «Минимум»: анимаций нет, обещания выхода разрешаются сразу.
 *
 * CSS-половина движка — css/components/motion.css (те же токены --motion-* / --ease-*,
 * единые правила для окон, меню, всплывающих панелей и утилит Tailwind).
 *
 * Только transform и opacity (и высота в expand/collapse — там без неё не обойтись):
 * композитор, без перерисовки раскладки в каждом кадре.
 */

import {
    getMotionLevel,
    MOTION_DISTANCE,
    MOTION_DURATION,
    MOTION_DURATION_CALM,
    MOTION_EASE,
    MOTION_SCALE_FROM,
} from '../utils/motion-pref.js';

/** @typedef {'instant'|'fast'|'base'|'slow'|'slower'} MotionSpeed */
/** @typedef {'standard'|'out'|'in'|'emphasized'|'spring'} MotionEase */
/**
 * @typedef {'fade'|'rise'|'drop'|'pop'|'scale'|'slide-left'|'slide-right'|'sheet'} MotionPreset
 * rise — снизу вверх (карточки, панели); drop — сверху вниз (выпадающие меню);
 * pop — масштаб + подъём (окна, диалоги); scale — масштаб на месте (значки, бейджи);
 * slide-left / slide-right — горизонтальные панели; sheet — «лист» снизу (телефон).
 */

/** Текущий уровень движения: full | calm | reduce. */
export function motionLevel() {
    try {
        const attr = document.documentElement?.getAttribute('data-motion');
        if (attr === 'full' || attr === 'calm' || attr === 'reduce') return attr;
    } catch {
        /* нет документа */
    }
    return getMotionLevel();
}

/**
 * Длительность по имени шкалы с учётом режима (reduce → 0).
 * @param {MotionSpeed | number} speed
 */
export function duration(speed = 'base') {
    const level = motionLevel();
    if (level === 'reduce') return 0;
    if (typeof speed === 'number') return level === 'calm' ? Math.round(speed * 0.7) : speed;
    const table = level === 'calm' ? MOTION_DURATION_CALM : MOTION_DURATION;
    return table[speed] ?? table.base;
}

/**
 * Кривая по имени. В «Спокойном» режиме перелёт и акцент заменяются стандартной кривой.
 * @param {MotionEase} name
 */
export function easing(name = 'standard') {
    const level = motionLevel();
    if (level === 'calm' && (name === 'spring' || name === 'emphasized')) return MOTION_EASE.out;
    return MOTION_EASE[name] || MOTION_EASE.standard;
}

/**
 * Строка CSS transition для инлайн-стиля: transition('transform', 'base', 'out').
 * В режиме «Минимум» — 'none'.
 * @param {string | string[]} props
 * @param {MotionSpeed} [speed]
 * @param {MotionEase} [ease]
 */
export function transition(props, speed = 'fast', ease = 'standard') {
    const ms = duration(speed);
    if (!ms) return 'none';
    const list = Array.isArray(props) ? props : String(props).split(/\s*,\s*/);
    return list
        .filter(Boolean)
        .map((p) => `${p} ${ms}ms ${easing(ease)}`)
        .join(', ');
}

/**
 * Ключевые кадры пресета: из какого состояния элемент появляется (или куда уходит).
 * В «Спокойном» режиме — только прозрачность.
 * @param {MotionPreset} preset
 * @param {{ distance?: number }} [opts]
 */
export function presetFrom(preset, opts = {}) {
    if (motionLevel() === 'calm' || preset === 'fade') return { opacity: 0 };
    const d = opts.distance ?? MOTION_DISTANCE.md;
    switch (preset) {
        case 'rise':
            return { opacity: 0, transform: `translateY(${d}px)` };
        case 'drop':
            return {
                opacity: 0,
                transform: `translateY(${-Math.min(d, MOTION_DISTANCE.sm + 2)}px) scale(0.98)`,
            };
        case 'pop':
            return { opacity: 0, transform: `translateY(${d}px) scale(${MOTION_SCALE_FROM})` };
        case 'scale':
            return { opacity: 0, transform: `scale(${MOTION_SCALE_FROM - 0.05})` };
        case 'slide-left':
            return {
                opacity: 0,
                transform: `translateX(${-(opts.distance ?? MOTION_DISTANCE.lg)}px)`,
            };
        case 'slide-right':
            return {
                opacity: 0,
                transform: `translateX(${opts.distance ?? MOTION_DISTANCE.lg}px)`,
            };
        case 'sheet':
            return {
                opacity: 0,
                transform: `translateY(${opts.distance ?? MOTION_DISTANCE.lg * 1.5}px)`,
            };
        default:
            return { opacity: 0 };
    }
}

const REST = { opacity: 1, transform: 'none' };
const canAnimate = (el) => !!el && typeof el.animate === 'function';

/**
 * Появление элемента.
 * @param {Element | null | undefined} el
 * @param {MotionPreset} [preset]
 * @param {{ speed?: MotionSpeed, ease?: MotionEase, delay?: number, distance?: number, fill?: FillMode }} [opts]
 * @returns {Animation | null}
 */
export function enter(el, preset = 'rise', opts = {}) {
    if (!canAnimate(el)) return null;
    const ms = duration(opts.speed || 'base');
    if (!ms) return null;
    const from = presetFrom(preset, opts);
    const to = from.transform ? REST : { opacity: 1 };
    return el.animate([from, to], {
        duration: ms,
        delay: motionLevel() === 'calm' ? 0 : opts.delay || 0,
        easing: easing(opts.ease || (preset === 'pop' ? 'emphasized' : 'out')),
        fill: opts.fill || 'backwards',
    });
}

/**
 * Исчезновение элемента. Обещание разрешается, когда элемент можно скрыть/удалить
 * (в режиме «Минимум» — сразу). Анимация держит конечный кадр (fill: forwards):
 * вызывающий код сам прячет элемент и при необходимости вызывает .cancel().
 * @param {Element | null | undefined} el
 * @param {MotionPreset} [preset]
 * @param {{ speed?: MotionSpeed, ease?: MotionEase, distance?: number }} [opts]
 * @returns {Promise<Animation | null>}
 */
export function exit(el, preset = 'fade', opts = {}) {
    if (!canAnimate(el)) return Promise.resolve(null);
    const ms = duration(opts.speed || 'fast');
    if (!ms) return Promise.resolve(null);
    // уход короче и «ближе», чем появление: половина сдвига
    const half = { ...opts, distance: Math.round((opts.distance ?? MOTION_DISTANCE.md) / 2) };
    const to = presetFrom(preset, half);
    const from = to.transform ? REST : { opacity: 1 };
    const a = el.animate([from, to], {
        duration: ms,
        easing: easing(opts.ease || 'in'),
        fill: 'forwards',
    });
    return a.finished.then(
        () => a,
        () => a,
    );
}

/**
 * Каскадное появление группы (карточки, строки). В «Спокойном» режиме — без задержек.
 * @param {Iterable<Element>} els
 * @param {MotionPreset} [preset]
 * @param {{ speed?: MotionSpeed, step?: number, max?: number, limit?: number, distance?: number, ease?: MotionEase }} [opts]
 * @returns {Animation[]}
 */
export function stagger(els, preset = 'rise', opts = {}) {
    const step = opts.step ?? 18;
    const max = opts.max ?? 12;
    const limit = opts.limit ?? 24;
    const out = [];
    let i = 0;
    for (const el of els) {
        if (i >= limit) break;
        const a = enter(el, preset, { ...opts, delay: Math.min(i, max) * step });
        if (a) out.push(a);
        i += 1;
    }
    return out;
}

/**
 * Раскрытие блока по высоте (аккордеоны, «Показать ещё»). Высота — единственное исключение
 * из правила transform/opacity: без неё содержимое под блоком прыгает.
 * @param {HTMLElement | null | undefined} el  уже видимый элемент
 * @param {{ speed?: MotionSpeed }} [opts]
 */
export function expand(el, opts = {}) {
    if (!canAnimate(el)) return null;
    const ms = duration(opts.speed || 'base');
    if (!ms) return null;
    const h = el.scrollHeight;
    return el.animate(
        [
            { height: '0px', opacity: 0, overflow: 'hidden' },
            { height: `${h}px`, opacity: 1, overflow: 'hidden' },
        ],
        { duration: ms, easing: easing('out') },
    );
}

/**
 * Сворачивание блока по высоте. Разрешается, когда блок можно скрыть.
 * @param {HTMLElement | null | undefined} el
 * @param {{ speed?: MotionSpeed }} [opts]
 * @returns {Promise<void>}
 */
export function collapse(el, opts = {}) {
    if (!canAnimate(el)) return Promise.resolve();
    const ms = duration(opts.speed || 'fast');
    if (!ms) return Promise.resolve();
    const h = el.getBoundingClientRect().height;
    const a = el.animate(
        [
            { height: `${h}px`, opacity: 1, overflow: 'hidden' },
            { height: '0px', opacity: 0, overflow: 'hidden' },
        ],
        { duration: ms, easing: easing('in') },
    );
    return a.finished.then(
        () => undefined,
        () => undefined,
    );
}

/**
 * Короткое «покачивание» при ошибке ввода. В режимах «Спокойные» и «Минимум» не выполняется:
 * ошибку показывают текст и обводка.
 * @param {Element | null | undefined} el
 */
export function shake(el) {
    if (!canAnimate(el) || motionLevel() !== 'full') return null;
    return el.animate(
        [
            { transform: 'translateX(0)' },
            { transform: 'translateX(-4px)' },
            { transform: 'translateX(4px)' },
            { transform: 'translateX(-2px)' },
            { transform: 'translateX(0)' },
        ],
        { duration: MOTION_DURATION.slow, easing: MOTION_EASE.standard },
    );
}

/**
 * Привлечь внимание к элементу (переход по ссылке к шагу, найденная запись): мягкая
 * пульсация масштаба и свечения. В «Минимуме» — без анимации.
 * @param {Element | null | undefined} el
 */
export function pulse(el) {
    if (!canAnimate(el)) return null;
    const ms = duration('slower');
    if (!ms) return null;
    const rich = motionLevel() === 'full';
    return el.animate(
        [
            {
                transform: 'none',
                boxShadow: '0 0 0 0 var(--motion-glow, rgba(153, 51, 255, 0.38))',
            },
            {
                transform: rich ? 'scale(1.012)' : 'none',
                boxShadow: '0 0 0 6px var(--motion-glow-soft, rgba(153, 51, 255, 0.16))',
                offset: 0.4,
            },
            { transform: 'none', boxShadow: '0 0 0 0 transparent' },
        ],
        { duration: ms * 2, easing: MOTION_EASE.standard },
    );
}

/** Ожидание «мс по шкале» с учётом режима — для таймеров, привязанных к CSS-переходам. */
export function wait(speed = 'base') {
    const ms = duration(speed);
    return ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

export const Motion = Object.freeze({
    level: motionLevel,
    duration,
    easing,
    transition,
    enter,
    exit,
    stagger,
    expand,
    collapse,
    shake,
    pulse,
    wait,
});

export default Motion;
