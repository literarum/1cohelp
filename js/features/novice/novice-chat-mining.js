'use strict';

/**
 * Разбор рабочих чатов сотрудников (наставник ↔ новичок, общий чат смены).
 *
 * В таком чате вперемешку:
 *  • фразы для клиента, которые наставник диктует во время звонка («Ожидайте, пожалуйста,
 *    проверю заявление»): образец речи для автодополнения и «Обработать»;
 *  • рабочие вопросы и ответы коллег («что смотреть, если …?» → «в карте организации …»);
 *  • памятки: длинные инструкции, порядок действий (перевод на вторую линию и т. п.);
 *  • правила общения от наставника («клиента не перебивать», «не повторять за клиентом»);
 *  • и всё остальное: болтовня, личное, мат, ссылки на созвоны, стикеры.
 *
 * Каждое сообщение получает вид (`lineKind`), в базу попадает только рабочее. Личные данные
 * скрываются (`maskPersonal` + имена в приветствии), ругательства и личные темы не сохраняются
 * никогда: помощник не должен подсказывать их новичку.
 */

import { maskPersonal, clip, words } from './novice-text.js';
import { classifyText } from '../client-analytics-text.js';
import { expandSlang } from './novice-slang.js';

const B = '(?<![\\p{L}\\d])';
const E = '(?![\\p{L}\\d])';
const rx = (src, flags = 'iu') => new RegExp(src, flags);

/** Ругательства и грубые слова (по началу слова). */
export const PROFANITY_RE = rx(
    `${B}(?:бля|бляд|сук(?:а|и|у|ой|ин\\p{L}*)${E}|(?:до|на|по|ни|за|от|с|при|об)?ху[йеёяи]|нахуй|нихуя|пизд|ебан|ебат|ебал|ебл|ебу|ебн|ёб|йоб|за[её]б|у[её]б|въеб|на[её]б|от[ъь]?[её]б|вы[её]б|по[её]б|ахуе|охуе|мудак|мудил|мудо|жоп|говн|гандон|шлюх|дерьм|залуп|долбо[её]б|дебил|идиот|хули${E}|хер${E}|нах${E}|нахер|похер|сран|тупая${E}|тупой${E}|тупые${E}|дура${E}|дурак|доеб|доёб|ебуч|херн|хрен)`,
);

/** Личное и бытовое — такие сообщения в базу не попадают. */
const PERSONAL_RE = rx(
    `${B}(?:мам[ауеыо]?${E}|маман|мать${E}|папа|отец|жен[аеуы]${E}|муж${E}|сын|дочь|ребен|детей|детк|больниц|врач|сердц|давлен|инсульт|таблет|температур|болею|заболел|обед|перерыв|покур|курить|пиво|выпить|выходн|отпуск|спать|выспал|устал|домой|такси|погод|кофе|чай${E}|покушать|поесть|еда${E}|кушать|люблю|скучн|грустн|настроени|дискорд|дис${E}|дисе${E}|телемост|созвон|дота|игр[аы]|болеешь|болел|болит|усн|сплю|выгоран|собес|мем[ыа]?${E}|войн[аеуы])`,
);

const LAUGH_RE = rx(`(?:${B}(?:а?х[ах]{3,}|хе-?хе|лол|кек|ору|ржу)${E})|\\){2,}|[😂🤣😭🤨😅🙈]`);

/** Разговорные слова и обращение на «ты». */
const INFORMAL_RE = rx(
    `${B}(?:ты|тебя|тебе|тобой|твой|твоя|твое|твоё|твои|ща|щас|чё|чо|ваще|прост|норм|ок|окей|лан|ага|угу|кароч|короче|крч|кста|блин|капец|жесть|трабл\\p{L}*|чел|сорян|спс|пж|плз|мб|типо|всм|го${E}|давай|подключайся|переводи|спроси|скажи|чекни|напиши|прочитай|залетай|подходи|иди|кидай|скинь|глянь|выспрашивай|уточни|посмотри|смотри|че|ну|вроде|делай|продолжай)${E}`,
);

/** Вежливое обращение к клиенту на «Вы» и служебные обороты. */
const FORMAL_RE = rx(
    `${B}(?:вы|вас|вам|вами|ваш\\p{L}*|пожалуйста|ожидайте|уточните|подскажите|здравствуйте|благодарю|извините|(?:проверю|подскажу|направлю|сформирую|уточню|перезвоню|вижу|могу|предлагаю|рекомендую|необходимо))${E}`,
);

