#!/usr/bin/env node
/**
 * Сборка встроенных знаний режима новичка: js/data/novice-starter.js.
 *
 * Помощник с этим файлом умеет всё сразу, даже на новой пустой базе: узнаёт темы обращений,
 * понимает сокращения, знает речевой стандарт и эталонные формулировки наставника, его ответы
 * и памятки. Собирается из выгрузки базы приложения и рабочих чатов Telegram:
 *
 *   node scripts/build-novice-starter.mjs --db export.json --chat chat1.json --chat chat2.json \
 *        --mentor <from_id наставника в Telegram>
 *
 * Что попадает в файл (он публикуется вместе с приложением):
 *  • модель тем — только веса слов и пар слов, встречавшихся не меньше чем в MIN_DF разных
 *    обращениях (редкие слова, имена, номера и названия организаций отбрасываются);
 *  • сокращения, найденные в базе (слово → полная форма);
 *  • от наставника — фразы для клиента, ответы на вопросы коллег, памятки, правила общения и
 *    отмеченные слова («Угу ❌»). Сообщения других участников чата не берутся (кроме вопросов,
 *    на которые наставник ответил, — в обезличенном виде).
 * Все тексты проходят sanitizePublic: без телефонов, почты, ИНН, имён, фамилий, организаций и
 * ссылок на внутренние системы. Сами выгрузки в репозиторий не кладутся.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'js/data/novice-starter.js');
/** Минимум разных обращений, в которых встречался признак модели тем. */
const MIN_DF = 5;

const { buildKnowledge, collectSources } =
    await import('../js/features/novice/novice-knowledge.js');
const { parseChatExport } = await import('../js/features/novice/novice-dialogs.js');
const { mineStaffChats, isProfane } = await import('../js/features/novice/novice-chat-mining.js');
const { sanitizePublic, placeholderCount } = await import('../js/features/novice/novice-public.js');
const { maskNames } = await import('../js/features/novice/novice-chat-mining.js');
const { Speller } = await import('../js/features/novice/novice-spell.js');

/**
 * Словарь рабочих слов для орфографии: только слова, которые много раз встречаются строчными
 * в разных текстах (без имён, фамилий и ругательств), с частотами.
 */
function buildLexicon(allTexts) {
    const lower = new Map();
    const docs = new Map();
    const capital = new Map();
    for (const t of allTexts) {
        const seen = new Set();
        const str = String(t || '');
        for (const m of str.matchAll(/(?<![\p{L}\d])[\p{L}\d]*\p{L}[\p{L}\d]*(?![\p{L}\d])/gu)) {
            const w = m[0];
            const k = w.toLowerCase();
            if (k.length < 2 || k.length > 30) continue;
            if (w === k) {
                lower.set(k, (lower.get(k) || 0) + 1);
                seen.add(k);
            } else capital.set(k, (capital.get(k) || 0) + 1);
        }
        for (const k of seen) docs.set(k, (docs.get(k) || 0) + 1);
    }
    const V = join(root, 'vendor/hunspell-ru/');
    const sp = new Speller({
        aff: readFileSync(V + 'index.aff', 'utf8'),
        dic: readFileSync(V + 'index.dic', 'utf8'),
        lexicon: [...lower].filter(([k, n]) => n >= 30),
    });
    const lexicon = [];
    for (const [k, n] of lower) {
        if (n < 3 || (docs.get(k) || 0) < 5 || k.length < 3) continue;
        if (!/^[а-яё]+(?:-[а-яё]+)?$/u.test(k)) continue;
        if ((capital.get(k) || 0) > n) continue;
        if (isProfane(k) || maskNames(k) !== k) continue;
        // Частая опечатка («пожалуйсто») не становится «правильным» словом.
        const c = sp.check(k);
        if (!c.ok && c.confident) {
            const best = c.suggestions[0]?.word;
            if (best && (lower.get(best) || 0) >= 10 * n) continue;
        }
        lexicon.push([k, n]);
    }
    lexicon.sort((a, b) => b[1] - a[1]);
    return { lexicon };
}

