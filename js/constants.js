'use strict';

// ============================================================================
// БАЗА ДАННЫХ
// ============================================================================
export const DB_NAME = 'CopilotDB';
export const DB_VERSION = 23;
export const CURRENT_SCHEMA_VERSION = '1.7';
export const REMINDERS_STORE_NAME = 'reminders';
export const FAVORITES_STORE_NAME = 'favorites';
export const RECENTLY_DELETED_STORE_NAME = 'recentlyDeleted';
export const RECENTLY_DELETED_TRACKED_STORES = [
    'algorithms',
    'bookmarks',
    'bookmarkFolders',
    'links',
    'extLinks',
    'extLinkCategories',
    'reglaments',
    'blacklistedClients',
    'pdfFiles',
];

// ============================================================================
// КЛЮЧИ ЛОКАЛЬНОГО ХРАНИЛИЩА
// ============================================================================
export const CATEGORY_INFO_KEY = 'reglamentCategoryInfo';
export const IMPORT_UNKNOWN_STORES_SNAPSHOT_KEY = 'compatUnknownStoresSnapshot_v1';
export const SEDO_CONFIG_KEY = 'sedoTypesConfigGlobal';
export const BLACKLIST_WARNING_ACCEPTED_KEY = 'blacklistWarningAccepted';
export const USER_PREFERENCES_KEY = 'userGlobalPreferences';
/** Резервное зеркало флага «режим дня рождения» (IndexedDB — источник истины; localStorage — дубль для диагностики и раннего чтения) */
export const BIRTHDAY_MODE_LOCAL_MIRROR_KEY = 'copilot1co:birthdayModeMirror_v1';
/** Одноразовый автопоказ онбординга: синхронизация с preferences.onboardingTourAutoPromptConsumed */
export const ONBOARDING_AUTO_OFFER_STORAGE_KEY = 'copilot1co:onboardingAutoOffered_v1';
export const EXT_LINKS_MIGRATION_KEY = 'extLinksCategoryMigrationDone_v1';
export const MAIN_ALGO_COLLAPSE_KEY = 'mainAlgoCollapsedState_v1';
/** Резервная копия состояния свёрнутости (localStorage), дублирует данные preferences в IndexedDB */
export const MAIN_ALGO_COLLAPSE_LOCAL_MIRROR_KEY = 'mainAlgoCollapsedState_v1_localMirror';
export const MAIN_ALGO_HEADERS_ONLY_KEY = 'mainAlgoHeadersOnly_v1';
export const MAIN_ALGO_DENSITY_KEY = 'mainAlgoDensity_v1';
export const MAIN_ALGO_HEADERS_EXPANDED_KEY = 'mainAlgoHeadersExpanded_v1';
/** Резервная копия прогресса режима «Обучение» (дублирует IndexedDB) */
export const TRAINING_PROGRESS_BACKUP_KEY = 'copilot1co:trainingProgressBackup_v1';
/** Резервное зеркало пользовательских модулей учебника (IndexedDB + localStorage) */
export const TRAINING_USER_CURRICULUM_BACKUP_KEY = 'copilot1co:trainingUserCurriculumBackup_v1';
/** Резервное зеркало квиз-пакетов наставника (IndexedDB + localStorage) */
export const TRAINING_MENTOR_QUIZ_PACKS_BACKUP_KEY = 'copilot1co:trainingMentorQuizPacksBackup_v1';
export const MAIN_ALGO_GROUPS_OPEN_KEY = 'mainAlgoGroupsOpen_v1';
export const TIMER_STATE_KEY = 'appTimerStateCopilot1CO_v2';

/** Хранилище IndexedDB: стеки отката/повтора по ключу сущности */
export const ENTITY_EDIT_HISTORY_STORE = 'entityEditHistory';
/** Префикс резервного зеркала стеков в localStorage (метаданные, без Blob) */
export const ENTITY_HISTORY_LOCAL_MIRROR_PREFIX = 'Copilot1CO_entityHistMirror_v1_';

// ============================================================================
// АРХИВ
// ============================================================================
export const ARCHIVE_FOLDER_ID = '__archive__';
export const ARCHIVE_FOLDER_NAME = 'Архив';

// ============================================================================
// ПОИСК И ИНДЕКСАЦИЯ
// ============================================================================
export const MAX_REFS_PER_WORD = 500;
export const MIN_TOKEN_LEN_FOR_INDEX = 2;
export const CACHE_TTL = 300000; // 5 минут
/** Максимальный IDF (ограничение для редких терминов) */
export const SEARCH_MAX_IDF = 4;
/** BM25 k1 — насыщение частоты термина в документе */
export const SEARCH_BM25_K1 = 1.2;

