'use strict';

/**
 * Полноэкранный журнал изменений (Настройки → «Журнал изменений», окно «Что нового» →
 * «Вся история изменений», ссылка #changelog=4.0.0, палитра команд).
 *
 * Поиск — тот же смысловой движок, что и в разделах (словоформы, опечатки, раскладка);
 * запрос вида «3.10» находит версии. Фильтры: тип изменения (несколько сразу), область
 * приложения, период. Слева — лента по месяцам с подсветкой версии, которая сейчас на экране.
 */

import { escapeHtml } from '../utils/html.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { ASSET_QUERY_VERSION } from '../constants-pwa.js';
import { formatAppVersion } from '../app/app-version.js';
import { Dialog } from '../ui/kit/dialog.js';
import { ui } from '../ui/kit/recipes.js';
import { EmptyState } from '../ui/kit/feedback.js';
import {
    CHANGE_TYPES,
    countFacets,
    filterReleases,
    formatDate,
    getReleases,
    groupByMonth,
    highlightTerms,
    latestRelease,
    plural,
    releaseToText,
    stats,
} from './changelog-model.js';
import {
    dateHtml,
    groupedChangesHtml,
    highlightHtml,
    typeIconHtml,
    versionBadgeHtml,
} from './changelog-render.js';
import {
    getSessionUnseenVersions,
    isWhatsNewEnabled,
    markWhatsNewSeen,
    setWhatsNewEnabled,
} from './whats-new.js';

export const CHANGELOG_MODAL_ID = 'changelogModal';

const PERIODS = [
    ['all', 'За всё время'],
    ['7', 'За неделю'],
    ['30', 'За 30 дней'],
    ['90', 'За 3 месяца'],
    ['365', 'За год'],
];

/** Состояние фильтров живёт весь сеанс: повторное открытие возвращает к тому же виду. */
const filters = { query: '', types: new Set(), area: '', period: 'all' };

let modal = null;
let spy = null;
let searchTimer = 0;

const anchorId = (version) => `cl-v-${String(version).replace(/[^\w-]/g, '-')}`;
const versionLink = (version) => {
    try {
        return `${location.origin}${location.pathname}#changelog=${encodeURIComponent(version)}`;
    } catch {
        return `#changelog=${version}`;
    }
};

/* ------------------------------------------------------------ разметка */

