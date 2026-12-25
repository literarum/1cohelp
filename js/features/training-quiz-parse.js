/**
 * Вопросы из обычного текста: список из Word, переписки, таблицы Excel или GIFT (Moodle).
 * Верный ответ: отметка «+», «*», «✓» у варианта, «(верно)» в конце или строка «Ответ: Б».
 * Ничего не додумывается: если верный не указан, вопрос возвращается без него (needsAnswer).
 */

const RIGHT_TAIL = /\s*(?:\((?:верно|верный|правильно|правильный|\+)\)|[*✓✔])\s*$/i;
const RIGHT_HEAD = /^\s*(?:\[[xх+]\]|[+*=✓✔☑])\s*/i;
const PLAIN_HEAD = /^\s*(?:\[\s?\]|[-–—•·○◦☐~])\s+/;
const LETTER = /^\s*([a-zа-яё])\s*[).]\s*/i;
const NUMBER = /^\s*(\d{1,3})\s*([).])\s+/;
const ANSWER =
    /^\s*(?:(?:верн(?:ый|ые)|правильн(?:ый|ые))\s+)?ответы?\s*[:—–-]\s*(.+)$|^\s*(?:верно|правильно)\s*:\s*(.+)$/i;
const NOTE = /^\s*(?:пояснение|почему|комментарий|разбор)\s*[:—–-]\s*(.+)$/i;
const ORDER = /^\s*(?:\[порядок\]|порядок\s*:)\s*/i;
const PAIR = /\s*(?:→|=>|->|⟶)\s*/;

const clean = (s) => String(s).replace(/\s+/g, ' ').trim();

/** Метка варианта, если строка похожа на вариант ответа. */
function readOption(raw) {
    let s = raw;
    let right = false;
    if (RIGHT_HEAD.test(s)) {
        right = true;
        s = s.replace(RIGHT_HEAD, '');
    }
    const plain = PLAIN_HEAD.test(s);
    if (plain) s = s.replace(PLAIN_HEAD, '');
    if (RIGHT_HEAD.test(s) && plain) {
        right = true;
        s = s.replace(RIGHT_HEAD, '');
    }
    const letter = LETTER.exec(s);
    if (letter) {
        s = s.slice(letter[0].length);
        if (RIGHT_HEAD.test(s)) {
            right = true;
            s = s.replace(RIGHT_HEAD, '');
        }
    }
    if (!right && !plain && !letter) return null;
    if (RIGHT_TAIL.test(s)) {
        right = true;
        s = s.replace(RIGHT_TAIL, '');
    }
    return { text: clean(s), right, label: letter ? letter[1].toLowerCase() : '' };
}

const tail = (s) =>
    RIGHT_TAIL.test(s)
        ? { text: clean(s.replace(RIGHT_TAIL, '')), right: true, label: '' }
        : { text: clean(s), right: false, label: '' };

/** Номер варианта по букве, цифре или тексту из строки «Ответ: …». */
function findAnswers(answer, options) {
    const byText = options.findIndex((o) => o.text.toLowerCase() === clean(answer).toLowerCase());
    if (byText >= 0) return [byText];
    const marks = clean(answer)
        .toLowerCase()
        .split(/\s*(?:[,;]|\sи\s)\s*/)
        .map((x) => x.replace(/[).]+$/, ''));
    const found = marks.map((m) => {
        if (/^\d+$/.test(m)) return Number(m) - 1;
        const at = options.findIndex((o) => o.label && o.label === m);
        if (at >= 0) return at;
        if (m.length === 1 && !options.some((o) => o.label)) {
            const cyr = 'абвгдежзиклм'.indexOf(m);
            return cyr >= 0 ? cyr : 'abcdefghijkl'.indexOf(m);
        }
        return options.findIndex((o) => o.text.toLowerCase() === m);
    });
    return found.every((i) => i >= 0 && i < options.length) ? [...new Set(found)] : [];
}

function finish(cur) {
    let { question, options } = cur;
    const { extra, answer, note, order } = cur;
    // Варианты без отметок, просто строками под вопросом.
    if (!options.length && extra.length >= 2) options = extra.map(tail);
    else if (extra.length) question = clean([question, ...extra].join(' '));
    if (!question) return null;
    const base = { question, ...(note ? { explanation: note } : {}) };
    const texts = options.map((o) => o.text).filter(Boolean);
    if (order && texts.length >= 2) return { ...base, type: 'order', options: texts };
    if (texts.length >= 2 && texts.every((t) => PAIR.test(t)))
        return {
            ...base,
            type: 'match',
            pairs: texts.map((t) => {
                const [a, ...b] = t.split(PAIR);
                return [clean(a), clean(b.join(' '))];
            }),
        };
    if (!options.length)
        return answer
            ? {
                  ...base,
                  type: 'text',
                  answers: answer
                      .split(/\s*[|/]\s*/)
                      .map(clean)
                      .filter(Boolean),
              }
            : { ...base, options: [], correctIndex: -1, needsAnswer: true };
    let right = options.map((o, i) => (o.right ? i : -1)).filter((i) => i >= 0);
    if (!right.length && answer) right = findAnswers(answer, options);
    const all = options.map((o) => o.text);
    if (right.length > 1) return { ...base, type: 'multi', options: all, correct: right };
    if (right.length === 1) return { ...base, options: all, correctIndex: right[0] };
    return { ...base, options: all, correctIndex: -1, needsAnswer: true };
}

