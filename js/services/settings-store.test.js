/** @vitest-environment jsdom */
'use strict';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    clearOwnStorage,
    onSettingRestored,
    readJsonSetting,
    readNumberSetting,
    readSetting,
    removeSettingsByPrefix,
    restoreSettingsSnapshot,
    takeSettingsSnapshot,
    writeJsonSetting,
    writeSession,
    writeSetting,
} from './settings-store.js';
import { LOCAL_ENTRIES } from './settings-registry.js';

const FONTS = 'copilot.fonts.v1';
const quota = () => new DOMException('full', 'QuotaExceededError');

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('чтение и запись', () => {
    it('повреждённая или пустая запись даёт запасное значение', () => {
        localStorage.setItem(FONTS, '{битый');
        expect(readJsonSetting(FONTS, { a: 1 })).toEqual({ a: 1 });
        expect(readJsonSetting('copilot.themeSchedule.v1')).toBeNull();
        localStorage.setItem('copilot1co:gdocs-last-success', 'abc');
        expect(readNumberSetting('copilot1co:gdocs-last-success')).toBeNull();
        expect(readNumberSetting('copilot1co:gdocs-failed-sessions')).toBeNull();
    });

    it('null удаляет запись', () => {
        writeSetting('novice.builtInNeural', 'off');
        expect(writeSetting('novice.builtInNeural', null)).toBe(true);
        expect(readSetting('novice.builtInNeural')).toBeNull();
    });

    it('запрещённое хранилище не роняет приложение', () => {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw quota();
        });
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('denied');
        });
        expect(writeSetting('lastActiveTabCopilot1CO', 'main')).toBe(false);
        expect(readSetting('lastActiveTabCopilot1CO')).toBeNull();
    });

    it('места нет — освобождает его за счёт кэша, а не черновиков', () => {
        localStorage.setItem('copilot1co:gdoc-cache:doc', 'x'.repeat(100));
        localStorage.setItem('copilot_client_notes_pending_v1', 'черновик');
        const original = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (k, v) {
            if (this.getItem('copilot1co:gdoc-cache:doc')) throw quota();
            original.call(this, k, v);
        });
        expect(writeJsonSetting(FONTS, { scale: 110 })).toBe(true);
        expect(readJsonSetting(FONTS)).toEqual({ scale: 110 });
        expect(readSetting('copilot_client_notes_pending_v1')).toBe('черновик');
    });

    it('новый кэш не вытесняет прежний', () => {
        localStorage.setItem('copilot1co:gdoc-cache:a', '1');
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw quota();
        });
        expect(writeSetting('copilot1co:gdoc-cache:b', '2')).toBe(false);
        expect(readSetting('copilot1co:gdoc-cache:a')).toBe('1');
    });
});

describe('резервная копия', () => {
    it('в копию идут только настройки: ни PIN, ни заметки, ни история', () => {
        for (const key of Object.keys(LOCAL_ENTRIES)) localStorage.setItem(key, '{"enabled":true}');
        const { items } = takeSettingsSnapshot();
        const settings = Object.keys(LOCAL_ENTRIES).filter((k) => LOCAL_ENTRIES[k].kind === 'setting');
        expect(Object.keys(items).sort()).toEqual(settings.sort());
        for (const key of ['copilot.lock.v1', 'clientData', 'copilot.searchHistory.v1'])
            expect(items).not.toHaveProperty([key]);
    });

    it('восстанавливает значения, возвращает обычные и сообщает об изменениях', () => {
        writeJsonSetting(FONTS, { scale: 120 });
        const snapshot = JSON.parse(JSON.stringify(takeSettingsSnapshot()));
        writeJsonSetting(FONTS, { scale: 90 });
        writeSetting('novice.builtInNeural', 'off');
        const onFonts = vi.fn();
        const onTheme = vi.fn();
        const stop = [
            onSettingRestored(FONTS, onFonts),
            onSettingRestored('copilot.themeSchedule.v1', onTheme),
        ];
        expect(restoreSettingsSnapshot(snapshot).sort()).toEqual([FONTS, 'novice.builtInNeural']);
        expect(readJsonSetting(FONTS)).toEqual({ scale: 120 });
        expect(readSetting('novice.builtInNeural')).toBeNull();
        expect(onFonts).toHaveBeenCalledTimes(1);
        expect(onTheme).not.toHaveBeenCalled();
        stop.forEach((fn) => fn());
    });

    it('старая копия без настроек ничего не меняет', () => {
        writeJsonSetting(FONTS, { scale: 120 });
        for (const bad of [undefined, null, {}, { items: [] }, { items: 'x' }])
            expect(restoreSettingsSnapshot(bad)).toEqual([]);
        expect(readJsonSetting(FONTS)).toEqual({ scale: 120 });
    });

    it('чужие ключи и неподходящие значения из файла пропускаются', () => {
        writeJsonSetting(FONTS, { scale: 120 });
        restoreSettingsSnapshot({
            items: { 'copilot.lock.v1': '{}', evil: '1', [FONTS]: '{битый', copilotSearchScopeV1: 5 },
        });
        expect(readSetting('copilot.lock.v1')).toBeNull();
        expect(readSetting('evil')).toBeNull();
        expect(readSetting('copilotSearchScopeV1')).toBeNull();
        expect(readJsonSetting(FONTS)).toEqual({ scale: 120 });
    });

    it('«Что нового»: переносится выбор, а не список показанных версий', () => {
        const key = 'copilot.whatsNew.v1';
        writeJsonSetting(key, { enabled: false, lastSeen: '1.0.0' });
        const snapshot = takeSettingsSnapshot();
        writeJsonSetting(key, { enabled: true, lastSeen: '9.9.9' });
        restoreSettingsSnapshot(snapshot);
        expect(readJsonSetting(key)).toEqual({ enabled: false, lastSeen: '9.9.9' });
    });
});

describe('очистка', () => {
    it('удаляет все свои записи, включая начатый тест, и не трогает чужие', () => {
        const keys = [
            ...Object.keys(LOCAL_ENTRIES),
            'trainingQuiz.v1.module',
            'copilot1co:gdoc-cache:doc',
            'uiSettingsModalOrder',
        ];
        keys.forEach((k) => localStorage.setItem(k, '1'));
        localStorage.setItem('other-app', 'чужое');
        writeSession('ac.studio.pane', 'look');
        sessionStorage.setItem('other', '1');
        clearOwnStorage();
        expect(Object.keys(localStorage)).toEqual(['other-app']);
        expect(Object.keys(sessionStorage)).toEqual(['other']);
    });

    it('по началу ключа — только подходящие', () => {
        localStorage.setItem('Copilot1CO_entityHistMirror_v1_a', '1');
        localStorage.setItem(FONTS, '{}');
        expect(removeSettingsByPrefix('Copilot1CO_entityHistMirror_v1_')).toBe(1);
        expect(readSetting(FONTS)).toBe('{}');
    });
});
