'use strict';

/**
 * Рабочий сленг и сокращения операторов: «серт», «вх запросы», «увед», «крит», «рукль», «орга».
 *
 * Две части:
 *  1. SLANG — словарь, составленный по реальным обращениям (что пишут в заметках чаще всего
 *     и чего нет в обычном языке);
 *  2. learnAbbreviations() — обучение по базе пользователя: короткое слово, которое часто
 *     встречается и является началом частого длинного слова из тех же текстов («перс» →
 *     «персонифицированные», «бух» → «бухгалтерская»), и при этом окружено теми же словами,
 *     считается его сокращением. Так помощник подхватывает новые сокращения сам.
 *
 * expandSlang() не заменяет слова, а дописывает полные формы в конец текста: исходные слова
 * остаются (поиск по ним работает), а модель тем и поиск по материалам видят и полные.
 */

import { normalizeTextForIndex } from '../search-normalize.js';
import { prepareText } from '../search-text-utils.js';
import { runSliced, runSync } from './novice-slice.js';

/** Сокращение (целым словом) → полная форма. */
export const SLANG = Object.freeze({
    серт: 'сертификат',
    серта: 'сертификат',
    серты: 'сертификаты',
    сертов: 'сертификатов',
    сертом: 'сертификатом',
    вх: 'входящие',
    исх: 'исходящие',
    увед: 'уведомление',
    уведы: 'уведомления',
    уведа: 'уведомление',
    крит: 'критическая ошибка',
    криты: 'критические ошибки',
    декл: 'декларация',
    декла: 'декларация',
    дкл: 'декларация',
    рукль: 'руководитель',
    рукля: 'руководителя',
    руклю: 'руководителю',
    орга: 'организация',
    орги: 'организации',
    оргу: 'организацию',
    доки: 'документы',
    доков: 'документов',
    конф: 'конфигурация',
    конфа: 'конфигурация',
    конфы: 'конфигурации',
    лицуха: 'лицензия',
    лицухи: 'лицензии',
    лицуху: 'лицензию',
    инфа: 'информация',
    инфу: 'информацию',
    перс: 'персонифицированные сведения',
    бух: 'бухгалтерская',
    бп: 'бухгалтерия предприятия 1С',
    упп: 'управление производственным предприятием 1С',
    зуп: 'зарплата и управление персоналом 1С',
    уз: 'учетная запись документооборота',
    ко: 'контролирующие органы',
    уп: 'уполномоченный представитель',
    эп: 'электронная подпись',
    эцп: 'электронная подпись',
    кэп: 'электронная подпись',
    эпд: 'электронный перевозочный документ эдо',
    сэдо: 'сэдо сфр фсс',
    гуид: 'guid идентификатор',
    суц: 'сторонний удостоверяющий центр изменение реквизитов смена сертификата подписи',
    мпр: 'многопользовательский режим',
    мпра: 'многопользовательский режим',
    мпре: 'многопользовательском режиме',
    зп: 'зарплата',
    фреш: '1с фреш облачный сервис',
    фрешак: '1с фреш облачный сервис',
    фреше: '1с фреш облачный сервис',
    фреша: '1с фреш облачный сервис',
    web: 'веб',
    вэб: 'веб',
    вэба: 'веб',
    вебрег: 'веб-регистратор',
    вебрега: 'веб-регистратора',
    обслуга: 'обслуживающая организация',
    обслугу: 'обслуживающую организацию',
    обслуги: 'обслуживающей организации',
    удаленка: 'удаленное подключение',
    удаленку: 'удаленное подключение',
    крипта: 'криптопровайдер',
    крипту: 'криптопровайдер',
    учетка: 'учетная запись',
    учетку: 'учетную запись',
    учетки: 'учетные записи',
    тп2: 'вторая линия технической поддержки',
    заява: 'заявление',
    заяву: 'заявление',
    заявы: 'заявления',
    физик: 'физическое лицо',
    физика: 'физическое лицо',
    юрик: 'юридическое лицо',
    прога: 'программа',
    проги: 'программы',
    прогу: 'программу',
    комп: 'компьютер',
    компа: 'компьютер',
    акт: 'акт',
    камералка: 'камеральная проверка',
    уточка: 'уточненная декларация',
    корр: 'корректировочная',
    корректировка: 'корректировочная',
    тп: 'техническая поддержка',
    бл: 'больничный лист элн',
    нг: 'новый год',
    лк: 'личный кабинет',
    ифнс: 'инспекция фнс',
    фсс: 'фсс сфр',
    пфр: 'пфр сфр',
});

