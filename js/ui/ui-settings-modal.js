'use strict';

import { sanitizeNewYearEffects } from '../features/new-year-mode.js';

import {
    clampBorderRadiusPx,
    BORDER_RADIUS_SLIDER_MAX,
    DEFAULT_BORDER_RADIUS_SLIDER_PERCENT,
} from '../config.js';
import { resolveHexForCustomizationTarget } from './color-picker.js';
import { ui } from './kit/recipes.js';

/**
 * Модуль работы с модальным окном настроек UI
 * Вынесено из script.js
 */

let State = null;
let DEFAULT_UI_SETTINGS = null;
let tabsConfig = null;
let defaultPanelOrder = null;
let defaultPanelVisibility = null;
let showNotification = null;
let deleteFromIndexedDB = null;
let removeCustomBackgroundImage = null;
let applyPreviewSettings = null;
let setColorPickerStateFromHex = null;
let _handleModalVisibilityToggleRef = null;

export function setUISettingsModalDependencies(deps) {
    if (deps.State !== undefined) State = deps.State;
    if (deps.DEFAULT_UI_SETTINGS !== undefined) DEFAULT_UI_SETTINGS = deps.DEFAULT_UI_SETTINGS;
    if (deps.tabsConfig !== undefined) tabsConfig = deps.tabsConfig;
    if (deps.defaultPanelOrder !== undefined) defaultPanelOrder = deps.defaultPanelOrder;
    if (deps.defaultPanelVisibility !== undefined)
        defaultPanelVisibility = deps.defaultPanelVisibility;
    if (deps.showNotification !== undefined) showNotification = deps.showNotification;
    if (deps.deleteFromIndexedDB !== undefined) deleteFromIndexedDB = deps.deleteFromIndexedDB;
    if (deps.removeCustomBackgroundImage !== undefined)
        removeCustomBackgroundImage = deps.removeCustomBackgroundImage;
    if (deps.applyPreviewSettings !== undefined) applyPreviewSettings = deps.applyPreviewSettings;
    if (deps.setColorPickerStateFromHex !== undefined)
        setColorPickerStateFromHex = deps.setColorPickerStateFromHex;
    if (deps.handleModalVisibilityToggle !== undefined)
        _handleModalVisibilityToggleRef = deps.handleModalVisibilityToggle;
}

/**
 * Создает элемент панели для сортировки
 */
export function createPanelItemElement(id, name, isVisible = true) {
    const item = document.createElement('div');
    item.className =
        'panel-item flex items-center p-2 bg-gray-100 dark:bg-gray-700 rounded cursor-move mb-2';
    item.setAttribute('data-section', id);
    const eyeClass = isVisible ? 'fa-eye' : 'fa-eye-slash';
    const titleText = isVisible ? 'Скрыть раздел' : 'Показать раздел';
    item.innerHTML = `
                                <i class="fas fa-grip-lines mr-2 text-gray-400"></i>
                                <span class="flex-grow">${name}</span>
                                <div class="ml-auto flex items-center flex-shrink-0">
                                    <button class="${ui('btn accent icon-xs', 'toggle-visibility mr-1')}" title="${titleText}">
                                        <i class="fas ${eyeClass}"></i>
                                    </button>
                                </div>`;
    return item;
}

/**
 * Подпись процента заполнения трека скругления (доступность + согласованность с DEFAULT 25%).
 */
export function syncBorderRadiusSliderPercentLabel() {
    const slider =
        document.querySelector('#appCustomizationModal #borderRadiusSlider') ||
        document.getElementById('borderRadiusSlider');
    const label = document.getElementById('borderRadiusPercentLabel');
    if (!slider || !label) return;
    const max = Number(slider.max);
    const maxSafe = Number.isFinite(max) && max > 0 ? max : BORDER_RADIUS_SLIDER_MAX;
    const v = Number(slider.value);
    const pct =
        Number.isFinite(v) && maxSafe > 0
            ? Math.round((v / maxSafe) * 100)
            : DEFAULT_BORDER_RADIUS_SLIDER_PERCENT;
    label.textContent = `${pct}%`;
    slider.setAttribute('aria-valuetext', `${pct}%`);
}

