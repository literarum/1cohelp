// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
    PROFILE_FORMAT,
    adapterFor,
    blendTopics,
    buildProfile,
    chooseLanguage,
    filterLanguage,
    neuralModelKey,
    privateStem,
    profileSummary,
    properNameStems,
    readProfile,
    serializeProfile,
} from './novice-profile.js';
import { reviveDeep, tokens, trainDeep } from './novice-deep.js';
import { RANK_FEATURES, fitRanker } from './novice-reranker.js';
import { adapt, checkAdapter } from './novice-adapter.js';

/** Детерминированный генератор вымышленного корпуса. */
function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];

/**
 * Вымышленная база: «кукумбер» — сленг для «сертификат», «олег» — имя из переписок (не должно
 * попасть в профиль), «зябликов» — редкое слово только из переписок, «уникальная фраза» —
 * текст, которого в профиле быть не должно.
 */
function corpus(n = 900, seed = 5) {
    const r = rng(seed);
    const chat = [];
    const CTX = [
        (x) => `${x} истек нужно продлить ${x} в удостоверяющем центре`,
        (x) => `новый ${x} установили в хранилище и привязали к учетной записи`,
        (x) => `срок действия ${x} закончился продлите ${x} заранее`,
    ];
    const WORDS =
        'сегодня снова опять утром вечером срочно вдруг потом клиент бухгалтер директор партнер оператор отчет декларация налоговая ошибка отправка подпись ключ токен программа браузер настройка обновление установка драйвер лицензия тариф оплата счет договор организация реквизиты статус квитанция протокол уведомление запрос ответ письмо файл архив папка сервер пароль логин вход регистрация заявка'.split(
            ' ',
        );
    for (let i = 0; i < n; i++) {
        chat.push(Array.from({ length: 6 }, () => pick(r, WORDS)).join(' '));
        const k = r();
        if (k < 0.5)
            chat.push(`олег говорит ${pick(r, CTX)(r() < 0.6 ? 'кукумбер' : 'сертификат')}`);
        else if (k < 0.75) chat.push('принтер не печатает бумага застряла в лотке');
        else if (k < 0.9) chat.push('почта не приходит письма застряли в папке спам');
        else chat.push(pick(r, ['почисть кэш браузера', 'почистите кэш браузера']));
    }
    chat.push('зябликов прислал уникальная фраза номер восемь');
    const base = [];
    for (let i = 0; i < 12; i++)
        base.push(Array.from({ length: 30 }, () => pick(r, WORDS)).join(' '));
    for (let i = 0; i < 12; i++)
        base.push(
            'Продление сертификата\nСертификат продлевается в удостоверяющем центре до окончания срока действия.',
            'Принтер не печатает\nПроверьте лоток, бумагу и картридж принтера.',
            'Почта не приходит\nПроверьте папку спам и настройки сервера входящих писем.',
        );
    return { chat, base, pairs: [] };
}

let trained = null;
async function model() {
    if (!trained) trained = await trainDeep(corpus(), { dim: 12, minCount: 3 });
    return trained;
}
const stemOf = (w) => tokens(w).stems[0];

describe('профиль обучения: язык', () => {
    it('в словарь не попадают имена, номера, редкие и чисто разговорные слова', async () => {
        const m = await model();
        expect(m.vocab).toContain(stemOf('олег'));
        const f = filterLanguage(m);
        const v = new Set(f.model.vocab);
        expect(v.has(stemOf('сертификат'))).toBe(true);
        expect(v.has(stemOf('принтер'))).toBe(true);
        expect(v.has(stemOf('олег'))).toBe(false);
        expect(v.has(stemOf('зябликов'))).toBe(false);
        expect(f.kept + f.dropped).toBe(m.vocab.length);
        expect(privateStem(stemOf('олег'))).toBe(true);
        expect(privateStem('12345')).toBe(true);
        expect(privateStem('ab12')).toBe(true);
        expect(privateStem('сертификат')).toBe(false);
    });

    it('векторы оставленных слов те же: близость слов сохраняется', async () => {
        const m = await model();
        const own = reviveDeep(m);
        const prof = reviveDeep(filterLanguage(m).model);
        const a = stemOf('сертификат');
        const b = stemOf('центре');
        expect(prof.has(a) && prof.has(b)).toBe(true);
        expect(prof.stemCos(a, b)).toBeCloseTo(own.stemCos(a, b), 5);
    });

    it('имена собственные из общего словаря отсеиваются, сокращения и нарицательные — нет', () => {
        const dic = new Map([
            ['Зябликова', 'I'],
            ['Роза', 'H'],
            ['роза', 'H'],
            ['ИНН', ''],
            ['Тмутаракань', ''],
        ]);
        const set = properNameStems(dic);
        expect(set.has(stemOf('зябликова'))).toBe(true);
        expect(set.has(stemOf('тмутаракань'))).toBe(true);
        expect(set.has(stemOf('роза'))).toBe(false);
        expect(set.has('инн')).toBe(false);
    });
});

