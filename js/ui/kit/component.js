'use strict';

/**
 * Базовый класс компонентов UI-ядра.
 *
 * - Один экземпляр на элемент: `Button.of(el)` возвращает уже созданный или создаёт новый.
 *   Реестр — WeakMap: удалённый из DOM элемент освобождается сборщиком мусора.
 * - Все обработчики событий подписываются через `this.listen()` с общим AbortSignal:
 *   `destroy()` снимает их разом, без ручных removeEventListener.
 * - Поддерживается явное освобождение ресурсов (ES2026 `using`): `using b = Button.of(el)`.
 */

const registries = new WeakMap(); // класс компонента → WeakMap<Element, экземпляр>

function registryOf(Ctor) {
    let map = registries.get(Ctor);
    if (!map) registries.set(Ctor, (map = new WeakMap()));
    return map;
}

export class UIComponent {
    /** @type {HTMLElement} */
    #el;
    #controller = new AbortController();

    /** @param {HTMLElement} el */
    constructor(el) {
        if (!(el instanceof Element)) {
            throw new TypeError(`[ui-kit] ${new.target.name}: нужен DOM-элемент`);
        }
        const registry = registryOf(new.target);
        if (registry.has(el)) {
            throw new Error(
                `[ui-kit] ${new.target.name}: элемент уже привязан, используйте ${new.target.name}.of()`,
            );
        }
        this.#el = el;
        registry.set(el, this);
    }

    /**
     * Экземпляр компонента для элемента (создаётся при первом обращении).
     * @template {typeof UIComponent} T
     * @this {T}
     * @param {Element | null | undefined} el
     * @returns {InstanceType<T> | null}
     */
    static of(el) {
        if (!el) return null;
        return /** @type {any} */ (registryOf(this).get(el) ?? new this(el));
    }

    /** @returns {InstanceType<any> | null} уже созданный экземпляр, без создания нового */
    static peek(el) {
        return (el && registryOf(this).get(el)) || null;
    }

    get el() {
        return this.#el;
    }

    get signal() {
        return this.#controller.signal;
    }

    get destroyed() {
        return this.#controller.signal.aborted;
    }

    /**
     * Подписка, которая снимается вместе с компонентом.
     * @param {EventTarget} target
     * @param {string} type
     * @param {(e: Event) => void} handler
     * @param {AddEventListenerOptions} [options]
     */
    listen(target, type, handler, options = {}) {
        target.addEventListener(type, handler, { ...options, signal: this.#controller.signal });
        return this;
    }

    /** Событие компонента (всплывает, `ui:<name>`), например `ui:busy`. */
    emit(name, detail) {
        return this.#el.dispatchEvent(new CustomEvent(`ui:${name}`, { bubbles: true, detail }));
    }

    destroy() {
        if (this.destroyed) return;
        this.#controller.abort();
        registryOf(this.constructor).delete(this.#el);
    }
}

if (typeof Symbol.dispose === 'symbol') {
    Object.defineProperty(UIComponent.prototype, Symbol.dispose, {
        value() {
            this.destroy();
        },
        configurable: true,
        writable: true,
    });
}
