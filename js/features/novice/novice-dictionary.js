'use strict';

/**
 * «Словарь базы» во вкладке «Обучение»: термины и связи, которые помощник выучил, — с типом,
 * числом подтверждений и примером из материалов (связи — novice-terminology.js). Считается при
 * первом раскрытии строки: на большой базе это десятые доли секунды, лишние при открытии вкладки.
 */

import { h } from '../../ui/kit/dom.js';
import * as V from './novice-learn-view.js';
import { AGENCY_LABELS, DOCS } from './novice-case.js';
import { segmentRoles } from './novice-chunking.js';
import { SLANG } from './novice-slang.js';
import { RELATION_LABELS, relationEvidence, termRelations } from './novice-terminology.js';

const SHOWN = 8;
const ORDER = Object.keys(RELATION_LABELS);

/** Связи знаний k (считаются один раз на сборку). */
export function knowledgeRelations(k) {
    if (k.relations) return k.relations;
    const materials = [...(k.byKey?.values?.() || [])].filter(
        (m) => m && m.text && !m.builtIn && m.kind !== 'link' && m.kind !== 'extLink',
    );
    // Порядок действий — по шагам алгоритмов и решениям статей.
    const algorithms = new Map();
    const procedures = [];
    for (const m of materials) {
        const step = /^(step:.+):(\d+)(?:#\d+)?$/.exec(m.key);
        if (step) {
            if (!algorithms.has(step[1])) algorithms.set(step[1], []);
            algorithms.get(step[1]).push(m.text);
        } else if (m.kind === 'kb')
            procedures.push(
                segmentRoles(m.text)
                    .filter((x) => x.role === 'solution' || x.role === 'checks')
                    .map((x) => x.text),
            );
    }
    procedures.push(...algorithms.values());
    k.relations = {
        materials,
        list: termRelations({
            abbreviations: k.abbreviations,
            senses: k.senses,
            slang: SLANG,
            docs: DOCS.map(([, label, agency]) => ({
                label,
                agency: AGENCY_LABELS[agency] || agency,
            })),
            terms: k.terms,
            materials,
            procedures,
            graph: k.graph,
        }),
    };
    return k.relations;
}

const short = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function relationsView(k) {
    const { list, materials } = knowledgeRelations(k);
    const groups = ORDER.map((type) => [
        type,
        list.filter((r) => r.type === type).sort((x, y) => y.weight - x.weight),
    ]).filter(([, rows]) => rows.length);
    if (!groups.length) return h('p', { class: 'nv-muted' }, 'Пока нет: в базе мало текстов.');
    return groups.map(([type, rows]) =>
        h(
            'section',
            { class: 'nvl-dict' },
            h('h4', null, `${RELATION_LABELS[type]} · ${V.num(rows.length)}`),
            h(
                'ul',
                null,
                rows.slice(0, SHOWN).map((r) => {
                    const proof =
                        type === 'part' || type === 'opposite' || type === 'cause'
                            ? relationEvidence(r, materials)
                            : '';
                    return h(
                        'li',
                        null,
                        h('span', null, `${short(r.a)} → ${short(r.b)}`),
                        r.weight > 1
                            ? h('span', { class: 'nvl-dict-n' }, `×${V.num(r.weight)}`)
                            : null,
                        r.when ? h('small', null, `если рядом: ${r.when}`) : null,
                        proof ? h('small', null, short(proof, 160)) : null,
                    );
                }),
            ),
        ),
    );
}

/** Строка «Словарь базы» для группы «Что знает». */
export function dictionaryRow(k) {
    const n = (k.terms?.size || 0) + (k.abbreviations?.size || 0);
    if (!n) return null;
    const box = h('div', { class: 'nvl-dict-box' });
    const row = V.row({
        ic: 'fa-spell-check',
        title: 'Словарь базы',
        text: 'Термины, сокращения и связи между ними',
        value: V.num(n),
        key: 'dictionary',
        details: box,
    });
    const fill = () => {
        if (row.open && !box.childElementCount) box.append(...[relationsView(k)].flat());
    };
    row.addEventListener('toggle', fill);
    fill();
    return row;
}