/** Лимиты по типам для диверсификации выдачи (макс. в топ-N) */
export const SEARCH_DIVERSITY_LIMITS = {
    algorithm: 12,
    main: 3,
    bookmark: 8,
    bookmark_note: 6,
    link: 8,
    reglament: 6,
    extLink: 6,
    extLinkCategory: 4,
    clientNote: 4,
    bookmarkFolder: 4,
    blacklistedClient: 4,
    reminder: 6,
    pdfAttachment: 6,
    sedoInfoItem: 8,
    sedoInfo: 4,
    shablony_block: 6,
    section_link: 10,
    default: 6,
};

// ============================================================================
// UI И ОТОБРАЖЕНИЕ
// ============================================================================
export const MAX_UPDATE_VISIBLE_TABS_RETRIES = 30;
export const CLIENT_NOTES_MIN_FONT_SIZE = 70;
export const CLIENT_NOTES_MAX_FONT_SIZE = 200;
export const CLIENT_NOTES_FONT_SIZE_STEP = 5;

// ============================================================================
// ВНЕШНИЕ РЕСУРСЫ
// ============================================================================
export const SHABLONY_DOC_ID = '1YIAViw2kOVh4UzLw8VjNns0PHD29lHLr_QaQs3jCGX4';

// ============================================================================
// ДИАЛОГИ И ЭКСПОРТ
// ============================================================================
export const DIALOG_WATCHDOG_TIMEOUT_NEW = 120000; // 2 минуты

// ============================================================================
// ВЕСА ПОЛЕЙ ДЛЯ ПОИСКА
// ============================================================================
export const FIELD_WEIGHTS = {
    algorithms: {
        title: 3.0,
        description: 1.5,
        steps: 1.0,
        tags: 2.6,
        sectionNameForAlgo: 1.2,
        sectionIdForAlgo: 0.8,
    },
    main: {
        title: 3.5,
        description: 1.8,
        steps: 1.2,
    },
    links: {
        title: 2.5,
        description: 1.0,
        link_path: 1.5,
    },
    bookmarks: {
        title: 3.0,
        description: 1.5,
        tags: 2.6,
        url_original: 0.7,
        url_hostname: 1.8,
        url_path_0: 1.2,
        url_path_1: 1.0,
        url_path_2: 0.8,
        url_query_params: 0.5,
        url_fallback_text: 0.3,
        folderName: 2.0,
    },
    reglaments: {
        title: 2.8,
        content: 1.0,
        tags: 2.6,
        categoryName: 1.5,
    },
    extLinks: {
        title: 2.5,
        description: 1.0,
        url_full: 0.8,
        url_hostname: 1.5,
        categoryName: 1.2,
        url_fallback_text: 0.3,
    },
    clientData: {
        notes: 1.0,
    },
    bookmarkFolders: {
        name: 2.0,
    },
    preferences: {
        mainSedoGlobalContent: 1.0,
        tableTitle: 2.2,
        staticListItem: 1.2,
        tableCell: 1.0,
        code: 3.0,
        type: 2.5,
        name: 2.0,
        description: 1.2,
        category_title: 1.0,
    },
    blacklistedClients: {
        organizationName: 2.5,
        inn: 2.0,
        phone: 1.5,
        notes: 1.0,
    },
    clientAnalyticsRecords: {
        titleLine: 1.5,
        inn: 2.0,
        kpp: 1.5,
        phones: 1.5,
        emails: 1.5,
        question: 1.2,
        contextSnippet: 1.0,
        sourceFileName: 1.0,
    },
    default: {
        title: 2.0,
        name: 2.0,
        description: 1.0,
        content: 1.0,
        text: 1.0,
        url: 0.7,
        notes: 1.0,
    },
    shablony: {
        h1: 3.0,
        h2: 2.5,
        h3: 2.0,
        content: 1.0,
    },
};

