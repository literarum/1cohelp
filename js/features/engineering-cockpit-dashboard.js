/**
 * Экраны инженерного режима: состояние приложения, ошибки, данные и настройки человеческим языком.
 * Чистые функции: данные на входе — узлы на выходе. Технический текст живёт отдельно, в <pre>.
 */

import { tabsConfig } from '../config.js';
import { h } from '../ui/kit/dom.js';
import { facts, group, hero, num, row } from '../ui/kit/rows.js';

/** Названия хранилищ для людей; системное имя показывается рядом мелким шрифтом. */
const STORE_LABELS = {
    algorithms: 'Алгоритмы',
    links: 'Ссылки 1С',
    bookmarks: 'Закладки',
    bookmarkFolders: 'Папки закладок',
    reglaments: 'Регламенты',
    clientData: 'Информация по обращению',
    appealArchive: 'Архив обращений',
    preferences: 'Настройки',
    extLinks: 'Внешние ресурсы',
    extLinkCategories: 'Категории ресурсов',
    searchIndex: 'Поисковый указатель',
    screenshots: 'Снимки экрана',
    pdfFiles: 'Файлы PDF',
    blacklistedClients: 'Чёрный список',
    favorites: 'Избранное',
    recentlyDeleted: 'Недавно удалённые',
    entityEditHistory: 'История правок',
    reminders: 'Напоминания',
    contextLookup: 'Контекстный справочник',
    trainingProgress: 'Обучение: прогресс',
    trainingSrsCards: 'Обучение: карточки',
    trainingWeakSpots: 'Обучение: слабые места',
    trainingUserCurriculum: 'Обучение: свои модули',
    trainingBuiltinCurriculum: 'Обучение: стандартные модули',
    mentorQuizPackages: 'Обучение: тесты наставника',
    clientAnalyticsFiles: 'База клиентов: файлы',
    clientAnalyticsRecords: 'База клиентов: обращения',
    clientAnalyticsFolders: 'База клиентов: папки',
    clientAnalyticsTags: 'База клиентов: теги',
    clientAnalyticsCardMeta: 'База клиентов: пометки',
};

const PREF_LABELS = {
    theme: 'Тема',
    primaryColor: 'Основной цвет',
    backgroundColor: 'Цвет фона',
    customTextColor: 'Цвет текста',
    isBackgroundCustom: 'Свой цвет фона',
    isTextCustom: 'Свой цвет текста',
    fontSize: 'Масштаб, %',
    clientNotesFontSize: 'Размер текста заметок, %',
    borderRadius: 'Скругление углов',
    contentDensity: 'Плотность',
    mainLayout: 'Расположение блоков',
    motionMode: 'Анимации',
    staticHeader: 'Закреплённая шапка',
    showHeaderTimer: 'Таймер в шапке',
    newYearModeEnabled: 'Новогоднее оформление',
    birthdayModeEnabled: 'Оформление «День рождения»',
    noviceMode: 'Режим новичка',
    employeeExtension: 'Добавочный номер',
    showBlacklistUsageWarning: 'Предупреждение о чёрном списке',
    backupReminderEnabled: 'Напоминание о копии',
    disableForcedBackupOnImport: 'Загрузка базы без копии',
    disableForcedBackupOnDbMerge: 'Слияние баз без копии',
    onboardingTourCompleted: 'Обзор приложения пройден',
    onboardingTourAutoPromptConsumed: 'Обзор приложения предложен',
    welcomeTextShownInitially: 'Приветствие показано',
};

const PREF_VALUES = {
    theme: { auto: 'как в системе', dark: 'тёмная', light: 'светлая' },
    motionMode: { auto: 'как в системе', full: 'все', reduced: 'меньше', off: 'выключены' },
    mainLayout: { horizontal: 'рядом', vertical: 'друг под другом' },
};

const plural = (n, one, few, many) => {
    const d = n % 10;
    const t = n % 100;
    if (d === 1 && t !== 11) return one;
    return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
};

