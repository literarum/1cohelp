import { describe, expect, it } from 'vitest';
import { buildKnowledge } from './novice-knowledge.js';
import { answerQuestion, kindred, questionKind, withContext } from './novice-answer.js';
import { answerCard, answerPlain, askField } from './novice-ask-view.js';

const REGS = [
    [
        'Перевыпуск сертификата',
        '<p>Срок выпуска сертификата — 2 рабочих дня после одобрения заявления.</p><p>Порядок:</p><ol><li>Откройте карточку организации в программе.</li><li>Нажмите кнопку «Заявление на изменение».</li><li>Дождитесь статуса «Одобрено».</li></ol>',
    ],
    [
        'Памятка о сертификатах',
        '<p>Срок выпуска сертификата — 5 рабочих дней после одобрения заявления, если изменился руководитель.</p>',
    ],
    [
        'Очистка кэша платформы',
        '<p>Кэш платформы — это временные файлы программы на компьютере пользователя.</p><ol><li>Закройте все окна программы.</li><li>Удалите содержимое папки кэша.</li></ol>',
    ],
    [
        'Где найти журнал обмена',
        '<p>Журнал обмена находится в разделе «Отчёты», на вкладке «Настройки».</p>',
    ],
].map(([title, content], i) => ({ id: i + 1, title, category: 'technical', content }));

const knowledge = buildKnowledge({
    getAll: async (s) => (s === 'reglaments' ? REGS : []),
    getOne: async () => null,
});
const ask = async (q, o) => answerQuestion(await knowledge, q, o);

describe('вид вопроса', () => {
    it.each([
        ['какой срок ответа на требование', 'when'],
        ['сколько дней ждать сертификат', 'when'],
        ['сколько стоит продление', 'howmany'],
        ['где журнал обмена', 'where'],
        ['что такое кэш', 'what'],
        ['можно ли отправить без подписи', 'can'],
        ['почему отчёт отклонён', 'why'],
        ['как очистить кэш', 'howto'],
        ['ошибка при отправке', 'howto'],
    ])('%s → %s', (q, kind) => expect(questionKind(q)).toBe(kind));
});

it('вопрос-продолжение берёт предмет из прошлого вопроса, самостоятельный — нет', () => {
    expect(withContext('а где это?', 'как очистить кэш')).toContain('очистить кэш');
    const own = 'как настроить журнал обмена отчётами организации';
    expect(withContext(own, 'как очистить кэш')).toBe(own);
});

it('однокоренные слова — одно, разные — разные', () => {
    expect(kindred('перевыпустит', 'перевыпуск')).toBe(true);
    expect(kindred('сертификат', 'серия')).toBe(false);
    expect(kindred('отчет', 'отказ')).toBe(false);
});

describe('ответ из базы', () => {
    it('срок — фразой со сроком, а другой срок в другом материале показан отдельно', async () => {
        const a = await ask('какой срок выпуска сертификата');
        expect(a.level).toBe('sure');
        expect(a.lead).toMatch(/рабочих дн/);
        expect(a.differs?.text).toMatch(/рабочих дн/);
        expect(a.differs.source.key).not.toBe(a.source.key);
    });

    it('определение, место и действие', async () => {
        expect((await ask('что такое кэш платформы')).lead).toContain('временные файлы');
        expect((await ask('где журнал обмена')).lead).toContain('«Отчёты»');
        const how = await ask('как перевыпустить сертификат');
        expect(how.level).not.toBe('none');
        expect(answerPlain(how)).toMatch(/1\. Откройте карточку[^]*3\. Дождитесь статуса/);
    });

    it('каждая фраза ответа дословно есть в материале', async () => {
        const k = await knowledge;
        const all = [...k.byKey.values()].map((m) => m.text).join('\n');
        for (const q of ['что такое кэш платформы', 'где журнал обмена'])
            expect(all).toContain((await ask(q)).lead);
    });

    it('вопрос не по базе — честное «нет»', async () => {
        for (const q of ['рецепт борща', 'кто директор Газпрома', 'что такое квитанция'])
            expect((await ask(q)).level).toBe('none');
    });

    it('общее слово без предмета вопроса — не ответ, но ближайший материал назван', async () => {
        const a = await ask('открыть карточку товара на складском терминале при печати этикеток');
        expect(a.level).toBe('none');
        expect(a.near[0].key).toBe(a.source.key);
        expect(new Set(a.near.map((x) => x.key)).size).toBe(a.near.length);
    });

    it('«клиент спрашивает» — не предмет вопроса', async () => {
        const a = await ask('а что делать?', {
            prev: 'Клиент спрашивает про перевыпуск сертификата',
        });
        expect(a.level).not.toBe('none');
        expect(a.source.title).toBe('Перевыпуск сертификата');
    });

    it('с моделью смысла вектор считается для вопроса и для фраз', async () => {
        const k = { ...(await knowledge) };
        const kinds = [];
        k.neural = { mat: { keys: [], pos: new Map(), vecs: [], cut: { q90: 0, q99: 9 } } };
        const a = await answerQuestion(k, 'где журнал обмена', {
            embed: async (texts, kind) => {
                kinds.push(kind);
                return texts.map(() => new Float32Array([1, 0]));
            },
        });
        expect(kinds).toEqual(['query', 'passage']);
        expect(a.lead).toContain('Журнал обмена');
    });
});

describe('карточка ответа', () => {
    const o = { open: () => {}, actions: () => [] };
    it('показывает ответ, источник и расхождение', async () => {
        const answer = await ask('какой срок выпуска сертификата');
        const el = answerCard({ q: 'срок?', answer }, o);
        expect(el.textContent).toContain(answer.lead);
        expect(el.textContent).toContain('В другом материале сказано иначе');
        expect(el.querySelectorAll('.nv-answer-src').length).toBeGreaterThan(1);
    });
    it('нет ответа, чтение, ошибка', async () => {
        const none = answerCard({ q: 'борщ', answer: await ask('рецепт борща') }, o);
        expect(none.textContent).toContain('Прямого ответа в базе не нашлось');
        expect(answerCard({ q: 'x', busy: true }, o).textContent).toContain('Читаю материалы');
        expect(answerCard({ q: 'x', error: true }, o).textContent).toContain('Не получилось');
    });
    it('строка вопроса: пустой не отправляется, крестик очищает', () => {
        const asked = [];
        let cleared = 0;
        const f = askField({ onAsk: (q) => asked.push(q), onClear: () => cleared++ });
        document.body.append(f.el);
        const submit = () => f.el.dispatchEvent(new Event('submit', { cancelable: true }));
        submit();
        f.set('  как очистить кэш ');
        submit();
        expect(asked).toEqual(['как очистить кэш']);
        f.el.querySelector('[title^="Убрать"]').click();
        expect(cleared).toBe(1);
        expect(f.el.querySelector('input').value).toBe('');
        f.el.remove();
    });
});
