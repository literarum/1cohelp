/** @vitest-environment jsdom */
'use strict';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { initBackgroundStatusHUD, BG_HUD_MAIN_HEADINGS } from './background-status-hud.js';

describe('background-status-hud', () => {
    let hud;

    beforeEach(() => {
        document.body.innerHTML = '';
        const old = document.getElementById('bg-status-hud-styles');
        if (old) old.remove();
        hud = initBackgroundStatusHUD();
    });

    afterEach(() => {
        document.getElementById('bg-status-hud')?.remove();
        document.getElementById('bg-status-hud-styles')?.remove();
    });

    it('BG_HUD_MAIN_HEADINGS.initComplete — ожидаемая подпись после инициализации', () => {
        expect(BG_HUD_MAIN_HEADINGS.initComplete).toBe('Готово к работе');
        expect(BG_HUD_MAIN_HEADINGS.initializing).toBe('Завершаю загрузку…');
        expect(BG_HUD_MAIN_HEADINGS.problems).toBe('Обнаружены проблемы');
    });

    it('после завершения задач заголовок — «Готово к работе»', () => {
        hud.startTask('t1', 'Test', { total: 1 });
        hud.updateTask('t1', 1, 1);
        hud.finishTask('t1', true);
        const el = document.getElementById('bg-hud-main-heading');
        expect(el).toBeTruthy();
        expect(el.textContent).toBe(BG_HUD_MAIN_HEADINGS.initComplete);
    });

    it('фоновая диагностика не показывает строку, пока не найдёт ошибку', () => {
        hud.startTask('background-tests', 'Фоновая диагностика', { quiet: true });
        const root = document.getElementById('bg-status-hud');
        expect(root.style.display).toBe('none');
        hud.finishTask('background-tests', true);
        hud.setDiagnostics({ errors: [], checks: [{ title: 'Проверка', message: 'ок' }] });
        expect(root.style.display).toBe('none');
        hud.setDiagnostics({ errors: [{ title: 'База', message: 'нет хранилища' }] });
        expect(root.style.display).toBe('');
        expect(root.classList.contains('is-problem')).toBe(true);
    });

    it('после загрузки без ошибок строка уходит сама, крестик убирает её насовсем', async () => {
        const root = () => document.getElementById('bg-status-hud');
        hud.startTask('app-init', 'App', { total: 1 });
        hud.finishTask('app-init', true);
        expect(root().classList.contains('is-problem')).toBe(false);
        await vi.waitFor(() => expect(root().style.display).toBe('none'), { timeout: 6000 });
        hud.setDiagnostics({ errors: [{ title: 'База', message: 'нет хранилища' }] });
        expect(root().style.display).toBe('');
        document.getElementById('bg-hud-close').click();
        await vi.waitFor(() => expect(root().style.display).toBe('none'), { timeout: 2000 });
        hud.setWatchdogStatus({ severity: 'error', statusText: 'Сбой' });
        expect(root().style.display).toBe('none');
    }, 10000);

    it('инжектированные стили ограничивают ширину HUD', () => {
        hud.startTask('t1', 'Test', { total: 1 });
        const root = document.getElementById('bg-status-hud');
        expect(root).toBeTruthy();
        const sheet = document.getElementById('bg-status-hud-styles');
        expect(sheet?.textContent).toMatch(/min\(34\.375rem/);
    });

    it('при неуспешном app-init заголовок — «Обнаружены проблемы», а не «Готово к работе»', () => {
        hud.startTask('app-init', 'App', { total: 100 });
        hud.finishTask('app-init', false);
        const el = document.getElementById('bg-hud-main-heading');
        expect(el?.textContent).toBe(BG_HUD_MAIN_HEADINGS.problems);
    });

    it('при ошибках инициализации не показывает OK и «Система в норме» после watchdog ok', () => {
        hud.startTask('app-init', 'App', { total: 1 });
        hud.finishTask('app-init', false);
        hud.setWatchdogStatus({
            severity: 'ok',
            statusText: 'Система в норме',
            running: false,
            lastRunAt: Date.now(),
        });
        const info = document.getElementById('bg-hud-watchdog-info');
        expect(info).toBeTruthy();
        expect(info.textContent).not.toContain('Система в норме');
        expect(info.textContent).toMatch(/Ошибка/);
        expect(info.textContent).toContain('Инициализация завершена с ошибками');
    });

    it('при ошибках диагностики (без сбоя app-init) не показывает OK и «Система в норме», если watchdog ещё ok', () => {
        hud.startTask('app-init', 'App', { total: 1 });
        hud.finishTask('app-init', true);
        hud.setWatchdogStatus({
            severity: 'ok',
            statusText: 'Система в норме',
            running: false,
            lastRunAt: Date.now(),
        });
        hud.setDiagnostics({
            errors: [
                {
                    title: 'Поверхность UI / DOM',
                    message: 'Отсутствуют 1 элемент(ов): noInnLink',
                    system: 'ui_surface',
                },
            ],
            warnings: [],
            checks: [],
            updatedAt: 'test',
        });
        const info = document.getElementById('bg-hud-watchdog-info');
        expect(info).toBeTruthy();
        expect(info.textContent).not.toContain('Система в норме');
        expect(info.textContent).toMatch(/Ошибка/);
        expect(info.textContent).toContain('Обнаружены ошибки самотестирования');
    });
});