function shellHtml() {
    const s = stats();
    const latest = latestRelease();
    const facets = countFacets(getReleases());
    const build = formatAppVersion(ASSET_QUERY_VERSION);
    const typeChips = Object.entries(CHANGE_TYPES)
        .filter(([type]) => facets.types.get(type))
        .sort((a, b) => a[1].order - b[1].order)
        .map(
            ([
                type,
                meta,
            ]) => `<button type="button" class="cl-chip cl-chip--${type}" data-type="${type}" aria-pressed="false">
                ${typeIconHtml(type)}<span>${escapeHtml(meta.label)}</span><span class="cl-chip__count" data-type-count="${type}">${facets.types.get(type)}</span>
            </button>`,
        )
        .join('');
    const areaOptions = [...facets.areas.entries()]
        .map(
            ([area, n]) =>
                `<option value="${escapeHtml(area)}">${escapeHtml(area)} (${n})</option>`,
        )
        .join('');
    const periodOptions = PERIODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');

    return `
    <div class="cl-shell" role="document">
        <div class="cl-header">
            <div class="cl-header__brand">
                <span class="cl-header__icon" aria-hidden="true"><i class="fas fa-clock-rotate-left"></i></span>
                <div class="min-w-0">
                    <h2 id="${CHANGELOG_MODAL_ID}Title" class="cl-header__title">Журнал изменений</h2>
                    <p class="cl-header__sub">
                        ${s.releases} ${plural(s.releases, 'версия', 'версии', 'версий')} ·
                        ${s.changes} ${plural(s.changes, 'изменение', 'изменения', 'изменений')} ·
                        с ${escapeHtml(formatDate(s.since))}
                        ${latest ? ` · текущая <strong>v${escapeHtml(latest.version)}</strong>` : ''}
                    </p>
                </div>
            </div>
            <button type="button" class="${ui('btn plain none', 'close-modal cl-close')}" aria-label="Закрыть журнал изменений" title="Закрыть (Esc)">
                <i class="fas fa-xmark" aria-hidden="true"></i>
            </button>
        </div>

        <div class="cl-toolbar" role="search">
            <label class="cl-search">
                <i class="fas fa-magnifying-glass cl-search__icon" aria-hidden="true"></i>
                <span class="sr-only">Поиск по журналу</span>
                <input type="search" id="changelogSearch" class="cl-search__input" autocomplete="off" spellcheck="false"
                    placeholder="Поиск: что изменилось, раздел или версия (например, «окна», «поиск pdf», «3.10»)" />
                <kbd class="cl-kbd" aria-hidden="true">/</kbd>
            </label>
            <div class="cl-filters">
                <div class="cl-chips" role="group" aria-label="Тип изменения">${typeChips}</div>
                <div class="cl-selects">
                    <label class="cl-select"><span class="sr-only">Область приложения</span>
                        <i class="fas fa-layer-group" aria-hidden="true"></i>
                        <select id="changelogArea" class="cl-select__input"><option value="">Все области</option>${areaOptions}</select>
                    </label>
                    <label class="cl-select"><span class="sr-only">Период</span>
                        <i class="fas fa-calendar" aria-hidden="true"></i>
                        <select id="changelogPeriod" class="cl-select__input">${periodOptions}</select>
                    </label>
                    <button type="button" class="${ui('btn ghost sm', 'cl-reset')}" id="changelogReset" hidden>
                        <i class="fas fa-rotate-left mr-1" aria-hidden="true"></i>Сбросить
                    </button>
                </div>
            </div>
        </div>

        <div class="cl-layout">
            <nav class="cl-nav" aria-label="Версии по месяцам"><div class="cl-nav__inner" id="changelogNav"></div></nav>
            <div class="cl-feed" id="changelogFeed" tabindex="-1">
                <p class="cl-result" id="changelogResult" aria-live="polite"></p>
                <div class="cl-timeline" id="changelogTimeline"></div>
            </div>
        </div>

        <footer class="cl-footer">
            <label class="cl-footer__toggle">
                <input type="checkbox" id="changelogWhatsNewToggle" class="${ui('check')}" />
                <span>Показывать «Что нового» после обновлений</span>
            </label>
            <span class="cl-footer__build" title="Версия файлов приложения: ${escapeHtml(build.raw)}">
                <i class="fas fa-code-branch" aria-hidden="true"></i> Сборка ${escapeHtml(build.label)}
            </span>
        </footer>
    </div>`;
}

function releaseHtml(entry, terms, unseen, latestVersion) {
    const r = entry.release;
    const badges = [
        versionBadgeHtml(r),
        `<span class="cl-kind cl-kind--${r.kind.id}">${escapeHtml(r.kind.label)}</span>`,
        r.version === latestVersion
            ? '<span class="cl-badge cl-badge--current">Текущая</span>'
            : '',
        unseen.has(r.version) ? '<span class="cl-badge cl-badge--new">Новое</span>' : '',
    ].join('');
    const { html } = groupedChangesHtml(entry.changes, { terms });
    const partial =
        entry.changes.length < r.changes.length
            ? `<p class="cl-release__partial">Показано ${entry.changes.length} из ${r.changes.length} — <button type="button" class="cl-linkbtn" data-show-all="${escapeHtml(r.version)}">показать всю версию</button></p>`
            : '';
    return `<article class="cl-release cl-release--${r.kind.id}" id="${anchorId(r.version)}" data-version="${escapeHtml(r.version)}" aria-labelledby="${anchorId(r.version)}-t">
        <div class="cl-release__rail" aria-hidden="true"><span class="cl-release__dot"></span></div>
        <div class="cl-release__card">
            <div class="cl-release__head">
                <div class="cl-release__badges">${badges}</div>
                ${dateHtml(r)}
                <div class="cl-release__tools">
                    <button type="button" class="${ui('btn ghost icon-sm')}" data-copy-link="${escapeHtml(r.version)}" title="Скопировать ссылку на версию" aria-label="Скопировать ссылку на версию ${escapeHtml(r.version)}"><i class="fas fa-link" aria-hidden="true"></i></button>
                    <button type="button" class="${ui('btn ghost icon-sm')}" data-copy-text="${escapeHtml(r.version)}" title="Скопировать описание версии" aria-label="Скопировать описание версии ${escapeHtml(r.version)}"><i class="fas fa-copy" aria-hidden="true"></i></button>
                </div>
            </div>
            <h3 class="cl-release__title" id="${anchorId(r.version)}-t">${highlightHtml(r.title, terms)}</h3>
            ${r.summary ? `<p class="cl-release__summary">${highlightHtml(r.summary, terms)}</p>` : ''}
            <div class="cl-release__changes">${html}</div>
            ${partial}
        </div>
    </article>`;
}

