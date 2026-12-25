/** После линии Ctrl+Enter проверки заметок смотрят только на текущее обращение. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALL_SEPARATOR, currentCallText, nextCallInsertion } from './client-notes-calls.js';
import { initNotesInnCheck } from './notes-inn-check.js';
import { initNotesInnContext } from './notes-inn-context.js';

const counts = vi.hoisted(() => vi.fn(async () => 2));
vi.mock('../db/indexeddb.js', async (orig) => ({
    ...(await orig()),
    countInIndexedDB: counts,
    getAllFromIndexWithKeyVariants: vi.fn(async () => []),
}));
import { State } from '../app/state.js';

const $ = (id) => document.getElementById(id);
const type = async (value, caret = value.length) => {
    const ta = $('clientNotes');
    ta.value = value;
    ta.setSelectionRange(caret, caret);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(2000);
};
const BAD = '1) ИНН 7707083894 не входит';
const next = (v) => v + nextCallInsertion(v, v.length);

beforeEach(() => {
    vi.useFakeTimers();
    counts.mockClear();
    State.db = { objectStoreNames: { contains: () => true } };
    document.body.innerHTML = '<textarea id="clientNotes"></textarea>';
    initNotesInnCheck();
    initNotesInnContext();
});
afterEach(() => {
    vi.useRealTimers();
    State.db = null;
    document.body.replaceChildren();
});

describe('граница обращения', () => {
    it('currentCallText — текст под последней линией', () => {
        expect(currentCallText('без линии')).toBe('без линии');
        expect(currentCallText(`а\n${CALL_SEPARATOR}\nб\n${CALL_SEPARATOR}\nв`)).toBe('в');
        expect(currentCallText(`а\n${CALL_SEPARATOR}`)).toBe('');
        expect(currentCallText(undefined)).toBe('');
    });

    it('предупреждение об ИНН исчезает сразу после Ctrl+Enter', async () => {
        const box = $('clientNotesInnWarnings');
        await type(BAD);
        expect(box.hidden).toBe(false);
        await type(next(BAD));
        expect(box.hidden).toBe(true);
        expect(box.textContent).toBe('');
    });

    it('курсор в старом обращении его не возвращает; новая опечатка видна', async () => {
        const box = $('clientNotesInnWarnings');
        await type(next(BAD), 3);
        expect(box.hidden).toBe(true);
        await type(`${next(BAD)}ИНН 7707083895`);
        expect(box.textContent).toContain('7707083895');
        expect(box.textContent).not.toContain('7707083894');
    });

    it('сведения из базы по ИНН — только текущего обращения', async () => {
        const box = $('clientNotesInnContext');
        const old = '1) ИНН 7707083893';
        await type(old);
        expect(box.hidden).toBe(false);
        await type(next(old));
        expect(box.hidden).toBe(true);
        counts.mockClear();
        await type(`${next(old)}ИНН 500100732259`);
        expect(counts.mock.calls.map((c) => c[2])).toEqual(['500100732259']);
        expect(box.textContent).not.toContain('7707083893');
    });
});