function readBorderRadiusFromSliderElement(slider) {
    if (!slider || slider.value === '' || slider.value == null) return null;
    const n = Number(slider.value);
    if (!Number.isFinite(n)) return null;
    return clampBorderRadiusPx(n);
}

/**
 * Заполняет элементы модального окна кастомизации (тема, цвета, скругление, отступы, фон).
 * Элементы находятся в #appCustomizationModal.
 */
export function populateCustomizationModalControls(settings) {
    const modal = document.getElementById('appCustomizationModal');
    if (!modal) return;

    if (typeof settings !== 'object' || settings === null) {
        settings = { ...DEFAULT_UI_SETTINGS, themeMode: State?.userPreferences?.theme };
    }

    const themeValRaw = settings.theme || settings.themeMode || 'dark';
    const effectiveThemeVal =
        themeValRaw === 'auto'
            ? document.documentElement.classList.contains('dark')
                ? 'dark'
                : 'light'
            : themeValRaw;
    const themeRadio = modal.querySelector(`input[name="themeMode"][value="${effectiveThemeVal}"]`);
    if (themeRadio) themeRadio.checked = true;

    const borderRadiusSlider = modal.querySelector('#borderRadiusSlider');
    if (borderRadiusSlider) {
        borderRadiusSlider.value = String(clampBorderRadiusPx(settings.borderRadius));
        syncBorderRadiusSliderPercentLabel();
    }

    const densitySlider = modal.querySelector('#densitySlider');
    if (densitySlider) densitySlider.value = String(settings.contentDensity ?? 3);

    const colorTargetSelector = modal.querySelector('#colorTargetSelector');
    const target = State?.uiModalState?.currentColorTarget || 'elements';
    const targetRadio = colorTargetSelector?.querySelector(`input[value="${target}"]`);
    if (targetRadio) targetRadio.checked = true;

    if (typeof setColorPickerStateFromHex === 'function') {
        const hex = resolveHexForCustomizationTarget(settings, State);
        setColorPickerStateFromHex(hex);
    }
}

/**
 * Заполняет элементы основного модального окна настроек UI (вкладки, масштаб, переключатели).
 */
