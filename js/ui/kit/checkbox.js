'use strict';

import { UIComponent } from './component.js';
import { check } from './recipes.js';

/**
 * Флажок или радиокнопка с подписью. Цвет отметки — тон рецепта `check` (accent-color),
 * фокус и отключённое состояние — общие (ui-kit.css). Все остальные нативные флажки
 * приложения получают тот же акцентный цвет и кольцо фокуса автоматически.
 *
 *   const c = Checkbox.create({ label: 'Только заголовки', checked: true, onChange });
 *   const r = Checkbox.create({ type: 'radio', name: 'level', value: '1', tone: 'success', label: 'Низкий' });
 */
export class Checkbox extends UIComponent {
    static classes(props = {}) {
        return check(props);
    }

    /**
     * @param {{ type?: 'checkbox'|'radio', id?: string, name?: string, value?: string, checked?: boolean,
     *           disabled?: boolean, tone?: string, label?: string, class?: string,
     *           onChange?: (checked: boolean, e: Event) => void }} [options]
     */
    static create(options = {}) {
        const {
            type = 'checkbox',
            id,
            name,
            value,
            checked,
            disabled,
            tone,
            label,
            onChange,
        } = options;
        const input = document.createElement('input');
        input.type = type;
        input.className = check({ tone, class: options.class });
        if (id) input.id = id;
        if (name) input.name = name;
        if (value !== undefined) input.value = String(value);
        input.checked = !!checked;
        input.disabled = !!disabled;
        const box = Checkbox.of(input);
        if (onChange) box.listen(input, 'change', (e) => onChange(input.checked, e));
        if (!label) return box;
        const root = document.createElement('label');
        root.className = 'inline-flex items-center gap-2 cursor-pointer select-none';
        const text = document.createElement('span');
        text.textContent = label;
        root.append(input, text);
        return box;
    }

    get input() {
        return /** @type {HTMLInputElement} */ (this.el);
    }
    get root() {
        return this.el.closest('label');
    }
    get checked() {
        return this.input.checked;
    }
    set checked(v) {
        this.input.checked = !!v;
    }
    get disabled() {
        return this.input.disabled;
    }
    set disabled(v) {
        this.input.disabled = !!v;
    }
}
