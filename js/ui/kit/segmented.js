'use strict';

import { UIComponent } from './component.js';
import { restyle } from './recipe.js';
import { segment as segmentRecipe } from './recipes.js';

/**
 * Переключатель «одно из нескольких» (плитки/список, обычная/компактная плотность).
 * Состояние — aria-pressed + классы рецепта `segment`; вид (solid/outline) берётся
 * из канонического класса кнопки, поэтому один код обслуживает оба вида.
 *
 *   Segmented.of(group).select('list', 'data-view');
 *   Segmented.mark(button, true);
 */
export class Segmented extends UIComponent {
    static mark(el, on) {
        if (!el) return;
        const look = el.classList.contains('ui-segment--outline') ? 'outline' : 'solid';
        restyle(el, segmentRecipe, { look, state: on ? 'on' : 'off' });
        el.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    /** Кнопки группы (с атрибутом attr, если задан). */
    items(attr) {
        return [...this.el.querySelectorAll(attr ? `[${attr}]` : '.ui-segment')];
    }

    /**
     * @param {string} value  значение атрибута attr у выбранной кнопки
     * @param {string} [attr]
     */
    select(value, attr = 'data-value') {
        for (const b of this.items(attr)) Segmented.mark(b, b.getAttribute(attr) === String(value));
        this.emit('change', { value });
        return this;
    }

    /** @param {string} [attr] */
    value(attr = 'data-value') {
        return (
            this.items(attr)
                .find((b) => b.getAttribute('aria-pressed') === 'true')
                ?.getAttribute(attr) ?? null
        );
    }
}
