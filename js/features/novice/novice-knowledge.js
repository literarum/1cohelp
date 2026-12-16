'use strict';

/**
 * База знаний помощника — вся база приложения в одном месте:
 *   материалы: главный алгоритм и алгоритмы разделов (по шагам), регламенты, закладки и заметки,
 *              ссылки 1С, внешние ресурсы, быстрые фразы, учебные материалы;
 *   случаи:    обращения клиентов (аналитика), архив заметок «Информация по обращению»,
 *              реплики клиентов из загруженных переписок вместе с ответом оператора;
 *   язык:      ответы оператора, примеры из алгоритмов, шаблоны — для «Обработать» и автодополнения.
 *
 * Из этого строятся:
 *   • семантические индексы (BM25F + тезаурус + выученные связи слов, semantic-engine.js);
 *   • модель тем обращений (novice-diagnosis.js);
 *   • база формулировок (PhraseBank) и языковая модель автодополнения (PhraseModel).
 * Сборка идёт кусками с паузами (интерфейс не замирает) и повторяется, только когда данные
 * изменились (версии хранилищ, запись в соседней вкладке, новые переписки).
 */

import { SemanticIndex } from '../semantic-engine.js';
import { prepareText } from '../search-text-utils.js';
import { buildAppLinkHref } from '../app-links.js';
import {
    TopicModel,
    applyAnswers,
    nextQuestion,
    missingFacts,
    CHECKLISTS,
    confidenceLabel,
} from './novice-diagnosis.js';
import { PhraseBank, BUILTIN_PHRASES } from './novice-rewrite.js';
import { PhraseModel } from './novice-lm.js';
import { clip, htmlToText, sentences, stems } from './novice-text.js';
import { classifyText, INTENT_LABELS } from '../client-analytics-text.js';

export const SOURCE_STORES = Object.freeze([
    'algorithms',
    'reglaments',
    'bookmarks',
    'links',
    'extLinks',
    'preferences',
    'trainingUserCurriculum',
    'mentorQuizPackages',
    'clientAnalyticsRecords',
    'appealArchive',
]);

const MAX_CASES = 8000;
const MAX_ARCHIVE = 3000;
const MAX_FIELD = 5000;

export const KIND_LABELS = Object.freeze({
    step: 'Шаг алгоритма',
    algorithm: 'Алгоритм',
    reglament: 'Регламент',
    bookmark: 'Закладка',
    link: 'Ссылка 1С',
    extLink: 'Ресурс',
    snippet: 'Быстрая фраза',
    training: 'Обучение',
    appeal: 'Обращение',
    archive: 'Прошлое обращение',
    dialog: 'Ответ из переписки',
});

/** Важность вида материала в подсказках (инструкции выше справочных ссылок). */
const KIND_WEIGHT = {
    step: 1.15,
    algorithm: 1.05,
    reglament: 1.1,
    bookmark: 1,
    training: 0.95,
    link: 0.85,
    extLink: 0.8,
    snippet: 0.9,
};

const pause = () => new Promise((r) => setTimeout(r, 0));

function stepText(step) {
    if (!step || typeof step !== 'object') return '';
    const ex = step.example;
    const example =
        typeof ex === 'string'
            ? ex
            : ex && typeof ex === 'object'
              ? [ex.intro, ...(ex.list || [])].filter(Boolean).join('\n')
              : '';
    return [
        step.title,
        step.description,
        example,
        step.additionalInfoText,
        step.additionalInfoBottomText,
    ]
        .filter((x) => typeof x === 'string' && x)
        .join('\n');
}

function exampleText(step) {
    const ex = step?.example;
    if (typeof ex === 'string') return ex;
    if (ex && typeof ex === 'object')
        return [ex.intro, ...(ex.list || [])].filter(Boolean).join('\n');
    return '';
}

/**
 * Загрузка всех источников.
 * @param {{ getAll:(s:string)=>Promise<any[]>, getOne:(s:string,k:any)=>Promise<any> }} deps
 */