export function formatBytes(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return '—';
    if (v < 1024) return `${Math.round(v)} Б`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} КБ`;
    if (v < 1024 ** 3) return `${(v / 1024 / 1024).toFixed(1)} МБ`;
    return `${(v / 1024 ** 3).toFixed(2)} ГБ`;
}

export function formatUptime(ms) {
    const sec = Math.round((Number(ms) || 0) / 1000);
    if (sec < 60) return `${sec} с`;
    const min = Math.floor(sec / 60);
    return min < 60 ? `${min} мин` : `${Math.floor(min / 60)} ч ${min % 60} мин`;
}

/** Готова ли работа без интернета (Service Worker). */
export function describePwa(pwa) {
    if (!pwa || pwa.error) return { text: 'Не удалось проверить', tone: 'bad' };
    if (pwa.supported === false) return { text: 'Браузер не умеет', tone: 'warn' };
    const active = pwa.registration?.active;
    if (active) {
        return active.state === 'activated'
            ? { text: 'Готова', tone: 'ok' }
            : { text: 'Включается', tone: 'warn' };
    }
    if (pwa.registration?.installing || pwa.registration?.waiting)
        return { text: 'Готовится', tone: 'warn' };
    return { text: 'Не включена', tone: 'warn' };
}

/** «Обзор»: одна карточка с выводом и группа главных показателей. */
export function buildOverview(o, { dbRows = [], errorKinds = 0, version = '' } = {}) {
    if (!o || typeof o !== 'object') return [];
    const rows = Array.isArray(dbRows) ? dbRows : [];
    const broken = rows.filter((r) => r?.status !== 'ok').length;
    const offline = o.app?.online === false;
    const mem = o.performance?.memory;
    const used = mem && typeof mem === 'object' ? mem.usedJSHeapSize : null;
    const heap = used && mem.jsHeapSizeLimit ? used / mem.jsHeapSizeLimit : 0;
    const sw = describePwa(o.pwa);
    const total = rows.reduce((s, r) => s + (r?.status === 'ok' ? Number(r.count) || 0 : 0), 0);

    const problems = [
        errorKinds
            ? `${num(errorKinds)} ${plural(errorKinds, 'ошибка', 'ошибки', 'ошибок')} с момента запуска — подробности на странице «Ошибки».`
            : '',
        broken
            ? `Не читается ${num(broken)} ${plural(broken, 'раздел', 'раздела', 'разделов')} базы — смотрите «Данные».`
            : '',
        heap > 0.8 ? 'Память почти заполнена — обновите страницу.' : '',
    ].filter(Boolean);
    return [
        problems.length
            ? hero({ tone: 'warn', title: 'Есть на что взглянуть', text: problems.join(' ') })
            : hero({
                  title: 'Всё в порядке',
                  text: 'Ошибок с момента запуска нет, данные читаются.',
              }),
        group('Приложение', [
            version ? row({ ic: 'fa-tag', title: 'Версия', value: version }) : null,
            row({
                ic: 'fa-wifi',
                title: 'Интернет',
                value: offline ? 'Нет связи' : 'Подключён',
            }),
            row({ ic: 'fa-cloud-arrow-down', title: 'Работа без интернета', value: sw.text }),
            row({
                ic: 'fa-database',
                title: 'Записей в базе',
                value: rows.length ? num(total) : 'считаю…',
            }),
            row({
                ic: 'fa-memory',
                title: 'Память',
                value: used ? formatBytes(used) : 'нет данных',
            }),
            row({
                ic: 'fa-clock',
                title: 'Работает без перезапуска',
                value: formatUptime(o.performance?.now),
            }),
        ]),
    ];
}

/** «Данные»: разделы базы с числом записей; пустые свёрнуты. */
export function buildData(dbRows) {
    const rows = Array.isArray(dbRows) ? dbRows.filter(Boolean) : [];
    if (!rows.length) return [hero({ tone: 'busy', title: 'Считаю записи…' })];
    const count = (r) => Number(r.count) || 0;
    const label = (r) => STORE_LABELS[r.store] || r.store;
    const good = rows.filter((r) => r.status === 'ok');
    const bad = rows.filter((r) => r.status !== 'ok');
    const full = good.filter(count).sort((a, b) => count(b) - count(a));
    const empty = good.filter((r) => !count(r)).map(label);
    const line = (r) =>
        row({
            title: label(r),
            text: STORE_LABELS[r.store] ? r.store : null,
            value: num(count(r)),
        });
    return [
        group(
            'Не читаются',
            bad.map((r) =>
                row({
                    ic: 'fa-triangle-exclamation',
                    tone: 'danger',
                    title: label(r),
                    text: r.error || r.status,
                }),
            ),
        ),
        group('Что хранится', [
            ...full.map(line),
            empty.length
                ? row({
                      title: 'Пустые разделы',
                      value: num(empty.length),
                      key: 'eng-empty-stores',
                      details: h('p', { class: 'nvl-text' }, empty.sort().join(' · ')),
                  })
                : null,
        ]),
    ];
}

const firstLine = (s) =>
    String(s ?? '')
        .split('\n')[0]
        .trim()
        .slice(0, 160);

function fmtTime(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso ?? '') : d.toLocaleTimeString('ru-RU');
}

/**
 * Группы повторяющихся ошибок: источник + первая строка сообщения, число повторов, время последней.
 * Оба буфера записывают одно и то же событие, поэтому счёт — наибольший из двух, а не сумма.
 * @param {Array<{tsIso?:string,source?:string,title?:string,message?:string}>} hubEntries
 * @param {Array<{ts?:string,source?:string,message?:string}>} cockpitEntries
 */
export function groupErrorEntries(hubEntries = [], cockpitEntries = []) {
    const map = new Map();
    const add = (side, ts, source, message, title) => {
        const msg = firstLine(message) || firstLine(title) || 'Без текста';
        const src = String(source || 'unknown');
        const key = `${src}\0${msg}`;
        const g = map.get(key) || {
            source: src,
            message: msg,
            hub: 0,
            own: 0,
            firstTs: ts,
            lastTs: ts,
            text: String(message || title || ''),
        };
        g[side] += 1;
        if (ts && (!g.lastTs || ts > g.lastTs)) g.lastTs = ts;
        if (ts && (!g.firstTs || ts < g.firstTs)) g.firstTs = ts;
        map.set(key, g);
    };
    for (const e of Array.isArray(hubEntries) ? hubEntries : [])
        add('hub', e?.tsIso, e?.source, e?.message, e?.title);
    for (const e of Array.isArray(cockpitEntries) ? cockpitEntries : [])
        add('own', e?.ts, e?.source, e?.message);
    return [...map.values()]
        .map(({ hub, own, ...g }) => ({ ...g, count: Math.max(hub, own) }))
        .sort((a, b) => String(b.lastTs).localeCompare(String(a.lastTs)) || b.count - a.count);
}

/** «Ошибки»: последние сверху, полный текст — внутри строки. */
export function buildErrors(groups, limit = 30) {
    if (!groups.length) {
        return [hero({ title: 'Ошибок нет', text: 'С момента запуска ничего не сломалось.' })];
    }
    return [
        group(
            'С момента запуска',
            groups.slice(0, limit).map((g) =>
                row({
                    ic: 'fa-bug',
                    tone: 'danger',
                    title: g.message,
                    text: `${fmtTime(g.lastTs)} · ${g.source}`,
                    value:
                        g.count > 1
                            ? `${num(g.count)} ${plural(g.count, 'раз', 'раза', 'раз')}`
                            : null,
                    key: `eng-err-${g.source}-${g.message}`,
                    details: h('pre', { class: 'eng-pre' }, g.text || g.message),
                }),
            ),
            groups.length > limit
                ? `Показаны последние ${limit} из ${num(groups.length)}. Остальные — в полном тексте ниже.`
                : null,
        ),
    ];
}

const sectionName = (id) => tabsConfig.find((t) => t.id === id)?.name || id || '—';

const prefValue = (key, v) => {
    if (v === true) return 'да';
    if (v === false) return 'нет';
    if (v === null || v === '') return '—';
    return PREF_VALUES[key]?.[v] || String(v).slice(0, 80);
};

/** «Настройки»: чем сейчас занято приложение и какие настройки сохранены. */
export function buildSettings(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return [];
    const prefs =
        snapshot.userPreferences && typeof snapshot.userPreferences === 'object'
            ? Object.entries(snapshot.userPreferences).filter(
                  ([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v),
              )
            : [];
    const known = prefs
        .filter(([k]) => PREF_LABELS[k])
        .sort(([a], [b]) => PREF_LABELS[a].localeCompare(PREF_LABELS[b], 'ru'));
    const other = prefs.filter(([k]) => !PREF_LABELS[k]).sort(([a], [b]) => a.localeCompare(b));
    return [
        group('Сейчас', [
            row({ title: 'Открытый раздел', value: sectionName(snapshot.currentSection) }),
            row({ title: 'Загрузка', value: snapshot.isLoading ? 'Идёт' : 'Завершена' }),
            row({
                title: 'База данных',
                value: snapshot.dbAvailable ? 'Подключена' : 'Недоступна',
            }),
        ]),
        group('Настройки', [
            ...known.map(([k, v]) => row({ title: PREF_LABELS[k], value: prefValue(k, v) })),
            other.length
                ? row({
                      title: 'Служебные настройки',
                      value: num(other.length),
                      key: 'eng-other-prefs',
                      details: facts(other.map(([k, v]) => [k, prefValue(k, v)])),
                  })
                : null,
        ]),
    ];
}
