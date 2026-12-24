'use strict';

/** Воркер разбора .txt раздела «База клиентов»: тяжёлый разбор вне основного потока. */
import { parseTxtIntoRecords } from './client-analytics-parse.js';

self.onmessage = (e) => {
    const { text, fileName } = e.data || {};
    try {
        self.postMessage({ type: 'done', rows: parseTxtIntoRecords(String(text || ''), fileName) });
    } catch (err) {
        self.postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
};
