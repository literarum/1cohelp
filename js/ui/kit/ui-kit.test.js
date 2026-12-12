import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cx, recipe, parseSpec } from './recipe.js';
import { RECIPES, button, field, tile, ui } from './recipes.js';
import { UIComponent } from './component.js';
import { Button } from './button.js';
import { Field, rules } from './field.js';
import { Toggle } from './toggle.js';
import { Collection } from './collection.js';
import { h, icon } from './dom.js';
import { syncClassList, syncHtml } from './sync.js';
import UI from './index.js';

const ROOT = resolve(__dirname, '../../..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

afterEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-motion');
    vi.useRealTimers();
});

describe('движок рецептов', () => {
    const demo = recipe({
        name: 'demo',
        base: 'b',
        variants: { tone: { a: 'ta', z: 'tz' }, shape: { auto: '', round: 'r' } },
        defaults: { tone: 'a', shape: 'auto' },
        compound: [{ tone: 'z', shape: ['round'], class: 'zr' }],
    });

    it('cx: объединяет строки, массивы и объекты без повторов', () => {
        expect(cx('a b', ['b', null, ['c']], { d: true, e: false }, '', undefined)).toBe('a b c d');
    });

    it('канонические классы, значения по умолчанию, составные правила, свои классы', () => {
        expect(demo()).toBe('ui-demo ui-demo--a b ta');
        expect(demo({ tone: 'z', shape: 'round', class: 'x' })).toBe(
            'ui-demo ui-demo--z ui-demo--round b tz r zr x',
        );
    });

    it('неизвестное значение и отсутствие значения по умолчанию — ошибка', () => {
        expect(() => demo({ tone: 'q' })).toThrow(/неизвестное tone="q"/);
        expect(() => recipe({ name: 'bad', variants: { a: { x: '' } }, defaults: {} })).toThrow(
            /по умолчанию/,
        );
    });

    it('словарь, оси и варианты доступны и заморожены', () => {
        expect(demo.axes).toEqual(['tone', 'shape']);
        expect(demo.options.shape).toEqual(['auto', 'round']);
        expect(demo.vocabulary.has('zr')).toBe(true);
        expect(demo.vocabulary.has('ui-demo--auto')).toBe(false);
        expect(Object.isFrozen(demo)).toBe(true);
    });

    it('parseSpec: ось определяется по значению', () => {
        const { build, props } = parseSpec('btn ghost icon round', RECIPES);
        expect(build).toBe(button);
        expect(props).toEqual({ variant: 'ghost', size: 'icon', shape: 'round' });
        expect(() => parseSpec('nope', RECIPES)).toThrow(/неизвестный компонент/);
        expect(() => parseSpec('btn huge', RECIPES)).toThrow(/неизвестное значение/);
    });

    it('значения осей каждого рецепта уникальны (иначе запись data-ui неоднозначна)', () => {
        for (const [name, build] of Object.entries(RECIPES)) {
            const all = build.axes.flatMap((a) => build.options[a]).filter((v) => v !== 'auto');
            expect(new Set(all).size, name).toBe(all.length);
        }
    });

    it('ui(): та же запись, что и data-ui', () => {
        expect(ui('btn')).toBe(button());
        expect(ui('btn ghost icon', 'ml-2')).toBe(
            button({ variant: 'ghost', size: 'icon', class: 'ml-2' }),
        );
        expect(ui('field muted compact')).toBe(field({ tone: 'muted', density: 'compact' }));
        expect(ui('tile row')).toBe(tile({ view: 'row' }));
    });

    it('кнопки: текстовые размеры — rounded-md + transition, иконочные — rounded + transition-colors', () => {
        const md = button().split(' ');
        expect(md).toEqual(expect.arrayContaining(['rounded-md', 'transition', 'px-4', 'py-2']));
        const ic = button({ variant: 'ghost', size: 'icon' }).split(' ');
        expect(ic).toEqual(expect.arrayContaining(['rounded', 'transition-colors', 'p-2']));
        expect(button({ size: 'icon', shape: 'round' }).split(' ')).not.toContain('rounded');
    });

    it('все классы рецептов где-то определены: Tailwind, стили приложения или Font Awesome', () => {
        const selectors = new Set();
        const collect = (css) => {
            for (const m of css.matchAll(/\.((?:\\.|[\w-])+)/g)) selectors.add(m[1].replace(/\\(.)/g, '$1'));
        };
        const walkCss = (dir) => {
            for (const name of readdirSync(join(ROOT, dir))) {
                const p = `${dir}/${name}`;
                if (statSync(join(ROOT, p)).isDirectory()) walkCss(p);
                else if (p.endsWith('.css')) collect(read(p));
            }
        };
        walkCss('css');
        const isFontAwesome = (c) => c === 'fas' || c === 'far' || c.startsWith('fa-');
        const missing = [];
        for (const build of Object.values(RECIPES)) {
            for (const c of build.vocabulary)
                if (!c.startsWith('ui-') && !isFontAwesome(c) && !selectors.has(c)) missing.push(c);
        }
        expect(missing).toEqual([]);
    });
});

