import { describe, it, expect } from 'vitest';
import {
    SemanticIndex,
    parseQuery,
    getSemanticIndex,
    docsSignature,
    clearSemanticCache,
    Posting,
} from './semantic-engine.js';
import { rankItems } from './smart-search.js';

const docs = [
    { id: 1, fields: [{ text: 'Настройка ЭЦП в браузере', weight: 3 }, 'Установить плагин КриптоПро, проверить сертификат и токен Рутокен, драйвер'] },
    { id: 2, fields: [{ text: 'Ошибка 502 при отправке отчёта', weight: 3 }, 'Сервер недоступен, повторить позже, проверить интернет'] },
    { id: 3, fields: [{ text: 'Как сбросить пароль пользователя', weight: 3 }, 'Зайти в админку, нажать сброс, выдать новый пароль'] },
    { id: 4, fields: [{ text: 'Выгрузка ЕНВД в Excel', weight: 3 }, 'Отчёт сохранить в xls файл'] },
    { id: 5, fields: [{ text: 'Рутокен не определяется', weight: 3 }, 'Переустановить драйвер Рутокен, проверить USB порт'] },
    { id: 6, fields: [{ text: 'Лицензия не активна', weight: 3 }, 'Продлить лицензию, активировать ключ'] },
];
const top = (q, ix = new SemanticIndex(docs)) => ix.search(q).hits.map((h) => h.id);

describe('semantic-engine', () => {
    it('находит по синониму (подпись → ЭЦП) и объясняет почему', () => {
        const r = new SemanticIndex(docs).search('подпись');
        expect(r.hits[0].id).toBe(1);
        expect(r.hits[0].exact).toBe(false);
        expect(r.hits[0].why.join(' ')).toContain('эцп');
    });

    it('точное совпадение выше синонимов', () => {
        expect(top('эцп')[0]).toBe(1);
        expect(top('лицензию')[0]).toBe(6);
    });

    it('исправляет опечатки и даёт подсказку', () => {
        const r = new SemanticIndex(docs).search('сертфикат');
        expect(r.hits[0].id).toBe(1);
        expect(r.suggestion).toBe('сертификат');
        expect(top('рутокн')[0]).toBe(5);
    });

    it('исправляет раскладку', () => {
        expect(top('cthnbabrfn')[0]).toBe(1);
    });

    it('фразы в кавычках требуют соседства слов', () => {
        expect(top('"новый пароль"')).toEqual([3]);
        expect(top('"пароль новый"')).toEqual([]);
    });

    it('исключения -слово', () => {
        expect(top('пароль -сброс')).toEqual([]);
        expect(top('пароль')).toContain(3);
    });

    it('синонимы формата (эксель → Excel)', () => {
        expect(top('эксель')[0]).toBe(4);
    });

    it('пустой и бессмысленный запрос не падает', () => {
        expect(top('')).toEqual([]);
        expect(top('qwe')).toEqual([]);
        expect(parseQuery(null).words).toEqual([]);
    });

    it('выучивает контекстные связи по текстам пользователя', () => {
        const d = [];
        for (let i = 0; i < 6; i++) d.push({ id: i, fields: [`Заметка ${i} вестатрон`, 'вестатрон работает через модуль зетафикс'] });
        d.push({ id: 100, fields: ['Модуль зетафикс', 'установка и настройка'] });
        for (let i = 0; i < 40; i++) d.push({ id: 200 + i, fields: [`Прочее номер${i} слово${i % 9}`, `ничего общего текст${i}`] });
        const r = new SemanticIndex(d).search('вестатрон', { limit: 50 });
        expect(r.hits.map((h) => h.id)).toContain(100);
        expect(r.hits.map((h) => h.id)).not.toContain(200);
    });

    it('кэш индекса: тот же корпус — тот же индекс, изменение — пересборка', () => {
        clearSemanticCache();
        const a = getSemanticIndex('t', docs);
        expect(getSemanticIndex('t', docs)).toBe(a);
        const changed = docs.map((d, i) => (i === 0 ? { ...d, fields: ['другое'] } : d));
        expect(docsSignature(changed)).not.toBe(docsSignature(docs));
        expect(getSemanticIndex('t', changed)).not.toBe(a);
    });
});

describe('rankItems поверх движка', () => {
    const items = docs.map((d) => ({ t: d.fields[0].text, d: d.fields[1] }));
    const f = (x) => [{ text: x.t, weight: 3 }, x.d];
    it('возвращает отфильтрованный список по релевантности и подсказку', () => {
        const r = rankItems(items, 'сертфикат', f);
        expect(r.items[0]).toBe(items[0]);
        expect(r.suggestion).toBe('сертификат');
        expect(r.why.get(items[0]).length).toBeGreaterThan(0);
    });
    it('пустой запрос возвращает всё', () => {
        expect(rankItems(items, '  ', f).items).toBe(items);
    });
});

describe('semantic-engine: строгий режим (подсказки помощника)', () => {
    it('короткую «опечатку» не исправляет: лучше промолчать, чем угадать', () => {
        const ix = new SemanticIndex(docs);
        expect(ix.search('парль').hits.map((h) => h.id)).toContain(3);
        expect(ix.search('парль', { strict: true }).hits).toHaveLength(0);
    });

    it('замена по теме весит не больше редкости самого слова, точные совпадения — как были', () => {
        const ix = new SemanticIndex(docs);
        const loose = ix.search('драйвер').hits;
        const strict = ix.search('драйвер', { strict: true }).hits;
        const score = (hits, id) => hits.find((h) => h.id === id)?.score || 0;
        expect(score(strict, 5)).toBeCloseTo(score(loose, 5), 5);
        expect(score(strict, 6)).toBeLessThan(score(loose, 6));
        expect(strict[0].id).toBe(5);
    });
});

