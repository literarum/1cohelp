'use strict';

/**
 * Связанные материалы: полное решение часто разнесено по нескольким источникам — одна статья
 * описывает симптом, другая — проверку сертификата, третья — особенности канала.
 *
 * Связи строятся только по надёжным признакам, без «похожих по смыслу» (иначе через пару шагов
 * связанной оказывается вся база):
 * - явная ссылка: в тексте материала есть адрес другого материала;
 * - общий редкий код ошибки (код встречается не более чем в 8 материалах).
 * При подборе подсказок — расширение на один шаг: к лучшим материалам добавляется «Связано».
 */

import { urlKey } from './novice-assoc.js';

const URL_RE = /https?:\/\/[^\s<>"»)]+/giu;
const MAX_CODE_SPREAD = 8;
const MAX_LINKS = 6;
const KND_RE = /^11\d{5}$/;

/** Документ материала: части одной статьи или одного PDF — один документ. */
const docOf = (key) =>
    String(key)
        .replace(/#\d+$/, '')
        .replace(/^((?:kb|pdf):[^:]+):\d+$/, '$1');

/**
 * @param {Array<{key:string, url?:string, text?:string}>} materials
 * @param {Map<string, {codes:Set<string>}>} facets
 * @returns {Map<string, Array<{key:string, why:string}>>}
 */
export function buildRelated(materials, facets) {
    const byUrl = new Map();
    for (const m of materials) {
        const u = urlKey(m.url);
        if (u && !byUrl.has(u)) byUrl.set(u, m.key);
    }
    const out = new Map();
    const add = (a, b, why) => {
        if (docOf(a) === docOf(b)) return;
        let list = out.get(a);
        if (!list) out.set(a, (list = []));
        if (list.length < MAX_LINKS && !list.some((x) => docOf(x.key) === docOf(b)))
            list.push({ key: b, why });
    };
    for (const m of materials) {
        for (const raw of String(m.text || '').match(URL_RE) || []) {
            const to = byUrl.get(urlKey(raw));
            if (to) {
                add(m.key, to, 'ссылка в материале');
                add(to, m.key, 'ссылается на этот материал');
            }
        }
    }
    const titles = new Map(materials.map((m) => [m.key, m.title]));
    const byCode = new Map();
    for (const [key, f] of facets || []) {
        for (const c of f.codes || []) {
            // Семизначные коды форм КНД (1151001 и т. п.) — вид документа, а не проблема:
            // по ним связалось бы всё, что касается одной формы.
            if (KND_RE.test(c)) continue;
            let set = byCode.get(c);
            if (!set) byCode.set(c, (set = new Set()));
            set.add(key);
        }
    }
    for (const [code, keys] of byCode) {
        const docs = new Set([...keys].map(docOf));
        if (docs.size < 2 || docs.size > MAX_CODE_SPREAD) continue;
        // Код должен быть в названии хотя бы одного из двух материалов: материал именно
        // про эту ошибку. Число, мелькнувшее в тексте (пример PIN-кода, номер заявки), не связь.
        const inTitle = (key) =>
            String(titles.get(key) || '')
                .toLowerCase()
                .includes(code);
        for (const a of keys)
            for (const b of keys)
                if (a !== b && (inTitle(a) || inTitle(b))) add(a, b, `тот же код ${code}`);
    }
    return out;
}