// ============================================================================
// ТЕКСТЫ ПО УМОЛЧАНИЮ
// ============================================================================
export const DEFAULT_WELCOME_CLIENT_NOTES_TEXT = `   Итак, вы здесь. Трудовой договор специалиста техподдержки 1С-Отчетности у вас в кармане (надеемся). А это значит, что вам вручается ключ от всех дверей... ну, почти от всех. Точнее, экземпляр приложения Copilot 1СО. Эта штука будет притворяться вашим верным помощником и пытаться стать вашим верным другом. Иногда даже успешно. Добро пожаловать в клуб!


    ⭐ ОСНОВЫ

    Главный алгоритм (пространство на главном экране): здесь может быть что угодно для самого быстрого доступа к ключевой информации. По умолчанию задан основной сценарий разговора с клиентом, чтобы был нагляден принцип. Но вы можете (и должны!) этот алгоритм отредактировать под себя кнопкой «Редактировать» над ним. В режиме редактирования смотрите на функционал внимательно — там много интересного.

    Информация по обращению (поле, где вы сейчас читаете этот текст): здесь вы фиксируете детали текущего звонка — ИНН, текст ошибки, что делали и т. д. Сохраняется автоматически. Для очистки есть кнопка «Очистить» (или комбинация Ctrl/Cmd + Shift + Backspace). Ctrl/Cmd + Enter вставит следующий пункт нумерованного списка.

    Другие вкладки содержат алгоритмы, специфичные для различных областей нашей работы, а также полезные ссылки. Их тоже можно редактировать:

    ⌯ "Программа 1С/УП", "СКЗИ", "1СО ЛК", "Веб-Регистратор": Сюда можно добавлять сценарии по частым проблемам и лайфхаки, приобретенные в течение работы.
    ⌯ "Ссылки 1С": Быстрый доступ к нужным разделам программы 1С (быстро копируйте и вставляйте в 1С по Shift + F11).
    ⌯ "Внешние ресурсы": Коллекция полезных сайтов, которые вы будете добавлять. Для удобства их можно организовывать по категориям.
    ⌯ "Регламенты": Наши внутренние инструкции и правила, которые можно структурировать по категориям.
    ⌯ "Закладки": Сохраняйте сюда что угодно — ссылки, тексты, заметки. Можно и нужно организовывать по папкам для лучшего порядка.

    Скрытые разделы: Есть еще две вкладки, по умолчанию они скрыты. Чтобы их добавить, перейдите в Настройки приложения (иконка с шестерней), найдите раздел «Управление разделами» и разрешите их отображение:

    ⌯ "Типы СЭДО": Шпаргалка по кодам сообщений СЭДО.
    ⌯ "Черный список жаб": Ну... Вы поняли. Используйте с умом!


    🛠️ ПОЛЕЗНЫЕ ФУНКЦИИ

    Таймер (в шапке приложения): Удобный таймер для контроля времени удержания клиента и прочих нужд.

    Избранное (иконка со звездой в шапке): Добавляйте в избранное важные алгоритмы, закладки и регламенты для мгновенного доступа. Все они собираются в отдельном разделе, который открывается по клику на эту иконку.

    Глобальный поиск (справа вверху или Alt + F): Ищет АБСОЛЮТНО ПО ВСЕМ данным приложения.

    Настройки (иконка с шестерней или Alt + I):

    ⌯ Настройте цветовую схему, масштаб интерфейса, отступы и скругление углов.
    ⌯ Выберите тему (светлая/темная/системная) или быстро переключите ее кнопкой в шапке.
    ⌯ Измените порядок и видимость вкладок на главном экране.
    ⌯ Укажите ваш добавочный номер для быстрого доступа.

    Горячие клавиши и управление (иконка 'i' или Ctrl/Cmd + Shift + H): Открывает окно со всеми быстрыми клавиатурными комбинациями. Обязательно изучите!

    Импорт / Экспорт данных: Делитесь базой с коллегами, загружайте, создавайте резервные копии и восстанавливайтесь из них.

    Просмотр и редактирование: Клик по любой карточке (алгоритма, закладки и т.д.) откроет окно с деталями. В нем обычно есть кнопки «Редактировать», «Удалить», «Развернуть на весь экран».

    Скриншоты: К многим элементам (шаги алгоритмов, закладки) можно прикреплять скриншоты. В режиме редактирования ищите кнопку «Загрузить/Добавить» или просто вставляйте картинку из буфера обмена (Ctrl/Cmd + V).


🧠 РЕКОМЕНДАЦИИ

    Настоятельно рекомендуется вынести Copilot из браузера как отдельное приложение на рабочем столе — это значительно повысит удобство:

    ⌯ Для Chrome/Edge: Меню (три точки) → Сохранить и поделиться → Создать ярлык...
    ⌯ Для Яндекс Браузера: Меню (три полоски) → Дополнительно → Другие инструменты → Создать ярлык...

    Редактирование всего и вся: Почти любой контент в Copilot можно изменять. Не бойтесь настраивать его под свои нужды, это ОЧЕНЬ поможет вам в работе.

    Структурирование информации: Используйте папки в закладках и категории в регламентах/внешних ресурсах для лучшей организации данных.

    Полноэкранный режим: Большинство окон просмотра и редактирования можно развернуть на весь экран для удобства.

Теперь Вы готовы покорять вершины техподдержки! Не забывайте регулярно обновлять свои знания и данные в Copilot. После изучения этого текста вы можете очистить это поле — данный текст больше не появится.

Удачи в работе! И помните...
Да пребудет с Вами сила!`;
