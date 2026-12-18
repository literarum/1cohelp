'use strict';

/**
 * Многослойная память помощника: что он знает и откуда, разложенное по слоям с разными
 * правилами хранения и обновления.
 *
 * Слои не загрязняют друг друга. Это обеспечивают сами механизмы, а здесь их правила
 * записаны в одном месте и проверяются тестами (novice-memory.test.js):
 *  • 👎 к подсказке меняет только адаптивный слой (learning.feedback / dislikes / strict),
 *    но не текст и не индекс материала: регламент остаётся тем же для других обращений;
 *  • прошлое обращение остаётся эпизодом («как отвечали раньше»), а не инструкцией;
 *  • заметки текущего обращения живут только в оперативном и контекстном слоях. В общую
 *    модель знаний они не попадают; в личный контур автодополнения — только принятые Tab
 *    фразы без цифр, почты и ссылок (novice-lm-context.js);
 *  • устаревшие памятки и противоречия при загрузке базы относятся к исторической памяти:
 *    они помечаются, но объективное содержание базы не переписывают.
 */

/** Материалы — инструкции и способы решения (процедурная память). */
const PROCEDURAL = new Set([
    'algorithm',
    'reglament',
    'kb',
    'pdf',
    'step',
    'cause',
    'link',
    'bookmark',
    'snippet',
    'training',
]);
/** Эпизоды — прошлые обращения и ответы коллег (эпизодическая память). */
const EPISODIC = new Set(['appeal', 'colleague', 'archive']);
/** Памятки и объявления с датой — могут устареть (историческая память знаний). */
const DATED = new Set(['tip', 'notice']);

/** Слои памяти: id, название и правило записи. */
export const MEMORY_LAYERS = Object.freeze([
    {
        id: 'operative',
        label: 'Оперативная',
        what: 'текущие заметки и их изменения',
        rule: 'живёт до конца обращения, никуда не сохраняется',
    },
    {
        id: 'context',
        label: 'Контекстная',
        what: 'установленные факты обращения: ведомство, документ, этап, коды ошибок',
        rule: 'пересчитывается по заметкам; в общую модель знаний не попадает',
    },
    {
        id: 'episodic',
        label: 'Эпизодическая',
        what: 'прошлые обращения, ответы из переписок',
        rule: 'подсказывает, как отвечали раньше; инструкцией не становится',
    },
    {
        id: 'semantic',
        label: 'Семантическая',
        what: 'термины, сокращения, значения слов, смысловая модель',
        rule: 'обучается на базе и переписках; пересобирается при их изменении',
    },
    {
        id: 'procedural',
        label: 'Процедурная',
        what: 'алгоритмы, регламенты, статьи базы, PDF, шаги решения',
        rule: 'меняется только загрузкой и правкой материалов',
    },
    {
        id: 'adaptive',
        label: 'Адаптивная',
        what: 'ваши оценки, отказы, выученная строгость, личные формулировки',
        rule: 'меняет порядок и отбор подсказок, но не их содержание',
    },
    {
        id: 'historical',
        label: 'Историческая',
        what: 'памятки с датой, противоречия при загрузке базы',
        rule: 'помечает возможное устаревание, не переписывая материалы',
    },
]);

/** Слой материала по его виду. */
export function layerOfKind(kind) {
    if (PROCEDURAL.has(kind)) return 'procedural';
    if (EPISODIC.has(kind)) return 'episodic';
    if (DATED.has(kind)) return 'historical';
    return null;
}

const size = (x) => (x instanceof Map || x instanceof Set ? x.size : x ? Object.keys(x).length : 0);

/**
 * Объём каждого слоя.
 * @param {object} k знания (buildKnowledge)
 * @param {object} [learning] адаптивная память (novice-store.js)
 * @param {{notes?:string, advice?:object}} [session] текущее обращение
 * @param {Array} [conflicts] противоречия, найденные при загрузке базы
 * @returns {Array<{id:string, label:string, what:string, rule:string, items:number}>}
 */
export function memoryLayers(k, learning = null, session = {}, conflicts = []) {
    const byLayer = { procedural: 0, episodic: 0, historical: 0 };
    for (const m of k?.byKey?.values?.() || []) {
        const layer = layerOfKind(m?.kind);
        if (layer) byLayer[layer]++;
    }
    const c = k?.counts || {};
    const notes = String(session.notes || '').trim();
    const known = session.advice?.known || {};
    const items = {
        operative: notes ? notes.split(/\n+/).filter(Boolean).length : 0,
        context: Object.values(known).filter(Boolean).length,
        episodic: byLayer.episodic,
        semantic: (c.terms || 0) + (c.abbreviations || 0) + (c.senses || 0) + (c.deepVocab || 0),
        procedural: byLayer.procedural,
        adaptive:
            size(learning?.feedback) +
            (Array.isArray(learning?.dislikes)
                ? learning.dislikes.length
                : size(learning?.dislikes)) +
            size(learning?.strict) +
            size(learning?.assoc) +
            (learning?.autocomplete?.phrases?.length || 0),
        historical: byLayer.historical + (Array.isArray(conflicts) ? conflicts.length : 0),
    };
    return MEMORY_LAYERS.map((l) => ({ ...l, items: items[l.id] || 0 }));
}