/** Реплика коллеге, а не клиенту: «А я им …», «У меня вопрос …», «Для интереса …». */
const CHATTY_START_RE = /^(?:а|ну|так|вот|кстати|кста)\s|у меня вопрос|для интереса|^вопрос:/iu;

/** Служебные обороты, которые и без темы — образец речи («Ожидайте, пожалуйста»). */
const SERVICE_RE = rx(
    `${B}(?:пожалуйста|ожидайте|здравствуйте|благодарю|спасибо за ожидание|извините за ожидание|приношу извинения|оставайтесь на линии)${E}`,
);

/** Признаки рабочего содержания помимо словаря тем. */
const WORK_RE = rx(
    `${B}(?:клиент|заявлен|заяв[ауы]${E}|обращени|карт\\p{L}* (?:обращ|организ|клиент|физ)|лини[яиюей]|тп ?2|втор\\p{L}* лини|перевод|перевед|ожидайте|удален|удалённ|рудеск|анидеск|энидеск|ассистент|программ|баз[аеуы]${E}|сервис|оператор|учетн|учётн|абонент|инн|кпп|огрн|код|документ|отч[её]т|направлени|сертиф|серт|лиценз|подпис|токен|пин-?код|рутокен|кэш|обновл|платформ|настройк|автонастро|сервер|почт|ящик|письм|запрос|квитанц|протокол|ошибк|файл|выгруз|загруз|галк|поле${E}|кнопк|вкладк|отправ|скзи|криптопро|егрюл|ифнс|налогов|фсс|сфр|пфр|сэдо|мчд|эдо|1с|зуп|бп${E}|упп|кт${E}|регламент|алгоритм|хелпер|инструкц)`,
);

/** Правило общения от наставника. */
const RULE_RE = rx(
    `${B}(?:не (?:надо|нужно|стоит|обязательно|говори|повторя|перебива)|нельзя|никогда не|запомни|важно${E}|обязательно (?:спрос|уточн|говор|предупред)|перебива|пауз[аыу]${E}|повторять|алёка|алека|слов[ао]-паразит|следует|рекомендуется|можно говорить|говорить следующее)`,
);

/** Отметка наставника при разборе звонка: «Угу ❌ [ошибка]». */
const MARK_RE = /❌|✅|\[(?:крит\p{L}*\s+)?ошибка\]/iu;
/** Объявления смены: «#Важное #СФР …» — памятка с датой, а не правило. */
const NOTICE_RE = /(?:^|\s)#(?:важное|горячее|объявление|сфр|фнс|пфр|фсс)/iu;
/** Отметка о целой ситуации, а не о слове: «Нет фразы …», «Не проведена идентификация». */
const SENTENCE_MARK_RE = /^(?:(?:нет|не)\s|отсутству|перебива|длительн|дики)/iu;
const BANNED_RE = /^\s*([^❌✅\n]{1,60}?)\s*❌\s*(?:\[\s*(крит\p{L}*\s+)?ошибка\s*\])?\s*$/iu;

const QUESTION_RE = rx(
    `\\?|${B}(?:что (?:сказать|ответить|делать|выбрать|смотреть|спросить|значит)|как (?:быть|сделать|ответить|проверить|понять)|куда|где|почему|зачем|можно ли|нужно ли|какой|какая|какие|какую|подскажи)${E}`,
);

const URL_RE = /https?:\/\/\S+|www\.\S+/gi;

/** Ругательства в тексте. */
export const isProfane = (text) => PROFANITY_RE.test(String(text ?? ''));

/** Есть ли рабочее содержание (темы обращений или служебные слова). */
export function hasWorkContent(text) {
    const s = String(text ?? '');
    if (WORK_RE.test(s)) return true;
    return classifyText(expandSlang(s)).topics.length > 0;
}

/**
 * Вид сообщения рабочего чата.
 * @returns {'client'|'rule'|'work'|'noise'}
 *   client — фраза для клиента (на «Вы», без разговорных слов);
 *   rule   — правило общения от наставника;
 *   work   — рабочий вопрос, ответ или пояснение коллеге;
 *   noise  — всё остальное (не сохраняется).
 */