describe('UIComponent', () => {
    class Probe extends UIComponent {}

    it('один экземпляр на элемент, peek не создаёт', () => {
        const el = document.createElement('div');
        expect(Probe.peek(el)).toBeNull();
        const a = Probe.of(el);
        expect(Probe.of(el)).toBe(a);
        expect(Probe.peek(el)).toBe(a);
        expect(() => new Probe(el)).toThrow(/уже привязан/);
        expect(Probe.of(null)).toBeNull();
    });

    it('destroy снимает все подписки и освобождает элемент', () => {
        const el = document.createElement('div');
        const p = Probe.of(el);
        const spy = vi.fn();
        p.listen(el, 'click', spy);
        el.click();
        p.destroy();
        el.click();
        expect(spy).toHaveBeenCalledTimes(1);
        expect(p.destroyed).toBe(true);
        expect(Probe.peek(el)).toBeNull();
    });

    it('emit: всплывающее событие ui:<имя>', () => {
        const el = document.createElement('div');
        document.body.append(el);
        const spy = vi.fn();
        document.body.addEventListener('ui:ping', (e) => spy(e.detail));
        Probe.of(el).emit('ping', { n: 1 });
        expect(spy).toHaveBeenCalledWith({ n: 1 });
    });

    it('реестры подклассов раздельны', () => {
        class Other extends UIComponent {}
        const el = document.createElement('div');
        expect(Probe.of(el)).not.toBe(Other.of(el));
    });
});

describe('Button', () => {
    it('create: классы рецепта, значок, подпись, обработчик', () => {
        const onClick = vi.fn();
        const b = Button.create({
            label: 'Сохранить',
            icon: 'fas fa-save',
            variant: 'danger',
            onClick,
        });
        expect(b.el.type).toBe('button');
        expect(b.el.className).toBe(button({ variant: 'danger' }));
        expect(b.el.textContent).toBe('Сохранить');
        expect(b.el.querySelector('i').getAttribute('aria-hidden')).toBe('true');
        b.el.click();
        expect(onClick).toHaveBeenCalledOnce();
    });

    it('кнопка-значок по умолчанию ghost/icon и с aria-label', () => {
        const b = Button.create({ icon: 'fas fa-times', title: 'Закрыть' });
        expect(b.el.className).toBe(button({ variant: 'ghost', size: 'icon' }));
        expect(b.el.getAttribute('aria-label')).toBe('Закрыть');
    });

    it('pressed и disabled', () => {
        const b = Button.create({ label: 'A', pressed: false, disabled: true });
        expect(b.el.getAttribute('aria-pressed')).toBe('false');
        b.pressed = true;
        expect(b.pressed).toBe(true);
        expect(b.disabled).toBe(true);
    });

    it('busy: блокирует, защищает от повторов и восстанавливает содержимое', async () => {
        document.documentElement.setAttribute('data-motion', 'reduce');
        const b = Button.create({ label: 'Сохранить', icon: 'fas fa-save' });
        const before = b.el.innerHTML;
        const release = b.busy('Сохранение...');
        expect(b.isBusy).toBe(true);
        expect(b.el.disabled).toBe(true);
        expect(b.el.getAttribute('aria-busy')).toBe('true');
        expect(b.el.textContent).toContain('Сохранение...');
        expect(b.busy()).toBeNull();
        await release(true);
        expect(b.el.innerHTML).toBe(before);
        expect(b.el.disabled).toBe(false);
        expect(b.el.hasAttribute('aria-busy')).toBe(false);
        expect(b.isBusy).toBe(false);
    });

    it('success: анимация в полном режиме, без неё в «Минимуме»', () => {
        vi.useFakeTimers();
        const b = Button.create({ label: 'OK' });
        document.documentElement.setAttribute('data-motion', 'full');
        expect(b.success()).toBe(true);
        expect(b.el.classList.contains('motion-save-success')).toBe(true);
        vi.runAllTimers();
        expect(b.el.classList.contains('motion-save-success')).toBe(false);
        document.documentElement.setAttribute('data-motion', 'reduce');
        expect(b.success()).toBe(false);
    });
});