const WORD_RE = /[\p{L}\d]+/gu;

/** Частые обычные слова: не сокращения, даже если с них начинается длинное слово. */
const COMMON = new Set(
    (
        'при после под раз про нас свой перед отдел норм форм для как что это его она они был была было были поиск ' +
        'есть нет так там тут где когда если чтобы через между после перед без над или либо уже еще все всё ' +
        'весь вся всех они она оно мой моя мое наш ваш вам вас нам них ним ней него нее него сам сама сами ' +
        'один одна два три раз час день год мес лет дня тот той том тем эта эти этот этой этом ' +
        'отчет отказ ответ обмен истек налог лиц лица лицо лице блок поп пол полн рабо работ ' +
        'нужно надо можно может могут хотят хочет пишет дает выдает идет ' +
        'новый новая новые старый старая данные данных номер счет счета сумма срок сроки ' +
        'вход выход вид тип код дата файл база базу базе сайт адрес ключ пин токен акт'
    ).split(' '),
);

const VOWELS = /[аеёиоуыэюя]$/u;

/**
 * Дописать полные формы сокращений.
 * @param {string} text
 * @param {Map<string,string>|null} [learned] выученные сокращения (learnAbbreviations)
 * @param {Map<string, Array<object>>|null} [senses] многозначные (learnAbbreviationSenses):
 *   значение выбирается по словам текста
 */
export function expandSlang(text, learned = null, senses = null) {
    const s = String(text ?? '');
    if (!s) return s;
    const add = [];
    const seen = new Set();
    const all = s.toLowerCase().replace(/ё/g, 'е').match(WORD_RE) || [];
    let ws = null;
    for (const raw of all) {
        let full = SLANG[raw];
        if (!full && senses?.has(raw)) {
            ws = ws || new Set(all);
            full = pickSense(senses.get(raw), ws);
        }
        full = full || learned?.get(raw);
        if (full && full !== raw && !seen.has(raw)) {
            seen.add(raw);
            add.push(full);
        }
    }
    return add.length ? `${s}\n${add.join(' ')}` : s;
}

/**
 * Сокращения заменены полными формами на месте («серт рукля» → «сертификат руководителя»): так
 * текст читает нейросеть — она училась на обычном языке, а не на заметках специалистов.
 * @param {string} text
 */
export const spellOutSlang = (text) =>
    String(text ?? '').replace(
        /[\p{L}\d.]+/gu,
        (w) => SLANG[w.toLowerCase().replace(/ё/g, 'е')] ?? w,
    );

/** Частоты слов, соседи и длинные слова по префиксам — общая часть обучения сокращений. */
function abbrStats(texts, max) {
    return runSync(abbrStatSteps(texts, max));
}

/**
 * Статистика слов для поиска сокращений — частями, с отдачей управления браузеру. Одна на обе
 * функции (сокращения и их значения): раньше каждая считала её заново.
 * @param {string[]} texts
 * @param {{ maxTexts?: number }} [opts]
 * @param {() => Promise<void>} yieldFn
 */
export function abbreviationStats(texts, opts = {}, yieldFn) {
    return runSliced(abbrStatSteps(texts, opts.maxTexts ?? 20000), yieldFn);
}

function* abbrStatSteps(texts, max) {
    const freq = new Map();
    const ctx = new Map();
    const bump = (w, n) => {
        let m = ctx.get(w);
        if (!m) ctx.set(w, (m = new Map()));
        m.set(n, (m.get(n) || 0) + 1);
    };
    let i = 0;
    for (const t of texts) {
        if (i++ >= max) break;
        yield;
        const words = normalizeTextForIndex(String(t || '')).match(/\p{L}+/gu) || [];
        for (let j = 0; j < words.length; j++) {
            const w = words[j];
            freq.set(w, (freq.get(w) || 0) + 1);
            for (let k = Math.max(0, j - 3); k <= Math.min(words.length - 1, j + 3); k++)
                if (k !== j && words[k].length > 2) bump(w, words[k]);
        }
    }
    // Длинные слова по префиксам (3 буквы) — быстрый поиск кандидатов.
    const byPrefix = new Map();
    for (const [w, c] of freq) {
        if (w.length < 7 || c < 3) continue;
        const p = w.slice(0, 3);
        if (!byPrefix.has(p)) byPrefix.set(p, []);
        byPrefix.get(p).push(w);
    }
    return { freq, ctx, byPrefix };
}