function args() {
    const out = { chat: [] };
    const a = process.argv.slice(2);
    for (let i = 0; i < a.length; i++) {
        const k = a[i].replace(/^--/, '');
        if (k === 'chat') out.chat.push(a[++i]);
        else out[k] = a[++i];
    }
    if (!out.db || !out.mentor) {
        console.error(
            'Использование: node scripts/build-novice-starter.mjs --db export.json --chat chat.json … --mentor <from_id>',
        );
        process.exit(1);
    }
    return out;
}

/** Правило годится в публичную памятку: понятное без контекста чата. */
const RULE_REJECT = /жеж|токшто|облсуга|^по статье|\{фамилия\}|\{имя\}/i;

/**
 * Не для встроенных знаний: записи о конкретных клиентах и звонках (эскалации, оценки клиентов,
 * жалобы), шутки и личные истории, кадровые объявления для сотрудников.
 */
const MEMO_REJECT =
    /\{ИНН\}|неадекват|плохо ориентир|негативно реаг|оператор на звонке|акцентом|путите|отстаньте|доплат\p{L}* по больничн|полугодовое тестирование|распределени\p{L}* входящих вызовов|за их манеры|залогиниться|отредачил|гештальт|консультация затянулась|ТП2 скажи|ТП2шнику клиентка|у нее ошибка|у \{имя\} там|сдельник|мне когда придет|первоначальный вопрос у клиент/iu;

/** Текст пригоден: не грубый, не состоит из заглушек. */
function usable(text, maxPlaceholders = 2) {
    const t = String(text || '').trim();
    if (!t || isProfane(t)) return false;
    if (placeholderCount(t) > maxPlaceholders) return false;
    // После заглушек должен остаться смысл: не меньше 70% букв исходного текста.
    const letters = (x) => (x.match(/\p{L}/gu) || []).length;
    if (letters(t.replace(/\{[^}]+\}/g, '')) < letters(t) * 0.7) return false;
    return /\p{L}{3,}/u.test(t);
}

