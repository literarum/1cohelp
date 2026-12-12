'use strict';

/**
 * UI-ядро приложения: единые компоненты и их оформление.
 *
 *   import { UI, Button, Field, Dialog } from './ui/kit/index.js';
 *
 * Состав:
 *   recipe / cx       — движок рецептов оформления (recipe.js);
 *   recipes           — описание кнопок, полей, плиток (recipes.js) — единственный источник классов;
 *   UIComponent       — базовый класс: один экземпляр на элемент, автоснятие обработчиков;
 *   Button            — кнопки: создание, «занято», «сохранено», нажатое состояние;
 *   Field, rules      — поля ввода: ошибки, счётчик, проверки;
 *   Toggle            — переключатели;
 *   Collection        — плитки и списки разделов: вид, сопоставление по ключу, анимации;
 *   Dialog            — окна и подтверждения;
 *   h / icon          — безопасное построение DOM;
 *   Motion            — движок анимаций (js/ui/motion-engine.js).
 *
 * CSS-слой ядра — css/components/ui-kit.css. Разметка index.html: атрибут data-ui="btn …"
 * синхронизируется с рецептами командой `npm run ui:sync` (проверяет тест ui-kit.test.js).
 */

import { cx, recipe, parseSpec } from './recipe.js';
import * as recipes from './recipes.js';
import { UIComponent } from './component.js';
import { Button } from './button.js';
import { Field, rules } from './field.js';
import { Toggle } from './toggle.js';
import { Collection } from './collection.js';
import { Dialog } from './dialog.js';
import { h, icon } from './dom.js';
import Motion from '../motion-engine.js';

const { ui } = recipes;

export {
    cx,
    ui,
    recipe,
    parseSpec,
    recipes,
    UIComponent,
    Button,
    Field,
    rules,
    Toggle,
    Collection,
    Dialog,
    h,
    icon,
    Motion,
};

export const UI = Object.freeze({
    cx,
    ui,
    recipes,
    Button,
    Field,
    rules,
    Toggle,
    Collection,
    Dialog,
    h,
    icon,
    Motion,
});

export default UI;
