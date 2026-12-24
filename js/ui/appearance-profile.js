'use strict';

/**
 * Перенос оформления файлом и полный сброс.
 *
 * Профиль = внешний вид из userPreferences (тема, цвета, скругления, плотность, фиксированная шапка)
 * + настройки шрифтов (localStorage) + картинка фона + «Мои образы». Импорт проходит строгую проверку схемы и санитизацию,
 * применение внутри студии меняет только предпросмотр до общей кнопки «Сохранить».
 *
 * Чистые функции (buildAppearanceProfile / parseAppearanceProfile) не зависят от DOM.
 */

import { sanitizeUserPreferences } from '../app/user-preferences-sanitize.js';
import { localFileTimestamp } from '../utils/datetime.js';
import { getBackgroundImagePreview } from '../features/background-image.js';
import { sanitizeFontSettings, FONT_DEFAULTS, loadFontSettings, saveFontSettings } from './font-settings.js';

export const PROFILE_FORMAT = 'copilot-appearance';
export const PROFILE_VERSION = 1;

/** Ключи userPreferences, входящие в профиль оформления. */
export const APPEARANCE_KEYS = [
    'theme',
    'primaryColor',
    'backgroundColor',
    'backgroundAnchor',
    'isBackgroundCustom',
    'customTextColor',
    'isTextCustom',
    'borderRadius',
    'contentDensity',
    'staticHeader',
    'motionMode',
    'surfaceMaterial',
    'glassMatte',
    'glassRefraction',
];

/** Файл может нести картинку фона (до 5 МБ, в base64 — на треть больше). */
const MAX_PROFILE_BYTES = 8 * 1024 * 1024;
const IMAGE_RE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export const cleanBackgroundImage = (v) => (typeof v === 'string' && IMAGE_RE.test(v) ? v : null);

/**
 * @param {Record<string, unknown>} prefs
 * @param {Record<string, unknown>} fonts
 * @param {Date} [now]
 * @param {{ background?: string|null, looks?: object[] }} [extra] картинка фона и «Мои образы»
 */
export function buildAppearanceProfile(prefs, fonts, now = new Date(), extra = {}) {
    const appearance = {};
    APPEARANCE_KEYS.forEach((k) => {
        if (prefs && typeof prefs[k] !== 'undefined') appearance[k] = prefs[k];
    });
    return {
        format: PROFILE_FORMAT,
        version: PROFILE_VERSION,
        exportedAt: now.toISOString(),
        appearance,
        fonts: sanitizeFontSettings(fonts),
        ...(extra.background ? { background: extra.background } : {}),
        ...(extra.looks?.length ? { looks: extra.looks } : {}),
    };
}

/**
 * Разбор и проверка профиля из текста файла.
 * @param {string} text
 * @param {Record<string, unknown>} defaults значения по умолчанию для санитизации
 * @returns {{ ok: true, appearance: Record<string, unknown>, fonts: Record<string, unknown>, fixes: string[], background: string|null, looks: object[] } | { ok: false, error: string }}
 */
export function parseAppearanceProfile(text, defaults = {}) {
    if (typeof text !== 'string' || text.trim() === '') return { ok: false, error: 'Файл пуст.' };
    if (text.length > MAX_PROFILE_BYTES) return { ok: false, error: 'Файл слишком большой для оформления.' };
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return { ok: false, error: 'Файл повреждён или это не файл оформления.' };
    }
    if (!data || typeof data !== 'object' || data.format !== PROFILE_FORMAT) {
        return { ok: false, error: 'Это не файл оформления Copilot 1СО.' };
    }
    if (!Number.isFinite(data.version) || data.version > PROFILE_VERSION) {
        return { ok: false, error: 'Файл сохранён в более новой версии приложения — сначала обновите приложение.' };
    }
    const rawAppearance = data.appearance && typeof data.appearance === 'object' ? data.appearance : {};
    const picked = {};
    APPEARANCE_KEYS.forEach((k) => {
        if (typeof rawAppearance[k] !== 'undefined') picked[k] = rawAppearance[k];
    });
    const { prefs, fixes } = sanitizeUserPreferences({ ...defaults, ...picked }, defaults);
    const appearance = {};
    APPEARANCE_KEYS.forEach((k) => {
        if (typeof picked[k] !== 'undefined' && typeof prefs[k] !== 'undefined') appearance[k] = prefs[k];
    });
    return { ok: true, appearance, fonts: sanitizeFontSettings(data.fonts), fixes,
        background: cleanBackgroundImage(data.background),
        looks: Array.isArray(data.looks) ? data.looks.slice(0, 50) : [] };
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

async function getDeps() {
    const [{ State }, prefsMod, notif] = await Promise.all([
        import('../app/state.js'),
        import('../app/user-preferences.js'),
        import('../services/notification.js'),
    ]);
    return { State, saveUserPreferences: prefsMod.saveUserPreferences, NotificationService: notif.NotificationService };
}

async function applyAndReload({ appearance, fonts, replace, background, sessionToken }, { emergency = false } = {}) {
    const { State, saveUserPreferences, NotificationService } = await getDeps();
    if (!emergency) {
        const studio = window.__copilotCustomizationStudio;
        if (!studio?.isOpen?.()) return;
        if (studio.applyProfile({ appearance, fonts, replace, background, sessionToken }) !== true) return;
        return true;
    }
    if (!State.userPreferences) State.userPreferences = {};
    if (replace) APPEARANCE_KEYS.forEach((k) => delete State.userPreferences[k]);
    Object.assign(State.userPreferences, appearance || {});
    const ok = await saveUserPreferences();
    saveFontSettings(fonts || loadFontSettings());
    if (!ok) {
        NotificationService.add('Не удалось сохранить оформление в базе. Шрифты применены.', 'error', { duration: 6000 });
        return;
    }
    NotificationService.add('Оформление сохранено. Перезагружаю страницу…', 'success', { duration: 1500 });
    setTimeout(() => window.location.reload(), 900);
}

