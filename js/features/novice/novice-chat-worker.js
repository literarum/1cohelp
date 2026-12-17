'use strict';

/**
 * Фоновый поток разбора переписок: интерфейс не замирает на больших выгрузках.
 * Протокол: { op:'parse', files } → { type:'parsed', kind, chats, messages, failed };
 *           { op:'learn', kind } → { type:'learned', corpus } (чаты остаются в потоке);
 *           по ходу — { type:'progress', step, done, total, detail }; ошибка — { type:'error' }.
 */

import { parseChatFiles, learnChats } from './novice-chat-import.js';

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
            chats = [];
            self.postMessage({ type: 'learned', corpus });
        }
    } catch (err) {
        self.postMessage({ type: 'error', message: String(err?.message || err) });
    }
};