export function populateModalControls(settings) {
    const modal = document.getElementById('customizeUIModal');
    if (!modal) return;

    if (typeof settings !== 'object' || settings === null) {
        settings = { ...DEFAULT_UI_SETTINGS, themeMode: State?.userPreferences?.theme };
    }

    const showBlacklistWarningToggle = modal.querySelector('#toggleBlacklistWarning');
    if (showBlacklistWarningToggle) {
        // Умолчание приложения — предупреждение включено (state.js, user-preferences.js).
        // Раньше «Сбросить настройки» молча выключало защитное предупреждение.
        const fallback = State?.userPreferences?.showBlacklistUsageWarning;
        showBlacklistWarningToggle.checked =
            settings.showBlacklistUsageWarning ?? (typeof fallback === 'boolean' ? fallback : true);
    }

    const disableForcedBackupToggle = modal.querySelector('#toggleDisableForcedBackup');
    if (disableForcedBackupToggle) {
        disableForcedBackupToggle.checked = settings.disableForcedBackupOnImport ?? false;
    }

    const disableForcedBackupOnDbMergeToggle = modal.querySelector(
        '#toggleDisableForcedBackupOnDbMerge',
    );
    if (disableForcedBackupOnDbMergeToggle) {
        disableForcedBackupOnDbMergeToggle.checked = settings.disableForcedBackupOnDbMerge ?? false;
    }

    const staticHeaderToggle = modal.querySelector('#toggleStaticHeader');
    if (staticHeaderToggle) {
        staticHeaderToggle.checked = settings.staticHeader ?? false;
    }

    const backupReminderToggle = modal.querySelector('#toggleBackupReminder');
    if (backupReminderToggle) {
        backupReminderToggle.checked = settings.backupReminderEnabled !== false;
    }

    const headerTimerToggle = modal.querySelector('#toggleHeaderTimer');
    if (headerTimerToggle) {
        headerTimerToggle.checked = settings.showHeaderTimer !== false;
    }

    const noviceToggle = modal.querySelector('#toggleNoviceMode');
    if (noviceToggle) {
        noviceToggle.checked = settings.noviceMode === true;
    }

    const newYearToggle = modal.querySelector('#toggleNewYearMode');
    if (newYearToggle) {
        newYearToggle.checked = settings.newYearModeEnabled !== false;
        const effects = sanitizeNewYearEffects(settings.newYearEffects);
        modal.querySelectorAll('input[name="newYearEffect"]').forEach((input) => {
            input.checked = effects[input.value] !== false;
        });
        syncNewYearEffectsGroupState(modal);
    }

    const fontSizeLabel = modal.querySelector('#fontSizeLabel');
    if (fontSizeLabel) fontSizeLabel.textContent = (settings.fontSize ?? 100) + '%';

    const panelSortContainer = document.getElementById('panelSortContainer');
    if (panelSortContainer) {
        panelSortContainer.innerHTML = '';
        const idToConfigMap = tabsConfig.reduce((map, tab) => ((map[tab.id] = tab), map), {});

        const order = settings.panelOrder || defaultPanelOrder;
        const visibility =
            settings.panelVisibility || defaultPanelVisibility || order.map(() => true);

        order.forEach((panelId, index) => {
            const config = idToConfigMap[panelId];
            if (config) {
                const isVisible = visibility[index] ?? true;
                const panelItem = createPanelItemElement(config.id, config.name, isVisible);
                panelSortContainer.appendChild(panelItem);
            }
        });

        panelSortContainer.querySelectorAll('.toggle-visibility').forEach((button) => {
            button.addEventListener('click', handleModalVisibilityToggle);
        });
    }
}

/**
 * Переключает видимость панели в модальном окне настроек
 */
export function handleModalVisibilityToggle(event) {
    const button = event.currentTarget;
    const icon = button.querySelector('i');
    if (!icon) return;

    const isCurrentlyVisible = icon.classList.contains('fa-eye');
    const shouldBeHidden = isCurrentlyVisible;

    icon.classList.toggle('fa-eye', !shouldBeHidden);
    icon.classList.toggle('fa-eye-slash', shouldBeHidden);
    button.setAttribute('title', shouldBeHidden ? 'Показать раздел' : 'Скрыть раздел');

    updatePreviewSettingsFromModal();
    if (State && State.currentPreviewSettings) {
        if (typeof applyPreviewSettings === 'function') {
            applyPreviewSettings(State.currentPreviewSettings);
        }
        State.isUISettingsDirty = true;
    }
}

/**
 * Получает настройки из модальных окон (основное + кастомизация).
 */
