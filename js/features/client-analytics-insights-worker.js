'use strict';

/** Воркер аналитики раздела «База клиентов»: тяжёлый расчёт вне основного потока. */
import { computeInsights, comparePeriods } from './client-analytics-insights.js';

self.onmessage = (e) => {
    const { records, opts, kind, A, B } = e.data || {};
    try {
        if (kind === 'compare') {
            self.postMessage({ type: 'done', result: comparePeriods(records || [], A, B, opts || {}) });
            return;
        }
        const result = computeInsights(records || [], {
            ...(opts || {}),
            onProgress: (phase, pct) => self.postMessage({ type: 'progress', phase, pct }),
        });
        self.postMessage({ type: 'done', result });
    } catch (err) {
        self.postMessage({ type: 'error', message: String((err && err.stack) || err) });
    }
};
