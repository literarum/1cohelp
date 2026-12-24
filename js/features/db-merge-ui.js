'use strict';

/**
 * Окно «Объединить базы»: файл → что получится → готово.
 *
 * Решать ничего не нужно: ядро (db-merge.js) по умолчанию сохраняет всё из обеих баз. Экран
 * отвечает обычными словами на три вопроса — что добавится, что совпало, что отличается, —
 * а разбор отдельных записей спрятан внутрь раздела для тех, кому он нужен.
 */

import { escapeHtml } from '../utils/html.js';

/** Разделы в том виде, в каком их знает пользователь. Порядок — порядок на экране. */
export const MERGE_SECTIONS = [
    {
        scope: 'algorithms',
        icon: 'fa-list-ol',
        title: 'Алгоритмы',
        n: ['алгоритм', 'алгоритма', 'алгоритмов'],
        group: 'work',
    },
    {
        scope: 'bookmarks',
        icon: 'fa-bookmark',
        title: 'Закладки',
        n: ['закладка', 'закладки', 'закладок'],
        main: 'bookmarks',
        group: 'work',
    },
    {
        scope: 'reglaments',
        icon: 'fa-clipboard-list',
        title: 'Регламенты',
        n: ['регламент', 'регламента', 'регламентов'],
        group: 'work',
    },
    {
        scope: 'links',
        icon: 'fa-link',
        title: 'Ссылки 1С',
        n: ['ссылка', 'ссылки', 'ссылок'],
        group: 'work',
    },
    {
        scope: 'extLinks',
        icon: 'fa-globe',
        title: 'Внешние ресурсы',
        n: ['ресурс', 'ресурса', 'ресурсов'],
        main: 'extLinks',
        group: 'work',
    },
    {
        scope: 'attachments',
        icon: 'fa-image',
        title: 'Картинки и PDF',
        n: ['файл', 'файла', 'файлов'],
        group: 'work',
    },
    {
        scope: 'analytics',
        icon: 'fa-address-book',
        title: 'База клиентов',
        n: ['запись', 'записи', 'записей'],
        main: 'clientAnalyticsRecords',
        group: 'work',
    },
    {
        scope: 'blacklist',
        icon: 'fa-user-slash',
        title: 'Чёрный список',
        n: ['клиент', 'клиента', 'клиентов'],
        group: 'work',
    },
    {
        scope: 'clientData',
        icon: 'fa-sticky-note',
        title: 'Заметки по обращениям',
        n: ['заметка', 'заметки', 'заметок'],
        group: 'own',
    },
    {
        scope: 'favorites',
        icon: 'fa-star',
        title: 'Избранное',
        n: ['запись', 'записи', 'записей'],
        group: 'own',
    },
    {
        scope: 'reminders',
        icon: 'fa-bell',
        title: 'Напоминания',
        n: ['напоминание', 'напоминания', 'напоминаний'],
        group: 'own',
    },
    {
        scope: 'training',
        icon: 'fa-graduation-cap',
        title: 'Обучение и прогресс',
        n: ['запись', 'записи', 'записей'],
        group: 'own',
    },
    {
        scope: 'knowledge',
        icon: 'fa-brain',
        title: 'Память помощника и справочники',
        n: ['набор', 'набора', 'наборов'],
        group: 'own',
    },
    {
        scope: 'preferences',
        icon: 'fa-palette',
        title: 'Оформление и настройки',
        n: ['настройка', 'настройки', 'настроек'],
        group: 'look',
        off: true,
    },
];

const GROUPS = [
    ['work', 'Рабочие материалы'],
    ['own', 'Личное'],
    ['look', 'Внешний вид'],
];

const CHOICES = [
    ['auto', 'Сохранить всё'],
    ['local', 'Моя'],
    ['import', 'Из файла'],
];

const SHOWN_NAMES = 8;
const SHOWN_CONFLICTS = 40;

export function plural(n, [one, few, many]) {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
}
const RECORDS = ['запись', 'записи', 'записей'];
const num = (n) => Number(n || 0).toLocaleString('ru-RU');
const count = (n, forms) => `${num(n)} ${plural(n, forms)}`;

