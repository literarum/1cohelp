/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createBookmarkElement,
    handleBookmarkAction,
    setBookmarksDependencies,
} from './bookmarks.js';

function deps(overrides = {}) {
    return {
        isFavorite: vi.fn(() => false),
        getFavoriteButtonHTML: vi.fn(() => ''),
        showNotification: vi.fn(),
        State: { viewPreferences: {} },
        showBookmarkDetailModal: vi.fn(),
        NotificationService: {},
        ...overrides,
    };
}

function clickOn(el) {
    const ev = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(ev, 'target', { value: el, enumerable: true });
    return handleBookmarkAction(ev);
}

describe('закладка: что открывать по нажатию на карточку', () => {
    let showBookmarkDetailModal;
    beforeEach(() => {
        document.body.innerHTML = '<div id="bookmarksContainer"></div>';
        showBookmarkDetailModal = vi.fn();
        setBookmarksDependencies(deps({ showBookmarkDetailModal }));
        window.open = vi.fn();
    });

    for (const view of ['cards', 'list']) {
        it(`${view}: по умолчанию открывается сайт, текст — отдельной кнопкой`, async () => {
            const el = createBookmarkElement(
                { id: 1, title: 'A', url: 'https://a.example', description: 'текст' },
                {},
                view,
            );
            document.getElementById('bookmarksContainer').append(el);
            expect(el.dataset.openMode).toBe('site');
            await clickOn(el.querySelector('h3'));
            expect(window.open).toHaveBeenCalledWith(
                'https://a.example',
                '_blank',
                'noopener,noreferrer',
            );
            expect(showBookmarkDetailModal).not.toHaveBeenCalled();
            await clickOn(el.querySelector('[data-action="view-details"]'));
            expect(showBookmarkDetailModal).toHaveBeenCalledWith(1);
        });

        it(`${view}: openMode «text» открывает текст закладки`, async () => {
            const el = createBookmarkElement(
                {
                    id: 2,
                    title: 'B',
                    url: 'https://b.example',
                    description: 'текст',
                    openMode: 'text',
                },
                {},
                view,
            );
            document.getElementById('bookmarksContainer').append(el);
            expect(el.dataset.openMode).toBe('text');
            expect(el.querySelector('[data-action="view-details"]')).toBeNull();
            expect(el.querySelector('[data-action="open-link-icon"]')).not.toBeNull();
            await clickOn(el.querySelector('h3'));
            expect(window.open).not.toHaveBeenCalled();
            expect(showBookmarkDetailModal).toHaveBeenCalledWith(2);
        });
    }

    it('заметка без URL всегда открывает текст', async () => {
        const el = createBookmarkElement({ id: 3, title: 'C', description: 'заметка' }, {}, 'list');
        document.getElementById('bookmarksContainer').append(el);
        expect(el.dataset.openMode).toBe('text');
        await clickOn(el.querySelector('h3'));
        expect(showBookmarkDetailModal).toHaveBeenCalledWith(3);
    });

    it('строка списка: одна строка описания и метки рядом с названием', () => {
        const el = createBookmarkElement(
            { id: 4, title: 'D', url: 'https://d.example', tags: ['a', 'b', 'c', 'd'] },
            {},
            'list',
        );
        expect(el.querySelectorAll('.bm-row-tag')).toHaveLength(4);
        expect(el.querySelector('.bm-row-tag:last-child').textContent).toBe('+1');
        expect(el.querySelector('.bookmark-description').textContent).toContain('d.example');
    });
});
