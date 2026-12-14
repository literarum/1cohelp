import { describe, it, expect, vi, beforeEach } from 'vitest';
import { semanticGlobalSearch, invalidateGlobalSemanticCorpus } from './global-semantic.js';

function makeDeps(state) {
    return {
        getAll: vi.fn(async (store) => (store === 'reglaments' ? state.rows : [])),
        getOne: vi.fn(async () => null),
        getText: (_store, item) => ({ title: item.title, content: item.content }),
        version: () => String(state.ver),
    };
}

describe('смысловой корпус глобального поиска', () => {
    beforeEach(() => invalidateGlobalSemanticCorpus());

    it('собирается один раз и не перечитывается, пока данные не изменились', async () => {
        const state = {
            ver: 1,
            rows: [{ id: 1, title: 'Сертификат подписи', content: 'продление' }],
        };
        const deps = makeDeps(state);
        const a = await semanticGlobalSearch('сертификат', deps);
        expect(a.hits.map((h) => h.ref.id)).toEqual(['1']);
        const reads = deps.getAll.mock.calls.length;
        await semanticGlobalSearch('сертификат', deps);
        await semanticGlobalSearch('подпись', deps);
        expect(deps.getAll.mock.calls.length).toBe(reads);
    });

    it('смена версии хранилищ или явный сброс — корпус собирается заново до ответа', async () => {
        const state = { ver: 1, rows: [{ id: 1, title: 'Сертификат подписи', content: '' }] };
        const deps = makeDeps(state);
        await semanticGlobalSearch('сертификат', deps);
        state.rows = [...state.rows, { id: 2, title: 'Новый сертификат', content: '' }];
        state.ver = 2;
        const b = await semanticGlobalSearch('сертификат', deps);
        expect(b.hits.map((h) => h.ref.id).sort()).toEqual(['1', '2']);
        state.rows = [{ id: 3, title: 'Сертификат ключа', content: '' }];
        invalidateGlobalSemanticCorpus();
        const c = await semanticGlobalSearch('сертификат', deps);
        expect(c.hits.map((h) => h.ref.id)).toEqual(['3']);
    });
});