/**
 * Одна строка о разделе — обычным предложением.
 * @param {{add:number, diff:number, same:number, skip?:number}} s
 * @param {string[]} forms — «закладка, закладки, закладок»
 */
export function describeSection(s, forms) {
    const parts = [];
    if (s.add)
        parts.push(
            `${plural(s.add, ['Добавится', 'Добавятся', 'Добавится'])} ${count(s.add, forms)}`,
        );
    if (s.diff) {
        parts.push(
            `${count(s.diff, ['запись отличается', 'записи отличаются', 'записей отличаются'])} — сохраним всё`,
        );
    }
    if (!parts.length) {
        if (s.same) return 'Всё из файла у вас уже есть';
        return s.skip ? 'Перенести нечего' : 'В файле пусто';
    }
    return parts.join(' · ');
}

/** Сколько чего в разделе: различия хранилищ → числа одного раздела. */
export function sectionStats(section, diffs) {
    const sum = (key) => diffs.reduce((a, d) => a + (d[key]?.length || 0), 0);
    const main = section.main && diffs.find((d) => d.storeName === section.main);
    return {
        // Папки и служебные списки не выдаются за «закладки»: считаем главное, если оно изменилось.
        add: main?.importOnly.length || sum('importOnly'),
        diff: sum('conflicts'),
        same: sum('identical'),
        skip: sum('skipped'),
        total: sum('localOnly') + sum('conflicts') + sum('identical'),
        file: sum('importOnly') + sum('conflicts') + sum('identical'),
    };
}

/** Название записи для человека: никогда не номер и не имя таблицы. */
export function recordName(storeName, ...records) {
    const text = (v) =>
        String(v ?? '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    for (const r of records) {
        const found = [
            r?.title,
            r?.name,
            r?.organizationName,
            r?.fileName,
            r?.filename,
            r?.label,
            r?.link,
            r?.url,
            r?.question,
            r?.text,
            r?.notes,
            r?.value?.title,
        ]
            .map(text)
            .find(Boolean);
        if (found) return found.length > 90 ? `${found.slice(0, 89)}…` : found;
    }
    return PLAIN_NAMES[storeName] || 'Запись без названия';
}

const PLAIN_NAMES = {
    screenshots: 'Картинка',
    pdfFiles: 'Документ PDF',
    clientData: 'Заметка по обращению',
    appealArchive: 'Заметка из архива',
    trainingProgress: 'Ваш прогресс в обучении',
    trainingSrsCards: 'Карточка для повторения',
    trainingWeakSpots: 'Тема, которую стоит повторить',
    clientAnalyticsCardMeta: 'Метки карточки клиента',
    favorites: 'Избранная запись',
    preferences: 'Справочник',
};

const PREFERENCE_NAMES = [
    [/dialog/i, 'Переписки помощника'],
    [/knowledge|noviceKb/i, 'База знаний помощника'],
    [/learn|novice/i, 'Опыт помощника'],
    [/snippet|phrase/i, 'Быстрые фразы'],
    [/category/i, 'Категории'],
    [/filter/i, 'Сохранённые фильтры'],
    [/sedo/i, 'Типы сообщений СЭДО'],
    [/background/i, 'Фоновая картинка'],
    [/userPreferences|uiSettings/i, 'Настройки приложения'],
];
const nameOf = (storeName, ...records) => {
    if (storeName === 'preferences') {
        const id = String(records.find((r) => r?.id)?.id || '');
        return PREFERENCE_NAMES.find(([re]) => re.test(id))?.[1] || 'Справочник';
    }
    return recordName(storeName, ...records);
};

/** Значение поля обычным текстом; null — показывать нечего (внутренние данные). */
export function plainValue(value) {
    if (value === null || value === undefined || value === '') return 'пусто';
    if (typeof value === 'boolean') return value ? 'да' : 'нет';
    if (typeof value === 'number') return num(value);
    if (Array.isArray(value)) {
        if (!value.length) return 'пусто';
        if (value.every((v) => typeof v === 'string')) return value.join(', ');
        return count(value.length, ['пункт', 'пункта', 'пунктов']);
    }
    if (typeof value === 'object') return null;
    const s = String(value);
    if (/^\d{4}-\d\d-\d\dT/.test(s) && !Number.isNaN(Date.parse(s))) {
        return new Date(s).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
    }
    return (
        s
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim() || 'пусто'
    );
}

