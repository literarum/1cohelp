'use strict';

/**
 * Версия приложения для людей. Источник — ASSET_QUERY_VERSION (обновляется `npm run bump`
 * при каждой доработке), поэтому надпись в настройках всегда совпадает с загруженными файлами.
 */

import { ASSET_QUERY_VERSION } from '../constants-pwa.js';

/**
 * Номер выпуска для людей — тот же, что у последней записи журнала изменений
 * (js/data/changelog.js); совпадение проверяет changelog.test.js.
 */
export const APP_VERSION = '4.26.0';

/**
 * '20261210-1801' (время сборки в UTC) → { label: дата и время в местном поясе, raw }.
 * @param {string} raw
 * @param {{ timeZone?: string }} [opts]
 */
export function formatAppVersion(raw = ASSET_QUERY_VERSION, opts = {}) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(String(raw || ''));
    if (!m) return { label: String(raw || '—'), raw: String(raw || '') };
    const [, y, mo, d, h, mi] = m.map(Number);
    const date = new Date(Date.UTC(y, mo - 1, d, h, mi));
    const parts = new Intl.DateTimeFormat('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value || '';
    return {
        label: `${get('day')}.${get('month')}.${get('year')} ${get('hour')}:${get('minute')}`,
        raw: String(raw),
    };
}

/** Заполняет надпись версии в окне «Настройки» (#appVersionLabel). */
export function renderAppVersionLabel(doc = typeof document !== 'undefined' ? document : null) {
    const el = doc?.getElementById('appVersionLabel');
    if (!el) return;
    const v = formatAppVersion();
    el.textContent = `Версия ${APP_VERSION} · сборка ${v.label}`;
    el.title = `Версия ${APP_VERSION}, сборка ${v.raw}`;
    el.dataset.version = v.raw;
    el.dataset.release = APP_VERSION;
}
