/**
 * Заготовки вопросов из записей приложения. Берутся только точные сведения: порядок шагов
 * алгоритма, соответствие кода и описания, числа и названия в тексте. Неверные варианты —
 * другие записи того же источника. Наставник отбирает заготовки сам, в тест ничего не
 * попадает без его отметки.
 */

import { fold, htmlToLine, htmlToLines, sentences } from '../utils/text.js';

const MAX_STEPS = 7;
const DISTRACTORS = 3;
const key = (s) =>
    fold(s)
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

export function sample(list, n, rng = Math.random) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a.slice(0, n);
}

const unique = (list, by = key) => {
    const seen = new Set();
    return list.filter((x) => {
        const k = by(x);
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
    });
};

const choice = (question, right, others, rng, explanation) => {
    const wrong = sample(
        unique(others).filter((o) => key(o) !== key(right)),
        DISTRACTORS,
        rng,
    );
    if (wrong.length < 2) return null;
    const options = sample([right, ...wrong], wrong.length + 1, rng);
    return {
        question,
        options,
        correctIndex: options.indexOf(right),
        ...(explanation ? { explanation } : {}),
    };
};

/** Название шага без номера; «Шаг 3» без названия для вопроса не годится. */
const stepTitle = (s) => {
    const t = htmlToLine(s?.title || s)
        .replace(/^\s*(?:шаг\s*)?\d+\s*[.):–—-]*\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    return t.length > 2 && t.length <= 200 && !/^(новый )?шаг\s*\d*$/i.test(t) ? t : '';
};

export function fromAlgorithm(algorithm, rng = Math.random) {
    const name = String(algorithm?.title || '').trim();
    const steps = (algorithm?.steps || []).map(stepTitle).filter(Boolean);
    if (!name || steps.length < 3 || unique(steps).length !== steps.length) return [];
    const out = [];
    for (let i = 0; i < steps.length; i += MAX_STEPS) {
        const part = steps.slice(i, i + MAX_STEPS);
        if (part.length < 3) break;
        out.push({
            type: 'order',
            question:
                steps.length > MAX_STEPS
                    ? `«${name}»: расставьте шаги ${i + 1}–${i + part.length} по порядку`
                    : `«${name}»: расставьте шаги по порядку`,
            options: part,
        });
    }
    out.push(choice(`«${name}»: с чего начинать?`, steps[0], steps.slice(1), rng));
    for (let i = 0; i < steps.length - 1; i++)
        out.push(
            choice(
                `«${name}»: что делать сразу после шага «${steps[i]}»?`,
                steps[i + 1],
                steps.filter((_, j) => j !== i && j !== i + 1),
                rng,
            ),
        );
    return out.filter(Boolean);
}

/** Справочник «код — значение» (таблицы СЭДО). */
export function fromCodes(title, rows, rng = Math.random) {
    const list = unique(
        rows
            .map(([code, name]) => [
                String(code || '').trim(),
                String(name || '')
                    .replace(/\s+/g, ' ')
                    .trim(),
            ])
            .filter(([c, n]) => c && n && n.length <= 300),
        ([c]) => c,
    );
    const names = list.map(([, n]) => n);
    if (unique(names).length < 3) return [];
    const once = (n) => names.filter((x) => key(x) === key(n)).length === 1;
    const out = [];
    for (const [code, name] of list) {
        out.push(choice(`Что означает код ${code}?`, name, names, rng));
        if (once(name))
            out.push(
                choice(
                    `Какой код у сообщения «${name}»?`,
                    code,
                    list.map(([c]) => c),
                    rng,
                ),
            );
    }
    const pairs = sample(
        list.filter(([, n]) => once(n)),
        5,
        rng,
    );
    if (pairs.length >= 3)
        out.unshift({ type: 'match', question: `${title}: соедините код и значение`, pairs });
    return out.filter(Boolean);
}

const NUMBERS =
    /\d+(?:[.,]\d+)?(?=\s*(?:%|(?:календарн|рабоч)\S*\s+\S+|дн(?:я|ей)|день|час\S*|минут\S*|месяц\S*|год\S*|лет|руб\S*))/;
const QUOTED = /«([^»]{3,60})»/;

/** Пропуск в тексте: срок, число или название из самого предложения. */
export function fromText(name, html) {
    const out = [];
    const seen = new Set();
    for (const part of htmlToLines(html || '')
        .split('\n')
        .flatMap((l) => sentences(l))) {
        const s = part.replace(/\s+/g, ' ').trim();
        if (s.length < 30 || s.length > 300 || /https?:|@/.test(s)) continue;
        const m = NUMBERS.exec(s) || QUOTED.exec(s);
        if (!m || seen.has(key(s))) continue;
        seen.add(key(s));
        const word = m[1] || m[0];
        const at = m.index + (m[1] ? 1 : 0);
        out.push({
            type: 'text',
            question: `Впишите пропущенное: ${s.slice(0, at)}_____${s.slice(at + word.length)}`,
            answers: [word],
            explanation: name ? `Источник: ${name}` : undefined,
        });
        if (out.length >= 15) break;
    }
    return out;
}
