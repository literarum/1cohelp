/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { buildKnowledge, advise, noticeAgeDays, NOTICE_STALE_DAYS } from './novice-knowledge.js';
import { materialDisplay } from './novice-panel.js';

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/** Вымышленная база: только памятки и объявления из «рабочего чата». */
async function knowledgeWith(tips) {
    const dialogs = { id: 'noviceDialogs', pairs: [], replies: [], tips, rules: [], banned: [] };
    return buildKnowledge({
        starter: false,
        getAll: async () => [],
        getOne: async (store, key) => (key === 'noviceDialogs' ? dialogs : null),
    });
}

describe('давность объявлений из рабочих чатов', () => {
    it('возраст: из даты сообщения, а «Сегодня 3 марта 2025 года» в тексте — точнее', () => {
        const now = Date.UTC(2026, 2, 13);
        expect(noticeAgeDays({ kind: 'notice', text: 'x', date: '2026-03-03' }, now)).toBe(10);
        const said = {
            kind: 'notice',
            text: 'Сегодня 3 марта 2025 года сервис недоступен',
            date: '2026-03-03',
        };
        expect(noticeAgeDays(said, now)).toBe(375);
        expect(noticeAgeDays({ kind: 'tip', text: 'x', date: '2020-01-01' }, now)).toBeNull();
        expect(noticeAgeDays({ kind: 'notice', text: 'без даты' }, now)).toBeNull();
    });

    it('объявление старше года не попадает в подсказки, свежее — попадает', async () => {
        const now = Date.now();
        const k = await knowledgeWith([
            {
                text: '#Важное Приём отчётов в фонд через старый шлюз прекращён, отчёты в фонд отправляйте через новый шлюз.',
                notice: true,
                date: iso(now - 500 * DAY),
            },
            {
                text: '#Важное Отчёты в фонд временно уходят с задержкой, шлюз фонда перегружен, повторно не отправляйте.',
                notice: true,
                date: iso(now - 5 * DAY),
            },
        ]);
        const a = advise(k, { notes: 'клиент не может отправить отчёт в фонд, шлюз не отвечает' });
        const texts = a.memos.map((m) => m.text).join(' ');
        expect(texts).toMatch(/задержкой/);
        expect(texts).not.toMatch(/старый шлюз/);
    });

    it('в карточке объявления — дата и предупреждение, если оно старое', () => {
        const old = {
            kind: 'notice',
            title: 'Плановые работы',
            text: 'Плановые работы на сервере',
            date: iso(Date.now() - (NOTICE_STALE_DAYS + 20) * DAY),
        };
        const label = materialDisplay(old).kind;
        expect(label).toContain(old.date.split('-').reverse().join('.'));
        expect(label).toMatch(/срок действия неизвестен/);
        const fresh = { ...old, date: iso(Date.now() - 2 * DAY) };
        expect(materialDisplay(fresh).kind).not.toMatch(/срок действия неизвестен/);
    });
});

describe('чистые заголовки и тексты памяток', () => {
    it('черта «_____» и нумерация не попадают в заголовок, текст не повторяет его', async () => {
        const k = await knowledgeWith([
            {
                text: 'ПОРЯДОК ДЕЙСТВИЙ С КРИПТОПРОВАЙДЕРОМ ______________ 1. Уточнить текст ошибки. 2. Проверить лицензию криптопровайдера.',
            },
        ]);
        const m = [...k.byKey.values()].find((x) => x.kind === 'tip');
        expect(m.title).toBe('ПОРЯДОК ДЕЙСТВИЙ С КРИПТОПРОВАЙДЕРОМ');
        const { snippet } = materialDisplay(m);
        expect(snippet).not.toMatch(/_{3}/);
        expect(snippet.startsWith('1. Уточнить')).toBe(true);
    });
});