describe('Field', () => {
    const mount = (html) => {
        document.body.innerHTML = html;
        return document.body.querySelector('input, textarea, select');
    };

    it('error/clearError: та же разметка, что у form-helpers', () => {
        const input = mount('<label><input id="name" aria-describedby="hint"></label>');
        const f = Field.of(input).error('Укажите имя');
        const p = input.nextElementSibling;
        expect(p.className).toBe('form-field-error');
        expect(p.id).toBe('nameError');
        expect(p.getAttribute('role')).toBe('alert');
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(input.getAttribute('aria-describedby')).toBe('hint nameError');
        expect(f.invalid).toBe(true);
        f.error('Ещё раз');
        expect(document.querySelectorAll('.form-field-error')).toHaveLength(1);
        f.clearError();
        expect(input.nextElementSibling).toBeNull();
        expect(input.getAttribute('aria-describedby')).toBe('hint');
        expect(input.hasAttribute('aria-invalid')).toBe(false);
    });

    it('autoClear снимает ошибку при вводе', () => {
        const input = mount('<div><input name="q"></div>');
        Field.of(input).autoClear().autoClear().error('Ошибка');
        input.dispatchEvent(new Event('input'));
        expect(document.querySelector('.form-field-error')).toBeNull();
    });

    it('counter: по maxlength и с подсветкой у предела', () => {
        const input = mount('<div><input maxlength="10"></div>');
        const f = Field.of(input).counter();
        const c = input.nextElementSibling;
        expect(c.textContent).toBe('0 / 10');
        f.value = '123456789';
        expect(c.textContent).toBe('9 / 10');
        expect(c.classList.contains('is-near-limit')).toBe(true);
        f.counter();
        expect(document.querySelectorAll('.form-char-counter')).toHaveLength(1);
    });

    it('validate: первое нарушенное правило показывает ошибку', () => {
        const input = mount('<div><input id="t"></div>');
        const f = Field.of(input);
        const list = [rules.required('Пусто'), rules.maxLength(3)];
        expect(f.validate(list, {})).toBe(false);
        expect(document.getElementById('tError').textContent).toBe('Пусто');
        f.value = 'abcd';
        expect(f.validate(list, {})).toBe(false);
        expect(document.getElementById('tError').textContent).toBe('Не больше 3 символов');
        f.value = 'ab';
        expect(f.validate(list, {})).toBe(true);
        expect(document.getElementById('tError')).toBeNull();
    });
});

describe('Toggle', () => {
    it('create: switch с подписью, for только при id, onChange', () => {
        const onChange = vi.fn();
        const t = Toggle.create({ id: 'tg', label: 'Тема', checked: true, onChange });
        document.body.append(t.root);
        expect(t.root.getAttribute('for')).toBe('tg');
        expect(t.input.getAttribute('role')).toBe('switch');
        expect(t.checked).toBe(true);
        t.input.click();
        expect(onChange).toHaveBeenCalledWith(false, expect.any(Event));
        expect(Toggle.create().root.hasAttribute('for')).toBe(false);
        t.disabled = true;
        expect(t.root.classList.contains('is-disabled')).toBe(true);
    });
});

describe('Collection', () => {
    const make = () => {
        const host = document.createElement('div');
        document.body.append(host);
        return Collection.of(host);
    };
    const spec = (log = []) => ({
        key: (x) => x.id,
        create: (x) => {
            log.push(`+${x.id}`);
            return h('div', {}, x.t);
        },
        update: (el, x) => {
            el.textContent = x.t;
        },
        empty: () => h('p', { class: 'empty' }, 'Пусто'),
    });

    it('переиспользует узлы, переставляет и удаляет по ключу', () => {
        const c = make();
        const log = [];
        c.render(
            [
                { id: 1, t: 'a' },
                { id: 2, t: 'b' },
                { id: 3, t: 'c' },
            ],
            spec(log),
        );
        const [n1, n2] = c.items;
        const res = c.render(
            [
                { id: 2, t: 'B' },
                { id: 1, t: 'a' },
                { id: 4, t: 'd' },
            ],
            spec(log),
        );
        expect(res).toEqual({ added: 1, removed: 1, kept: 2 });
        expect(c.items.map((n) => n.dataset.key)).toEqual(['2', '1', '4']);
        expect(c.items[0]).toBe(n2);
        expect(c.items[1]).toBe(n1);
        expect(n2.textContent).toBe('B');
        expect(log).toEqual(['+1', '+2', '+3', '+4']);
    });

    it('заглушка «пусто» появляется и исчезает', () => {
        const c = make();
        c.render([], spec());
        expect(c.el.querySelector('.empty')).not.toBeNull();
        c.render([{ id: 1, t: 'a' }], spec());
        expect(c.el.querySelector('.empty')).toBeNull();
        expect(c.items).toHaveLength(1);
    });

    it('повтор ключа — ошибка', () => {
        expect(() => make().render([{ id: 1 }, { id: 1 }], spec())).toThrow(/повтор ключа/);
    });

    it('tileClasses по рецепту плитки', () => {
        expect(Collection.tileClasses('list')).toBe(tile({ view: 'row' }));
        expect(Collection.tileClasses()).toBe(tile({ view: 'card' }));
    });
});

