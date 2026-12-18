'use strict';

/**
 * Фоновый поток разбора переписок: интерфейс не замирает на больших выгрузках.
 * Протокол: { op:'parse', files } → { type:'parsed', kind, chats, messages, failed };
 *           { op:'learn', kind, store } → { type:'learned', corpus, deepCorpus } (чаты остаются в
 *           потоке; обезличенные тексты сообщений добавляются в корпус глубокого обучения);
 *           по ходу — { type:'progress', step, done, total, detail }; ошибка — { type:'error' }.
 */

import { parseChatFiles, learnChats } from './novice-chat-import.js';
import { addToCorpus, corpusFromChats } from './novice-deep.js';

let chats = [];
const progress = (p) => self.postMessage({ type: 'progress', ...p });

self.onmessage = async (e) => {
    const msg = e.data || {};
    try {
        if (msg.op === 'parse') {
            const r = await parseChatFiles(msg.files || [], progress);
            chats = r.chats;
            self.postMessage({
                type: 'parsed',
                kind: r.kind,
                chats: chats.length,
                messages: r.messages,
                failed: r.failed,
            });
        } else if (msg.op === 'learn') {
            const corpus = learnChats(chats, msg.kind, progress);
            let deepCorpus = null;
            try {
                deepCorpus = await addToCorpus(msg.store, corpusFromChats(chats));
            } catch {
                /* корпус не сохранился — помощник выучит эти чаты без глубокой модели */
            }
            chats = [];
            self.postMessage({ type: 'learned', corpus, deepCorpus });
        }
    } catch (err) {
        self.postMessage({ type: 'error', message: String(err?.message || err) });
    }
};
