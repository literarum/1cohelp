import { afterEach, describe, expect, it, vi } from 'vitest';
import { sectionEmpty, showEmptyFavoritesIfNeeded } from './section-empty.js';

afterEach(() => {
    document.body.innerHTML = '';
    delete window.setActiveTab;
});

describe('пустой раздел', () => {
    it('напоминания: кнопка нажимает существующую «Новое напоминание»', () => {
        document.body.innerHTML = '<button id="addReminderBtn"></button>';
        const pressed = vi.fn();
        document.getElementById('addReminderBtn').addEventListener('click', pressed);
        const node = sectionEmpty('reminders');
        expect(node.textContent).toContain('Напоминаний пока нет');
        node.querySelector('button').click();
        expect(pressed).toHaveBeenCalledOnce();
    });

    it('избранное: ведёт в закладки', () => {
        window.setActiveTab = vi.fn();
        sectionEmpty('favorites').querySelector('button').click();
        expect(window.setActiveTab).toHaveBeenCalledWith('bookmarks');
    });

    it('избранное: подсказка появляется, только когда карточек не осталось', () => {
        document.body.innerHTML =
            '<div id="favoritesContainer"><div class="favorite-item"></div></div>';
        const box = document.getElementById('favoritesContainer');
        showEmptyFavoritesIfNeeded();
        expect(box.querySelector('.section-empty')).toBeNull();
        box.innerHTML = '';
        showEmptyFavoritesIfNeeded();
        expect(box.querySelector('.section-empty button')).not.toBeNull();
    });
});