describe('h()', () => {
    it('данные — только текст, никакой разметки', () => {
        const evil = '<img src=x onerror=alert(1)>';
        const el = h('div', { class: ['a', null, { b: false, c: true }], title: evil }, evil, null, [
            1,
            false,
        ]);
        expect(el.querySelector('img')).toBeNull();
        expect(el.textContent).toBe(`${evil}1`);
        expect(el.className).toBe('a c');
        expect(el.title).toBe(evil);
    });

    it('dataset, aria, style, обработчики, булевы атрибуты', () => {
        const onClick = vi.fn();
        const el = h('button', {
            dataset: { id: 5 },
            aria: { label: 'X' },
            style: { color: 'red' },
            onClick,
            disabled: true,
            hidden: false,
        });
        expect(el.dataset.id).toBe('5');
        expect(el.getAttribute('aria-label')).toBe('X');
        expect(el.style.color).toBe('red');
        expect(el.disabled).toBe(true);
        expect(el.hidden).toBe(false);
        el.disabled = false;
        el.click();
        expect(onClick).toHaveBeenCalledOnce();
        expect(icon('fas fa-x').getAttribute('aria-hidden')).toBe('true');
    });
});

describe('синхронизация разметки', () => {
    it('syncClassList: свои классы сохраняются, оформление — от рецепта, data-ui-keep', () => {
        const next = syncClassList(
            'btn ghost icon',
            'close-btn ml-2 p-3 bg-red-500 rounded-xl',
            'shadow-sm',
        );
        expect(next).toBe(
            button({ variant: 'ghost', size: 'icon', class: 'close-btn ml-2 shadow-sm' }),
        );
    });

    it('syncHtml: меняет только class, сообщает об ошибках', () => {
        const html =
            '<div><button data-ui="btn sm" class="x p-9" id="a">A</button><input data-ui="field bogus"></div>';
        const r = syncHtml(html);
        expect(r.total).toBe(2);
        expect(r.changed).toBe(1);
        expect(r.errors).toHaveLength(1);
        expect(r.html).toContain(`class="${button({ size: 'sm', class: 'x' })}" id="a"`);
        expect(syncHtml(r.html).changed).toBe(0);
    });

    it('index.html согласован с рецептами (иначе: npm run ui:sync)', () => {
        const r = syncHtml(read('index.html'));
        expect(r.errors).toEqual([]);
        expect(r.total).toBeGreaterThan(100);
        expect(r.changed).toBe(0);
    });
});

describe('единообразие кода', () => {
    const files = [];
    const walk = (dir) => {
        for (const name of readdirSync(join(ROOT, dir))) {
            const p = `${dir}/${name}`;
            if (statSync(join(ROOT, p)).isDirectory()) walk(p);
            else if (p.endsWith('.js') && !p.endsWith('.test.js') && !p.startsWith('js/ui/kit/'))
                files.push(p);
        }
    };
    walk('js');

    it('подтверждения задают тон кнопки, а не классы (confirmClass устарел)', () => {
        const offenders = files.filter(
            (f) => f !== 'js/ui/app-confirm-modal.js' && /\bconfirmClass\s*:/.test(read(f)),
        );
        expect(offenders).toEqual([]);
    });

    it('шаблоны с ui() импортируют его из ядра', () => {
        const offenders = files.filter((f) => {
            const src = read(f);
            return (
                /\$\{ui\('/.test(src) &&
                !/import \{[^}]*\bui\b[^}]*\} from '[^']*kit\/recipes\.js'/.test(src)
            );
        });
        expect(offenders).toEqual([]);
    });

    it('единое пространство имён UI', () => {
        expect(Object.isFrozen(UI)).toBe(true);
        expect(UI.Button).toBe(Button);
        expect(UI.ui).toBe(ui);
    });
});