export async function collectSources(deps) {
    const materials = [];
    const cases = [];
    const language = [];
    const counts = {};
    const bump = (k, n = 1) => (counts[k] = (counts[k] || 0) + n);
    const safe = async (fn) => {
        try {
            return (await fn()) || [];
        } catch {
            return [];
        }
    };

    // Алгоритмы: документ на алгоритм и на каждый шаг (точнее находит нужное место).
    const container = await safe(() => deps.getOne('algorithms', 'all'));
    const data = container?.data || {};
    const addAlgorithm = (alg, section, isMain) => {
        if (!alg || typeof alg !== 'object') return;
        const id = isMain ? 'main' : alg.id;
        if (!id) return;
        const steps = Array.isArray(alg.steps) ? alg.steps : [];
        const baseRef = isMain
            ? { type: 'main', section: 'main', id: 'main' }
            : { type: 'algorithm', section, id };
        const title = alg.title || (isMain ? 'Главный алгоритм' : 'Алгоритм');
        materials.push({
            key: `alg:${section}:${id}`,
            kind: 'algorithm',
            title,
            text: clip(
                [alg.description, ...steps.map((s) => s?.title)].filter(Boolean).join('\n'),
                MAX_FIELD,
            ),
            href: buildAppLinkHref(baseRef),
        });
        bump('algorithms');
        steps.forEach((s, i) => {
            const text = stepText(s);
            if (!text.trim()) return;
            materials.push({
                key: `step:${section}:${id}:${i}`,
                kind: 'step',
                title: `${title} — шаг ${i + 1}${s?.title ? `: ${s.title}` : ''}`,
                text: clip(text, MAX_FIELD),
                href: buildAppLinkHref({ ...baseRef, stepIndex: i }),
            });
            bump('steps');
            const ex = exampleText(s);
            if (ex) language.push({ text: ex, source: `Пример из «${title}»`, weight: 1.2 });
        });
    };
    if (data.main) addAlgorithm(data.main, 'main', true);
    for (const k of Object.keys(data)) {
        if (k === 'main' || !Array.isArray(data[k])) continue;
        for (const a of data[k]) addAlgorithm(a, a?.section || k, false);
    }
    await pause();

    for (const r of await safe(() => deps.getAll('reglaments'))) {
        const text = r.content || htmlToText(r.contentHtml || '');
        if (!text) continue;
        materials.push({
            key: `reg:${r.id}`,
            kind: 'reglament',
            title: r.title || 'Регламент',
            text: clip(text, MAX_FIELD),
            href: buildAppLinkHref({ type: 'reglament', section: 'reglaments', id: r.id }),
        });
        language.push({
            text: clip(text, 1500),
            source: `Регламент «${r.title || ''}»`,
            weight: 0.35,
        });
        bump('reglaments');
    }
    for (const b of await safe(() => deps.getAll('bookmarks'))) {
        const text = b.description || htmlToText(b.descriptionHtml || '');
        materials.push({
            key: `bm:${b.id}`,
            kind: 'bookmark',
            title: b.title || 'Закладка',
            text: clip([text, b.url].filter(Boolean).join('\n'), MAX_FIELD),
            href: buildAppLinkHref({
                type: b.url ? 'bookmark' : 'bookmark_note',
                section: 'bookmarks',
                id: b.id,
            }),
        });
        bump('bookmarks');
    }
    for (const l of await safe(() => deps.getAll('links'))) {
        materials.push({
            key: `link:${l.id}`,
            kind: 'link',
            title: l.title || 'Ссылка 1С',
            text: clip([l.description, l.link].filter(Boolean).join('\n'), 1500),
            href: buildAppLinkHref({ type: 'link', section: 'links', id: l.id }),
        });
        bump('links');
    }
    for (const l of await safe(() => deps.getAll('extLinks'))) {
        materials.push({
            key: `ext:${l.id}`,
            kind: 'extLink',
            title: l.title || 'Ресурс',
            text: clip([l.description, l.url].filter(Boolean).join('\n'), 1500),
            href: buildAppLinkHref({ type: 'extLink', section: 'extLinks', id: l.id }),
        });
        bump('extLinks');
    }
    await pause();

    const snippets = await safe(
        async () => (await deps.getOne('preferences', 'notesSnippets'))?.items,
    );
    for (const s of Array.isArray(snippets) ? snippets : []) {
        if (!s?.text) continue;
        materials.push({
            key: `snip:${s.key}`,
            kind: 'snippet',
            title: s.title || `/${s.key}`,
            text: s.text,
            insert: s.text,
        });
        language.push({ text: s.text, source: 'Быстрая фраза', weight: 1 });
        bump('snippets');
    }
    for (const c of await safe(() => deps.getAll('trainingUserCurriculum'))) {
        for (const st of Array.isArray(c.steps) ? c.steps : []) {
            const text = htmlToText(st.bodyHtml || '');
            if (!text) continue;
            materials.push({
                key: `tr:${c.id}:${st.id}`,
                kind: 'training',
                title: `${c.title || 'Обучение'}: ${st.title || ''}`,
                text: clip(text, MAX_FIELD),
            });
            bump('training');
        }
    }
    for (const p of await safe(() => deps.getAll('mentorQuizPackages'))) {
        const text = htmlToText(p.instructionsHtml || '');
        if (!text) continue;
        materials.push({
            key: `mq:${p.id}`,
            kind: 'training',
            title: p.title || 'Задание наставника',
            text: clip(text, MAX_FIELD),
        });
        bump('training');
    }
    await pause();

    // Случаи: обращения клиентов (новые — важнее), архив заметок, переписки.
    const records = (await safe(() => deps.getAll('clientAnalyticsRecords')))
        .filter((r) => r && (r.question || r.contextSnippet))
        .sort((a, b) =>
            String(b.appealDate || b.uploadedAt || '').localeCompare(
                String(a.appealDate || a.uploadedAt || ''),
            ),
        );
    for (const r of records.slice(0, MAX_CASES)) {
        cases.push({
            key: `ca:${r.id}`,
            kind: 'appeal',
            title: clip(r.question || r.contextSnippet, 140),
            text: clip([r.question, r.contextSnippet].filter(Boolean).join('\n'), 1500),
            date: r.appealDate || String(r.uploadedAt || '').slice(0, 10),
            href: buildAppLinkHref({
                type: 'clientAnalyticsRecord',
                section: 'clientAnalytics',
                id: r.id,
            }),
        });
    }
    bump('appeals', Math.min(records.length, MAX_CASES));
    const archive = (await safe(() => deps.getAll('appealArchive')))
        .filter((a) => a?.notes)
        .sort((a, b) => String(b.archivedAt || '').localeCompare(String(a.archivedAt || '')))
        .slice(0, MAX_ARCHIVE);
    for (const a of archive) {
        cases.push({
            key: `ar:${a.id}`,
            kind: 'archive',
            title: clip(a.notes, 140),
            text: clip(a.notes, 2000),
            date: String(a.archivedAt || '').slice(0, 10),
        });
    }
    bump('archive', archive.length);
    await pause();

    const dialogs = await safe(async () => await deps.getOne('preferences', 'noviceDialogs'));
    const pairs = Array.isArray(dialogs?.pairs) ? dialogs.pairs : [];
    pairs.forEach((p, i) => {
        cases.push({
            key: `dlg:${i}`,
            kind: 'dialog',
            title: clip(p.q, 140),
            text: p.q,
            answer: p.a,
            date: p.date ? new Date(p.date).toISOString().slice(0, 10) : '',
        });
    });
    bump('dialogPairs', pairs.length);
    const replies = Array.isArray(dialogs?.replies) ? dialogs.replies : [];
    for (const r of replies) language.push({ text: r, source: 'Ответ из переписки', weight: 2 });
    bump('replies', replies.length);
    for (const p of BUILTIN_PHRASES) language.push({ text: p, source: 'Типовая фраза', weight: 1 });

    return { materials, cases, language, counts };
}

