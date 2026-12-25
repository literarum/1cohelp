import { describe, expect, it } from 'vitest';
import { burstsFor, detectBursts, detectSemanticBursts, trendFreshness } from './novice-trends.js';

const DAY = 86400000;
const now = new Date(2030, 2, 15, 12).getTime();
const iso = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Выдуманная «модель смысла»: слова одной темы дают один и тот же вектор. */
const TOPICS = {
    send: ['уходит', 'висит', 'принимает', 'зависла', 'застрял', 'доходит'],
    login: ['войти', 'пароль', 'вход', 'логин'],
    print: ['печать', 'принтер', 'распечатать'],
    pay: ['оплата', 'счет', 'оплатить'],
};
const NAMES = Object.keys(TOPICS);
function embed(text) {
    const v = new Float32Array(NAMES.length);
    const low = text.toLowerCase();
    NAMES.forEach((n, i) => {
        for (const w of TOPICS[n]) if (low.includes(w)) v[i] += 1;
    });
    const norm = Math.hypot(...v);
    if (!norm) return null;
    return v.map((x) => x / norm);
}

function background() {
    const out = [];
    const texts = [
        'не могу войти, забыл пароль',
        'как распечатать квитанцию на принтер',
        'нужен счет, чтобы оплатить',
        'логин не подходит при входе',
    ];
    for (let d = 2; d < 30; d++)
        texts.forEach((text, i) =>
            out.push({ day: iso(now - d * DAY), text, client: `b${d}-${i}` }),
        );
    return out;
}

describe('смысловые всплески', () => {
    // Одна жалоба разными словами: общих слов почти нет, поиск по словам её не соберёт.
    const burst = [
        'декларация не уходит в инспекцию',
        'отчет висит без ответа второй день',
        'инспекция не принимает файл',
        'отправка зависла на этапе подписи',
        'письмо застряло, квитанции нет',
        'файл не доходит до получателя',
    ].map((text, i) => ({ day: iso(now - (i % 2) * DAY), text, client: `s${i}` }));
    const records = [...background(), ...burst];

    it('по словам всплеска нет, по смыслу — есть, с примерами и пометкой догадки', () => {
        expect(detectBursts(records, { now })).toEqual([]);
        const found = detectSemanticBursts(records, { now, embed });
        expect(found).toHaveLength(1);
        expect(found[0].count).toBe(6);
        expect(found[0].semantic).toBe(true);
        expect(found[0].hypothesis).toBe(true);
        expect(found[0].examples.length).toBeGreaterThan(0);
        expect(found[0].confirmed).toBeNull();
    });

    it('обычный фон и чужая дата — без всплесков', () => {
        expect(detectSemanticBursts(background(), { now, embed })).toEqual([]);
        expect(detectSemanticBursts(records, { now: now - 6 * DAY, embed })).toEqual([]);
        expect(detectSemanticBursts(records, { now })).toEqual([]);
    });

    it('подтверждение материалом базы и узнавание заметок по смыслу', () => {
        const found = detectSemanticBursts(records, {
            now,
            embed,
            confirm: (c) => (c[0] > 0.9 ? 'Отчёт не отправляется' : null),
        });
        expect(found[0].confirmed).toBe('Отчёт не отправляется');
        expect(burstsFor(found, 'клиент: отчет висит', embed('отчет висит'))).toHaveLength(1);
        expect(burstsFor(found, 'не могу войти', embed('не могу войти'))).toHaveLength(0);
        // Без вектора и без общих слов — не притягивается к любой заметке.
        expect(burstsFor(found, 'что угодно')).toHaveLength(0);
    });

    it('группа по общему коду ошибки', () => {
        const coded = [0, 1, 2, 3, 4].map((i) => ({
            day: iso(now),
            text: `${['при подписании', 'не открывается файл', 'снова', 'после обновления', 'у клиента'][i]} ошибка 0x80090010`,
            client: `k${i}`,
        }));
        const found = detectSemanticBursts([...background(), ...coded], {
            now,
            embed: () => null,
            codesOf: (t) => t.match(/0x[0-9a-f]{8}/gi) || [],
        });
        expect(found).toHaveLength(1);
        expect(found[0].code).toBe('0x80090010');
        expect(found[0].label).toMatch(/0x80090010/);
        expect(burstsFor(found, 'Клиент: 0x80090010 при входе')).toHaveLength(1);
    });

    it('уже найденное по словам не повторяется', () => {
        const found = detectSemanticBursts(records, { now, embed, skip: () => true });
        expect(found).toEqual([]);
    });
});

describe('свежесть журнала обращений', () => {
    it('считает дни с последнего пополнения', () => {
        expect(trendFreshness([], now)).toEqual({ lastDay: null, days: null });
        const f = trendFreshness([{ day: iso(now - 5 * DAY) }, { day: iso(now - 9 * DAY) }], now);
        expect(f).toEqual({ lastDay: iso(now - 5 * DAY), days: 5 });
        expect(trendFreshness([{ day: iso(now) }], now).days).toBe(0);
    });
});

describe('ход всплеска', () => {
    const now = new Date(2026, 5, 15, 12).getTime();
    const day = (i) => {
        const d = new Date(2026, 5, 15 - i, 12);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const hits = (plan) =>
        Object.entries(plan).flatMap(([i, who]) => who.map((w) => ({ day: day(+i), who: w })));

    it('длительность, рост и повторные обращения', async () => {
        const { burstCourse, courseText } = await import('./novice-trends.js');
        const c = burstCourse(
            hits({ 0: ['a', 'b', 'c', 'd'], 1: ['a', 'e'], 4: ['f', 'g', 'b'], 20: ['z'] }),
            { now, window: 2 },
        );
        expect(c).toMatchObject({ since: day(4), days: 5, today: 4, yesterday: 2, growth: 'up' });
        expect(c.repeat).toBe(2);
        expect(courseText(c)).toBe('с 11.06, 5-й день · сегодня 4, вчера 2 — растёт · повторно обратились: 2');
    });

    it('началось сегодня; одиночное старое обращение не удлиняет сбой', async () => {
        const { burstCourse, courseText } = await import('./novice-trends.js');
        const c = burstCourse(hits({ 0: ['a', 'b'], 3: ['z'] }), { now, window: 2 });
        expect(c.days).toBe(1);
        expect(courseText(c)).toBe('началось сегодня');
        expect(courseText(null)).toBe('');
    });
});
