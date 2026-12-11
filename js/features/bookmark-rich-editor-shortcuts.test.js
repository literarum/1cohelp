import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { mountBookmarkRichEditor } from './bookmark-rich-editor.js';

let form, editor, exec;
const caretAt = (node, offset) => {
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
};
const typeSpace = () =>
    editor.editable.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' ' }),
    );
const press = (code, mods = {}) =>
    editor.editable.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code, key: '?', ...mods }),
    );

beforeEach(() => {
    document.body.innerHTML =
        '<form><input name="bookmarkId"><input name="bookmarkTitle"><input name="bookmarkUrl"><textarea id="bookmarkDescription" name="bookmarkDescription"></textarea></form>';
    form = document.querySelector('form');
    editor = mountBookmarkRichEditor(form);
    exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
});
afterEach(() => {
    delete document.execCommand;
    editor?.destroy();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('быстрое форматирование при наборе', () => {
    it.each([
        ['- ', 'insertUnorderedList', null],
        ['* ', 'insertUnorderedList', null],
        ['1. ', 'insertOrderedList', null],
        ['# ', 'formatBlock', 'h2'],
        ['## ', 'formatBlock', 'h3'],
        ['### ', 'formatBlock', 'h4'],
        ['> ', 'formatBlock', 'blockquote'],
    ])('«%s» в начале абзаца → %s', (marker, name, value) => {
        editor.editable.innerHTML = `<p>${marker}</p>`;
        const text = editor.editable.querySelector('p').firstChild;
        caretAt(text, text.data.length);
        typeSpace();
        expect(exec).toHaveBeenCalledWith('delete');
        expect(exec).toHaveBeenCalledWith(name, false, value);
    });
    it('не срабатывает в середине текста и внутри списка', () => {
        editor.editable.innerHTML = '<p>текст - </p><ul><li>- </li></ul>';
        const mid = editor.editable.querySelector('p').firstChild;
        caretAt(mid, mid.data.length);
        typeSpace();
        const li = editor.editable.querySelector('li').firstChild;
        caretAt(li, li.data.length);
        typeSpace();
        expect(exec).not.toHaveBeenCalledWith('delete');
    });
});

describe('горячие клавиши (по физической клавише)', () => {
    beforeEach(() => {
        editor.editable.innerHTML = '<p>Текст</p>';
        caretAt(editor.editable.querySelector('p').firstChild, 2);
    });
    it.each([
        ['KeyB', {}, 'bold', null],
        ['KeyX', { shiftKey: true }, 'strikeThrough', null],
        ['Digit8', { shiftKey: true }, 'insertUnorderedList', null],
        ['Digit7', { shiftKey: true }, 'insertOrderedList', null],
        ['KeyE', { shiftKey: true }, 'justifyCenter', null],
        ['Period', {}, 'superscript', null],
        ['Comma', {}, 'subscript', null],
        ['Digit1', { altKey: true }, 'formatBlock', 'h2'],
        ['Digit0', { altKey: true }, 'formatBlock', 'p'],
    ])('Ctrl + %s', (code, mods, name, value) => {
        const ev = press(code, { ctrlKey: true, ...mods });
        expect(ev).toBe(false);
        expect(exec).toHaveBeenCalledWith(name, false, value);
    });
});

describe('выход из цитаты', () => {
    it('Enter на пустой строке цитаты превращает её в обычный абзац', () => {
        editor.editable.innerHTML = '<blockquote>цитата</blockquote><blockquote><br></blockquote>';
        const empty = editor.editable.querySelectorAll('blockquote')[1];
        caretAt(empty, 0);
        const ev = press('Enter', { key: 'Enter' });
        expect(ev).toBe(false);
        expect(editor.editable.innerHTML).toBe('<blockquote>цитата</blockquote><p><br></p>');
    });
    it('Enter в непустой цитате работает как обычно', () => {
        editor.editable.innerHTML = '<blockquote>цитата</blockquote>';
        caretAt(editor.editable.querySelector('blockquote').firstChild, 3);
        expect(press('Enter', { key: 'Enter' })).toBe(true);
    });
});