export function lineKind(text) {
    const s = String(text ?? '').trim();
    if (!s || isProfane(s)) return 'noise';
    const plain = s.replace(URL_RE, ' ');
    const w = words(plain).filter((x) => /\p{L}/u.test(x));
    if (w.length < 2) return 'noise';
    if (PERSONAL_RE.test(plain)) return 'noise';
    const informal = INFORMAL_RE.test(plain) || LAUGH_RE.test(plain) || CHATTY_START_RE.test(plain);
    const work = hasWorkContent(plain);
    if (MARK_RE.test(plain) && !NOTICE_RE.test(plain) && plain.length <= 400) return 'rule';
    if (
        !informal &&
        !NOTICE_RE.test(plain) &&
        RULE_RE.test(plain) &&
        /клиент|«|"|„/i.test(plain) &&
        plain.length >= 20 &&
        plain.length <= 400
    )
        return 'rule';
    if (!informal && FORMAL_RE.test(plain) && w.length >= 3 && (work || SERVICE_RE.test(plain)))
        return 'client';
    if (work && !LAUGH_RE.test(plain)) return 'work';
    return 'noise';
}

/** Частые имена (и разговорные формы): в рабочих чатах коллеги зовут друг друга по имени. */
const NAMES_A =
    'настя|анастасия|даша|дарья|лена|елена|катя|екатерина|маша|мария|оля|ольга|ира|ирина|таня|татьяна|юля|юлия|аня|анна|наташа|наталья|света|светлана|вика|виктория|полина|ксюша|ксения|алина|соня|софья|надя|галя|галина|валя|марина|кристина|карина|лиза|елизавета|саша|дима|миша|серёжа|сережа|лёша|леша|ваня|паша|рома|вова|женя|коля|никита|илья|даня|данила|гоша|петя|костя|слава|толя|стас|влад|вероника|валерия|евгения|алёна|алена|дарина|ангелина|яна|милана|ульяна|диана|эльвира|людмила|лариса|нина|тамара|оксана|зоя|жанна|вера|люба|регина|альбина|снежана|василиса|арина|варвара|кира|майя|ева|злата|олеся|инна|лилия|маргарита|рита|валентина|алла|лида|кристя|ника|настёна|леся|вася|гриша|тёма|лёва|лева'.split(
        '|',
    );
const NAMES_C =
    'глеб|егор|данил|денис|антон|олег|игорь|кирилл|артём|артем|максим|алексей|андрей|дмитрий|сергей|михаил|иван|павел|роман|владимир|евгений|николай|александр|вадим|виталий|ярослав|тимур|руслан|арсений|матвей|степан|фёдор|федор|георгий|константин|станислав|вячеслав|анатолий|юрий|леонид'.split(
        '|',
    );

function nameForms() {
    const out = new Set();
    for (const n of NAMES_A) {
        const stem = n.slice(0, -1);
        // Окончания: «Юля — Юли, Юлей», «Даша — Даши, Дашу, Дашей», «Вероника — Вероники, Вероникой».
        const ends = /[яь]$/.test(n)
            ? ['я', 'и', 'е', 'ю', 'ей']
            : /[гкх]$/.test(stem)
              ? ['а', 'и', 'е', 'у', 'ой']
              : /[жшчщ]$/.test(stem)
                ? ['а', 'и', 'е', 'у', 'ей', 'ой']
                : ['а', 'ы', 'е', 'у', 'ой'];
        for (const e of ends) out.add(stem + e);
        out.add(n);
    }
    for (const n of NAMES_C) {
        if (/(?:ий|ей|ай)$/.test(n)) {
            const stem = n.slice(0, -1);
            for (const e of ['й', 'я', 'ю', 'ем', 'е']) out.add(stem + e);
        } else for (const e of ['', 'а', 'у', 'ом', 'е']) out.add(n + e);
    }
    // Разговорные обращения: «Насть», «Нась», «Дань», «Саш».
    for (const v of ['нась', 'насть', 'дань', 'саш', 'маш', 'наташ', 'серёж', 'лёш', 'юль', 'тань'])
        out.add(v);
    return [...out].filter((x) => x.length >= 3).sort((a, b) => b.length - a.length);
}

const NAME_RE = new RegExp(`${B}(?:${nameForms().join('|')})${E}`, 'giu');

/** Имена сотрудников (в приветствии, подписи и в разговоре) заменяются на {имя}. */
export function maskNames(text) {
    return (
        String(text ?? '')
            .replace(/(Отч[её]тност[ьи],?\s+)([А-ЯЁ][а-яё]{2,15})(\s*,)/g, '$1{имя}$3')
            // Имя после «меня зовут» — только с заглавной («с вами разговаривали» не трогается).
            .replace(
                /((?:[Мм]еня зовут|[Сс] вами|[Нн]а связи)\s+)([А-ЯЁ][а-яё]{2,15})(?![а-яё])/g,
                '$1{имя}',
            )
            .replace(NAME_RE, '{имя}')
    );
}

const clean = (text, max = 1200) =>
    clip(maskNames(maskPersonal(text, { inn: true })).replace(/(^|\s)@[\w.]{3,}/g, '$1'), max);