async function main() {
    const opt = args();
    const db = JSON.parse(readFileSync(opt.db, 'utf8')).data || {};
    const chats = opt.chat.flatMap((f) => parseChatExport(f, readFileSync(f, 'utf8')));
    const mined = mineStaffChats(chats, {
        mentorIds: [opt.mentor],
        onlyMentors: true,
        // Разборы-ветки содержат реплики коллег: в публичный набор — только ответы наставника.
        threads: false,
    });

    // Знания по базе пользователя + чатам (как в приложении), без уже встроенных знаний.
    const dialogs = {
        id: 'noviceDialogs',
        pairs: mined.pairs,
        replies: mined.replies,
        tips: mined.tips,
        rules: mined.rules,
        banned: mined.banned,
    };
    const prefs = new Map((db.preferences || []).map((p) => [p.id, p]));
    prefs.set('noviceDialogs', dialogs);
    const deps = {
        starter: false,
        getAll: async (s) => db[s] || [],
        getOne: async (s, key) =>
            s === 'algorithms'
                ? (db.algorithms || []).find((a) => a.section === key)
                : prefs.get(key),
    };
    const k = await buildKnowledge(deps);

    // Частота признаков по документам — редкие (имена, номера, организации) не публикуются.
    const src = await collectSources(deps);
    const df = new Map();
    const texts = [
        ...src.cases.map((c) => c.text),
        ...src.materials
            .filter((m) => m.kind !== 'link' && m.kind !== 'extLink')
            .map((m) => `${m.title}\n${m.text}`),
    ];
    for (const t of texts) for (const f of k.topicModel.feats(t)) df.set(f, (df.get(f) || 0) + 1);
    const keep = new Set(
        [...df].filter(([f, n]) => n >= MIN_DF && !/\d{3,}/.test(f)).map(([f]) => f),
    );
    const topicModel = k.topicModel.snapshot(keep);

    // Слова, встречающиеся со строчной буквы, — не фамилии (защита от «Техническая» → {фамилия}).
    const knownWords = new Set();
    const allTexts = [...texts, ...chats.flatMap((c) => c.messages.map((m) => m.text))];
    const wordFreq = new Map();
    for (const t of allTexts)
        for (const m of String(t).matchAll(/(?<![\p{L}])[а-яё][а-яё]{2,}/gu)) {
            knownWords.add(m[0]);
            wordFreq.set(m[0], (wordFreq.get(m[0]) || 0) + 1);
        }
    const clean = (t, max = 2) => {
        const s = sanitizePublic(t, { knownWords });
        return usable(s, max) ? s : '';
    };
    const uniq = (list) => [...new Set(list.filter(Boolean))];

    const phrases = uniq(mined.replies.map((r) => clean(r, 1))).filter((p) => !MEMO_REJECT.test(p));
    // Разборы-ветки (src: 'thread') содержат реплики коллег — в публичный стартовый набор
    // попадают только ответы наставника; ветки доступны лишь через локальный импорт чатов.
    const mentorPairs = mined.pairs.filter((p) => p.src !== 'thread');
    const advice = mentorPairs
        .map((p) => ({
            q: clean(p.q),
            a: clean(p.a),
            date: p.date ? new Date(p.date).toISOString().slice(0, 10) : '',
        }))
        .filter((p) => p.q && p.a && !MEMO_REJECT.test(`${p.q} ${p.a}`));
    const memos = mined.tips
        .map((t) => ({
            text: clean(t.text, 4),
            date: t.date ? new Date(t.date).toISOString().slice(0, 10) : '',
            notice: Boolean(t.notice),
        }))
        .filter((t) => t.text && !MEMO_REJECT.test(t.text));
    const rules = uniq(
        mined.rules.map((r) => clean(r, 0)).filter((r) => r && !RULE_REJECT.test(r)),
    );
    const banned = mined.banned
        .filter((b) => usable(b.phrase, 0))
        .map((b) => ({
            phrase: b.phrase,
            count: b.count,
            ...(b.stress ? { stress: true } : {}),
            ...(b.crit ? { crit: true } : {}),
        }));
    const abbreviations = [...(k.abbreviations || [])].filter(
        // Полная форма должна быть словом из обычного словаря базы (не опечаткой «очтетность»).
        ([a, b]) => usable(a, 0) && usable(b, 0) && a.length >= 3 && (wordFreq.get(b) || 0) >= 20,
    );

    // Орфографический словарь — из базы и текстов наставника (не из болтовни в чатах).
    const { lexicon } = buildLexicon([
        ...texts,
        ...mined.replies,
        ...mined.tips.map((t) => t.text),
        ...mentorPairs.map((p) => p.a),
    ]);
    const starter = {
        version: 2,
        builtAt: new Date().toISOString().slice(0, 10),
        topicModel,
        abbreviations,
        speech: { banned, rules },
        phrases,
        advice,
        memos,
        lexicon,
        stats: {
            appeals: src.counts.appeals || 0,
            features: keep.size,
            phrases: phrases.length,
            advice: advice.length,
            memos: memos.length,
            rules: rules.length,
            banned: banned.length,
            abbreviations: abbreviations.length,
            lexicon: lexicon.length,
            accuracy: topicModel.calibration?.accuracy ?? null,
        },
    };
    const header = `'use strict';

/**
 * Встроенные знания режима новичка: помощник умеет всё сразу, даже на новой пустой базе.
 * Файл СОБИРАЕТСЯ скриптом scripts/build-novice-starter.mjs из эталонной базы и рабочих чатов
 * наставника — руками не править. Тексты обезличены (без телефонов, почты, ИНН, имён,
 * организаций и внутренних ссылок); модель тем хранит только частые слова.
 *
 * Собрано: ${starter.builtAt}. Обращений: ${starter.stats.appeals}; признаков модели тем: ${starter.stats.features};
 * фраз наставника: ${phrases.length}; ответов наставника: ${advice.length}; памяток: ${memos.length};
 * правил: ${rules.length}; отмеченных слов: ${banned.length}; сокращений: ${abbreviations.length};
 * рабочих слов для орфографии: ${lexicon.length}.
 */

/* eslint-disable */
// prettier-ignore
export const NOVICE_STARTER = Object.freeze(`;
    writeFileSync(OUT, `${header}${JSON.stringify(starter)});\n`);
    console.log(JSON.stringify(starter.stats));
    console.log(`→ ${OUT} (${(readFileSync(OUT).length / 1024).toFixed(0)} КБ)`);
}

await main();
