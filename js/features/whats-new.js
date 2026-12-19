'use strict';

/**
 * Окно «Что нового» — показывается один раз после обновления приложения.
 *
 * Как решается, показывать ли окно (decideWhatsNew):
 *   • новая установка (профиль пуст на старте) — не показываем, запоминаем текущую версию;
 *   • профиль уже работал, но журнал видит впервые — показываем последнюю версию;
 *   • вышли версии новее последней увиденной — показываем их (сводка, если их несколько);
 *   • пользователь отключил показ — тихо запоминаем версию (история остаётся в настройках).
 * Версия считается увиденной в момент показа: перезагрузка не покажет окно повторно.
 *
 * Окно ждёт, пока скроется оверлей загрузки и закроются другие окна (тур, блокировка),
 * и не мешает работе: появляется в простое, закрывается Esc, щелчком по фону или кнопкой.
 */

import { escapeHtml } from '../utils/html.js';
import { getBootProfile } from '../app/boot-profile.js';
import { getVisibleModals } from '../ui/modals-manager.js';
import { Dialog } from '../ui/kit/dialog.js';
import { ui } from '../ui/kit/recipes.js';
import {
    getReleases,
    latestRelease,
    releasesSince,
    compareVersions,
    plural,
    formatDateShort,
} from './changelog-model.js';
import { groupedChangesHtml, versionBadgeHtml, dateHtml } from './changelog-render.js';

export const WHATS_NEW_STORAGE_KEY = 'copilot.whatsNew.v1';
export const WHATS_NEW_MODAL_ID = 'whatsNewModal';
/** Сколько строк изменений показывать в окне (остальное — в журнале). */
const VISIBLE_CHANGES = 7;
/** Пауза после запуска: окно не должно выскакивать в момент появления интерфейса. */
const SETTLE_MS = 1200;
/** Как долго ждать, пока освободится экран (тур, другие окна), прежде чем отказаться. */
const GIVE_UP_MS = 3 * 60 * 1000;

/** @typedef {{ lastSeen?: string, seenAt?: string, enabled?: boolean, history?: string[] }} WhatsNewState */

