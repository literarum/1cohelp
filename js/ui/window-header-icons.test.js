/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { findHeaderIconButtons, markHeaderIcons } from './window-header-icons.js';

function makeModal(html) {
    const o = document.createElement('div');
    o.id = 'tModal';
    o.setAttribute('role', 'dialog');
    o.className = 'fixed inset-0';
    o.innerHTML = html;
    document.body.append(o);
    return o;
}

describe('единые значки в шапках окон', () => {
    it('помечает кнопки-значки шапки, но не кнопки с текстом и не кнопки содержимого', () => {
        const o = makeModal(`
            <div class="panel">
                <div class="head flex"><h2>Регламент</h2>
                    <div>
                        <button class="toggle-favorite-btn p-1.5 rounded-full"><i class="far fa-star"></i></button>
                        <button class="inline-block p-2"><i class="fas fa-expand"></i></button>
                        <button class="close-detail-modal ml-1"><i class="fas fa-times"></i></button>
                        <button class="inline-flex"><i class="fas fa-play"></i> Выполнить</button>
                    </div>
                </div>
                <div class="body"><button class="in-body"><i class="fas fa-copy"></i></button></div>
            </div>`);
        expect(markHeaderIcons(o)).toBe(3);
        // Заголовок шапки получает единый вид.
        expect(o.querySelector('h2').classList.contains('win-htitle')).toBe(true);
        const marked = [...o.querySelectorAll('.win-hbtn')];
        expect(marked).toHaveLength(3);
        expect(o.querySelector('.in-body').classList.contains('win-hbtn')).toBe(false);
        expect(o.querySelector('.close-detail-modal').classList.contains('win-hbtn--close')).toBe(
            true,
        );
        // Блочная кнопка становится inline-flex, чтобы значок стоял по центру площадки.
        const expand = marked[1];
        expect(expand.classList.contains('inline-flex')).toBe(true);
        expect(expand.classList.contains('inline-block')).toBe(false);
        o.remove();
    });

    it('плитка-значок перед заголовком получает единый вид, даже если её добавили позже', () => {
        const o = makeModal(`<div class="head"><div class="text"><h2>Добавить закладку</h2>
            <p>Поля со * обязательны</p></div>
            <button><i class="fas fa-times"></i></button></div>`);
        markHeaderIcons(o);
        const h2 = o.querySelector('h2');
        // Модуль форм оборачивает заголовок и ставит плитку уже после показа окна.
        const tile = document.createElement('span');
        tile.innerHTML = '<i class="fas fa-bookmark"></i>';
        h2.parentElement.before(tile);
        markHeaderIcons(o);
        expect(tile.classList.contains('win-hicon')).toBe(true);
        expect(h2.classList.contains('has-win-hicon')).toBe(false);
        o.remove();
    });

    it('блок шапки получает единые поля и вытягивается к краям карточки с отступами', () => {
        const o = makeModal(`<div class="bg-white" style="padding: 6px 7px">
            <div class="head" style="padding: 16px 24px"><div><h2>Добавить регламент</h2>
            <button><i class="fas fa-times"></i></button></div></div>
            <div class="body">Текст</div></div>`);
        markHeaderIcons(o);
        const head = o.querySelector('.head');
        expect(head.classList.contains('win-hblock')).toBe(true);
        expect(head.style.getPropertyValue('--win-hblock-il')).toBe('7px');
        expect(head.style.getPropertyValue('--win-hblock-it')).toBe('6px');
        // Повторный проход (шапка дорисовывается) ничего не переключает.
        markHeaderIcons(o);
        expect(head.classList.contains('win-hblock--border')).toBe(true);
        o.remove();
    });

    it('единая высота: блочная шапка — колонка, подзаголовок и название получают подсказку', () => {
        const o = makeModal(`<div class="bg-white">
            <div class="head" style="padding: 16px"><div class="flex"><div class="form-modal-head">
            <div><h2>Очень длинное   название</h2>
            <p class="form-modal-subtitle">Поля со <span>*</span> обязательны</p></div></div>
            <button><i class="fas fa-times"></i></button></div></div>
            <div class="body">Текст</div></div>`);
        markHeaderIcons(o);
        const head = o.querySelector('.head');
        expect(head.classList.contains('win-hblock--stack')).toBe(true);
        expect(o.querySelector('.form-modal-subtitle').getAttribute('title')).toBe(
            'Поля со * обязательны',
        );
        const h2 = o.querySelector('h2');
        expect(h2.getAttribute('title')).toBe('Очень длинное название');
        // Название сменилось (другой алгоритм в том же окне) — подсказка следует за ним.
        h2.textContent = 'Другое';
        markHeaderIcons(o);
        expect(h2.getAttribute('title')).toBe('Другое');
        // Свою подсказку заголовка модуль не трогает.
        h2.removeAttribute('data-win-tip');
        h2.setAttribute('title', 'Своя');
        markHeaderIcons(o);
        expect(h2.getAttribute('title')).toBe('Своя');
        o.remove();
    });

    it('«Удалить» помечается как опасное действие', () => {
        const o = makeModal(`<div><h2>Алгоритм</h2>
            <button class="text-red-600"><i class="fas fa-trash"></i></button>
            <button><i class="fas fa-times"></i></button></div>`);
        markHeaderIcons(o);
        const [del, close] = o.querySelectorAll('button');
        expect(del.classList.contains('win-hbtn--danger')).toBe(true);
        expect(close.classList.contains('win-hbtn--danger')).toBe(false);
        o.remove();
    });

    it('заголовок вложенного подтверждения не считается шапкой окна', () => {
        const o = makeModal(`<div>
            <div role="dialog"><h3>Подтверждение</h3><button><i class="fas fa-times"></i></button></div>
        </div>`);
        expect(findHeaderIconButtons(o)).toHaveLength(0);
        markHeaderIcons(o);
        expect(o.querySelector('h3').classList.contains('win-htitle')).toBe(false);
        o.remove();
    });
});