export function getSettingsFromModal() {
    const modal = document.getElementById('customizeUIModal');
    if (!modal) return null;

    const customizationModal = document.getElementById('appCustomizationModal');

    const showBlacklistWarningToggle = modal.querySelector('#toggleBlacklistWarning');
    const disableForcedBackupToggle = modal.querySelector('#toggleDisableForcedBackup');
    const disableForcedBackupOnDbMergeToggle = modal.querySelector(
        '#toggleDisableForcedBackupOnDbMerge',
    );
    const staticHeaderToggle = modal.querySelector('#toggleStaticHeader');
    const backupReminderToggle = modal.querySelector('#toggleBackupReminder');
    const headerTimerToggle = modal.querySelector('#toggleHeaderTimer');
    const noviceToggle = modal.querySelector('#toggleNoviceMode');
    const newYearToggle = modal.querySelector('#toggleNewYearMode');
    const newYearEffects = {};
    modal.querySelectorAll('input[name="newYearEffect"]').forEach((input) => {
        newYearEffects[input.value] = input.checked;
    });

    const primaryColor =
        State.currentPreviewSettings.primaryColor || DEFAULT_UI_SETTINGS.primaryColor;
    const backgroundColor = State.currentPreviewSettings.backgroundColor;
    const isBackgroundCustom = State.currentPreviewSettings.isBackgroundCustom || false;
    const customTextColor = State.currentPreviewSettings.customTextColor;
    const isTextCustom = State.currentPreviewSettings.isTextCustom || false;

    const themeFromCustomization =
        customizationModal?.querySelector('input[name="themeMode"]:checked')?.value ||
        State.currentPreviewSettings?.theme ||
        'auto';
    const borderRadiusSlider = customizationModal?.querySelector('#borderRadiusSlider');
    const densitySlider = customizationModal?.querySelector('#densitySlider');
    const fromRadiusSlider = readBorderRadiusFromSliderElement(borderRadiusSlider);

    const panelItems = Array.from(modal.querySelectorAll('#panelSortContainer .panel-item'));
    const panelOrder = panelItems.map((item) => item.getAttribute('data-section'));
    const panelVisibility = panelItems.map(
        (item) => item.querySelector('.toggle-visibility i')?.classList.contains('fa-eye') ?? true,
    );

    return {
        surfaceMaterial: State.currentPreviewSettings.surfaceMaterial || 'solid',
        glassMatte: State.currentPreviewSettings.glassMatte ?? 65,
        glassRefraction: State.currentPreviewSettings.glassRefraction ?? 30,
        mainLayout: 'horizontal',
        theme: themeFromCustomization,
        primaryColor: primaryColor,
        backgroundColor: backgroundColor,
        isBackgroundCustom: isBackgroundCustom,
        customTextColor: customTextColor,
        isTextCustom: isTextCustom,
        fontSize: parseInt(modal.querySelector('#fontSizeLabel')?.textContent) || 100,
        borderRadius:
            fromRadiusSlider !== null
                ? fromRadiusSlider
                : clampBorderRadiusPx(State.currentPreviewSettings?.borderRadius),
        contentDensity:
            parseInt(densitySlider?.value) || State.currentPreviewSettings?.contentDensity || 3,
        panelOrder: panelOrder,
        panelVisibility: panelVisibility,
        showBlacklistUsageWarning: showBlacklistWarningToggle
            ? showBlacklistWarningToggle.checked
            : false,
        disableForcedBackupOnImport: disableForcedBackupToggle
            ? disableForcedBackupToggle.checked
            : false,
        disableForcedBackupOnDbMerge: disableForcedBackupOnDbMergeToggle
            ? disableForcedBackupOnDbMergeToggle.checked
            : false,
        staticHeader: staticHeaderToggle ? staticHeaderToggle.checked : false,
        backupReminderEnabled: backupReminderToggle ? backupReminderToggle.checked : true,
        showHeaderTimer: headerTimerToggle
            ? headerTimerToggle.checked
            : State.currentPreviewSettings?.showHeaderTimer !== false,
        noviceMode: noviceToggle
            ? noviceToggle.checked
            : State.currentPreviewSettings?.noviceMode === true,
        birthdayModeEnabled: false,
        newYearModeEnabled: newYearToggle
            ? newYearToggle.checked
            : State.currentPreviewSettings?.newYearModeEnabled !== false,
        newYearEffects: sanitizeNewYearEffects(
            newYearToggle ? newYearEffects : State.currentPreviewSettings?.newYearEffects,
        ),
        motionMode:
            customizationModal?.querySelector('input[name="motionMode"]:checked')?.value ||
            State.currentPreviewSettings?.motionMode ||
            State.userPreferences?.motionMode ||
            'auto',
    };
}

/**
 * Обновляет превью настроек из модального окна
 */