/** Самые информативные слова текста (по редкости в индексе), с упором на конец заметок. */
export function keyQuery(index, text, k = 6) {
    const tail = String(text || '').slice(-700);
    const { words, stems } = prepareText(tail);
    const seen = new Set();
    const scored = [];
    for (let i = 0; i < stems.length; i++) {
        const s = stems[i];
        if (!s || s.length < 3 || /^\d+$/.test(s) || seen.has(s) || !index.post?.has(s)) continue;
        seen.add(s);
        const recency = 0.6 + 0.4 * (i / Math.max(1, stems.length - 1));
        scored.push([words[i], index.idf(s) * recency]);
    }
    return scored
        .sort((a, b) => b[1] - a[1])
        .slice(0, k)
        .map(([w]) => w)
        .join(' ');
}

/**
 * Полная сборка знаний.
 * @param {{ getAll, getOne }} deps
 * @param {(stage:string)=>void} [onProgress]
 */
export async function buildKnowledge(deps, onProgress = () => {}) {
    onProgress('Читаю базу…');
    const src = await collectSources(deps);
    onProgress('Индексирую материалы…');
    await pause();
    const materials = new SemanticIndex(
        src.materials.map((m) => ({ id: m.key, fields: [{ text: m.title, weight: 3 }, m.text] })),
    );
    await pause();
    onProgress('Индексирую обращения и переписки…');
    const cases = new SemanticIndex(
        src.cases.map((c) => ({ id: c.key, fields: [{ text: c.text, weight: 1 }] })),
        { learn: false },
    );
    await pause();
    onProgress('Учу темы обращений…');
    const topicModel = new TopicModel().train([
        ...src.cases.map((c) => c.text),
        ...src.materials
            .filter((m) => m.kind !== 'link' && m.kind !== 'extLink')
            .map((m) => `${m.title}\n${m.text}`),
    ]);
    await pause();
    onProgress('Учу формулировки ответов…');
    const lm = new PhraseModel();
    const bankItems = [];
    for (const item of src.language) {
        lm.learn(item.text, item.weight);
        if (item.weight >= 1)
            for (const s of sentences(item.text))
                bankItems.push({
                    text: s,
                    source: item.source,
                    weight: item.weight >= 2 ? 1.1 : 1,
                });
    }
    const bank = new PhraseBank(bankItems);
    // Ответы из переписок по темам — запасной путь для «Как отвечали раньше».
    const dialogsByTopic = new Map();
    for (const c of src.cases) {
        if (c.kind !== 'dialog') continue;
        const entry = { ...c, stems: new Set(stems(c.text)) };
        for (const t of classifyText(c.text).topics) {
            if (!dialogsByTopic.has(t)) dialogsByTopic.set(t, []);
            const list = dialogsByTopic.get(t);
            if (list.length < 2000) list.push(entry);
        }
    }
    const byKey = new Map();
    for (const m of src.materials) byKey.set(m.key, m);
    for (const c of src.cases) byKey.set(c.key, c);
    onProgress('');
    return {
        materials,
        cases,
        topicModel,
        lm,
        bank,
        byKey,
        dialogsByTopic,
        counts: {
            ...src.counts,
            materials: src.materials.length,
            cases: src.cases.length,
            phrases: bank.size,
        },
        builtAt: Date.now(),
    };
}

