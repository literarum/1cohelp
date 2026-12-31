'use strict';

/**
 * Реестр всего, что приложение запоминает в памяти браузера и в хранилище `preferences`.
 *
 * Новая настройка сначала описывается здесь. От вида записи зависит, что с ней будет дальше:
 *   setting — выбор пользователя: попадает в резервную копию и восстанавливается из неё;
 *   device  — состояние этого рабочего места (размеры окон, открытая вкладка, блокировка);
 *   mirror  — запасная копия того, что лежит в базе;
 *   draft   — незаконченная работа (несохранённые заметки, начатый тест, идущий таймер);
 *   journal — история и отметки времени;
 *   cache   — можно скачать заново; удаляется первым, если место в браузере закончилось.
 * Полная очистка данных удаляет записи всех видов.
 *
 * Тест settings-guard.test.js не пропустит запись, которой здесь нет.
 * Модуль без зависимостей: его читают и запуск приложения, и слияние баз.
 */

/** Оставить в копии только сам выбор, без служебных полей (какую версию уже показали). */
const onlyEnabled = (raw) => {
    const v = JSON.parse(raw);
    return v && typeof v.enabled === 'boolean' ? JSON.stringify({ enabled: v.enabled }) : null;
};
const mergeEnabled = (raw, current) =>
    JSON.stringify({ ...(current ? JSON.parse(current) : {}), ...JSON.parse(raw) });

/**
 * @typedef {object} LocalEntry
 * @property {'setting'|'device'|'mirror'|'draft'|'journal'|'cache'} kind
 * @property {string} label
 * @property {'json'|'text'} [format] формат настройки (проверяется при восстановлении)
 * @property {(raw: string) => string|null} [toBackup]
 * @property {(raw: string, current: string|null) => string} [fromBackup]
 */

/** Записи localStorage. @type {Readonly<Record<string, LocalEntry>>} */
export const LOCAL_ENTRIES = Object.freeze({
    'copilot.fonts.v1': { kind: 'setting', label: 'Шрифты и размер текста', format: 'json' },
    'copilot1co:notification-prefs:v1': { kind: 'setting', label: 'Уведомления', format: 'json' },
    'copilot.themeSchedule.v1': { kind: 'setting', label: 'Тема по расписанию', format: 'json' },
    'copilot.loadingOverlay.v1': { kind: 'setting', label: 'Экран загрузки', format: 'json' },
    'copilot1co:gdocs-script-url': { kind: 'setting', label: 'Адрес скрипта Google', format: 'text' },
    copilotSearchScopeV1: { kind: 'setting', label: 'Где искать', format: 'json' },
    xmlAnalyzerSearchOpts: { kind: 'setting', label: 'Поиск в анализаторе XML', format: 'json' },
    'copilot.clientAnalytics.expert.v1': { kind: 'setting', label: 'Подробный вид аналитики', format: 'text' },
    'copilot1co:pdfBook_v1': { kind: 'setting', label: 'Разделы книги PDF', format: 'json' },
    'copilot1co:richTextPasteMode_v1': { kind: 'setting', label: 'Вставка текста в редакторе', format: 'text' },
    'novice.builtInKnowledge': { kind: 'setting', label: 'Встроенные знания помощника', format: 'text' },
    'novice.builtInNeural': { kind: 'setting', label: 'Встроенная нейросеть помощника', format: 'text' },
    'copilot.whatsNew.v1': {
        kind: 'setting',
        label: 'Окно «Что нового»',
        format: 'json',
        toBackup: onlyEnabled,
        fromBackup: mergeEnabled,
    },

    lastActiveTabCopilot1CO: { kind: 'device', label: 'Последний открытый раздел' },
    'copilot.modalWindows.v1': { kind: 'device', label: 'Размеры и места окон' },
    'copilot.novicePanel.frame.v1': { kind: 'device', label: 'Место окна помощника' },
    xmlAnalyzerLastTab: { kind: 'device', label: 'Вкладка анализатора XML' },
    'copilot.lock.v1': { kind: 'device', label: 'Блокировка PIN-кодом' },
    copilotDebug: { kind: 'device', label: 'Подробный журнал' },
    copilotIsReloadingAfterClear: { kind: 'device', label: 'Перезапуск после очистки' },

    'copilot.motion.v1': { kind: 'mirror', label: 'Режим анимаций' },
    'copilot.theme.hint': { kind: 'mirror', label: 'Тема для запуска' },
    'copilot.theme.resolved': { kind: 'mirror', label: 'Тема для запуска' },
    'copilot.loading-overlay.snapshot': { kind: 'mirror', label: 'Цвета экрана загрузки' },
    'copilot1co:birthdayModeMirror_v1': { kind: 'mirror', label: 'Режим дня рождения' },
    'copilot1co:onboardingAutoOffered_v1': { kind: 'mirror', label: 'Знакомство показано' },
    mainAlgoCollapsedState_v1_localMirror: { kind: 'mirror', label: 'Свёрнутые шаги алгоритма' },
    'copilot1co:trainingProgressBackup_v1': { kind: 'mirror', label: 'Прогресс обучения' },
    'copilot1co:trainingUserCurriculumBackup_v1': { kind: 'mirror', label: 'Свои модули обучения' },
    'copilot1co:trainingMentorQuizPacksBackup_v1': { kind: 'mirror', label: 'Тесты наставника' },
    clientData: { kind: 'mirror', label: 'Заметки по обращению' },
    employeeExtension: { kind: 'mirror', label: 'Добавочный номер' },

    copilot_client_notes_pending_v1: { kind: 'draft', label: 'Несохранённые заметки' },
    appTimerStateCopilot1CO_v2: { kind: 'draft', label: 'Таймер' },

    'copilot.searchHistory.v1': { kind: 'journal', label: 'История поиска' },
    searchMetrics: { kind: 'journal', label: 'Скорость поиска' },
    copilot1co_command_palette_recent: { kind: 'journal', label: 'Недавние команды' },
    copilot1co_db_merge_history_v1: { kind: 'journal', label: 'История слияний' },
    'copilot1co:dx-history': { kind: 'journal', label: 'История диагностики' },
    copilot1co_client_slo_v1: { kind: 'journal', label: 'Замеры скорости' },
    copilot_backup_reminder_first_launch_v1: { kind: 'journal', label: 'Напоминание о копии' },
    copilot_backup_reminder_last_shown_v1: { kind: 'journal', label: 'Напоминание о копии' },
    copilot_backup_reminder_defer_until_v1: { kind: 'journal', label: 'Напоминание о копии отложено' },
    copilot_auto_backup_last_ok_v1: { kind: 'journal', label: 'Последняя автокопия' },
    'copilot1co:gdocs-last-success': { kind: 'journal', label: 'Связь с Google' },
    'copilot1co:gdocs-failed-sessions': { kind: 'journal', label: 'Связь с Google' },
});

