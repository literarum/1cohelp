'use strict';

/**
 * Фоновый поток глубокого обучения (novice-deep.js): сотни тысяч сообщений обрабатываются,
 * не задерживая интерфейс.
 * Протокол: { op:'train', store, chat, base, pairs, meta } → по ходу { type:'progress', step,
 *           done, total, detail } → { type:'trained', model }; ошибка — { type:'error', message }.
 */

import { trainFromStore } from './novice-deep.js';

self.onmessage = async (e) => {
    const msg = e.data || {};
    if (msg.op !== 'train') return;
    try {
        const model = await trainFromStore(msg, {
            onProgress: (p) => self.postMessage({ type: 'progress', ...p }),
        });
        self.postMessage({ type: 'trained', model });
    } catch (err) {
        self.postMessage({ type: 'error', message: String(err?.message || err) });
    }
};
