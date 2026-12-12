'use strict';

import { UIComponent } from './component.js';
import { cx } from './recipe.js';
import { button as buttonRecipe } from './recipes.js';
import { duration } from '../motion-engine.js';

const SPINNER_CLASS = 'fas fa-spinner fa-spin mr-1';

/**
 * Кнопка приложения.
 *
 * Создание: `Button.create({ label: 'Сохранить', variant: 'primary', onClick })`.
 * Существующая кнопка: `Button.of(el).busy('Сохранение...')`, `.success()`, `.pressed = true`.
 * Внешний вид — только через рецепт (js/ui/kit/recipes.js), поведение состояний —
 * css/components/ui-kit.css (`aria-busy`, `aria-pressed`, `:disabled`, фокус).
 */
export class Button extends UIComponent {
    /** @type {Node[] | null} содержимое до перевода в «занято» */
    #idle = null;
    #successTimer = 0;

    /** Классы кнопки по рецепту (для шаблонов: `class="${Button.classes({ variant: 'ghost' })} ml-2"`). */
    static classes(props = {}) {
        return buttonRecipe(props);
    }

    /**
     * @param {{
     *   label?: string, icon?: string, title?: string, type?: 'button'|'submit'|'reset',
     *   variant?: string, size?: string, shape?: string, class?: string,
     *   id?: string, disabled?: boolean, pressed?: boolean, dataset?: Record<string, string>,
     *   onClick?: (e: MouseEvent) => void,
     * }} [options]
     */
    static create(options = {}) {
        const {
            label = '',
            icon,
            title,
            type = 'button',
            id,
            disabled,
            pressed,
            dataset,
            onClick,
        } = options;
        const iconOnly = !label && !!icon;
        const size = options.size ?? (iconOnly ? 'icon' : 'md');
        const variant = options.variant ?? (iconOnly ? 'ghost' : 'primary');
        const el = document.createElement('button');
        el.type = type;
        el.className = buttonRecipe({ variant, size, shape: options.shape, class: options.class });
        if (id) el.id = id;
        if (title) el.title = title;
        if (iconOnly) el.setAttribute('aria-label', title || '');
        if (dataset) Object.assign(el.dataset, dataset);
        if (icon) {
            const i = document.createElement('i');
            i.className = cx(icon, label && 'mr-1');
            i.setAttribute('aria-hidden', 'true');
            el.append(i);
        }
        if (label) el.append(label);
        const instance = Button.of(el);
        if (disabled) instance.disabled = true;
        if (pressed !== undefined) instance.pressed = pressed;
        if (onClick) instance.listen(el, 'click', onClick);
        return instance;
    }

    get disabled() {
        return this.el.disabled;
    }
    set disabled(value) {
        this.el.disabled = !!value;
    }

    get pressed() {
        return this.el.getAttribute('aria-pressed') === 'true';
    }
    set pressed(value) {
        this.el.setAttribute('aria-pressed', value ? 'true' : 'false');
    }

    get isBusy() {
        return this.el.dataset.kitBusy === '1';
    }

    /**
     * Перевести в «занято»: блокировка, индикатор и подпись. Повторный вызов, пока кнопка занята
     * или отключена, возвращает null — так защищаемся от двойной отправки формы.
     * @param {string} [text]
     * @returns {null | ((ok?: boolean) => Promise<void>)} функция освобождения
     */
    busy(text = 'Сохранение...') {
        const el = this.el;
        if (el.disabled || this.isBusy) return null;
        this.#idle = [...el.childNodes].map((n) => n.cloneNode(true));
        el.dataset.kitBusy = '1';
        el.disabled = true;
        el.setAttribute('aria-busy', 'true');
        const spinner = document.createElement('i');
        spinner.className = SPINNER_CLASS;
        spinner.setAttribute('aria-hidden', 'true');
        el.replaceChildren(spinner, ` ${text}`);
        this.emit('busy', { busy: true });
        return async (ok = false) => {
            if (this.#idle) el.replaceChildren(...this.#idle);
            this.#idle = null;
            el.disabled = false;
            el.removeAttribute('aria-busy');
            delete el.dataset.kitBusy;
            this.emit('busy', { busy: false, ok });
            if (ok && this.success())
                await new Promise((r) => setTimeout(r, duration('base') + 20));
        };
    }

    /**
     * Галочка «сохранено» поверх кнопки (~1 с). В режиме «Минимум» — без анимации.
     * @returns {boolean} показана ли анимация
     */
    success() {
        if (!duration('slower')) return false;
        const el = this.el;
        el.classList.remove('motion-save-success');
        void el.offsetWidth; // перезапуск анимации
        el.classList.add('motion-save-success');
        clearTimeout(this.#successTimer);
        this.#successTimer = setTimeout(
            () => el.classList.remove('motion-save-success'),
            duration('slower') + 700,
        );
        return true;
    }

    destroy() {
        clearTimeout(this.#successTimer);
        super.destroy();
    }
}
