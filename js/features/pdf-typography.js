'use strict';

/**
 * Правила набора, не зависящие от PDF: что не отрывать от соседнего слова и какими кеглем
 * и гарнитурой набирать запись целиком.
 */

const SHORT = /^[«("]*[а-яёa-z]{1,2}$/i;

/**
 * Что перенести на новую строку вместе со словом next: предлоги и союзы в одну-две буквы не
 * остаются в конце строки, тире не начинает новую. Перенесённое вынимается из cur.
 * @returns {object[]} вынутые токены по порядку
 */
export function splitGlued(cur, next) {
    const words = cur.filter((t) => !t.space && t.text).length;
    if (words < 4) return [];
    let from = cur.length;
    const back = () => {
        let i = from;
        while (i && cur[i - 1].space) i--;
        return i ? i - 1 : -1;
    };
    const dash = /^[—–-]$/.test(next.text);
    let i = back();
    if (i > 0 && (dash || SHORT.test(cur[i].text))) {
        from = i;
        i = back();
        if (i > 0 && SHORT.test(cur[i].text)) from = i;
    }
    return from < cur.length && cur.slice(0, from).some((t) => !t.space) ? cur.splice(from) : [];
}

/** Прогоны текста всех блоков, вместе с вложенными. */
export function* runsOf(blocks) {
    for (const b of blocks) {
        if (b.runs) yield* b.runs;
        if (b.items && b.type === 'list') for (const it of b.items) yield* it.runs;
        if (b.blocks) yield* runsOf(b.blocks);
    }
}

/**
 * Основной кегль и гарнитура записи. Где размеры заданы явно, документ печатается в этих размерах
 * и обычный текст встаёт рядом с ними (10 пт); где не заданы — удобные для чтения 11 пт. Если
 * автор выбирал гротеск, обычный текст набирается им же, а не антиквой вперемешку.
 */
export function baseTypography(blocks) {
    let sized = 0;
    let sans = 0;
    let serif = 0;
    for (const r of runsOf(blocks)) {
        if (r.br) continue;
        if (r.pt) sized += r.text.length;
        if (r.font === 'sans') sans += r.text.length;
        if (r.font === 'serif') serif += r.text.length;
    }
    const size = sized ? 10 : 11;
    return { size, family: sans > serif ? 'sans' : 'serif', k: size / 11 };
}