/** Два длинных текста показываются с места, где они расходятся, а не с одинакового начала. */
export function differingParts(a, b, max = 160) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    let from = 0;
    if (Math.max(a.length, b.length) > max && i > 40) {
        const space = a.lastIndexOf(' ', i - 30);
        from = space > 0 ? space + 1 : i - 30;
    }
    const cut = (s) => {
        if (from >= s.length) return s ? '…' : 'пусто';
        const end = from + max;
        return `${from ? '…' : ''}${s.slice(from, end)}${s.length > end ? '…' : ''}`;
    };
    return [cut(a), cut(b)];
}

/**
 * @param {HTMLElement} root — #dbMergeModal
 * @param {object} api — функции ядра и зависимости приложения (db-merge.js)
 */
export function createDbMergeUi(root, api) {
    const $ = (id) => root.querySelector(`#${id}`);
    const view = $('dbMergeStepContainer');
    const input = $('dbMergeFileInput');
    const footer = root.querySelector('.db-merge-footer');
    const cancelBtn = $('dbMergeCancelBtn');
    const startBtn = $('dbMergeStartBtn');
    const footNote = $('dbMergeRiskHint');

    const st = {
        step: 'select', // select → reading → review → apply → done
        file: null,
        text: null,
        exportedAt: null,
        /** Сравнение всех разделов: из него строится экран. */
        full: null,
        kindOf: null,
        off: new Set(),
        open: new Set(),
        /** Решения по отдельным записям: ключ пары → 'local' | 'import'. */
        choices: new Map(),
        ticket: 0,
        busy: false,
        merged: false,
        report: '',
        error: '',
    };

    const diffsOf = (section) => {
        const stores = api.scopeStores[section.scope] || [];
        const list = (st.full?.storeDiffs || []).filter((d) => stores.includes(d.storeName));
        if (!stores.includes('preferences')) return list;
        const kind = section.scope === 'knowledge' ? 'data' : 'look';
        const mine = (r) => st.kindOf(String(r?.id ?? '')) === kind;
        return list.map((d) => ({
            ...d,
            importOnly: d.importOnly.filter(mine),
            localOnly: (d.localOnly || []).filter(mine),
            conflicts: d.conflicts.filter((p) => mine(p.incoming)),
            identical: d.identical.filter((p) => mine(p.incoming)),
        }));
    };
    const isOn = (section) => !st.off.has(section.scope);
    const activeScopes = () => MERGE_SECTIONS.filter(isOn).map((s) => s.scope);
    const pairId = (storeName, p) => `${storeName}|${api.conflictPairKey(p.local, p.incoming)}`;

    // ------------------------------------------------------------------ экраны

    const viewSelect = () => `
        <section class="dbm-start">
            <div class="dbm-merge-art" aria-hidden="true">
                <span class="dbm-base dbm-base--a"><i class="fas fa-database"></i></span>
                <span class="dbm-base dbm-base--b"><i class="fas fa-database"></i></span>
            </div>
            <h3 class="dbm-h">Соберите две базы в одну</h3>
            <p class="dbm-lead">Возьмите файл, который вы или коллега сохранили кнопкой «Экспорт». Всё новое добавится к вашей базе, а ваши записи останутся на месте.</p>
            <div class="dbm-drop" id="dbMergeDropzone">
                <button type="button" id="dbMergeSelectFileBtn" class="dbm-btn dbm-btn--primary dbm-btn--lg">Выбрать файл</button>
                <span class="dbm-drop-hint">или перетащите его сюда</span>
            </div>
            ${st.error ? `<p class="dbm-alert" role="alert"><i class="fas fa-exclamation-circle" aria-hidden="true"></i><span>${escapeHtml(st.error)}</span></p>` : ''}
            <ul class="dbm-facts">
                <li><i class="fas fa-shield-alt" aria-hidden="true"></i><span><b>Ничего не пропадёт</b>Если записи отличаются, сохраним обе или объединим их.</span></li>
                <li><i class="fas fa-clone" aria-hidden="true"></i><span><b>Без повторов</b>Одинаковое не задваивается.</span></li>
                <li><i class="fas fa-undo" aria-hidden="true"></i><span><b>Можно вернуться</b>Перед слиянием сохраним копию вашей базы.</span></li>
            </ul>
            ${historyHtml()}
        </section>`;

    const viewReading = () => `
        <section class="dbm-wait" role="status">
            <span class="dbm-spinner" aria-hidden="true"></span>
            <h3 class="dbm-h">Сравниваем базы</h3>
            <p class="dbm-lead">Ничего не меняем — только смотрим, что нового в файле.</p>
        </section>`;

    const totals = () => {
        const on = MERGE_SECTIONS.filter(isOn).map((s) => sectionStats(s, diffsOf(s)));
        const all = MERGE_SECTIONS.map((s) => sectionStats(s, diffsOf(s)));
        const sum = (list, key) => list.reduce((a, s) => a + s[key], 0);
        return {
            mine: sum(all, 'total'),
            file: sum(all, 'file'),
            add: MERGE_SECTIONS.filter(isOn)
                .flatMap(diffsOf)
                .reduce((a, d) => a + d.importOnly.length, 0),
            diff: sum(on, 'diff'),
            same: sum(on, 'same'),
        };
    };

    const viewReview = () => {
        const t = totals();
        const nothing = !t.add && !t.diff;
        return `
        <section class="dbm-review">
            <div class="dbm-equation">
                <div class="dbm-card"><span class="dbm-card-label">Ваша база</span><b>${num(t.mine)}</b><span>${plural(t.mine, RECORDS)}</span></div>
                <span class="dbm-op" aria-hidden="true"><i class="fas fa-plus"></i></span>
                <div class="dbm-card dbm-card--new"><span class="dbm-card-label">Новое из файла</span><b>${num(t.add)}</b><span>${plural(t.add, RECORDS)}</span></div>
            </div>
            <p class="dbm-file" title="${escapeHtml(st.file?.name || '')}"><i class="fas fa-file-alt" aria-hidden="true"></i><span>${escapeHtml(st.file?.name || '')}</span>${st.exportedAt ? `<small>сохранён ${escapeHtml(st.exportedAt)}</small>` : ''}</p>
            ${nothing ? '<p class="dbm-ok"><i class="fas fa-check-circle" aria-hidden="true"></i><span>Всё из этого файла у вас уже есть. Объединять нечего.</span></p>' : ''}
            ${t.diff ? `<p class="dbm-ok dbm-ok--info"><i class="fas fa-layer-group" aria-hidden="true"></i><span>${count(t.diff, ['запись есть', 'записи есть', 'записей есть'])} в обеих базах, но с разным содержимым. Ничего решать не нужно: дополним вашу запись или сохраним обе. Посмотреть можно внутри раздела.</span></p>` : ''}
            ${notesHtml()}
            ${GROUPS.map(([id, title]) => {
                const rows = MERGE_SECTIONS.filter((s) => s.group === id).filter(
                    (s) => sectionStats(s, diffsOf(s)).file,
                );
                return rows.length
                    ? `<h4 class="dbm-group">${title}</h4><ul class="dbm-list">${rows.map(sectionHtml).join('')}</ul>`
                    : '';
            }).join('')}
        </section>`;
    };

    const notesHtml = () => {
        const notes = st.full?.notes || [];
        if (!notes.length) return '';
        return `<ul class="dbm-notes">${notes
            .map(
                (n) =>
                    `<li><i class="fas fa-info-circle" aria-hidden="true"></i><span>${escapeHtml(n.text.charAt(0).toUpperCase() + n.text.slice(1))}</span></li>`,
            )
            .join('')}</ul>`;
    };

    const sectionHtml = (section) => {
        const diffs = diffsOf(section);
        const s = sectionStats(section, diffs);
        const on = isOn(section);
        const hasDetails = s.add + s.diff > 0;
        const open = st.open.has(section.scope) && hasDetails && on;
        const id = `dbm-${section.scope}`;
        return `
        <li class="dbm-row${on ? '' : ' is-off'}${open ? ' is-open' : ''}" data-scope="${section.scope}">
            <div class="dbm-row-head">
                <${hasDetails && on ? `button type="button" class="dbm-row-main" data-toggle="${section.scope}" aria-expanded="${open}" aria-controls="${id}"` : 'div class="dbm-row-main"'}>
                    <span class="dbm-row-icon" aria-hidden="true"><i class="fas ${section.icon}"></i></span>
                    <span class="dbm-row-text"><b>${section.title}</b><span>${on ? describeSection(s, section.n) : 'Не переносим'}</span></span>
                    ${hasDetails && on ? '<i class="fas fa-chevron-right dbm-row-chevron" aria-hidden="true"></i>' : ''}
                </${hasDetails && on ? 'button' : 'div'}>
                <label class="dbm-switch"><input type="checkbox" class="db-merge-scope-checkbox" value="${section.scope}"${on ? ' checked' : ''} aria-label="Переносить раздел «${section.title}»"><span aria-hidden="true"></span></label>
            </div>
            ${open ? `<div class="dbm-details" id="${id}">${detailsHtml(section, diffs)}</div>` : ''}
        </li>`;
    };

    const detailsHtml = (section, diffs) => {
        const added = diffs.flatMap((d) =>
            section.scope === 'algorithms' ? [] : d.importOnly.map((r) => nameOf(d.storeName, r)),
        );
        // «Картинка ×12» вместо двенадцати одинаковых строк.
        const names = [...added.reduce((m, n) => m.set(n, (m.get(n) || 0) + 1), new Map())];
        const parts = [];
        if (section.scope === 'attachments' && names.length) {
            parts.push('<div data-attachments></div>');
        } else if (names.length) {
            parts.push(
                `<p class="dbm-sub">Добавится</p><ul class="dbm-names">${names
                    .slice(0, SHOWN_NAMES)
                    .map(
                        ([n, k]) =>
                            `<li>${escapeHtml(n)}${k > 1 ? ` <small>× ${num(k)}</small>` : ''}</li>`,
                    )
                    .join(
                        '',
                    )}${names.length > SHOWN_NAMES ? `<li class="dbm-more">и ещё ${num(names.length - SHOWN_NAMES)}</li>` : ''}</ul>`,
            );
        }
        const conflicts = diffs.flatMap((d) => d.conflicts.map((pair) => ({ d, pair })));
        if (conflicts.length) {
            parts.push(
                `<p class="dbm-sub">Отличается</p>${conflicts
                    .slice(0, SHOWN_CONFLICTS)
                    .map(({ d, pair }) => conflictHtml(d.storeName, pair))
                    .join(
                        '',
                    )}${conflicts.length > SHOWN_CONFLICTS ? `<p class="dbm-more">И ещё ${num(conflicts.length - SHOWN_CONFLICTS)} — сохраним всё из обеих баз.</p>` : ''}`,
            );
        }
        return parts.join('');
    };

    const autoText = (storeName, pair) => {
        if (storeName === 'algorithms') {
            return 'Ваши алгоритмы останутся, новые добавятся, а отличающиеся лягут рядом с пометкой «копия из файла».';
        }
        return pair.auto === 'both'
            ? 'Останется ваша запись, а версия из файла добавится рядом.'
            : 'Дополним вашу запись тем, чего в ней нет.';
    };

    const conflictHtml = (storeName, pair) => {
        const key = pairId(storeName, pair);
        const choice = st.choices.get(key) || 'auto';
        const hint = {
            auto: autoText(storeName, pair),
            local: 'Останется ваша запись. Версия из файла не попадёт в базу.',
            import: 'Ваша запись заменится версией из файла.',
        }[choice];
        const fields =
            storeName === 'algorithms'
                ? []
                : api
                      .diffFields(storeName, pair.local, pair.incoming)
                      .map(({ key: k, local, incoming }) => ({
                          label: api.fieldLabel(k),
                          a: plainValue(local),
                          b: plainValue(incoming),
                      }))
                      .filter((f) => f.label && f.a !== null && f.b !== null && f.a !== f.b)
                      .slice(0, 4);
        const title =
            storeName === 'algorithms'
                ? 'Алгоритмы у вас и в файле'
                : nameOf(storeName, pair.local, pair.incoming);
        return `
        <article class="dbm-pair" data-pair="${escapeHtml(key)}">
            <b class="dbm-pair-title">${escapeHtml(title)}</b>
            ${
                fields.length
                    ? `<div class="dbm-compare"><span class="dbm-compare-head">У вас</span><span class="dbm-compare-head">В файле</span>${fields
                          .map((f) => {
                              const label = `<small>${escapeHtml(f.label)}</small>`;
                              const [a, b] = differingParts(f.a, f.b).map(escapeHtml);
                              return `<div>${label}${a}</div><div>${label}${b}</div>`;
                          })
                          .join('')}</div>`
                    : ''
            }
            <div class="dbm-seg" role="radiogroup" aria-label="Что сделать с записью «${escapeHtml(title)}»">${CHOICES.map(
                ([v, label]) =>
                    `<button type="button" role="radio" data-choice="${v}" aria-checked="${v === choice}" tabindex="${v === choice ? 0 : -1}" class="${v === choice ? 'is-selected' : ''}">${label}</button>`,
            ).join('')}</div>
            <p class="dbm-hint">${hint}</p>
        </article>`;
    };

    const viewApply = () => `
        <section class="dbm-wait">
            <span class="dbm-spinner" aria-hidden="true"></span>
            <h3 class="dbm-h">Объединяем базы</h3>
            <p class="dbm-lead" id="dbMergeProgressDetail" role="status">Сохраняем копию вашей базы…</p>
            <div class="dbm-progress" id="dbMergeProgressTrack" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="Ход слияния"><span id="dbMergeProgressBar"></span></div>
        </section>`;

    const viewDone = () => {
        const { inserts, updates } = st.result;
        return `
        <section class="dbm-wait dbm-finish">
            <span class="dbm-check" aria-hidden="true"><i class="fas fa-check"></i></span>
            <h3 class="dbm-h">Базы объединены</h3>
            <p class="dbm-lead">${inserts ? `${plural(inserts, ['Добавлена', 'Добавлены', 'Добавлено'])} ${count(inserts, RECORDS)}` : 'Новых записей нет'}${updates ? `, ${plural(updates, ['дополнена', 'дополнены', 'дополнено'])} ${count(updates, RECORDS)}` : ''}. Все ваши данные на месте.</p>
            <p class="dbm-hint">Приложение перезапустится, чтобы показать общую базу.</p>
            <button type="button" class="dbm-link" data-report><i class="fas fa-download" aria-hidden="true"></i>Скачать отчёт</button>
        </section>`;
    };

    const historyHtml = () => {
        const list = api.history();
        if (!list.length) return '';
        return `<details class="dbm-history"><summary>Прошлые слияния</summary><ul id="dbMergeHistoryList">${list
            .slice(0, 10)
            .map((e) => {
                const d = new Date(e.completedAt);
                const added = e.plannedInserts || 0;
                return `<li><span>${escapeHtml(e.sourceFileName || 'Файл')}</span><small>${Number.isNaN(d.getTime()) ? '' : `${d.toLocaleDateString('ru-RU')} · `}${added ? `добавлено ${num(added)}` : 'без новых записей'}</small></li>`;
            })
            .join('')}</ul></details>`;
    };

    let releasePreview = () => {};
    const render = () => {
        const scroll = view.scrollTop;
        const same = view.dataset.step === st.step;
        view.dataset.step = st.step;
        view.innerHTML = {
            select: viewSelect,
            reading: viewReading,
            review: viewReview,
            apply: viewApply,
            done: viewDone,
        }[st.step]();
        view.scrollTop = same ? scroll : 0;
        releasePreview();
        const attachments = view.querySelector('[data-attachments]');
        if (attachments) {
            const section = MERGE_SECTIONS.find((x) => x.scope === 'attachments');
            releasePreview = api.renderAttachments(attachments, diffsOf(section));
        }

        const review = st.step === 'review';
        footer.classList.toggle('hidden', !review && st.step !== 'done');
        footNote.textContent = review
            ? api.backupDisabled()
                ? 'Резервная копия отключена в настройках.'
                : 'Перед началом предложим сохранить копию вашей базы.'
            : '';
        cancelBtn.classList.toggle('hidden', !review);
        cancelBtn.textContent = 'Другой файл';
        if (st.step === 'done') {
            startBtn.textContent = 'Готово';
            startBtn.disabled = false;
        } else if (review) {
            const t = totals();
            startBtn.textContent = 'Объединить';
            startBtn.disabled = st.busy || (!t.add && !t.diff);
        }
    };

    // ------------------------------------------------------------------ действия

    const readFile = async (file) => {
        if (!file || st.busy) return;
        const ticket = ++st.ticket;
        Object.assign(st, { file, full: null, error: '', step: 'reading' });
        st.choices.clear();
        st.open.clear();
        render();
        try {
            const { unwrapBackupText } = await import('./backup-envelope.js');
            const text = await unwrapBackupText(await file.text());
            if (ticket !== st.ticket) return;
            if (text === null) throw new Error('DbMergePasswordCancelled');
            st.text = text;
            try {
                const d = new Date(JSON.parse(text).exportDate);
                st.exportedAt = Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('ru-RU');
            } catch {
                st.exportedAt = null;
            }
            st.kindOf = (await import('./db-merge-combine.js')).preferenceKind;
            st.full = await api.analyze(
                text,
                MERGE_SECTIONS.map((s) => s.scope),
            );
            if (ticket !== st.ticket) return;
            st.step = 'review';
        } catch (err) {
            if (ticket !== st.ticket) return;
            console.error('[DbMerge] Файл не прочитан:', err);
            st.step = 'select';
            st.error =
                err?.message === 'DbMergePasswordCancelled'
                    ? 'Файл защищён паролем. Чтобы открыть его, нужен пароль.'
                    : /schema|верси/i.test(err?.message || '')
                      ? 'Файл сохранён в более новой версии приложения. Обновите приложение и попробуйте снова.'
                      : 'Это не похоже на файл «Экспорта» из Copilot, или он повреждён. Попробуйте сохранить его заново.';
        }
        render();
    };

    const resolutions = (analysis) => {
        const conflicts = {};
        for (const d of analysis.storeDiffs) {
            for (const p of d.conflicts) {
                const choice = st.choices.get(pairId(d.storeName, p));
                if (!choice) continue;
                const [localId, incomingId] = api.conflictPairKey(p.local, p.incoming).split('::');
                (conflicts[d.storeName] ||= []).push({ localId, incomingId, resolution: choice });
            }
        }
        return {
            perStorePolicy: Object.fromEntries(
                analysis.storeDiffs.map((d) => [d.storeName, 'lossless']),
            ),
            conflicts,
        };
    };

    const progress = (percent, detail) => {
        const bar = $('dbMergeProgressBar');
        if (!bar) return;
        const p = Math.max(0, Math.min(100, Math.round(percent)));
        bar.style.width = `${p}%`;
        $('dbMergeProgressTrack').setAttribute('aria-valuenow', String(p));
        if (detail) $('dbMergeProgressDetail').textContent = detail;
    };

    const start = async () => {
        if (st.step === 'done') return finish();
        if (st.step !== 'review' || st.busy) return undefined;
        const scopes = activeScopes();
        st.busy = true;
        root.setAttribute('aria-busy', 'true');
        st.step = 'apply';
        render();
        const back = (message, level = 'warning') => {
            st.step = 'review';
            api.notify(message, level);
        };
        try {
            const backup = await api.backup();
            if (!backup.ok) {
                back(
                    backup.outcome === 'aborted_by_user'
                        ? 'Слияние отменено. Ничего не изменилось.'
                        : 'Не удалось сохранить копию базы, поэтому слияние не начиналось. Ничего не изменилось.',
                );
                return undefined;
            }
            progress(8, 'Сравниваем записи…');
            // Повторное сравнение: только включённые разделы и состояние базы на эту минуту.
            const analysis = await api.analyze(st.text, scopes);
            const plan = api.buildPlan(analysis, resolutions(analysis));
            progress(20, 'Добавляем записи…');
            await api.apply(plan, (evt) =>
                progress(
                    20 + (evt.applyPercent ?? 0) * 0.78,
                    evt.phase === 'ui_refresh' ? 'Обновляем поиск…' : 'Добавляем записи…',
                ),
            );
            progress(100, 'Готово');
            st.merged = true;
            st.result = api.totals(plan);
            st.report = api.report(st.file?.name || '', analysis, plan, backup.outcome);
            st.step = 'done';
        } catch (e) {
            console.error('[DbMerge] Слияние не выполнено:', e);
            back('Не получилось объединить базы. Ваши данные остались такими, как были.', 'error');
        } finally {
            st.busy = false;
            root.removeAttribute('aria-busy');
            render();
        }
        return undefined;
    };

    /** Разделы держат данные в памяти: без перезапуска они показали бы (и сохранили) старое. */
    const finish = () => {
        startBtn.disabled = true;
        startBtn.textContent = 'Перезапускаем…';
        api.reload();
    };

    const close = () => {
        if (st.busy) return;
        if (st.merged) {
            finish();
            return;
        }
        st.ticket += 1;
        root.classList.add('hidden');
        document.body.classList.remove('overflow-hidden');
        Object.assign(st, { full: null, text: null, file: null });
        releasePreview();
        view.innerHTML = '';
    };

    const downloadReport = () => {
        const url = URL.createObjectURL(
            new Blob([st.report], { type: 'text/plain;charset=utf-8' }),
        );
        const a = document.createElement('a');
        a.href = url;
        a.download = `Отчёт о слиянии ${new Date().toLocaleDateString('ru-RU')}.txt`;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    };

    // ------------------------------------------------------------------ события

    root.querySelectorAll('.db-merge-close-btn').forEach((b) => b.addEventListener('click', close));
    input.addEventListener('change', () => readFile(input.files?.[0]));
    startBtn.addEventListener('click', start);
    cancelBtn.addEventListener('click', () => {
        if (st.busy) return;
        Object.assign(st, { step: 'select', full: null, file: null, text: null, error: '' });
        render();
    });
    view.addEventListener('click', (e) => {
        const at = (sel) => e.target.closest?.(sel);
        if (at('#dbMergeSelectFileBtn')) {
            input.value = '';
            input.click();
            return;
        }
        if (at('[data-report]')) {
            downloadReport();
            return;
        }
        const choice = at('[data-choice]');
        if (choice) {
            const key = choice.closest('[data-pair]').dataset.pair;
            if (choice.dataset.choice === 'auto') st.choices.delete(key);
            else st.choices.set(key, choice.dataset.choice);
            render();
            [...view.querySelectorAll('[data-pair]')]
                .find((p) => p.dataset.pair === key)
                ?.querySelector('.is-selected')
                ?.focus();
            return;
        }
        const toggle = at('[data-toggle]');
        if (toggle) {
            const scope = toggle.dataset.toggle;
            if (!st.open.delete(scope)) st.open.add(scope);
            render();
            view.querySelector(`[data-toggle="${scope}"]`)?.focus();
        }
    });
    view.addEventListener('keydown', (e) => {
        const seg = e.target.closest?.('.dbm-seg');
        if (!seg || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        e.preventDefault();
        const all = [...seg.children];
        const step = e.key === 'ArrowRight' ? 1 : all.length - 1;
        all[(all.indexOf(e.target) + step) % all.length].click();
    });
    view.addEventListener('change', (e) => {
        const box = e.target.closest?.('.db-merge-scope-checkbox');
        if (!box) return;
        if (box.checked) st.off.delete(box.value);
        else st.off.add(box.value);
        render();
        view.querySelector(`.db-merge-scope-checkbox[value="${box.value}"]`)?.focus();
    });
    let depth = 0;
    const drag = (e) => {
        if (st.step !== 'select' && st.step !== 'review') return;
        e.preventDefault();
        if (e.type === 'dragenter') depth += 1;
        if (e.type === 'dragleave') depth = Math.max(0, depth - 1);
        if (e.type === 'drop') {
            depth = 0;
            readFile(e.dataTransfer?.files?.[0]);
        }
        root.classList.toggle('is-dragover', depth > 0);
    };
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((t) => view.addEventListener(t, drag));

    return {
        open() {
            if (st.merged) return;
            Object.assign(st, { step: 'select', file: null, full: null, text: null, error: '' });
            st.off = new Set(MERGE_SECTIONS.filter((s) => s.off).map((s) => s.scope));
            st.open.clear();
            st.choices.clear();
            render();
        },
        close,
        readFile,
    };
}
