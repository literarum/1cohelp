'use strict';

let deps = {
    State: null,
    DEFAULT_UI_SETTINGS: null,
    setTheme: null,
    showNotification: null,
    saveUserPreferences: null,
    getSettingsFromModal: null,
    deepEqual: null,
};

export function setThemeToggleDependencies(dependencies) {
    deps = { ...deps, ...dependencies };
}

export function initThemeToggle() {
    const themeToggleBtn = document.getElementById('themeToggle');
    themeToggleBtn?.addEventListener('click', async () => {
        // Кнопка всегда меняет то, что видно: светлое на тёмное и обратно. Раньше в цикле был режим
        // «Авто», и нажатие, ведущее в него, на экране ничего не меняло. «Авто» — в настройках.
        const root = document.documentElement;
        const shown =
            root.dataset.theme || (root.classList.contains('dark') ? 'dark' : 'light');
        const currentAppTheme = deps.State?.userPreferences?.theme || shown;
        const nextTheme = shown === 'dark' ? 'light' : 'dark';

        if (typeof deps.setTheme !== 'function') {
            console.error('Функция setTheme не найдена!');
            deps.showNotification?.('Ошибка: Не удалось применить тему.', 'error');
            return;
        }
        deps.setTheme(nextTheme);

        if (!deps.State?.userPreferences) {
            deps.showNotification?.('Тема применена. Настройки сохранятся после загрузки.', 'info');
            return;
        }

        let prefsSaved = false;
        if (typeof deps.saveUserPreferences === 'function') {
            prefsSaved = await deps.saveUserPreferences();
        } else {
            console.error('Функция saveUserPreferences не найдена!');
            deps.showNotification?.(
                'Ошибка: Не удалось сохранить настройки пользователя.',
                'error',
            );
            if (typeof deps.setTheme === 'function') deps.setTheme(currentAppTheme);
            return;
        }

        if (prefsSaved) {
            const customizeUIModal = document.getElementById('customizeUIModal');
            const customizationModal = document.getElementById('appCustomizationModal');
            const settingsModalOpen =
                customizeUIModal && !customizeUIModal.classList.contains('hidden');
            if (settingsModalOpen) {
                const modalWithTheme = customizationModal || customizeUIModal;
                const nextThemeRadio = modalWithTheme?.querySelector(
                    `input[name="themeMode"][value="${nextTheme}"]`,
                );
                if (nextThemeRadio) {
                    nextThemeRadio.checked = true;
                }

                if (typeof deps.State.currentPreviewSettings === 'object') {
                    deps.State.currentPreviewSettings.themeMode = nextTheme;
                }
                if (typeof deps.State.originalUISettings === 'object') {
                    deps.State.originalUISettings.themeMode = nextTheme;
                }

                if (
                    typeof deps.getSettingsFromModal === 'function' &&
                    typeof deps.deepEqual === 'function'
                ) {
                    deps.State.isUISettingsDirty = !deps.deepEqual(
                        deps.State.originalUISettings,
                        deps.getSettingsFromModal(),
                    );
                }
            }
        } else {
            deps.showNotification?.('Ошибка сохранения темы', 'error');
            if (typeof deps.setTheme === 'function') {
                deps.setTheme(currentAppTheme);
            }
        }
    });
}
