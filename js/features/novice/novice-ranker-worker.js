'use strict';

/**
 * Фоновый поток обучения порядка выдачи (novice-reranker.js): подбор весов по сетке скоростей
 * и регуляризаций — несколько секунд чистых вычислений, которые раньше останавливали интерфейс.
 * Протокол: { op:'fit', groups, base, opts } → { type:'fitted', result };
 *           opts.prior — веса из профиля обучения (novice-profile.js);
 *           ошибка — { type:'error', message }.
 */

import { fitRanker } from './novice-reranker.js';

self.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.op !== 'fit') return;
    try {
        self.postMessage({ type: 'fitted', result: fitRanker(msg.groups, msg.base, msg.opts) });
    } catch (err) {
        self.postMessage({ type: 'error', message: String(err?.message || err) });
    }
};
