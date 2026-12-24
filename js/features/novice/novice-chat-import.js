'use strict';

/**
 * Разбор и обучение на переписках — общий код для фонового потока (novice-chat-worker.js)
 * и запасного пути в основном потоке. Сотни тысяч сообщений разбираются секунды: в основном
 * потоке это подвешивало приложение без всякой индикации, поэтому по умолчанию работа идёт в
 * Web Worker, а интерфейс показывает шаги и прогресс.
 *
 * Обезличивание: в выученное не попадают имена участников, даты и названия чатов.
 */

import { formatBytes } from '../../utils/format.js';
import { parseChatExport, guessOperator, detectChatKind, buildCorpus } from './novice-dialogs.js';
import { minePhones } from './novice-routing.js';
import { chatFacts } from './novice-chat-meaning.js';

/**
 * Прочитать и разобрать файлы выгрузки.
 * @param {Array<File|{name:string, text:()=>Promise<string>}>} files
 * @param {(p:{step:string, done:number, total:number, detail?:string}) => void} [onProgress]
 * @returns {Promise<{chats:Array, kind:'clients'|'staff', messages:number, failed:string[]}>}
 */
export async function parseChatFiles(files, onProgress = () => {}) {
    const chats = [];
    const failed = [];
    let i = 0;
    for (const f of files) {
        i++;
        const mb = f.size ? ` (${formatBytes(f.size)})` : '';
        onProgress({ step: 'read', done: i - 1, total: files.length, detail: `${f.name}${mb}` });
        try {
            const text = await f.text();
            onProgress({ step: 'parse', done: i - 1, total: files.length, detail: f.name });
            chats.push(...parseChatExport(f.name, text));
        } catch {
            failed.push(f.name);
        }
    }
    const messages = chats.reduce((n, c) => n + (c.messages?.length || 0), 0);
    onProgress({ step: 'parse', done: files.length, total: files.length });
    return { chats, kind: chats.length ? detectChatKind(chats) : 'clients', messages, failed };
}

/**
 * Выучить корпус из разобранных чатов (обезличенный).
 * @param {Array} chats
 * @param {'clients'|'staff'} kind
 */
export function learnChats(chats, kind, onProgress = () => {}) {
    onProgress({ step: 'mine', done: 0, total: 1 });
    // Без выбора людей: в переписке с клиентами сторона сотрудника определяется сама,
    // в рабочем чате все сообщения равноправны.
    const corpus = buildCorpus(chats, {
        kind,
        operatorIds: kind === 'staff' ? [] : [guessOperator(chats)],
    });
    for (const list of [corpus.pairs || [], corpus.tips || []])
        for (const x of list) {
            delete x.date;
            delete x.mentor;
        }
    // Смысл всех рабочих сообщений: «если …, то …», «ошибка из-за …», «помогло …».
    onProgress({ step: 'meaning', done: 0, total: 1 });
    corpus.facts = chatFacts(chats);
    onProgress({ step: 'phones', done: 0, total: 1 });
    // Номера поддержек рядом с названиями продуктов — для «Куда направить».
    // Мобильные (8-9xx) пропускаются — это личные номера.
    corpus.phones = minePhones(
        chats.flatMap((c) => (c.messages || []).map((m) => m.text || '')),
    ).filter((x) => !/^89/.test(x.phone));
    onProgress({ step: 'mine', done: 1, total: 1 });
    return corpus;
}