function navHtml(months, latestVersion, unseen) {
    return months
        .map(
            (m) => `<section class="cl-nav__month">
            <h3 class="cl-nav__label"><span>${escapeHtml(m.label)}</span><span class="cl-nav__count">${m.items.length}</span></h3>
            <ul class="cl-nav__list">${m.items
                .map((e) => {
                    const r = e.release;
                    const marks = `${r.version === latestVersion ? '<span class="cl-nav__dot cl-nav__dot--current" title="Текущая"></span>' : ''}${
                        unseen.has(r.version)
                            ? '<span class="cl-nav__dot cl-nav__dot--new" title="Новое"></span>'
                            : ''
                    }`;
                    return `<li><button type="button" class="cl-nav__item cl-nav__item--${r.kind.id}" data-goto="${escapeHtml(r.version)}" title="${escapeHtml(r.title)}">
                        <span class="cl-nav__ver">${escapeHtml(r.version)}</span>
                        <span class="cl-nav__title">${escapeHtml(r.title)}</span>${marks}
                    </button></li>`;
                })
                .join('')}</ul>
        </section>`,
        )
        .join('');
}

/* ------------------------------------------------------------ отрисовка */

function hasFilters() {
    return !!(filters.query || filters.types.size || filters.area || filters.period !== 'all');
}

function render() {
    if (!modal) return;
    const releases = getReleases();
    const latest = latestRelease(releases);
    const unseen = getSessionUnseenVersions();
    const terms = highlightTerms(filters.query);
    const entries = filterReleases(releases, filters);
    const months = groupByMonth(entries);

    const timeline = modal.querySelector('#changelogTimeline');
    const nav = modal.querySelector('#changelogNav');
    const result = modal.querySelector('#changelogResult');

    if (!entries.length) {
        timeline.replaceChildren(
            EmptyState.create({
                icon: 'fa-magnifying-glass',
                title: 'Ничего не найдено',
                text: 'Попробуйте другие слова или сбросьте фильтры.',
                place: 'section',
            }),
        );
        nav.innerHTML = '';
    } else {
        timeline.innerHTML = months
            .map(
                (m) => `<section class="cl-month-group" data-month="${m.month}">
                <h2 class="cl-month"><span>${escapeHtml(m.label)}</span><span class="cl-month__count">${m.items.length} ${plural(m.items.length, 'версия', 'версии', 'версий')}</span></h2>
                ${m.items.map((e) => releaseHtml(e, terms, unseen, latest?.version)).join('')}
            </section>`,
            )
            .join('');
        nav.innerHTML = navHtml(months, latest?.version, unseen);
    }

    const shownChanges = entries.reduce((n, e) => n + e.changes.length, 0);
    result.textContent = hasFilters()
        ? entries.length
            ? `Найдено: ${entries.length} ${plural(entries.length, 'версия', 'версии', 'версий')}, ${shownChanges} ${plural(shownChanges, 'изменение', 'изменения', 'изменений')}`
            : 'Ничего не найдено'
        : '';
    result.hidden = !hasFilters();

    modal.querySelector('#changelogReset').hidden = !hasFilters();
    for (const chip of modal.querySelectorAll('.cl-chip')) {
        chip.setAttribute('aria-pressed', filters.types.has(chip.dataset.type) ? 'true' : 'false');
    }
    observeScroll();
}