/** Строки таблицы: вопрос | верный ответ | другие варианты. */
function parseTable(rows) {
    return rows
        .map((cells) => cells.map(clean))
        .filter((c) => c[0] && c[1] && !/^вопрос$/i.test(c[0]))
        .map(([question, right, ...rest]) => {
            const others = rest.filter(Boolean);
            return others.length
                ? { question, options: [right, ...others], correctIndex: 0 }
                : { question, type: 'text', answers: [right] };
        });
}

/** GIFT: «Вопрос {=верно ~неверно ~неверно}». */
function parseGift(text) {
    const out = [];
    const re = /(?:::[^:]*::)?([^{}]+)\{([^{}]*)\}/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        const question = clean(
            m[1]
                .split(/\n\s*\n/)
                .pop()
                .replace(/^\s*\/\/.*$/gm, ''),
        );
        const body = m[2].trim();
        if (!question) continue;
        if (/^(t|true|f|false)$/i.test(body)) {
            out.push({
                question,
                options: ['Верно', 'Неверно'],
                correctIndex: /^t/i.test(body) ? 0 : 1,
            });
            continue;
        }
        const items = [...body.matchAll(/([=~])\s*([^=~#]+)(?:#[^=~]*)?/g)].map((x) => ({
            right: x[1] === '=',
            text: clean(x[2]).replace(/^%-?[\d.]+%/, ''),
        }));
        if (!items.length) continue;
        if (items.length > 1 && items.every((x) => x.right && /->/.test(x.text)))
            out.push({
                question,
                type: 'match',
                pairs: items.map((x) => x.text.split('->').map(clean)),
            });
        else if (items.every((x) => x.right))
            out.push({ question, type: 'text', answers: items.map((x) => x.text) });
        else {
            const correct = items.map((x, i) => (x.right ? i : -1)).filter((i) => i >= 0);
            out.push({
                question,
                options: items.map((x) => x.text),
                ...(correct.length > 1
                    ? { type: 'multi', correct }
                    : {
                          correctIndex: correct[0] ?? -1,
                          ...(correct.length ? {} : { needsAnswer: true }),
                      }),
            });
        }
    }
    return out;
}

/**
 * @param {string} source
 * @returns {object[]} вопросы; needsAnswer — верный ответ в тексте не указан
 */
export function parseQuestions(source) {
    const text = String(source || '')
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ');
    if (!text.trim()) return [];
    if (/\{[^{}]*[=~][^{}]*\}/.test(text)) return parseGift(text);
    const filled = text.split('\n').filter((l) => l.trim());
    if (filled.length && filled.every((l) => l.includes('\t') && l.split('\t')[0].trim()))
        return parseTable(filled.map((l) => l.split('\t')));

    const out = [];
    let cur = null;
    let gap = true;
    const flush = () => {
        const q = cur && finish(cur);
        if (q) out.push(q);
        cur = null;
    };
    const start = (raw, sep = '') => {
        flush();
        const order = ORDER.test(raw);
        cur = {
            question: clean(raw.replace(ORDER, '')),
            options: [],
            extra: [],
            answer: '',
            note: '',
            order,
            sep,
        };
    };
    for (const raw of text.split('\n')) {
        if (!raw.trim()) {
            gap = true;
            continue;
        }
        const afterGap = gap;
        gap = false;
        const note = NOTE.exec(raw);
        const answer = !note && ANSWER.exec(raw);
        if (cur && note) {
            cur.note = clean(note[1]);
            continue;
        }
        if (cur && answer) {
            cur.answer = clean(answer[1] || answer[2]);
            continue;
        }
        const num = NUMBER.exec(raw.replace(RIGHT_HEAD, ''));
        if (num) {
            const body = raw.replace(RIGHT_HEAD, '').slice(num[0].length);
            // «1)» внутри вопроса — вариант: у самого вопроса номера нет или он записан иначе.
            const isOption =
                cur &&
                num[2] !== cur.sep &&
                Number(num[1]) === cur.options.length + 1 &&
                !(afterGap && cur.options.length);
            if (isOption) {
                const o = tail(body);
                cur.options.push({
                    ...o,
                    right: o.right || RIGHT_HEAD.test(raw),
                    label: num[1],
                });
            } else start(body, num[2]);
            continue;
        }
        const option = cur && readOption(raw);
        if (option) {
            if (option.text) cur.options.push(option);
            continue;
        }
        if (!cur || afterGap || cur.options.length) start(raw);
        else cur.extra.push(raw.trim());
    }
    flush();
    return out;
}