describe('профиль обучения: файл', () => {
    it('выгрузка → загрузка: части читаются, текстов и имён в файле нет', async () => {
        const m = await model();
        const ranker = {
            used: true,
            w: Object.fromEntries(RANK_FEATURES.map((f, i) => [f, i / 10])),
            report: { queries: 80, base: { test: { p1: 0.4 } }, learned: { test: { p1: 0.5 } } },
        };
        const p = buildProfile({
            deepModel: m,
            ranker,
            topics: { cert: 7, 'bad topic!': 3 },
            counts: { materials: 36, texts: m.stats.texts },
            appVersion: '9.9.9',
            now: Date.UTC(2026, 0, 2),
        });
        const text = JSON.stringify(p);
        expect(p.format).toBe(PROFILE_FORMAT);
        expect(text).not.toMatch(/уникальная фраза|олег|зябликов/);
        expect(p.topics).toEqual({ cert: 7 });
        expect(p.recipe.language.vocab).toBe(p.language.kept);
        expect(p.guide.length).toBeGreaterThan(3);
        const r = readProfile(text);
        expect(r.ok).toBe(true);
        expect(r.warnings).toEqual([]);
        expect(r.profile.ranking.w).toEqual(ranker.w);
        expect(reviveDeep(r.profile.language.model).has(stemOf('сертификат'))).toBe(true);
        expect(profileSummary(r.profile)[0][1]).toMatch(/9\.9\.9/);
    });

    it('чужой файл и повреждённые части', async () => {
        expect(readProfile('не json').ok).toBe(false);
        expect(readProfile({ format: 'другое' }).ok).toBe(false);
        expect(readProfile({ format: PROFILE_FORMAT, version: 99 }).error).toMatch(/версия/);
        const p = buildProfile({ deepModel: await model(), topics: { cert: 2 } });
        p.language.model.vectors.q = p.language.model.vectors.q.slice(0, 40);
        p.ranking = { features: ['bm'], w: { bm: 1 } };
        const r = readProfile(JSON.stringify(p));
        expect(r.ok).toBe(true);
        expect(r.profile.language).toBe(null);
        expect(r.profile.ranking).toBe(null);
        expect(r.warnings.join(' ')).toMatch(/язык.*векторы/);
        expect(r.warnings.join(' ')).toMatch(/другой набор признаков/);
        expect(r.profile.topics).toEqual({ cert: 2 });
    });

    it('слой нейросети: только для той же модели, хранится и читается без потерь', () => {
        const d = 8;
        const r = 2;
        const ad = {
            d,
            r,
            A: Float32Array.from({ length: d * r }, (_, i) => (i % 5) / 10),
            B: Float32Array.from({ length: r * d }, (_, i) => (i % 3) / 10),
        };
        const info = { name: 'выдуманная-модель', vocab: 100, hidden: d };
        const p = buildProfile({
            neural: { info, adapter: ad, tune: { pairs: 50, before: 0.5, after: 0.6 } },
        });
        const back = readProfile(JSON.stringify(p)).profile;
        const got = adapterFor(back, info);
        expect(Array.from(got.A)).toEqual(Array.from(ad.A));
        expect(adapterFor(back, { ...info, name: 'другая' })).toBe(null);
        expect(neuralModelKey(info)).toBe('выдуманная-модель|100|8');
        // Сохранённый вид — снова base64, после повторного чтения слой тот же.
        const again = readProfile(JSON.parse(JSON.stringify(serializeProfile(back)))).profile;
        expect(Array.from(adapterFor(again, info).B)).toEqual(Array.from(ad.B));
    });
});

