'use strict';

/**
 * Движок «рецептов» оформления — единственный источник классов для компонентов UI.
 *
 * Рецепт описывает компонент через базовые классы, оси вариантов (variant / size / shape …),
 * значения по умолчанию и составные правила. Вызов рецепта возвращает строку классов,
 * всегда начиная с канонических имён (`ui-btn ui-btn--primary ui-btn--md`): по ним
 * css/components/ui-kit.css задаёт общее поведение (фокус, нажатие, занятость, ошибка),
 * а утилиты Tailwind дают внешний вид. Меняется рецепт — меняются все кнопки сразу:
 * в JS (через вызов), в index.html (через `npm run ui:sync`, проверяется тестом).
 */

/** Значения осей без канонического модификатора (`ui-btn--auto` ничего не значит). */
const SILENT = new Set(['auto', 'none']);

const split = (value) => (value ? String(value).split(/\s+/).filter(Boolean) : []);

/** Объединение классов без пустых и повторов (порядок первого появления). */
export function cx(...parts) {
    const out = new Set();
    for (const part of parts.flat(Infinity)) {
        if (!part) continue;
        if (typeof part === 'object') {
            for (const [name, on] of Object.entries(part))
                if (on) split(name).forEach((c) => out.add(c));
        } else split(part).forEach((c) => out.add(c));
    }
    return [...out].join(' ');
}

/**
 * @template {Record<string, Record<string, string>>} V
 * @typedef {{ [K in keyof V]?: keyof V[K] }} RecipeProps
 */

/**
 * @template {Record<string, Record<string, string>>} V
 * @param {{
 *   name: string,
 *   base?: string,
 *   variants: V,
 *   defaults: { [K in keyof V]: keyof V[K] },
 *   compound?: Array<{ [K in keyof V]?: keyof V[K] | Array<keyof V[K]> } & { class: string }>,
 * }} def
 */
export function recipe(def) {
    const { name, base = '', variants, defaults, compound = [] } = def;
    const axes = Object.keys(variants);
    for (const axis of axes) {
        if (!(defaults[axis] in variants[axis])) {
            throw new Error(`[ui-kit] рецепт «${name}»: нет значения по умолчанию для «${axis}»`);
        }
    }
    const matches = (rule, props) =>
        Object.entries(rule).every(([axis, want]) =>
            axis === 'class' ? true : [want].flat().includes(props[axis]),
        );

    /** @param {RecipeProps<V> & { class?: string }} [props] */
    function build(props = {}) {
        const resolved = {};
        for (const axis of axes) {
            const value = props[axis] ?? defaults[axis];
            if (!(value in variants[axis])) {
                throw new Error(`[ui-kit] рецепт «${name}»: неизвестное ${axis}="${value}"`);
            }
            resolved[axis] = value;
        }
        return cx(
            `ui-${name}`,
            axes.map((axis) => (SILENT.has(resolved[axis]) ? '' : `ui-${name}--${resolved[axis]}`)),
            base,
            axes.map((axis) => variants[axis][resolved[axis]]),
            compound.filter((rule) => matches(rule, resolved)).map((rule) => rule.class),
            props.class,
        );
    }

    const vocabulary = new Set(split(base));
    for (const axis of axes) {
        for (const [value, classes] of Object.entries(variants[axis])) {
            split(classes).forEach((c) => vocabulary.add(c));
            if (!SILENT.has(value)) vocabulary.add(`ui-${name}--${value}`);
        }
    }
    compound.forEach((rule) => split(rule.class).forEach((c) => vocabulary.add(c)));
    vocabulary.add(`ui-${name}`);

    return Object.freeze(
        Object.assign(build, {
            recipeName: name,
            axes: Object.freeze(axes),
            options: Object.freeze(
                Object.fromEntries(
                    axes.map((axis) => [axis, Object.freeze(Object.keys(variants[axis]))]),
                ),
            ),
            defaults: Object.freeze({ ...defaults }),
            /** Все классы, которыми владеет рецепт (для синхронизации разметки и проверок). */
            vocabulary: Object.freeze(vocabulary),
        }),
    );
}

/**
 * Разобрать запись `data-ui="btn primary sm round"` в свойства рецепта:
 * первое слово — имя рецепта, остальные — значения осей (ось определяется по значению).
 * @param {string} spec
 * @param {Record<string, ReturnType<typeof recipe>>} registry
 */
export function parseSpec(spec, registry) {
    const [name, ...values] = split(spec);
    const build = registry[name];
    if (!build) throw new Error(`[ui-kit] неизвестный компонент в data-ui: «${name}»`);
    const props = {};
    for (const value of values) {
        const axis = build.axes.find((a) => build.options[a].includes(value));
        if (!axis) throw new Error(`[ui-kit] «${name}»: неизвестное значение «${value}» в data-ui`);
        props[axis] = value;
    }
    return { build, props };
}

/**
 * Перевести элемент в другое состояние рецепта: снять все классы, которыми владеет рецепт,
 * и поставить классы для новых свойств. Свои классы элемента (раскладка, хуки) не трогаются.
 * Так JS меняет состояние (активная вкладка, выбранный сегмент, тон кнопки) без ручного
 * перечисления «добавить эти пять классов, убрать те четыре».
 * @param {Element | null | undefined} el
 * @param {ReturnType<typeof recipe>} build
 * @param {Record<string, string>} [props]
 */
export function restyle(el, build, props = {}) {
    if (!el) return;
    const next = split(build(props));
    const drop = [...el.classList].filter((c) => build.vocabulary.has(c) || c.startsWith(`ui-${build.recipeName}--`));
    if (drop.length) el.classList.remove(...drop);
    el.classList.add(...next);
}