function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function buildSection() {
    const sec = document.createElement('section');
    sec.className = 'app-customization-section appearance-profile-section';
    sec.setAttribute('aria-labelledby', 'acm-profile-heading');
    sec.innerHTML = `
        <h3 id="acm-profile-heading" class="ac-title">Перенос и сброс</h3>
        <div class="ac-list">
            <button type="button" class="ac-item" data-ap="export">
                <span class="ac-item-icon" aria-hidden="true"><i class="fas fa-file-export"></i></span>
                <span class="ac-item-text"><b>Сохранить в файл</b><small>Чтобы перенести оформление на другой компьютер</small></span>
            </button>
            <button type="button" class="ac-item" data-ap="import">
                <span class="ac-item-icon" aria-hidden="true"><i class="fas fa-file-import"></i></span>
                <span class="ac-item-text"><b>Взять из файла</b><small>Загрузить оформление, сохранённое раньше</small></span>
            </button>
            <button type="button" class="ac-item ac-item--danger" data-ap="reset">
                <span class="ac-item-icon" aria-hidden="true"><i class="fas fa-rotate-left"></i></span>
                <span class="ac-item-text"><b>Вернуть исходное оформление</b><small>Все вкладки сразу. «Мои образы» останутся</small></span>
            </button>
        </div>
        <input type="file" accept="application/json,.json" hidden data-ap-file>`;

    sec.addEventListener('click', async (e) => {
        const sessionToken = window.__copilotCustomizationStudio?.getSessionToken?.();
        const act = e.target instanceof Element ? e.target.closest('[data-ap]')?.getAttribute('data-ap') : null;
        if (!act) return;
        try {
            if (act === 'export') {
                const { State } = await getDeps();
                const studio = window.__copilotCustomizationStudio;
                const profile = buildAppearanceProfile(
                    State.currentPreviewSettings || State.userPreferences || {},
                    loadFontSettings(),
                    new Date(),
                    { background: getBackgroundImagePreview(), looks: studio?.getMyLooks?.() },
                );
                download(`oformlenie-${localFileTimestamp(new Date(), { seconds: false }).slice(0, 10)}.json`, JSON.stringify(profile, null, 2));
            } else if (act === 'import') {
                sec.querySelector('[data-ap-file]').click();
            } else if (act === 'reset') {
                // Без вопроса: это предпросмотр, вернуть прежний вид можно «Шагом назад» или «Отменить».
                await applyAndReload({ appearance: null, fonts: { ...FONT_DEFAULTS }, replace: true, sessionToken });
            }
        } catch (err) {
            console.warn('[appearance-profile]', err);
        }
    });

    sec.querySelector('[data-ap-file]').addEventListener('change', async (e) => {
        const sessionToken = window.__copilotCustomizationStudio?.getSessionToken?.();
        const input = e.target;
        const file = input.files && input.files[0];
        input.value = '';
        if (!file) return;
        const { NotificationService } = await getDeps();
        const res =
            file.size > MAX_PROFILE_BYTES
                ? { ok: false, error: 'Файл слишком большой для оформления.' }
                : parseAppearanceProfile(await file.text(), {});
        if (!res.ok) {
            NotificationService.add(`Оформление не загружено. ${res.error}`, 'error', { duration: 6000 });
            return;
        }
        const applied = await applyAndReload({
            appearance: res.appearance,
            fonts: res.fonts,
            background: res.background,
            replace: true,
            sessionToken,
        });
        if (!applied) return;
        const added = (await window.__copilotCustomizationStudio?.addMyLooks?.(res.looks)) || 0;
        NotificationService.add(
            `Оформление из файла применено.${added ? ` Добавлено образов: ${added}.` : ''} Нажмите «Сохранить», чтобы оставить его.`,
            'info',
        );
    });
    return sec;
}

export function mountAppearanceProfileSection() {
    const target =
        document.querySelector('#appCustomizationModal [data-ac-mount="profiles"]') ||
        document.querySelector('#appCustomizationModal .app-customization-stack');
    if (!target) return false;
    if (target.querySelector('.appearance-profile-section')) return true;
    target.appendChild(buildSection());
    return true;
}

/** ?resetUi=1: после готовности БД очищает оформление в настройках, убирает параметр из адреса и перезагружает. */
async function runEmergencyReset() {
    const { State } = await getDeps();
    const started = Date.now();
    while (!(State.db && State.userPreferences) && Date.now() - started < 60000) {
        await new Promise((r) => setTimeout(r, 400));
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('resetUi');
    url.searchParams.delete('resetFonts');
    try {
        window.history.replaceState(null, '', url.toString());
    } catch {
        /* ignore */
    }
    if (!(State.db && State.userPreferences)) return;
    await applyAndReload({ appearance: null, fonts: { ...FONT_DEFAULTS }, replace: true }, { emergency: true });
}

export function initAppearanceProfile() {
    try {
        if (new URLSearchParams(window.location.search).get('resetUi') === '1') {
            void runEmergencyReset().catch((e) => console.warn('[appearance-profile] resetUi', e));
        }
    } catch {
        /* ignore */
    }
    const run = () => {
        if (!mountAppearanceProfileSection()) setTimeout(mountAppearanceProfileSection, 1500);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });
    else run();
}
