'use strict';

import { isReducedMotion, isRichMotion, MOTION_DISTANCE } from '../utils/motion-pref.js';
import { waitForUiPaint } from '../utils/ui-paint.js';
import { duration, easing, shake } from './motion-engine.js';

const sectionAnimations = new WeakMap();

export function cancelSectionEntrance(panel) {
    for (const animation of sectionAnimations.get(panel) || []) animation.cancel?.();
    sectionAnimations.delete(panel);
}

/** Селектор карточек раздела (алгоритмы, закладки, ссылки, регламенты, избранное…). */
export const SECTION_CARD_SELECTOR = '[data-section-id] > .view-item';

/**
 * Короткое «покачивание» поля при ошибке ввода — одно на всё приложение.
 * В режиме «минимум движения» не выполняется (ошибку показывает текст/обводка).
 * @param {Element | null | undefined} el
 */
export function animateShake(el) {
    return shake(el);
}
/** Шаг каскада карточек, мс: одинаковый во всех разделах. */
const STAGGER_STEP = 18;
/** Уже показанные с анимацией элементы — повторно не «прыгают» при дорисовке. */
let animatedItems = new WeakSet();
/**
 * Карточки виртуальной сетки (база клиентов и др.) анимирует сама сетка (vg-enter):
 * второй проход отсюда давал «двойное» появление с рывком через ~0,4 с.
 */
const ownsEntrance = (el) => !!el.parentElement?.classList?.contains('vg-container');

/**
 * Вход в раздел. Один владелец анимаций на панель; показ панели никогда не задерживается.
 *
 * Панель целиком (шапка, панели инструментов, папки, поиск) проявляется opacity+сдвигом —
 * раньше при наличии карточек анимировались только карточки, и в разделах с малым числом
 * элементов (Закладки) почти весь экран появлялся рывком. Карточки дополнительно
 * получают каскад только по transform (без opacity) — без «двойного» мерцания прозрачности.
 */
export function animateSectionEntrance(panel) {
    if (!panel || isReducedMotion()) return Promise.resolve();
    cancelSectionEntrance(panel);
    const rich = isRichMotion();
    const animations = [];
    if (typeof panel.animate === 'function') {
        animations.push(
            panel.animate(
                [
                    { opacity: 0, transform: rich ? `translateY(${MOTION_DISTANCE.md}px)` : 'none' },
                    { opacity: 1, transform: 'none' },
                ],
                { duration: duration('base'), easing: easing('out'), fill: 'backwards' },
            ),
        );
    }
    if (rich) {
        const allCards = [...panel.querySelectorAll(SECTION_CARD_SELECTOR)];
        allCards.forEach((el) => animatedItems.add(el));
        allCards
            .filter((el) => !ownsEntrance(el))
            .slice(0, 16).forEach((el, i) => {
            if (typeof el.animate !== 'function') return;
            animations.push(
                el.animate([{ transform: `translateY(${MOTION_DISTANCE.md + 2}px)` }, { transform: 'none' }], {
                    duration: duration('slow'),
                    delay: Math.min(i, 12) * STAGGER_STEP,
                    easing: easing('out'),
                    fill: 'backwards',
                }),
            );
        });
    }
    if (!rich) panel.querySelectorAll(SECTION_CARD_SELECTOR).forEach((el) => animatedItems.add(el));
    if (!animations.length) return waitForUiPaint();
    sectionAnimations.set(panel, animations);
    const completed = Promise.all(animations.map((animation) => animation.finished)).catch(
        (error) => {
            if (error?.name !== 'AbortError') throw error;
        },
    );
    let timeout;
    const suspended = new Promise((resolve) => {
        timeout = setTimeout(() => {
            for (const animation of animations) animation.finish?.();
            resolve();
        }, 600);
    });
    return Promise.race([completed, suspended]).finally(() => {
        clearTimeout(timeout);
        if (sectionAnimations.get(panel) === animations) sectionAnimations.delete(panel);
    });
}

/**
 * Карточки, отрисованные уже после входа в раздел (асинхронная загрузка закладок,
 * избранного, напоминаний, пересортировка): мягкое проявление только новых элементов.
 * @param {ParentNode | null} root
 * @param {{ selector?: string, limit?: number }} [opts]
 * @returns {number} число анимированных элементов
 */