/** @returns {WhatsNewState} */
export function readWhatsNewState(storage = safeStorage()) {
    try {
        const raw = storage?.getItem(WHATS_NEW_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

/** @param {WhatsNewState} state */
export function writeWhatsNewState(state, storage = safeStorage()) {
    try {
        storage?.setItem(WHATS_NEW_STORAGE_KEY, JSON.stringify(state));
    } catch {
        /* хранилище недоступно — окно покажется ещё раз, это не страшно */
    }
}

function safeStorage() {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

/** Показывать ли окно после обновлений (по умолчанию — да). */
export function isWhatsNewEnabled(state = readWhatsNewState()) {
    return state.enabled !== false;
}

export function setWhatsNewEnabled(enabled) {
    const state = readWhatsNewState();
    writeWhatsNewState({ ...state, enabled: !!enabled });
}

/**
 * Версии, которые на момент запуска ещё не были увиденными (для меток «Новое» в журнале).
 * Фиксируется один раз за сеанс — до того, как окно отметит версию увиденной.
 */
let sessionUnseen = null;
export function getSessionUnseenVersions() {
    if (sessionUnseen) return sessionUnseen;
    const state = readWhatsNewState();
    sessionUnseen = new Set(
        state.lastSeen ? releasesSince(state.lastSeen).map((r) => r.version) : [],
    );
    return sessionUnseen;
}

/**
 * Чистое решение «показывать ли окно».
 * @param {{ state: WhatsNewState, releases: ReturnType<typeof getReleases>, existingProfile: boolean }} p
 * @returns {{ show: boolean, releases: Array, markSeen: string|null, reason: string }}
 */
export function decideWhatsNew({ state, releases, existingProfile }) {
    const latest = latestRelease(releases);
    if (!latest) return { show: false, releases: [], markSeen: null, reason: 'empty' };
    const lastSeen = state?.lastSeen || '';
    if (lastSeen && compareVersions(lastSeen, latest.version) >= 0) {
        return { show: false, releases: [], markSeen: null, reason: 'up-to-date' };
    }
    let pending;
    if (!lastSeen) {
        if (!existingProfile) {
            return { show: false, releases: [], markSeen: latest.version, reason: 'fresh-install' };
        }
        pending = [latest];
    } else {
        pending = releasesSince(lastSeen, releases);
    }
    if (state?.enabled === false) {
        return { show: false, releases: pending, markSeen: latest.version, reason: 'disabled' };
    }
    return {
        show: pending.length > 0,
        releases: pending,
        markSeen: latest.version,
        reason: 'update',
    };
}

/** Отметить версию увиденной. */
export function markWhatsNewSeen(version) {
    if (!version) return;
    getSessionUnseenVersions(); // зафиксировать «новое» до записи
    const state = readWhatsNewState();
    if (state.lastSeen && compareVersions(state.lastSeen, version) >= 0) return;
    const history = Array.isArray(state.history) ? state.history.slice(-19) : [];
    history.push(version);
    writeWhatsNewState({ ...state, lastSeen: version, seenAt: new Date().toISOString(), history });
}

/* ------------------------------------------------------------------ окно */

function heroHtml(main, count) {
    const eyebrow =
        count > 1
            ? `С прошлого визита — ${count} ${plural(count, 'обновление', 'обновления', 'обновлений')}`
            : 'Приложение обновлено';
    return `<div class="wn-hero">
        <div class="wn-hero__glow" aria-hidden="true"></div>
        <div class="wn-hero__icon" aria-hidden="true"><i class="fas fa-wand-magic-sparkles"></i></div>
        <div class="wn-hero__body">
            <p class="wn-hero__eyebrow">${escapeHtml(eyebrow)}</p>
            <p class="wn-hero__title">${escapeHtml(main.title)}</p>
            <div class="wn-hero__meta"><span class="wn-kind">${escapeHtml(main.kind.label)}</span>${dateHtml(main)}</div>
        </div>
    </div>`;
}

function earlierHtml(rest) {
    if (!rest.length) return '';
    const items = rest
        .map(
            (
                r,
            ) => `<li><button type="button" class="wn-earlier__item" data-open-version="${escapeHtml(r.version)}">
                ${versionBadgeHtml(r)}
                <span class="wn-earlier__title">${escapeHtml(r.title)}</span>
                <span class="wn-earlier__date">${escapeHtml(formatDateShort(r.date))}</span>
                <i class="fas fa-chevron-right wn-earlier__chev" aria-hidden="true"></i>
            </button></li>`,
        )
        .join('');
    return `<section class="wn-earlier" aria-label="Предыдущие обновления">
        <h3 class="wn-earlier__heading">Также в этих обновлениях</h3>
        <ul class="wn-earlier__list">${items}</ul>
    </section>`;
}

/**
 * Собрать и показать окно «Что нового».
 * @param {Array} releases релизы для показа, от новых к старым
 * @returns {HTMLElement | null}
 */
export function showWhatsNew(releases) {
    if (!releases?.length || typeof document === 'undefined') return null;
    document.getElementById(WHATS_NEW_MODAL_ID)?.remove();
    const [main, ...rest] = releases;
    const { html: changesHtml, hidden } = groupedChangesHtml(main.changes, {
        limit: VISIBLE_CHANGES,
    });
    const more = hidden
        ? `<p class="wn-more">и ещё ${hidden} ${plural(hidden, 'изменение', 'изменения', 'изменений')} — в журнале</p>`
        : '';

    const body = `
        ${heroHtml(main, releases.length)}
        <p class="wn-summary">${escapeHtml(main.summary)}</p>
        <div class="wn-changes">${changesHtml}</div>
        ${more}
        ${earlierHtml(rest)}`;
    const footer = `<div class="wn-footer">
        <button type="button" class="${ui('btn surface', 'wn-open-log')}" data-wn-action="log">
            <i class="fas fa-clock-rotate-left mr-2" aria-hidden="true"></i>Вся история изменений
        </button>
        <button type="button" class="${ui('btn', 'wn-ok')}" data-wn-action="ok">Понятно</button>
    </div>`;

    // Обычное окно оконного менеджера: шапка (перетаскивание, «Развернуть», «Свернуть в док»),
    // прокручиваемое тело и закреплённый подвал — как у остальных окон приложения.
    const modal = Dialog.create({
        id: WHATS_NEW_MODAL_ID,
        title: 'Что нового',
        size: 'lg',
        layer: 'viewer',
        layout: 'window',
        panelClass: 'wn-panel',
        headerClass: 'wn-head',
        contentClass: 'wn-content',
        footerClass: 'wn-foot',
        body,
        footer,
    });
    // Рядом с заголовком — номер версии, до которой обновилось приложение.
    modal
        .querySelector(`#${WHATS_NEW_MODAL_ID}Title`)
        ?.insertAdjacentHTML(
            'afterend',
            `<span class="wn-head__ver" title="Текущая версия">${versionBadgeHtml(main)}</span>`,
        );
    modal.setAttribute('aria-describedby', `${WHATS_NEW_MODAL_ID}Summary`);
    modal.querySelector('.wn-summary')?.setAttribute('id', `${WHATS_NEW_MODAL_ID}Summary`);
    document.body.append(modal);

    const close = () => Dialog.close(modal);
    const openLog = (version) => {
        close();
        void import('./changelog-viewer.js').then((m) => m.openChangelog({ version }));
    };
    modal.addEventListener('click', (e) => {
        const t = /** @type {HTMLElement} */ (e.target);
        if (t.closest('.close-modal') || t.closest('[data-wn-action="ok"]')) {
            e.preventDefault();
            close();
            return;
        }
        if (t.closest('[data-wn-action="log"]')) {
            openLog(main.version);
            return;
        }
        const v = t.closest('[data-open-version]');
        if (v) openLog(v.getAttribute('data-open-version'));
    });
    Dialog.open(modal);
    requestAnimationFrame(() => modal.querySelector('[data-wn-action="ok"]')?.focus());
    return modal;
}

/* ---------------------------------------------------------- запуск */

function screenIsBusy() {
    if (typeof document === 'undefined') return true;
    if (document.visibilityState === 'hidden') return true;
    const overlay = document.getElementById('custom-loading-overlay');
    if (overlay && getComputedStyle(overlay).display !== 'none') return true;
    if (document.getElementById('appLockScreen')) return true;
    if (document.querySelector('.driver-popover')) return true; // тур по приложению
    try {
        if (getVisibleModals().length > 0) return true;
    } catch {
        /* менеджер окон ещё не готов */
    }
    return false;
}

let scheduled = false;

/**
 * Запланировать показ после запуска. Вызывается один раз, когда оверлей уже скрыт.
 * @param {{ existingProfile?: boolean, delay?: number }} [opts]
 */
export function initWhatsNew(opts = {}) {
    if (scheduled) return;
    scheduled = true;
    getSessionUnseenVersions();
    const decision = decideWhatsNew({
        state: readWhatsNewState(),
        releases: getReleases(),
        existingProfile: opts.existingProfile ?? getBootProfile().existingProfile,
    });
    if (!decision.show) {
        if (decision.markSeen) markWhatsNewSeen(decision.markSeen);
        return;
    }
    const startedAt = Date.now();
    const attempt = () => {
        // Версию уже отметили в другой вкладке — не показываем дважды.
        const fresh = readWhatsNewState();
        if (fresh.lastSeen && compareVersions(fresh.lastSeen, decision.markSeen) >= 0) return;
        if (screenIsBusy()) {
            if (Date.now() - startedAt < GIVE_UP_MS) setTimeout(attempt, 1500);
            return;
        }
        markWhatsNewSeen(decision.markSeen);
        showWhatsNew(decision.releases);
    };
    setTimeout(attempt, opts.delay ?? SETTLE_MS);
}