/* ------------------------------------------------- лента: активная версия */

function observeScroll() {
    spy?.disconnect();
    const feed = modal?.querySelector('#changelogFeed');
    if (!feed || typeof IntersectionObserver === 'undefined') return;
    const visible = new Map();
    spy = new IntersectionObserver(
        (records) => {
            for (const rec of records) {
                if (rec.isIntersecting) visible.set(rec.target, rec.boundingClientRect.top);
                else visible.delete(rec.target);
            }
            let top = null;
            for (const [el, y] of visible) if (!top || y < top[1]) top = [el, y];
            if (top) setActiveNav(top[0].dataset.version);
        },
        { root: feed, rootMargin: '0px 0px -65% 0px', threshold: 0 },
    );
    for (const el of feed.querySelectorAll('.cl-release')) spy.observe(el);
}

function setActiveNav(version) {
    const nav = modal?.querySelector('#changelogNav');
    if (!nav) return;
    let active = null;
    for (const b of nav.querySelectorAll('[data-goto]')) {
        const on = b.dataset.goto === version;
        b.classList.toggle('is-active', on);
        if (on) {
            b.setAttribute('aria-current', 'true');
            active = b;
        } else b.removeAttribute('aria-current');
    }
    // Держим активный пункт в видимой части ленты (без прокрутки страницы).
    const box = nav.parentElement;
    if (active && box) {
        const a = active.getBoundingClientRect();
        const r = box.getBoundingClientRect();
        if (a.top < r.top + 8 || a.bottom > r.bottom - 8) {
            box.scrollTop += a.top - r.top - r.height / 3;
        }
    }
}

function scrollToVersion(version, { flash = true, smooth = true } = {}) {
    const feed = modal?.querySelector('#changelogFeed');
    const el = document.getElementById(anchorId(version));
    if (!feed || !el) return false;
    const reduce = document.documentElement.dataset.motion === 'reduce';
    // Отступ на высоту липкого заголовка месяца, чтобы он не закрывал начало карточки.
    const stickyH =
        /** @type {HTMLElement|null} */ (feed.querySelector('.cl-month'))?.offsetHeight || 0;
    const top = Math.max(
        0,
        el.getBoundingClientRect().top -
            feed.getBoundingClientRect().top +
            feed.scrollTop -
            stickyH -
            8,
    );
    feed.scrollTo({ top, behavior: smooth && !reduce ? 'smooth' : 'auto' });
    setActiveNav(version);
    if (flash) {
        el.classList.remove('is-flash');
        void el.offsetWidth;
        el.classList.add('is-flash');
        setTimeout(() => el.classList.remove('is-flash'), 1800);
    }
    return true;
}

/* ------------------------------------------------------------- события */