export function animateFreshItems(root, opts = {}) {
    if (!root || isReducedMotion()) return 0;
    const selector = opts.selector || SECTION_CARD_SELECTOR;
    const limit = opts.limit ?? 16;
    const rich = isRichMotion();
    let n = 0;
    for (const el of root.querySelectorAll(selector)) {
        if (animatedItems.has(el)) continue;
        animatedItems.add(el);
        if (ownsEntrance(el)) continue;
        if (n >= limit || typeof el.animate !== 'function') continue;
        el.animate(
            [
                { opacity: 0, transform: rich ? `translateY(${MOTION_DISTANCE.md}px)` : 'none' },
                { opacity: 1, transform: 'none' },
            ],
            { duration: duration('base'), delay: rich ? n * STAGGER_STEP : 0, easing: easing('out'), fill: 'backwards' },
        );
        n += 1;
    }
    return n;
}

/**
 * Смена вида «карточки ↔ список»: элементы мягко перестраиваются (только новый вид, без
 * задержки ввода). Перекладка сетки мгновенная — анимируется лишь проявление.
 * @param {HTMLElement | null} container
 */
export function animateViewSwitch(container) {
    if (!container || isReducedMotion()) return;
    const items = [...container.querySelectorAll(':scope > .view-item')].slice(0, 24);
    const rich = isRichMotion();
    items.forEach((el, i) => {
        if (typeof el.animate !== 'function') return;
        el.animate(
            [
                { opacity: 0, transform: rich ? 'scale(0.985)' : 'none' },
                { opacity: 1, transform: 'none' },
            ],
            { duration: duration('base'), delay: rich ? Math.min(i, 10) * 10 : 0, easing: easing('out'), fill: 'backwards' },
        );
    });
}

/**
 * Переключение «внутри раздела» (сегменты обучения, вкладки аналитики): короткое
 * проявление панели со сдвигом на 4px. Без анимации при «уменьшенном движении».
 * @param {Element | null} pane
 */
export function animatePaneSwitch(pane) {
    if (!pane || isReducedMotion() || typeof pane.animate !== 'function') return;
    const rich = isRichMotion();
    pane.animate(
        [
            { opacity: 0, transform: rich ? `translateY(${MOTION_DISTANCE.sm}px)` : 'none' },
            { opacity: 1, transform: 'none' },
        ],
        { duration: duration('base'), easing: easing('out') },
    );
}

/** Только для тестов: сброс памяти анимированных элементов. */
export function __resetAnimatedItemsForTests() {
    animatedItems = new WeakSet();
}

/**
 * Лёгкие вспомогательные функции анимаций (вся визуальная часть — css/components/motion.css).
 * Никаких постоянных циклов: только разовые классы на короткое время.
 */

export function prefersReducedMotion() {
    return isReducedMotion();
}

/**
 * Плавно скрыть элемент перед удалением из DOM.
 * @param {Element | null} el
 * @returns {Promise<void>} резолвится, когда можно удалять элемент (не дольше ~300 мс)
 */
export function animateRemoval(el) {
    if (!el || prefersReducedMotion()) return Promise.resolve();
    return new Promise((resolve) => {
        el.classList.add('motion-removing');
        setTimeout(resolve, duration('base') + 10);
    });
}

/** Показать на кнопке галочку «сохранено» (≈1 с). */
export function flashButtonSuccess(btn) {
    if (!btn || prefersReducedMotion()) return;
    btn.classList.remove('motion-save-success');
    void btn.offsetWidth; // перезапуск анимации
    btn.classList.add('motion-save-success');
    // галочка держится ~1 с поверх анимации «пульса» (--motion-slower)
    setTimeout(() => btn.classList.remove('motion-save-success'), duration('slower') + 700);
}

/** «Встряхнуть» невалидное поле. */
export function shakeField(el) {
    if (!el || prefersReducedMotion()) return;
    el.classList.remove('motion-field-shake');
    void el.offsetWidth;
    el.classList.add('motion-field-shake');
    setTimeout(() => el.classList.remove('motion-field-shake'), duration('slow') + 60);
}

// Tab navigation owns its entrance in animateSectionEntrance (one owner per panel). A capture-click
// body animation used to animate the outgoing panel and truncate card staggers.