export function updatePreviewSettingsFromModal() {
    const settings = getSettingsFromModal();
    if (settings && State) {
        State.currentPreviewSettings = { ...settings };
        console.log(
            'Updated State.currentPreviewSettings from modal:',
            State.currentPreviewSettings,
        );
    }
}

/**
 * Откатывает предпросмотр к сохранённым настройкам (при выборе «Выйти без сохранения»).
 * Восстанавливает originalUISettings в UI и сбрасывает флаг dirty.
 */
export async function revertUISettingsOnDiscard() {
    try {
        const bg = await import('../features/background-image.js');
        bg.cancelStagedBackgroundImageRemoval();
    } catch (err) {
        console.warn('[ui-settings] не удалось вернуть фон', err);
    }
    if (!State || !State.originalUISettings) return;
    State.currentPreviewSettings = JSON.parse(JSON.stringify(State.originalUISettings));
    State.isUISettingsDirty = false;
    if (typeof applyPreviewSettings === 'function') {
        await applyPreviewSettings(State.originalUISettings);
    }
}

/**
 * Сбрасывает настройки UI в модальном окне
 */
export async function resetUISettingsInModal() {
    console.log('Resetting UI settings in modal preview...');

    State.currentPreviewSettings = JSON.parse(JSON.stringify(DEFAULT_UI_SETTINGS));
    State.currentPreviewSettings.id = 'uiSettings';
    State.currentPreviewSettings.isBackgroundCustom = false;
    delete State.currentPreviewSettings.backgroundColor;
    State.currentPreviewSettings.isTextCustom = false;
    delete State.currentPreviewSettings.customTextColor;

    document.body.classList.remove('custom-background-active');

    try {
        // Только предпросмотр: из базы картинка удаляется по «Сохранить», «Отмена» её возвращает.
        // Раньше фон удалялся из IndexedDB сразу — отмена сброса уже не могла его вернуть.
        const bg = await import('../features/background-image.js');
        bg.stageBackgroundImageRemoval();
    } catch (err) {
        console.error('Не удалось скрыть фон при сбросе настроек:', err);
    }

    State.isUISettingsDirty = true;

    try {
        populateModalControls(State.currentPreviewSettings);
        populateCustomizationModalControls(State.currentPreviewSettings);

        if (State.uiModalState) State.uiModalState.currentColorTarget = 'elements';

        const colorTargetSelector = document.getElementById('colorTargetSelector');
        const elementsRadio = colorTargetSelector?.querySelector('input[value="elements"]');
        if (elementsRadio) elementsRadio.checked = true;

        if (typeof applyPreviewSettings === 'function') {
            await applyPreviewSettings(State.currentPreviewSettings);
        }
        console.log('UI settings reset preview applied.');
        if (typeof showNotification === 'function') {
            showNotification(
                "Настройки сброшены для предпросмотра. Нажмите 'Сохранить', чтобы применить.",
                'info',
            );
        }
        return true;
    } catch (error) {
        console.error('Error resetting UI settings preview:', error);
        if (typeof showNotification === 'function') {
            showNotification('Ошибка при сбросе настроек для предпросмотра', 'error');
        }
        State.currentPreviewSettings = JSON.parse(JSON.stringify(State.originalUISettings));
        State.isUISettingsDirty = false;
        populateModalControls(State.currentPreviewSettings);
        populateCustomizationModalControls(State.currentPreviewSettings);
        if (typeof applyPreviewSettings === 'function') {
            await applyPreviewSettings(State.currentPreviewSettings);
        }
        return false;
    }
}

/**
 * Под-опции новогоднего режима активны только при включённом режиме.
 * @param {ParentNode} modal
 */
export function syncNewYearEffectsGroupState(modal) {
    const toggle = modal?.querySelector?.('#toggleNewYearMode');
    const group = modal?.querySelector?.('#newYearEffectsGroup');
    if (!toggle || !group) return;
    const on = toggle.checked;
    group.classList.toggle('opacity-50', !on);
    group.querySelectorAll('input').forEach((i) => {
        i.disabled = !on;
    });
}