/**
 * Подсказки по текущему обращению.
 * @param {ReturnType<typeof buildKnowledge> extends Promise<infer K> ? K : never} k
 * @param {{ notes:string, answers?:Record<string,string>, learning?:{topics:object, helpful:object} }} ctx
 */
export function advise(k, ctx) {
    const notes = String(ctx.notes || '');
    const learning = ctx.learning || { topics: {}, helpful: {} };
    const cls = classifyText(notes);
    const prior = k.topicModel.posterior(notes, learning.topics);
    const posterior = applyAnswers(prior, ctx.answers || {});
    const top = posterior[0];
    const hasInput = !!notes.trim() || Object.keys(ctx.answers || {}).length > 0;
    const topicId = hasInput && top && top.id !== '_none' && top.p >= 0.25 ? top.id : null;
    const evidence = topicId ? k.topicModel.explain(notes, topicId) : [];

    // Материалы: по словам заметок и по теме; выученная польза поднимает материал выше.
    const hits = new Map();
    const addHits = (query, factor) => {
        if (!query.trim()) return;
        const res = k.materials.search(query, { limit: 24 });
        const best = res.hits[0]?.score || 1;
        for (const h of res.hits) {
            const m = k.byKey.get(h.id);
            if (!m) continue;
            const helpful = learning.helpful?.[`${topicId || '_'}|${h.id}`] || 0;
            const score =
                (h.score / best) * factor * (KIND_WEIGHT[m.kind] || 1) +
                Math.max(-0.3, helpful * 0.12);
            const prev = hits.get(h.id);
            if (!prev || prev.score < score) hits.set(h.id, { ...m, score, why: h.why || [] });
        }
    };
    const noteQuery = keyQuery(k.materials, notes);
    addHits(noteQuery, 1);
    if (topicId) addHits(`${top.label} ${evidence.join(' ')}`, 0.6);
    const materials = [...hits.values()].sort((a, b) => b.score - a.score).slice(0, 8);

    // Похожие случаи и как на них отвечали.
    const caseQuery = keyQuery(k.cases, notes, 7);
    const similar = caseQuery
        ? k.cases
              .search(caseQuery, { limit: 12, minShould: 0.34 })
              .hits.map((h) => ({ ...k.byKey.get(h.id), score: h.score }))
              .filter((c) => c && c.key)
        : [];
    const seenText = new Set();
    const unique = similar.filter((c) => {
        const t = (c.answer || c.title || '')
            .toLowerCase()
            .replace(/[^\p{L}\d]+/gu, ' ')
            .trim();
        if (seenText.has(t)) return false;
        seenText.add(t);
        return true;
    });
    const replies = unique.filter((c) => c.kind === 'dialog' && c.answer).slice(0, 4);
    // Перефразированный вопрос может не совпасть словами: добираем ответы той же темы,
    // ближайшие по общим основам слов.
    if (replies.length < 2 && topicId && k.dialogsByTopic?.get(topicId)?.length) {
        const mine = new Set(stems(notes));
        const seen = new Set(replies.map((r) => r.key));
        const extra = k.dialogsByTopic
            .get(topicId)
            .filter((c) => !seen.has(c.key))
            .map((c) => {
                let common = 0;
                for (const s of c.stems) if (mine.has(s)) common++;
                return { c, score: common / Math.sqrt(c.stems.size + 1) };
            })
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 2 - replies.length);
        for (const x of extra) replies.push(x.c);
    }
    const cases = unique.filter((c) => c.kind !== 'dialog').slice(0, 4);

    // Что спросить: недостающие факты, затем самый информативный вопрос диагностики.
    const facts = missingFacts(notes, topicId);
    const nq = nextQuestion(posterior, ctx.answers || {});

    const tips = [];
    if (cls.negativity >= 2)
        tips.push(
            'Клиент раздражён: начните с извинения и покажите, что разбираетесь в его ситуации.',
        );
    if (cls.urgency >= 2)
        tips.push(
            'Срочное обращение: уточните крайний срок и, если не успеваете решить, сразу передайте вопрос по регламенту.',
        );
    if (!notes.trim())
        tips.push(
            'Записывайте в заметки то, что говорит клиент: подсказки появятся по ходу разговора.',
        );

    return {
        empty: !notes.trim(),
        intent: { id: cls.intent, label: INTENT_LABELS[cls.intent] || '' },
        mood: { urgency: cls.urgency, negativity: cls.negativity },
        topics: posterior.filter((t) => t.id !== '_none').slice(0, 3),
        topicId,
        topicConfidence: top ? confidenceLabel(top.p) : '',
        evidence,
        checklist: topicId ? CHECKLISTS[topicId] || [] : [],
        facts,
        question: nq?.question || null,
        materials,
        cases,
        replies,
        tips,
    };
}