/** Записи localStorage с переменным окончанием. @type {Readonly<Record<string, LocalEntry>>} */
export const LOCAL_PREFIXES = Object.freeze({
    'copilot1co:gdoc-cache:': { kind: 'cache', label: 'Копия документа Google' },
    Copilot1CO_entityHistMirror_v1_: { kind: 'mirror', label: 'История правок' },
    'trainingQuiz.v1.': { kind: 'draft', label: 'Начатый тест' },
    'copilot.split.': { kind: 'device', label: 'Ширина колонок окна' },
});

/** Записи sessionStorage: живут до закрытия вкладки. */
export const SESSION_ENTRIES = Object.freeze({
    'ac.studio.pane': { kind: 'device', label: 'Вкладка «Оформления»' },
    'copilot.privacyMode': { kind: 'device', label: 'Режим показа экрана' },
    copilot1co_ctx_nav_stack_v1: { kind: 'device', label: 'Кнопка «Назад»' },
    dbJustUpgraded: { kind: 'device', label: 'База обновлена' },
});

/**
 * Записи хранилища `preferences` в базе. В копию и очистку они попадают вместе с базой,
 * а вид нужен слиянию: technical не переносится, look — личное оформление, data объединяется.
 * @type {Readonly<Record<string, 'technical'|'look'|'data'>>}
 */
export const PREFERENCE_RECORDS = Object.freeze({
    searchIndexStatus: 'technical',
    seedFlags: 'technical',
    schemaVersion: 'technical',
    extLinksCategoryMigrationDone_v1: 'technical',
    autoBackup: 'technical',
    employeeExtension: 'technical',

    uiSettings: 'look',
    userGlobalPreferences: 'look',
    viewPreferences: 'look',
    customBackgroundImage: 'look',
    myLooks: 'look',
    clientAnalyticsOrgView: 'look',
    mainAlgoCollapsedState_v1: 'look',
    mainAlgoHeadersOnly_v1: 'look',
    mainAlgoDensity_v1: 'look',
    mainAlgoHeadersExpanded_v1: 'look',
    mainAlgoGroupsOpen_v1: 'look',

    reglamentCategoryInfo: 'data',
    sedoTypesConfigGlobal: 'data',
    compatUnknownStoresSnapshot_v1: 'data',
    bookmarkSavedFilters: 'data',
    notesSnippets: 'data',
    clientAnalyticsCustomTopics: 'data',
    noviceDialogs: 'data',
    noviceLearning: 'data',
    noviceKnowledgeBase: 'data',
    novicePdfText: 'data',
});

/** Ключи прежних версий: сейчас не пишутся, но при полной очистке удаляются. */
const LEGACY_KEYS = new Set([
    'viewPreferences',
    'uiSettingsModalOrder',
    'blacklistWarningAccepted',
    'userGlobalPreferences',
    'reglamentCategoryInfo',
    'sedoTypesConfigGlobal',
]);
const LEGACY_NAME =
    /^(?:copilot|mainAlgo|xmlAnalyzer|novice\.|ac\.studio|searchMetrics|extLinksCategory|compatUnknownStores)/i;

const own = (map, key) => (Object.hasOwn(map, key) ? map[key] : null);

/** Описание записи localStorage или null. @returns {LocalEntry|null} */
export function describeLocalKey(key) {
    const k = String(key);
    const exact = own(LOCAL_ENTRIES, k);
    if (exact) return exact;
    const prefix = Object.keys(LOCAL_PREFIXES).find((p) => k.startsWith(p));
    return prefix ? LOCAL_PREFIXES[prefix] : null;
}

/** Создана ли запись этим приложением. Чужие записи того же адреса не трогаем. */
export function isOwnLocalKey(key) {
    const k = String(key);
    return Boolean(describeLocalKey(k)) || LEGACY_KEYS.has(k) || LEGACY_NAME.test(k);
}