describe('профиль обучения: применение', () => {
    it('темы: свои + четверть чужих', () => {
        expect(blendTopics({ a: 2 }, { a: 4, b: 8 })).toEqual({ a: 3, b: 2 });
        expect(blendTopics({ a: 1 }, null)).toEqual({ a: 1 });
    });

    it('язык: профиль, пока своя модель меньше; потом своя со сленгом профиля', async () => {
        const prof = reviveDeep(filterLanguage(await model()).model);
        prof.jargon = [['кукумбер', 'сертификат', 0.8, 40]];
        expect(chooseLanguage(null, prof).fromProfile).toBe('language');
        const small = {
            ...prof,
            size: 3,
            jargon: [['серт', 'сертификат', 0.9, 5]],
            imperatives: [],
        };
        const a = chooseLanguage(small, prof);
        expect(a.fromProfile).toBe('language');
        expect(a.jargon.map((x) => x[0])).toEqual(['серт', 'кукумбер']);
        const big = { ...prof, size: prof.size * 2, jargon: [['кукумбер', 'ключ', 0.7, 9]] };
        const b = chooseLanguage(big, prof);
        expect(b.fromProfile).toBe('merged');
        // При расхождении своё важнее.
        expect(b.jargon).toEqual([['кукумбер', 'ключ', 0.7, 9]]);
        expect(chooseLanguage(big, null)).toBe(big);
    });

    it('порядок выдачи: при малом числе своих вопросов — веса профиля, иначе проверка', () => {
        const BASE = Object.fromEntries(RANK_FEATURES.map((f) => [f, 1]));
        BASE.nn = 0;
        const prior = { ...BASE, nn: 2 };
        let s = 3;
        const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
        const groups = (n) =>
            Array.from({ length: n }, (_, i) => ({
                q: `вымышленный вопрос ${i}`,
                rows: Array.from({ length: 6 }, (_, j) => {
                    const x = Object.fromEntries(RANK_FEATURES.map((f) => [f, rnd() * 0.5]));
                    if (j === 0) x.nn = 0.9;
                    else x.bm = 0.7 + rnd() * 0.3;
                    return { x, mult: 1, rel: j === 0 ? 1 : 0, doc: `d${j}` };
                }),
            }));
        const few = fitRanker(groups(10), BASE, { prior });
        expect(few.used).toBe(true);
        expect(few.fromProfile).toBe(true);
        expect(few.w).toEqual(prior);
        const many = fitRanker(groups(400), BASE, { prior });
        expect(many.used).toBe(true);
        expect(many.report.prior.test.p1).toBeGreaterThan(many.report.base.test.p1);
        expect(many.report.learned.test.p1).toBeGreaterThanOrEqual(many.report.base.test.p1);
    });

    it('слой из профиля включается, только если на своих парах он лучше не случайно', () => {
        const d = 6;
        let s = 11;
        const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
        const norm = (v) => {
            const n = Math.hypot(...v) || 1;
            return Float32Array.from(v, (x) => x / n);
        };
        // Ответ — вопрос, у которого две координаты переставлены; слой их возвращает.
        const pairs = Array.from({ length: 60 }, () => {
            const q = norm(Array.from({ length: d }, rnd));
            const a = Float32Array.from(q);
            [a[0], a[1]] = [q[1] * 0.2, q[0] * 0.2];
            return [q, norm(a)];
        });
        const A = new Float32Array(d * 2);
        const B = new Float32Array(2 * d);
        // f(v) = v + A·B·v: обнулить первые две координаты (у вопроса и ответа одинаково).
        A[0 * 2 + 0] = -1;
        A[1 * 2 + 1] = -1;
        B[0 * d + 0] = 1;
        B[1 * d + 1] = 1;
        const good = { d, r: 2, A, B };
        expect(adapt(good, pairs[0][0]).length).toBe(d);
        const ok = checkAdapter(good, pairs);
        expect(ok.after).toBeGreaterThan(ok.before);
        expect(ok.on).toBe(true);
        const zero = { d, r: 2, A: new Float32Array(d * 2), B };
        expect(checkAdapter(zero, pairs).on).toBe(false);
        expect(checkAdapter(good, pairs.slice(0, 5)).on).toBe(false);
        expect(checkAdapter({ ...good, d: 7 }, pairs).on).toBe(false);
    });
});
