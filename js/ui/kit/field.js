'use strict';

import { UIComponent } from './component.js';
import { field as fieldRecipe } from './recipes.js';
import { shake } from '../motion-engine.js';

/**
 * Поле ввода (input / textarea / select) с единым поведением ошибок, счётчика и проверок.
 *
 *   const f = Field.of(input);
 *   f.error('Укажите название');   // текст под полем, aria-invalid, aria-describedby, встряхивание
 *   f.clearError();
 *   f.autoClear();                  // ошибка исчезает при вводе
 *   f.counter(200);                 // «12 / 200» под полем
 *   f.validate([{ test: (v) => v.trim() !== '', message: 'Обязательное поле' }]);
 *
 * Разметка ошибки и счётчика — та же, что была в form-helpers.js (.form-field-error,
 * .form-char-counter): существующие стили и тесты продолжают работать.
 */
export class Field extends UIComponent {
    /** @type {HTMLElement | null} */
    #errorEl = null;
    /** @type {HTMLElement | null} */
    #counterEl = null;
    #autoClear = false;
    /** aria-describedby до показа ошибки (undefined — ошибки нет) */
    #prevDescribedBy = undefined;

    /** Классы поля по рецепту (для шаблонов). */
    static classes(props = {}) {
        return fieldRecipe(props);
    }

    /** @returns {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} */
    get control() {
        return /** @type {any} */ (this.el);
    }

    get value() {
        return this.control.value;
    }
    set value(v) {
        this.control.value = v ?? '';
        this.#updateCounter();
    }

    get invalid() {
        return this.el.getAttribute('aria-invalid') === 'true';
    }

    /**
     * Показать ошибку под полем.
     * @param {string} message
     * @param {{ shake?: boolean, focus?: boolean }} [opts]
     */
    error(message, { shake: doShake = false, focus = false } = {}) {
        const el = this.el;
        this.clearError();
        const id = `${el.id || el.getAttribute('name') || 'field'}Error`;
        const p = document.createElement('p');
        p.className = 'form-field-error';
        p.id = id;
        p.setAttribute('role', 'alert');
        p.textContent = message;
        el.insertAdjacentElement('afterend', p);
        this.#errorEl = p;
        el.classList.add('form-field-invalid');
        el.setAttribute('aria-invalid', 'true');
        const prev = el.getAttribute('aria-describedby');
        this.#prevDescribedBy = prev || '';
        el.dataset.prevDescribedby = prev || '';
        el.setAttribute('aria-describedby', prev ? `${prev} ${id}` : id);
        if (doShake) shake(el);
        if (focus) el.focus?.({ preventScroll: false });
        this.emit('invalid', { message });
        return this;
    }

    clearError() {
        const el = this.el;
        // ошибка могла быть показана старым кодом — ищем и соседний элемент
        const next = this.#errorEl ?? el.nextElementSibling;
        if (next?.classList?.contains('form-field-error')) next.remove();
        this.#errorEl = null;
        el.classList.remove('form-field-invalid');
        el.removeAttribute('aria-invalid');
        const prev = this.#prevDescribedBy ?? el.dataset.prevDescribedby;
        if (prev !== undefined) {
            if (prev) el.setAttribute('aria-describedby', prev);
            else el.removeAttribute('aria-describedby');
        }
        this.#prevDescribedBy = undefined;
        delete el.dataset.prevDescribedby;
        return this;
    }

    /** Убирать ошибку при вводе (идемпотентно). */
    autoClear() {
        if (this.#autoClear || this.el._autoClearErr) return this;
        this.#autoClear = true;
        this.el._autoClearErr = true; // совместимость со старым флагом
        this.listen(this.el, 'input', () => this.clearError());
        return this;
    }

    /** Счётчик символов под полем (по maxlength, если не задан явно). Идемпотентно. */
    counter(max) {
        const el = this.el;
        const limit = max || Number(el.getAttribute('maxlength')) || 0;
        if (!limit || this.#counterEl || el._charCounter) return this;
        const c = document.createElement('div');
        c.className = 'form-char-counter';
        c.setAttribute('aria-hidden', 'true');
        c.dataset.limit = String(limit);
        el.insertAdjacentElement('afterend', c);
        this.#counterEl = c;
        el._charCounter = c; // совместимость со старым флагом
        this.listen(el, 'input', () => this.#updateCounter());
        this.#updateCounter();
        return this;
    }

    #updateCounter() {
        const c = this.#counterEl;
        if (!c) return;
        const limit = Number(c.dataset.limit);
        const n = this.control.value.length;
        c.textContent = `${n} / ${limit}`;
        c.classList.toggle('is-near-limit', n >= limit * 0.9);
    }

    /** Встряхнуть поле (только в полном режиме анимаций). */
    shake() {
        shake(this.el);
        return this;
    }

    /**
     * Проверить значение по правилам; первая нарушенная показывает ошибку.
     * @param {Array<{ test: (value: string, field: Field) => boolean, message: string }>} rules
     * @param {{ shake?: boolean, focus?: boolean }} [opts]
     * @returns {boolean}
     */
    validate(rules, opts = { shake: true, focus: true }) {
        const failed = rules.find((rule) => !rule.test(this.value, this));
        if (failed) {
            this.error(failed.message, opts);
            return false;
        }
        this.clearError();
        return true;
    }

    destroy() {
        this.#counterEl?.remove();
        this.#counterEl = null;
        if (this.el._charCounter) delete this.el._charCounter;
        if (this.el._autoClearErr) delete this.el._autoClearErr;
        super.destroy();
    }
}

/** Типовые правила проверки. */
export const rules = Object.freeze({
    required: (message = 'Обязательное поле') => ({
        test: (v) => String(v).trim() !== '',
        message,
    }),
    maxLength: (max, message = `Не больше ${max} символов`) => ({
        test: (v) => String(v).length <= max,
        message,
    }),
    pattern: (re, message) => ({ test: (v) => v === '' || re.test(String(v)), message }),
});
