'use strict';

/**
 * Решение из статьи базы для плана диагностики.
 *
 * Поиск материалов часто находит ровно ту статью, что описывает ошибку из заметок
 * («Страхователь не найден», «Ошибка при выполнении криптооперации…»), но шаги решения из неё
 * в план не попадали: граф знаний «ошибка → причина → действия» разбирает не каждую статью, а
 * связывает заметки с симптомом строже, чем поиск. Здесь — второй канал:
 *
 * 1. Статья точно про это обращение? Слова её названия (раздела) есть в заметках — с весами
 *    редкости — или название близко к заметкам по смыслу (нейросетевая модель, если загружена,
 *    иначе глубокая модель приложения). Одной близости материала по всему тексту мало: так в
 *    план попала бы статья «о том же вообще».
 * 2. Шаги решения: нумерованный список или предложения-действия («проверьте», «необходимо …»).
 *    У статьи бывают ветки («По отчётам» / «По письмам», «ЗПЭД — …» / «ЕФС-1 — …», «Если …»):
 *    берётся ветка, о которой говорят заметки. Отказы от ответственности, благодарности и
 *    служебные строки отбрасываются.
 *
 * Всё локально; текст статьи — материал базы самого пользователя.
 */

import { SYMPTOM_RE, contentStems, isAction } from './novice-graph.js';