/** Кандидаты в полные формы сокращения: близость контекстов ≥ 0,15. */
function abbrCandidates(short, c, st) {
    const { freq, ctx, byPrefix } = st;
    if (short.length < 3 || short.length > 5 || c < 3 || SLANG[short] || COMMON.has(short)) return [];
    // Только кириллица: латинские имена программ («csp», «pro») — не сокращения.
    if (!/^[а-яё]+$/u.test(short)) return [];
    // Сокращение обрывает слово: оно не похоже на словоформу (у словоформ свои окончания).
    if (VOWELS.test(short) && short.length < 5) return [];
    if (freq.has(`${short}а`) && freq.has(`${short}ы`) && freq.has(`${short}ом`)) return [];
    const out = [];
    for (const long of byPrefix.get(short.slice(0, 3)) || []) {
        if (!long.startsWith(short) || long.length - short.length < 4) continue;
        const sim = cosine(ctx.get(short), ctx.get(long));
        if (sim >= 0.15) out.push({ long, sim, score: sim * Math.log(1 + freq.get(long)) });
    }
    return out.sort((a, b) => b.score - a.score);
}

/**
 * Найти сокращения в текстах пользователя.
 * Короткое слово (2–5 букв) — сокращение длинного, если:
 *  • длинное начинается с короткого и встречается не реже 3 раз;
 *  • короткое встречается не реже 3 раз и не является обычным словом-формой длинного
 *    (у длинного есть буквы сверх окончания);
 *  • у них общие соседи по текстам (косинус векторов соседей ≥ 0,08) — один смысл.
 * @param {string[]} texts
 * @param {{ maxTexts?: number }} [opts]
 * @returns {Map<string,string>} сокращение → полное слово
 */
export function learnAbbreviations(texts, opts = {}) {
    const st = opts.stats || abbrStats(texts, opts.maxTexts ?? 20000);
    const out = new Map();
    for (const [short, c] of st.freq) {
        const best = abbrCandidates(short, c, st)[0];
        if (best) out.set(short, best.long);
    }
    return out;
}

/**
 * Многозначные сокращения: одно сокращение — несколько полных форм в разных контекстах
 * («отч» — «отчёт» рядом с «отправка, ФНС» и «отчество» рядом с «фамилия, имя»). Значение
 * выбирается по словам текущего текста, а не одно на все случаи.
 * @param {string[]} texts
 * @returns {Map<string, Array<{expansion:string, contextTerms:string[], evidenceCount:number}>>}
 */
export function learnAbbreviationSenses(texts, opts = {}) {
    const st = opts.stats || abbrStats(texts, opts.maxTexts ?? 20000);
    const out = new Map();
    for (const [short, c] of st.freq) {
        const cands = abbrCandidates(short, c, st);
        if (cands.length < 2) continue;
        // Разные значения — у полных форм разные соседи (иначе это формы одного слова).
        const senses = [];
        for (const x of cands) {
            // Формы одного слова («документ», «документов», «документооборот» от «докум…») —
            // одно значение: общее начало длиннее сокращения на 4+ буквы.
            const sameWord = (y) => {
                const a = prepareText(x.long).stems[0] || x.long;
                const b = prepareText(y.expansion).stems[0] || y.expansion;
                if (a.startsWith(b) || b.startsWith(a)) return true;
                // Падежные формы прилагательных: «технического» и «технической».
                let p = 0;
                while (p < x.long.length && x.long[p] === y.expansion[p]) p++;
                return p >= 0.75 * Math.min(x.long.length, y.expansion.length);
            };
            if (
                senses.some(
                    (y) => sameWord(y) || cosine(st.ctx.get(x.long), st.ctx.get(y.expansion)) >= 0.35,
                )
            )
                continue;
            const ctxTop = [...(st.ctx.get(x.long) || new Map())]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 16)
                .map(([w]) => w);
            senses.push({ expansion: x.long, contextTerms: ctxTop, evidenceCount: st.freq.get(x.long) || 0 });
        }
        if (senses.length >= 2) out.set(short, senses.slice(0, 4));
    }
    return out;
}

/** Значение многозначного сокращения по словам текста (null — контекст не помогает). */
export function pickSense(senses, textWords) {
    let best = null;
    let second = 0;
    for (const s of senses) {
        let n = 0;
        for (const w of s.contextTerms) if (textWords.has(w)) n++;
        if (!best || n > best.n) {
            second = best ? best.n : 0;
            best = { s, n };
        } else if (n > second) second = n;
    }
    return best && best.n > second ? best.s.expansion : null;
}

function cosine(a, b) {
    if (!a || !b) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (const v of a.values()) na += v * v;
    for (const v of b.values()) nb += v * v;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const [k, v] of small) dot += v * (big.get(k) || 0);
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
