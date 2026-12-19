'use strict';

/**
 * Происхождение встроенных знаний (данные вымышленные):
 *  • подсказка из встроенной памятки несёт пометку builtIn и подпись «встроено»;
 *  • без встроенного пакета (starter: false) в подсказки попадают только материалы своей базы.
 */

import { describe, it, expect } from 'vitest';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { materialDisplay } from './novice-panel.js';

const STARTER = {
    memos: [
        {
            text: 'Если токен не определяется в системе, переустановите драйвер токена и перезапустите компьютер.',
        },
    ],
    advice: [{ q: 'Токен не определяется, что делать?', a: 'Переустановите драйвер токена.' }],
    phrases: [],
};

const deps = (starter) => ({
    starter,
    isolated: true,
    getAll: async (s) =>
        s === 'bookmarks'
            ? [{ id: 1, title: 'Продление подписи', description: 'Сертификат истёк — продлите.' }]
            : [],
    getOne: async () => undefined,
});

describe('встроенные знания: происхождение и отключение', () => {
    const notes = 'токен не определяется, драйвер токена';

    it('подсказка из встроенной памятки помечена «встроено»', async () => {
        const k = await buildKnowledge(deps(STARTER));
        const m = advise(k, { notes }).memos.find((x) => x.key?.startsWith('st:'));
        expect(m).toBeTruthy();
        expect(m.builtIn).toBe(true);
        expect(materialDisplay(m).kind).toContain('встроено');
        const c = advise(k, { notes: 'токен не определяется что делать' }).colleagues;
        expect(c[0]?.builtIn).toBe(true);
    });

    it('без встроенного пакета встроенные памятки и ответы не подсказываются', async () => {
        const k = await buildKnowledge(deps(false));
        const a = advise(k, { notes });
        const keys = [...a.materials, ...a.memos, ...a.colleagues].map((x) => x.key || '');
        expect(keys.some((key) => key.startsWith('st:'))).toBe(false);
        expect([...k.byKey.keys()].some((key) => String(key).startsWith('st:'))).toBe(false);
    });

    it('своя закладка подписью «встроено» не помечается', async () => {
        const k = await buildKnowledge(deps(STARTER));
        const m = advise(k, { notes: 'истёк сертификат, продление подписи' }).materials.find(
            (x) => !x.key?.startsWith('st:'),
        );
        expect(m).toBeTruthy();
        expect(materialDisplay(m).kind).not.toContain('встроено');
    });
});