/** Сокращения, после точки в которых предложение не кончается: «СФР (бывш. ФСС)», «рег. номер». */
const ABBR_RE =
    /(?:^|[\s(«"])(?:бывш|рег|т\.\s?[депк]|т|д|др|пр|напр|см|стр|ч|г|гг|им|ул|св|эл|вкл|искл|руб|тыс|млн|шт|мин|сек|прим|п|пп|ст|гл|рис|табл|ред|изм|сокр|т\.\s?н)\.$/iu;

/** Предложения статьи (сокращения с точкой предложение не обрывают). */
function sentences(text) {
    const parts = String(text ?? '').split(/(?<=[.!?…])\s+(?=[«"(\p{Lu}\d])/u);
    const out = [];
    for (const p of parts) {
        const prev = out[out.length - 1];
        if (prev && ABBR_RE.test(prev)) out[out.length - 1] = `${prev} ${p}`;
        else out.push(p);
    }
    return out.map((x) => x.trim()).filter((x) => /\p{L}/u.test(x));
}

/** Виды материалов, в которых бывают шаги решения. */
const SOLUTION_KINDS = new Set(['kb', 'bookmark', 'pdf', 'reglament', 'algorithm', 'step']);

/**
 * Документ материала: фрагменты одного раздела статьи базы или PDF («kb:123#2:0», «kb:123#2:1»
 * → «kb:123#2»), части длинной закладки или регламента («bm:7#2» → «bm:7»).
 */
export function docOf(key) {
    const k = String(key ?? '');
    const p = k.split(':');
    if (p.length >= 3) return p.slice(0, 2).join(':');
    return k.replace(/#\d+$/, '');
}

const docCache = new WeakMap();
/**
 * Полный текст документа материала (все его фрагменты по порядку).
 * @param {Map<string, {text?:string}>} byKey материалы и случаи знаний
 */
export function docText(byKey, key) {
    let idx = docCache.get(byKey);
    if (!idx) {
        idx = new Map();
        for (const [k, m] of byKey) {
            if (!m || typeof m.text !== 'string') continue;
            const d = docOf(k);
            if (!idx.has(d)) idx.set(d, []);
            idx.get(d).push([k, m]);
        }
        const part = (k) => Number(String(k).match(/(?:[:#])(\d+)$/)?.[1] || 0);
        for (const list of idx.values()) list.sort((a, b) => part(a[0]) - part(b[0]));
        docCache.set(byKey, idx);
    }
    const list = idx.get(docOf(key));
    return list ? list.map(([, m]) => m.text).join('\n') : String(byKey.get(key)?.text || '');
}

/**
 * Название раздела без служебного: «OLD », «(2/5)», название статьи перед « — »
 * (оно общее для всех разделов, а о сути говорит название раздела).
 * @returns {{ core:string, article:string, old:boolean }}
 */
export function titleParts(title) {
    let t = String(title ?? '').trim();
    const old = /^OLD\b/i.test(t);
    t = t
        .replace(/^OLD\s+/i, '')
        .replace(/\s*\(\d+\/\d+\)\s*$/, '')
        .trim();
    const i = t.lastIndexOf(' — ');
    return i > 0
        ? { core: t.slice(i + 3).trim(), article: t.slice(0, i).trim(), old }
        : { core: t, article: '', old };
}

/** Ведомства и каналы в тексте (СФР — и бывш. ПФР, и бывш. ФСС). */
const AGENCIES = [
    ['fss', /(?<![\p{L}])(?:фсс|сэдо|элн)(?![\p{L}])|больничн|социального\s+страх/iu],
    ['pfr', /(?<![\p{L}])(?:пфр|ефс-?1?|сзв\p{L}*|зпэд|ецп)(?![\p{L}])|пенсионн/iu],
    ['sfr', /(?<![\p{L}])(?:сфр|фонд\p{L}*)(?![\p{L}])/iu],
    ['fns', /(?<![\p{L}])(?:фнс|ифнс|ндс|ндфл|усн|енс)(?![\p{L}])|налогов/iu],
    ['rpn', /(?<![\p{L}])(?:рпн|росприроднадзор\p{L}*)(?![\p{L}])/iu],
    ['stat', /росстат|статистик/iu],
    ['fts', /(?<![\p{L}])(?:фтс)(?![\p{L}])|таможн/iu],
    ['fsrar', /(?<![\p{L}])(?:фсрар|егаис)(?![\p{L}])|алкогол/iu],
];
const agenciesOf = (t) => {
    const out = new Set(AGENCIES.filter(([, re]) => re.test(t)).map(([id]) => id));
    // СФР — общее имя бывш. ПФР и бывш. ФСС.
    if (out.has('sfr')) out.add('fss').add('pfr');
    if (out.has('fss') || out.has('pfr')) out.add('sfr');
    return out;
};
/** Название называет ведомство, а заметки — другое (и не это). */
export function agencyClash(title, notes) {
    const a = agenciesOf(title);
    if (!a.size) return false;
    const b = agenciesOf(notes);
    if (!b.size) return false;
    for (const x of a) if (b.has(x)) return false;
    return true;
}

/** Общие слова обращений: совпадение только по ним ничего не говорит о статье. */
const GENERIC_WORDS =
    'ошибка ошибки ошибок отказ отказа проблема проблемы сфр фсс фнс пфр бывш отправка отправки отправить отправлять отправляет отчет отчета отчеты отчетность отчетности документ документы клиент клиента сервис программа программе 1с не нет при';
let generic = null;
const genericStems = () => (generic ||= new Set(contentStems(GENERIC_WORDS)));

/**
 * Совпадение названия с заметками: доля веса основ названия, найденных в заметках.
 * @param {string} notes
 * @param {string} title
 * @param {{ expand?:(t:string)=>string, idf?:(stem:string)=>number }} [o]
 * @returns {{ cov:number, hits:number, n:number, specific:boolean }} specific — совпало
 *   хотя бы одно не общее слово
 */
export function titleMatch(notes, title, o = {}) {
    const expand = o.expand || ((t) => t);
    const { core } = titleParts(title);
    // Название раздела бывает длинным предложением («Если сообщение не получено…»): решает
    // его начало.
    const ts = contentStems(core.slice(0, 160));
    if (!ts.length) return { cov: 0, hits: 0, n: 0, specific: false };
    const q = new Set([...contentStems(notes, expand), ...contentStems(notes)]);
    const w = (s) => Math.max(0.5, o.idf ? o.idf(s) || 1 : 1);
    let all = 0;
    let hit = 0;
    let hits = 0;
    let specific = false;
    for (const s of ts) {
        all += w(s);
        if (q.has(s)) {
            hit += w(s);
            hits++;
            if (!genericStems().has(s)) specific = true;
        }
    }
    return { cov: all ? hit / all : 0, hits, n: ts.length, specific };
}

/** Служебное в статьях: отказ от ответственности, благодарности, картинки, примеры XML. */
const NOISE_RE =
    /спасибо|благодар|информация в данной статье может|утеряло актуальность|утратил\p{L}*\s+актуальн|просьба сообщить|своему ведущему|за информацию|^\[image|<\/?[А-ЯA-Z][^>]{0,40}>|this xml file|исходных данных из реального/iu;

/** Строка — заголовок ветки («По письмам», «Для ЕФС-1:»), а не шаг. */
const isHeader = (s) => s.length <= 48 && !/[.!?;]$/.test(s) && !isAction(s) && /\p{L}/u.test(s);

const NUM_RE = /^\s*(?:шаг\s*)?(\d{1,2})\s*[.)]\s+/iu;

/**
 * Разбить текст статьи на строки-кандидаты: строки, нумерованные пункты внутри строки
 * («… 1. Уточнить … 2. Проверить …»), предложения.
 * @returns {Array<{ text:string, num:number|null, header:string, pos:number }>}
 */
function pieces(text) {
    const out = [];
    let header = '';
    let pos = 0;
    // Предыдущая строка: вводная к нумерованному списку («… советуем только в случаях:»).
    let prev = '';
    const lines = String(text ?? '')
        .replace(/\r/g, '')
        .replace(/`/g, '')
        // Разметка Markdown: _курсив_, **жирный**.
        .replace(/(^|[\s(])[_*]{1,2}(?=\S)|(?<=\S)[_*]{1,2}(?=[\s.,:;)]|$)/gmu, '$1')
        .split(/\n+/)
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
    for (const line of lines) {
        if (NOISE_RE.test(line)) continue;
        if (isHeader(line.replace(/:$/, ''))) {
            header = line.replace(/:$/, '');
            prev = line;
            continue;
        }
        // Нумерованные пункты и пункты через тире, слитые в одну строку («…стандартны:
        // - Проверка … - Очистка …»): пункты через тире нумеруются по порядку.
        const parts = line.split(/\s+(?=\d{1,2}\s*[.)]\s+\p{Lu})|\s+(?=[-–•]\s+\p{Lu})/u);
        let dash = 0;
        for (const raw of parts) {
            const bullet = /^[-–•]\s+/.test(raw) && parts.length > 2;
            const part = bullet ? `${++dash}. ${raw.replace(/^[-–•]\s+/, '')}` : raw;
            const m = part.match(NUM_RE);
            const body = m ? part.slice(m[0].length) : part;
            // Ветка «ЗПЭД — …», «По отчетам: …» в начале строки.
            const branch = body.match(/^([\p{L}\d.\- ]{2,24}?)\s+[-—:]\s+(?=\p{L})/u);
            const sents = m ? [body] : sentences(body);
            for (const s of sents) {
                const t = s.trim();
                // Обрывок («ФСС), необходимо …») — не шаг.
                if (!t || NOISE_RE.test(t) || !/^[\p{L}\d«"]/u.test(t)) continue;
                out.push({
                    text: t,
                    num: m ? Number(m[1]) : null,
                    header: branch && !m ? branch[1] : header,
                    pos: pos++,
                    intro: prev,
                });
                prev = t;
            }
        }
    }
    return out;
}

/** Чистый шаг: без маркеров, с заглавной буквы, без двоеточия на конце. */
function cleanStep(s, max = 240) {
    let t = String(s)
        .replace(/^[-–—•*]\s*/, '')
        .replace(LABEL_RE, '')
        .replace(/\s*:\s*$/, '.')
        .replace(/\s+/g, ' ')
        .trim();
    t = t.replace(/^\d{1,2}[.)]\s*(?=\p{L})/u, '');
    t = t.charAt(0).toUpperCase() + t.slice(1);
    return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** Метка перед шагом: «Решение:», «Важно!», «Примечание:», «Шаг 2:». */
const LABEL_RE =
    /^(?:решение|важно|внимание|примечание|совет|итог|шаг\s*\d*|действия?)\s*[:!.—-]+\s*/iu;

/** Вводная к перечню случаев или причин, а не к шагам. */
const LIST_OF_CASES_RE =
    /(?:в\s+случаях|только\s+в\s+случа|признак\p{L}*|причин\p{L}*|пример\p{L}*|например|возможн\p{L}*\s+вариант)/iu;

/** Слово — глагол действия: повелительное («Найдите», «Возьмите») или инфинитив («Проверить»). */
const VERB_RE = /^(?:\p{L}{2,}(?:ите|йте|ьте)|\p{L}{3,}(?:ать|ять|еть|ить|уть|ыть|оть|ти|чь))$/u;
/** Действие существительным в пункте списка: «Проверка …», «Очистка …», «Обновление …». */
const NOUN_ACTION_RE =
    /^(?:пере|пред|до)?(?:провер|очист|чист|установ|обновл|удал|настро|настрой|перезагруз|загруз|выгруз|отправ|запрос|регистрац|смен|замен|исправл|создан|переустанов|переотправ|сверк|отключ|включ|подключ)\p{L}*(?:ка|ки|ние|ение|ция)$/u;
/** Существительные на те же окончания. */
const NOT_VERB_RE = /(?:ость|асть|есть|сеть|путь|треть|мать|знать|печать|кровать|тетрадь)$/u;
const verbWord = (w) => VERB_RE.test(w) && !NOT_VERB_RE.test(w);

/**
 * Пункт начинается с действия: «Проверить …», «Откройте …», «Необходимо …», «Клиенту
 * нужно …», «Если …, то необходимо …». Повествование («Мы помечаем …», «Сервер не смог …»)
 * — нет, даже если внутри есть глагол.
 */
function startsWithAction(t) {
    // Метка в начале («Решение:», «Важно!», «ЗПЭД —») — не часть действия.
    const body = String(t)
        .replace(LABEL_RE, '')
        .replace(/^[\p{L}\d.\- ]{2,24}?\s+[-—]\s+(?=\p{L})/u, '');
    if (body !== String(t)) t = body;
    // «…, необходимо исправить и переотправить» — действие после «необходимо/нужно» с глаголом.
    const need = String(t).match(
        /(?:необходимо|нужно|надо|следует|требуется)\s+(\p{L}+)(?:\s+(\p{L}+))?/iu,
    );
    if (need && [need[1], need[2]].some((w) => w && verbWord(w.toLowerCase()))) return true;
    const ws =
        String(t)
            .toLowerCase()
            .replace(/ё/g, 'е')
            .match(/\p{L}+/gu) || [];
    if (!ws.length) return false;
    if (verbWord(ws[0]) || NOUN_ACTION_RE.test(ws[0])) return true;
    // «Необходимо …», «Клиенту необходимо …», «Предварительно необходимо …», «Важно: проверьте».
    const head = ws.slice(0, 4).join(' ');
    if (
        /(?:^|\s)(?:необходимо|нужно|надо|следует|требуется|рекомендуется|рекомендуем|советуем)(?:\s|$)/u.test(
            head,
        )
    )
        return true;
    if (
        ws.length > 1 &&
        /^(?:сначала|затем|далее|потом|после|также|важно|обязательно|предварительно)$/u.test(ws[0])
    )
        return verbWord(ws[1]) || startsWithAction(ws.slice(1).join(' '));
    // «Если …, то сделайте …»: действие после условия.
    const m = String(t).match(/^если\s.{3,160}?(?:,\s*(?:то\s+)?|\s+то\s+|\s+[-—]\s+)(.+)$/iu);
    return m ? startsWithAction(m[1]) : false;
}

/** Строка не шаг: «Пошаговые действия:», «Подробная информация в статье», «Решение:». */
const NOT_STEP_RE =
    /^(?:пошагов\p{L}*\s+действи\p{L}*|решение|инструкция|подробн\p{L}*\s+(?:информац\p{L}*\s+)?в\s+стать\p{L}*|далее,?\s+готово)\.?$|следующ\p{L}*\s+(?:действи|шаг|образом|пункт)\p{L}*\s*[.:]?$|выполн\p{L}*\s+следующее\s*[.:]?$|^например(?![\p{L}])/iu;

/**
 * Шаги решения из текста статьи под эти заметки.
 * @param {string} text полный текст статьи (раздела)
 * @param {string} notes заметки обращения
 * @param {{ max?:number, expand?:(t:string)=>string }} [o]
 * @returns {{ steps:string[], more:number }}
 */
export function articleSteps(text, notes, o = {}) {
    const max = o.max ?? 4;
    const q = new Set([...contentStems(notes, o.expand), ...contentStems(notes)]);
    const overlap = (t) => contentStems(t).filter((s) => q.has(s)).length;
    let list = pieces(text).filter(
        (p) => p.text.length >= 12 && !NOT_STEP_RE.test(p.text.replace(/:$/, '')),
    );
    // Ветки: если заметки называют одну из веток статьи, остальные ветки не нужны.
    const headers = [...new Set(list.map((p) => p.header).filter(Boolean))];
    const named = headers.filter((hd) => overlap(hd) > 0);
    if (named.length && named.length < headers.length)
        list = list.filter((p) => !p.header || named.includes(p.header));
    // Нумерованный список — готовый порядок шагов; иначе — предложения-действия.
    const numbered = list.filter((p) => p.num !== null);
    // Списки — подряд идущие пункты (нумерация с начала — новый список). Шаги — список, чьи
    // пункты начинаются с действия («Проверить …», «Откройте …»), а не перечень случаев
    // («… советуем только в случаях: 1. Клиенту срочно нужно …») или пояснение по пунктам.
    const runs = [];
    for (const p of numbered) {
        const last = runs[runs.length - 1];
        if (last && p.num > last[last.length - 1].num) last.push(p);
        else runs.push([p]);
    }
    const stepRun = (run) =>
        run.length >= 2 &&
        !LIST_OF_CASES_RE.test(run[0].intro) &&
        run.filter((p) => startsWithAction(p.text)).length >= run.length / 2;
    const good = runs.filter(stepRun);
    let steps;
    if (good.length) {
        // Из нескольких списков — тот, что ближе к заметкам (при равенстве — первый).
        const rel = (run) => run.reduce((a, p) => a + overlap(p.text) + overlap(p.intro), 0);
        const best = good.reduce((a, b) => (rel(b) > rel(a) ? b : a));
        // Перед списком часто стоит главное: «Предварительно проверьте …», «Если …, то
        // необходимо …» — сначала оно (до двух), затем пункты списка.
        const first = best[0].pos;
        const lead = list.filter(
            (p) =>
                p.num === null && p.pos < first && p.pos >= first - 16 && startsWithAction(p.text),
        );
        steps = [...lead.slice(0, 2), ...best];
    } else {
        steps = list.filter((p) => startsWithAction(p.text));
        // «Если …» с условием не про эти заметки — после остальных.
        const cond = (p) => {
            const m = p.text.match(/^если\s+(.{4,120}?)(?:,|\s+то\s+|\s+—\s+)/iu);
            return m && !overlap(m[1]) ? 1 : 0;
        };
        steps = steps
            .map((p, i) => ({ p, rank: cond(p) * 100 + i }))
            .sort((a, b) => a.rank - b.rank)
            .map((x) => x.p);
    }
    const seen = new Set();
    const out = [];
    for (const p of steps) {
        // Вопрос («Можно ли понизить тариф?») и строка из одних ссылок — не шаг.
        if (/\?\s*$/.test(p.text)) continue;
        if (
            /https?:\/\//.test(p.text) &&
            p.text
                .replace(/https?:\/\/\S+/g, '')
                .replace(/[^\p{L}]+/gu, ' ')
                .trim().length < 24
        )
            continue;
        const t = cleanStep(p.text);
        const sig = contentStems(t).slice(0, 8).join(' ');
        if (!sig || seen.has(sig)) continue;
        seen.add(sig);
        out.push(t);
    }
    return { steps: out.slice(0, max), more: Math.max(0, out.length - max) };
}

/** Порог совпадения названия по словам (доля веса основ и число совпавших основ). */
export const TITLE_COV_MIN = 0.5;
/** Порог для статьи-инструкции (название — не ошибка, а действие или документ). */
export const HOWTO_COV_MIN = 0.67;

/** Заметки — просьба или вопрос «как сделать», а не сбой. */
export const REQUEST_RE =
    /(?:^|[\s,.;:—-])(?:как|нужно|надо|необходимо|хоч\p{L}*|хот(?:ят|ел\p{L}*|им)|требуется|подскаж\p{L}*|где|можно\s+ли)(?=[\s,.?!]|$)/iu;

/** Клиент это уже сделал («отправили заявление», «сформировали») — инструкция «как сделать» мимо. */
const DONE_RE =
    /(?:отправил|отправля|сформировал|подготовил|подал|сделал|создал|оформил|загрузил|настроил|подключил)\p{L}*/iu;

/**
 * Решение из найденной статьи, если статья точно про это обращение.
 * @param {{ notes:string, materials:Array<{key:string, kind:string, title:string, score?:number}>,
 *   fullText:(m:object)=>string, expand?:(t:string)=>string, idf?:(s:string)=>number,
 *   similar?:(m:object)=>number, simCut?:number, top?:number, max?:number,
 *   problem?:boolean }} o
 *   similar — близость названия к заметкам по смыслу (0…1), simCut — её порог;
 *   problem — в заметках сбой (ошибка, отказ, «не уходит»), а не просьба
 * @returns {null|{ key:string, title:string, steps:string[], more:number, why:string, old:boolean,
 *   href?:string }}
 */
export function pickSolution(o) {
    const notes = String(o.notes ?? '');
    if (notes.trim().length < 10) return null;
    const seen = new Set();
    const q = new Set([...contentStems(notes, o.expand), ...contentStems(notes)]);
    // Из первых найденных — статья, чьё название ближе всего к заметкам (а не первая
    // подходящая): «Не приходят сообщения от ФСС» лучше общей «Входящие запросы ФСС».
    const cands = [];
    (o.materials || []).slice(0, o.top ?? 5).forEach((m, rank) => {
        if (!m || !SOLUTION_KINDS.has(m.kind)) return;
        const doc = docOf(m.key);
        if (seen.has(doc)) return;
        seen.add(doc);
        const tm = titleMatch(notes, m.title, o);
        const sim = o.similar && tm.hits >= 1 ? o.similar(m) : 0;
        let why = '';
        // Название из одного-двух общих слов («Росстат», «Ответ», «МЧД») — о разделе базы,
        // а не об ошибке: совпадение с ним ничего не говорит.
        if (tm.n < 2) return;
        // Статья об ошибке (симптом в названии) годится к любому обращению о ней. Инструкция
        // («Заявление на изменение», «Уведомление об исчисленных суммах») — только к просьбе
        // «как сделать», без сбоя в заметках и если клиент этого ещё не сделал: иначе к
        // «отправили заявление, ошибка» встал бы план «как заполнить заявление».
        const core = titleParts(m.title).core;
        const sm = core.match(SYMPTOM_RE);
        const symptom = !!sm;
        // К статье об ошибке — только обращение со сбоем, и симптом её названия («Отказ»,
        // «не приходят», «не найден») должен быть в заметках (или близок по смыслу).
        if (symptom) {
            if (!o.problem) return;
            const echo = contentStems(sm[0], o.expand).some((x) => q.has(x));
            if (!echo && !(sim >= (o.simCut ?? Infinity))) return;
        }
        const howto = !symptom && !o.problem && REQUEST_RE.test(notes) && !DONE_RE.test(notes);
        if (!symptom && !howto) return;
        // Совпали только общие слова («ошибка», «СФР», «отчёт») — статья не о том же.
        if (!tm.specific) return;
        // Название о другом ведомстве («… к серверу ФСС» при заметках про РПН) — не то.
        if (agencyClash(core, notes)) return;
        const covMin = symptom ? TITLE_COV_MIN : HOWTO_COV_MIN;
        if (tm.cov >= covMin && tm.hits >= 2) why = 'название';
        else if (symptom && sim >= (o.simCut ?? Infinity)) why = 'по смыслу';
        if (!why) return;
        const fit = o.similar ? 0.6 * tm.cov + 0.4 * sim : tm.cov;
        cands.push({ m, why, fit: fit - 0.02 * rank });
    });
    cands.sort((a, b) => b.fit - a.fit);
    for (const { m, why } of cands) {
        const { steps, more } = articleSteps(o.fullText(m), notes, {
            max: o.max,
            expand: o.expand,
        });
        if (!steps.length) continue;
        const { core, old } = titleParts(m.title);
        return {
            key: m.key,
            title: core,
            steps,
            more,
            why,
            old,
            ...(m.href ? { href: m.href } : {}),
        };
    }
    return null;
}