describe('списки документов основы в типизированных массивах', () => {
    it('Posting читается как Map: size, get, has, перебор по возрастанию номера', () => {
        const store = { ids: Int32Array.from([2, 5, 9]), w: Float64Array.from([1, 3.5, 0.3]) };
        const p = new Posting(store);
        p.n = 3;
        p.push(12, 2);
        p.push(40, 0.7);
        expect(p.size).toBe(5);
        expect(p.get(5)).toBe(3.5);
        expect(p.get(9)).toBe(0.3);
        expect(p.get(40)).toBe(0.7);
        expect(p.get(6)).toBeUndefined();
        expect(p.has(12)).toBe(true);
        expect(p.has(13)).toBe(false);
        expect([...p]).toEqual([[2, 1], [5, 3.5], [9, 0.3], [12, 2], [40, 0.7]]);
        expect([...p.keys()]).toEqual([2, 5, 9, 12, 40]);
        expect(p.seek(10)).toBe(3);
        expect(p.seek(10, 4)).toBe(4);
    });

    it('после сборки все списки лежат в общих массивах, веса — те же числа', () => {
        const ix = new SemanticIndex(docs);
        expect(ix._tail).toBe(0);
        expect(ix._store.ids).toBeInstanceOf(Int32Array);
        let total = 0;
        for (const p of ix.post.values()) {
            expect(p).toBeInstanceOf(Posting);
            expect(p.ti).toBeNull();
            total += p.size;
        }
        expect(ix._store.ids.length).toBe(total);
        // «рутокен» в документе 5: заголовок (вес 3) и один раз в тексте.
        const st = [...ix.post.keys()].find((k) => k.startsWith('руток'));
        expect([...ix.post.get(st).keys()]).toEqual([0, 4]);
        expect(ix.post.get(st).get(4)).toBe(4);
    });

    it('дописывание по одному документу даёт тот же индекс и те же результаты, что сборка сразу', () => {
        const whole = new SemanticIndex(docs);
        const parts = new SemanticIndex([]);
        let compactions = 0;
        for (const d of docs) {
            const before = parts._store;
            for (const _ of parts._indexDocs([d]));
            if (parts._store !== before) compactions++;
        }
        // Уплотнение не на каждом документе: хвосты копятся до четверти общих массивов.
        expect(compactions).toBeGreaterThan(0);
        expect(compactions).toBeLessThan(docs.length);
        for (const [st, p] of whole.post) expect([...parts.post.get(st)]).toEqual([...p]);
        for (const q of ['рутокен драйвер', 'сброс пароля', 'ошибка 502', '"проверить сертификат"', 'лицензия -ключ'])
            expect(parts.search(q).hits.map((h) => [h.id, h.score])).toEqual(whole.search(q).hits.map((h) => [h.id, h.score]));
    });
});

describe('SemanticIndex — правка и удаление документа', () => {
    const doc = (id, text) => ({ id, fields: [text] });
    const conflate = (w) => w.slice(0, 5);
    const DOCS = [
        doc('a', 'продление подписи сертификат'),
        doc('b', 'драйвер носителя переустановить'),
        doc('c', 'требование налоговой ответить'),
        doc('d', 'отчёт не принят сертификат'),
    ];
    const state = (x) => ({
        N: x.N,
        avg: x.avgLen,
        df: [...x.df].sort(),
        post: [...x.post]
            .map(([st, p]) => [st, [...p].map(([di, w]) => [x.docs[di].id, w]).sort()])
            .sort(),
        ids: x.docs.map((d) => d.id).sort(),
        vocab: x.vocab,
    });

    it('после случайных правок, удалений и добавлений — как собранный заново', () => {
        let seed = 7;
        const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
        const words = 'подпись носитель отчёт договор сервер архив пароль письмо касса чек'.split(' ');
        const text = () => Array.from({ length: 2 + rnd(6) }, () => words[rnd(10)]).join(' ');
        const live = new Map(DOCS.map((d) => [d.id, d]));
        const index = new SemanticIndex(DOCS, { conflate });
        for (let i = 0; i < 150; i++) {
            const ids = [...live.keys()];
            const id = ids[rnd(ids.length)];
            const what = rnd(3);
            if (what === 0) {
                const d = doc(`n${i}`, text());
                live.set(d.id, d);
                for (const _ of index._indexDocs([d]));
                index._resetDerived();
            } else if (what === 1 && live.size > 1) {
                live.delete(id);
                expect(index.removeDoc(id)).toBe(true);
            } else {
                live.set(id, doc(id, text()));
                expect(index.replaceDoc(live.get(id))).toBe(true);
            }
        }
        const full = new SemanticIndex([...live.values()], { conflate });
        expect(state(index)).toEqual(state(full));
        for (const q of ['подпись отчёт', 'касса чек', 'носитель']) {
            const hits = (x) =>
                x.search(q, { match: 'some', limit: 99 })
                    .hits.map((h) => `${h.id} ${h.score.toFixed(9)}`)
                    .sort();
            expect(hits(index)).toEqual(hits(full));
        }
    });

    it('нет такого документа — false, индекс прежний', () => {
        const index = new SemanticIndex(DOCS);
        const was = state(index);
        expect(index.removeDoc('нет')).toBe(false);
        expect(index.replaceDoc(doc('нет', 'текст'))).toBe(false);
        expect(state(index)).toEqual(was);
    });
});
