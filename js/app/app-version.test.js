/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { APP_VERSION, formatAppVersion, renderAppVersionLabel } from './app-version.js';
import { ASSET_QUERY_VERSION } from '../constants-pwa.js';

describe('app-version', () => {
    it('форматирует версию сборки в дату и время', () => {
        expect(formatAppVersion('20261210-1801', { timeZone: 'UTC' })).toEqual({
            label: '10.12.2026 18:01',
            raw: '20261210-1801',
        });
        // время сборки — UTC, показывается в местном поясе
        expect(formatAppVersion('20261210-2230', { timeZone: 'Europe/Moscow' }).label).toBe(
            '11.12.2026 01:30',
        );
        expect(formatAppVersion('abc').label).toBe('abc');
    });

    it('надпись в настройках — текущая версия активов', () => {
        document.body.innerHTML = '<span id="appVersionLabel"></span>';
        renderAppVersionLabel();
        const el = document.getElementById('appVersionLabel');
        expect(el.dataset.version).toBe(ASSET_QUERY_VERSION);
        expect(el.dataset.release).toBe(APP_VERSION);
        expect(el.textContent).toBe(
            `Версия ${APP_VERSION} · сборка ${formatAppVersion(ASSET_QUERY_VERSION).label}`,
        );
    });
});