function wire() {
    const search = modal.querySelector('#changelogSearch');
    search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            filters.query = search.value.trim();
            render();
            modal.querySelector('#changelogFeed').scrollTop = 0;
        }, 140);
    });
    // Escape: сначала очищает непустой поиск, затем закрывает журнал. Перехват на window
    // (раньше общего обработчика полей поиска, который иначе «съедает» Escape в поле).
    window.addEventListener(
        'keydown',
        (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (!modal || modal.classList.contains('hidden')) return;
            const a = document.activeElement;
            if (a && a !== document.body && !modal.contains(a)) return; // активно другое окно
            e.preventDefault();
            e.stopPropagation();
            if (a === search && search.value) {
                search.value = '';
                filters.query = '';
                render();
                return;
            }
            closeChangelog();
        },
        true,
    );

    modal.querySelector('#changelogArea').addEventListener('change', (e) => {
        filters.area = e.target.value;
        render();
    });
    modal.querySelector('#changelogPeriod').addEventListener('change', (e) => {
        filters.period = e.target.value;
        render();
    });

    const toggle = modal.querySelector('#changelogWhatsNewToggle');
    toggle.addEventListener('change', () => setWhatsNewEnabled(toggle.checked));

    modal.addEventListener('click', (e) => {
        const t = /** @type {HTMLElement} */ (e.target);
        if (t.closest('.close-modal')) {
            e.preventDefault();
            closeChangelog();
            return;
        }
        const chip = t.closest('.cl-chip');
        if (chip) {
            const type = chip.dataset.type;
            if (filters.types.has(type)) filters.types.delete(type);
            else filters.types.add(type);
            render();
            return;
        }
        if (t.closest('#changelogReset')) {
            resetFilters();
            render();
            search.focus();
            return;
        }
        const go = t.closest('[data-goto]');
        if (go) {
            scrollToVersion(go.dataset.goto);
            return;
        }
        const all = t.closest('[data-show-all]');
        if (all) {
            const v = all.dataset.showAll;
            resetFilters();
            render();
            requestAnimationFrame(() => scrollToVersion(v, { smooth: false }));
            return;
        }
        const link = t.closest('[data-copy-link]');
        if (link) {
            void copyToClipboard(
                versionLink(link.dataset.copyLink),
                'Ссылка на версию скопирована',
            );
            return;
        }
        const text = t.closest('[data-copy-text]');
        if (text) {
            const r = getReleases().find((x) => x.version === text.dataset.copyText);
            if (r) void copyToClipboard(releaseToText(r), 'Описание версии скопировано');
        }
    });

    // «/» — к поиску (как на GitHub и в Linear), пока журнал открыт и фокус не в поле.
    document.addEventListener('keydown', (e) => {
        if (!modal || modal.classList.contains('hidden')) return;
        if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
        const a = /** @type {HTMLElement|null} */ (document.activeElement);
        if (
            a &&
            (a.tagName === 'INPUT' ||
                a.tagName === 'TEXTAREA' ||
                a.tagName === 'SELECT' ||
                a.isContentEditable)
        )
            return;
        e.preventDefault();
        search.focus();
        search.select();
    });
}

function resetFilters() {
    filters.query = '';
    filters.types.clear();
    filters.area = '';
    filters.period = 'all';
    if (!modal) return;
    modal.querySelector('#changelogSearch').value = '';
    modal.querySelector('#changelogArea').value = '';
    modal.querySelector('#changelogPeriod').value = 'all';
}

function ensureModal() {
    if (modal?.isConnected) return modal;
    modal = document.createElement('div');
    modal.id = CHANGELOG_MODAL_ID;
    modal.className = Dialog.overlayClasses({
        layer: 'system',
        dim: 'strong',
        place: 'flow',
        class: 'cl-overlay',
    });
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', `${CHANGELOG_MODAL_ID}Title`);
    modal.setAttribute('data-mw-off', '');
    modal.innerHTML = shellHtml();
    document.body.append(modal);
    wire();
    return modal;
}

/* ------------------------------------------------------------- API */

/**
 * Открыть журнал. version — прокрутить к версии и подсветить её.
 * @param {{ version?: string, query?: string }} [opts]
 */
export function openChangelog(opts = {}) {
    if (typeof document === 'undefined') return null;
    ensureModal();
    const latest = latestRelease();
    if (latest) markWhatsNewSeen(latest.version);

    if (typeof opts.query === 'string') {
        resetFilters();
        filters.query = opts.query;
        modal.querySelector('#changelogSearch').value = opts.query;
    }
    const target = opts.version && getReleases().find((r) => r.version === String(opts.version));
    if (target && filterReleases(getReleases(), filters).every((e) => e.release !== target)) {
        resetFilters(); // версия скрыта фильтрами — показываем всё
    }
    modal.querySelector('#changelogArea').value = filters.area;
    modal.querySelector('#changelogPeriod').value = filters.period;
    modal.querySelector('#changelogWhatsNewToggle').checked = isWhatsNewEnabled();
    render();

    Dialog.open(modal);
    requestAnimationFrame(() =>
        requestAnimationFrame(() => {
            if (target) scrollToVersion(target.version, { smooth: false });
            else modal.querySelector('#changelogFeed').scrollTop = 0;
            const coarse = window.matchMedia?.('(pointer: coarse)').matches;
            if (!coarse) modal.querySelector('#changelogSearch')?.focus({ preventScroll: true });
        }),
    );
    return modal;
}

export function closeChangelog() {
    if (modal) Dialog.close(modal);
    spy?.disconnect();
}