/** Ссылки на созвоны и внутренние трекеры: такие строки не нужны в памятке. */
const stripLinks = (text) =>
    String(text ?? '')
        .replace(URL_RE, (u) => (/telemost|zoom|discord|meet\.|anydesk|t\.me\//i.test(u) ? '' : u))
        .replace(/[ \t]{2,}/g, ' ')
        .trim();

/**
 * Вид переписки: рабочий чат сотрудников или переписка с клиентами.
 * В рабочем чате много обращений на «ты», разговорных слов и смеха у нескольких участников.
 * @param {import('./novice-dialogs.js').Chat[]} chats
 * @returns {'staff'|'clients'}
 */
export function detectChatKind(chats) {
    const per = new Map();
    for (const c of chats) {
        for (const m of c.messages) {
            let p = per.get(m.fromId);
            if (!p) per.set(m.fromId, (p = { n: 0, informal: 0 }));
            p.n++;
            if (INFORMAL_RE.test(m.text) || LAUGH_RE.test(m.text) || isProfane(m.text))
                p.informal++;
        }
    }
    const active = [...per.values()].filter((p) => p.n >= 3);
    const informalPeople = active.filter((p) => p.informal / p.n >= 0.12).length;
    return active.length >= 2 && informalPeople >= 2 ? 'staff' : 'clients';
}

/**
 * Годится ли длинное сообщение в памятку: без болтовни в начале и почти без разговорных
 * слов («Ой, надо будет потом…», «Короче, клиент …» — это пересказ, а не инструкция).
 */
function isMemoLike(text) {
    const s = String(text);
    if (CHATTY_START_RE.test(s) || /^(?:ой|короче|кароч|блин|бля|хм+|ахах)/iu.test(s)) return false;
    const informal = s.match(new RegExp(INFORMAL_RE.source, 'giu'))?.length || 0;
    return informal <= Math.max(1, Math.floor(words(s).length / 80));
}

const PAIR_WINDOW_MS = 15 * 60 * 1000;
/** Вопрос о собеседнике, а не о работе. */
const PERSONAL_Q_RE = rx(`${B}(?:ты|тебя|тебе|тобой|вы с|у тебя)${E}|протокол встречи`);
const MIN_TIP_CHARS = 140;

/**
 * Рабочий чат → пары «вопрос коллеги → ответ», фразы для клиента, памятки и правила.
 * @param {import('./novice-dialogs.js').Chat[]} chats
 * @param {{ mentorIds?: string[], onlyMentors?: boolean }} [opts] mentorIds — наставники (их
 *        ответы помечаются); onlyMentors — фразы, правила и памятки только наставника
 */
export function mineStaffChats(chats, opts = {}) {
    const mentors = new Set(opts.mentorIds || []);
    // onlyMentors — брать фразы, правила и памятки только у наставника (эталон для встроенных
    // знаний); иначе фразы для клиента берутся у всех сотрудников чата.
    const own = (m) => !opts.onlyMentors || mentors.has(m.fromId);
    const pairs = [];
    const replies = [];
    const tips = [];
    const rules = [];
    /** @type {Map<string, {phrase:string, count:number, crit:boolean}>} */
    const banned = new Map();
    const kinds = { client: 0, rule: 0, work: 0, noise: 0 };
    const seen = { pair: new Set(), reply: new Set(), tip: new Set(), rule: new Set() };
    const once = (set, key) => (set.has(key) ? false : (set.add(key), true));

    for (const chat of chats) {
        const msgs = chat.messages;
        const kindOf = msgs.map((m) => lineKind(m.text));
        const byId = new Map();
        msgs.forEach((m, i) => m.id != null && byId.set(String(m.id), i));
        // Ответы через «Ответить» в Telegram: индекс вопроса → индексы ответов.
        const repliesTo = new Map();
        msgs.forEach((m, i) => {
            if (m.replyTo == null) return;
            const qi = byId.get(String(m.replyTo));
            if (qi == null || msgs[qi].fromId === m.fromId) return;
            if (!repliesTo.has(qi)) repliesTo.set(qi, []);
            repliesTo.get(qi).push(i);
        });

        msgs.forEach((m, i) => {
            const kind = kindOf[i];
            kinds[kind]++;
            const text = stripLinks(m.text);
            if (kind === 'noise' && !(NOTICE_RE.test(text) && !isProfane(text))) return;
            if (kind === 'client' && own(m)) {
                const t = clean(text);
                if (t.length >= 8 && once(seen.reply, t.toLowerCase())) replies.push(t);
            }
            if (kind === 'rule' && own(m)) {
                const mark = BANNED_RE.exec(text);
                const phrase = mark?.[1]?.replace(/["«»„“]/g, '').trim();
                if (
                    phrase &&
                    phrase.replace(/[^\p{L}]/gu, '').length >= 2 &&
                    words(phrase).length <= 4 &&
                    !SENTENCE_MARK_RE.test(phrase)
                ) {
                    const key = phrase.toLowerCase().replace(/ё/g, 'е');
                    const cur = banned.get(key);
                    if (cur) cur.count++;
                    else
                        banned.set(key, {
                            phrase,
                            count: 1,
                            crit: Boolean(mark[2]),
                            // «ДоговОре» — отметка об ударении, а не о слове.
                            stress: /\p{Ll}\p{Lu}/u.test(phrase),
                        });
                } else if (
                    own(m) &&
                    (mentors.has(m.fromId) || MARK_RE.test(text)) &&
                    !NOTICE_RE.test(text) &&
                    words(text).length >= 2
                ) {
                    const t = clean(
                        text.replace(/\s*\[\s*(крит\p{L}*\s+)?ошибка\s*\]/giu, ''),
                        300,
                    );
                    if (!/\{ИНН\}|\{телефон\}/.test(t) && once(seen.rule, t.toLowerCase()))
                        rules.push(t);
                }
            }
            const notice = NOTICE_RE.test(text);
            if (
                (kind === 'work' || kind === 'client' || notice) &&
                !isProfane(text) &&
                text.length >= (notice ? 60 : MIN_TIP_CHARS) &&
                (notice || isMemoLike(text)) &&
                own(m)
            ) {
                const t = clean(text, 2000);
                if (once(seen.tip, t.slice(0, 160).toLowerCase()))
                    tips.push({
                        text: t,
                        date: m.date || 0,
                        mentor: mentors.has(m.fromId),
                        notice,
                    });
            }
            // Вопрос коллеги: рабочий, с вопросом, не меньше четырёх слов и не о собеседнике
            // («А ты че уже на линии?»).
            if (kind !== 'work' || !QUESTION_RE.test(text) || words(text).length < 4) return;
            if (PERSONAL_Q_RE.test(text)) return;
            let answerIdx = repliesTo.get(i) || [];
            if (!answerIdx.length) {
                // Без «Ответить»: следующие сообщения другого участника в течение 15 минут.
                for (let j = i + 1; j < msgs.length && j <= i + 8; j++) {
                    if (msgs[j].date && m.date && msgs[j].date - m.date > PAIR_WINDOW_MS) break;
                    if (msgs[j].fromId === m.fromId) {
                        if (answerIdx.length) break;
                        continue;
                    }
                    if (msgs[j].replyTo != null && String(msgs[j].replyTo) !== String(m.id)) break;
                    answerIdx.push(j);
                    if (answerIdx.length >= 3) break;
                }
                // Ответ одним участником подряд.
                const who = answerIdx.length ? msgs[answerIdx[0]].fromId : null;
                answerIdx = answerIdx.filter((j) => msgs[j].fromId === who);
            }
            // Встречный вопрос («Ты про заяву?») — не ответ.
            // Отвечает наставник (если он указан): ответы коллег-новичков проверка показала
            // ненадёжными — пересказы, встречные вопросы, личное.
            const good = answerIdx.filter(
                (j) =>
                    kindOf[j] !== 'noise' &&
                    (!mentors.size || mentors.has(msgs[j].fromId)) &&
                    !/\?\s*\)?\s*$/.test(msgs[j].text.trim()),
            );
            if (!good.length) return;
            const answer = clean(good.map((j) => stripLinks(msgs[j].text)).join('\n'));
            const question = clean(text);
            if (words(answer).length < 3 || question.length < 8) return;
            if (!once(seen.pair, `${question}\u0001${answer}`.toLowerCase())) return;
            pairs.push({
                q: question,
                a: answer,
                date: msgs[good[0]].date || m.date || 0,
                src: mentors.has(msgs[good[0]].fromId) ? 'mentor' : 'staff',
            });
        });
    }
    const total = Object.values(kinds).reduce((a, b) => a + b, 0);
    return {
        pairs,
        replies,
        tips,
        rules,
        banned: [...banned.values()].sort((a, b) => b.count - a.count),
        stats: {
            chats: chats.length,
            kind: 'staff',
            messages: total,
            kinds,
            pairs: pairs.length,
            clientMessages: 0,
            operatorMessages: total,
        },
    };
}
