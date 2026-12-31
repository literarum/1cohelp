'use strict';

import { every } from '../services/background.js';
import { formatDateTime } from '../utils/datetime.js';
import { ASSET_QUERY_VERSION } from '../constants-pwa.js';
import { onKeyActivity } from '../services/hotkeys.js';

/** Как часто проверять наличие новой версии, пока вкладка открыта. */
export const PWA_UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Окно «тихого» применения: если новая версия готова в первые секунды после запуска
 * и пользователь ещё ничего не нажал — применяем её сразу (перезагрузка незаметна,
 * данные не теряются). Позже — только по кнопке в баннере.
 */
export const PWA_AUTO_APPLY_WINDOW_MS = 30 * 1000;

/** Сколько ждать controllerchange после SKIP_WAITING, прежде чем перезагрузить принудительно. */
const APPLY_FALLBACK_RELOAD_MS = 4000;

const bootStartedAt = typeof performance !== 'undefined' ? performance.now() : 0;
let userInteracted = false;
/** Эта вкладка сама попросила новую версию активироваться. */
let selfInitiatedApply = false;
let reloading = false;
/** @type {ServiceWorker|null} предотвращает повторную привязку к тому же waiting worker */
let wiredWaiting = null;

/** Один раз на документ: updatefound / фокус-обновления (дубли при head-register + module). */
let registrationLifecycleWired = false;

/** @type {ServiceWorkerRegistration|null} */
let currentRegistration = null;

/** «Позже»: та же версия не предлагается снова раньше этого срока. */
export const PWA_DISMISS_SNOOZE_MS = 60 * 60 * 1000;
/** @type {ServiceWorker|null} */
let snoozedWaiting = null;
let snoozedUntil = 0;

function markInteracted() {
    userInteracted = true;
}
if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', markInteracted, { capture: true, once: true });
    onKeyActivity(markInteracted, { once: true });
}

function reloadOnce() {
    if (reloading) return;
    reloading = true;
    window.location.reload();
}

/**
 * Версия ожидающего SW (сообщение GET_VERSION). Старые SW не отвечают — тогда null.
 * @param {ServiceWorker} worker
 * @returns {Promise<string|null>}
 */
export function requestWorkerVersion(worker, timeoutMs = 1500) {
    return new Promise((resolve) => {
        if (!worker || typeof MessageChannel === 'undefined') {
            resolve(null);
            return;
        }
        const ch = new MessageChannel();
        const t = setTimeout(() => resolve(null), timeoutMs);
        ch.port1.onmessage = (e) => {
            clearTimeout(t);
            resolve(e?.data?.version ? String(e.data.version) : null);
        };
        try {
            worker.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
        } catch {
            clearTimeout(t);
            resolve(null);
        }
    });
}

/** '20261211-0519' → '11.12.2026 05:19' (UTC → местное время). */
function prettyVersion(raw) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(String(raw || ''));
    if (!m) return raw ? String(raw) : '';
    return formatDateTime(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])));
}

/**
 * @returns {HTMLElement}
 */
function ensureUpdateBanner() {
    let el = document.getElementById('pwa-update-banner');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'pwa-update-banner';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    // display задаётся стилем с учётом [hidden]: inline display:flex перебивал атрибут
    // hidden, и кнопка «Позже» не скрывала плашку.
    if (!document.getElementById('pwa-update-banner-style')) {
        const style = document.createElement('style');
        style.id = 'pwa-update-banner-style';
        style.textContent =
            '#pwa-update-banner{display:flex}#pwa-update-banner[hidden]{display:none!important}';
        document.head.appendChild(style);
    }
    el.style.cssText = [
        'position:fixed',
        'top:0',
        'left:0',
        'right:0',
        'z-index:200000',
        'align-items:center',
        'justify-content:center',
        'gap:12px',
        'flex-wrap:wrap',
        'padding:calc(10px + env(safe-area-inset-top,0px)) 14px 10px 14px',
        'font:14px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
        'color:#f9fafb',
        'background:linear-gradient(90deg,#1e1b4b,#312e81)',
        'border-bottom:1px solid rgba(255,255,255,0.12)',
        'box-shadow:0 4px 24px rgba(0,0,0,0.35)',
    ].join(';');
    el.innerHTML = `
<span id="pwa-update-banner-text">Доступна новая версия приложения.</span>
<button type="button" id="pwa-update-apply" style="padding:6px 14px;border-radius:8px;border:none;font:inherit;font-weight:600;cursor:pointer;background:#6366f1;color:#fff">Обновить</button>
<button type="button" id="pwa-update-dismiss" style="padding:6px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.35);font:inherit;cursor:pointer;background:transparent;color:#e5e7eb">Позже</button>
`.trim();
    document.body.appendChild(el);
    return el;
}

/**
 * Просит ожидающий SW активироваться и перезагружает страницу, когда он возьмёт управление.
 * @param {ServiceWorker} waiting
 */
function applyWaiting(waiting) {
    selfInitiatedApply = true;
    navigator.serviceWorker.addEventListener('controllerchange', reloadOnce, { once: true });
    try {
        waiting.postMessage({ type: 'SKIP_WAITING' });
    } catch {
        /* no-op */
    }
    // Если controllerchange не пришёл (SW уже активен в другой вкладке и т.п.) — всё равно
    // перезагружаемся: новая версия уже в кэше.
    setTimeout(reloadOnce, APPLY_FALLBACK_RELOAD_MS);
}

function shouldAutoApply() {
    if (userInteracted) return false;
    const now = typeof performance !== 'undefined' ? performance.now() : Infinity;
    return now - bootStartedAt <= PWA_AUTO_APPLY_WINDOW_MS;
}

/**
 * @param {ServiceWorkerRegistration} registration
 */
function wireWaitingWorker(registration) {
    const waiting = registration.waiting;
    if (!waiting || !navigator.serviceWorker.controller) return;
    if (wiredWaiting === waiting) return;
    if (snoozedWaiting === waiting && Date.now() < snoozedUntil) return;
    wiredWaiting = waiting;

    if (shouldAutoApply()) {
        applyWaiting(waiting);
        return;
    }

    const banner = ensureUpdateBanner();
    const text = document.getElementById('pwa-update-banner-text');
    const btnApply = document.getElementById('pwa-update-apply');
    const btnDismiss = document.getElementById('pwa-update-dismiss');
    if (!text || !btnApply || !btnDismiss) return;

    text.textContent = 'Доступна новая версия приложения.';
    btnApply.textContent = 'Обновить';
    btnApply.disabled = false;
    btnDismiss.disabled = false;
    btnDismiss.hidden = false;
    banner.hidden = false;

    requestWorkerVersion(waiting).then((v) => {
        if (v && wiredWaiting === waiting && !banner.hidden && !btnApply.disabled) {
            text.textContent = `Доступна новая версия приложения (${prettyVersion(v)}).`;
        }
    });

    btnDismiss.onclick = () => {
        banner.hidden = true;
        // Та же версия вернётся не раньше чем через час (проверки по фокусу/таймеру
        // раньше показывали плашку сразу снова); более новая — как обычно.
        snoozedWaiting = waiting;
        snoozedUntil = Date.now() + PWA_DISMISS_SNOOZE_MS;
        wiredWaiting = null;
    };

    btnApply.onclick = () => {
        text.textContent = 'Применяем обновление…';
        btnApply.disabled = true;
        btnDismiss.disabled = true;
        applyWaiting(waiting);
    };
}

/**
 * Новая версия была активирована из другой вкладки: эта вкладка работает на старом коде,
 * а файлы уже отдаются новые. Предлагаем перезагрузиться.
 */
function showUpdatedElsewhereBanner() {
    const banner = ensureUpdateBanner();
    const text = document.getElementById('pwa-update-banner-text');
    const btnApply = document.getElementById('pwa-update-apply');
    const btnDismiss = document.getElementById('pwa-update-dismiss');
    if (!text || !btnApply || !btnDismiss) return;
    text.textContent = 'Приложение обновлено в другой вкладке.';
    btnApply.textContent = 'Перезагрузить';
    btnApply.disabled = false;
    btnDismiss.disabled = false;
    btnDismiss.hidden = false;
    btnApply.onclick = reloadOnce;
    btnDismiss.onclick = () => {
        banner.hidden = true;
    };
    banner.hidden = false;
}

/**
 * @param {ServiceWorkerRegistration} registration
 */
function listenForInstallingWorker(registration) {
    if (!registration || typeof registration.addEventListener !== 'function') return;
    registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
            if (installing.state === 'installed') wireWaitingWorker(registration);
        });
    });
}

/** Сколько ждать ответа сайта, выясняя причину неудачной проверки. */
const PROBE_TIMEOUT_MS = 10 * 1000;
/** Сколько ждать скачивания новой версии при ручной проверке. */
const INSTALL_WAIT_MS = 60 * 1000;

/**
 * Почему браузер не смог прочитать sw.js: сам он сообщает об этом одной общей ошибкой.
 * @param {string} url
 * @returns {Promise<{status: string, code?: number}>}
 */
async function explainUpdateFailure(url) {
    if (navigator.onLine === false) return { status: 'offline' };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS);
    try {
        const res = await fetch(url, { cache: 'no-store', signal: abort.signal });
        if (!res.ok) return { status: 'refused', code: res.status };
        if (!/javascript|ecmascript/i.test(res.headers.get('content-type') || ''))
            return { status: 'replaced' };
        return { status: 'failed' }; // сейчас файл доступен: сбой был временным
    } catch {
        return { status: 'unreachable' };
    } finally {
        clearTimeout(timer);
    }
}

/** Ждёт конца установки. false — за отведённое время файлы не успели скачаться. */
function waitForInstall(worker) {
    return new Promise((resolve) => {
        let timer = 0;
        const done = () => {
            if (worker.state === 'installing') return;
            clearTimeout(timer);
            worker.removeEventListener('statechange', done);
            resolve(true);
        };
        worker.addEventListener('statechange', done);
        timer = setTimeout(() => {
            worker.removeEventListener('statechange', done);
            resolve(false);
        }, INSTALL_WAIT_MS);
        done();
    });
}

/**
 * Ручная проверка обновления (кнопка в настройках).
 * status: none — новой версии нет; ready — готова; downloading — ещё скачивается;
 * incomplete — найдена, но скачалась не целиком; offline, unreachable, refused, replaced, failed —
 * проверить не удалось; unsupported — браузер не умеет.
 * @returns {Promise<{status: string, code?: number}>}
 */
export async function checkForAppUpdateNow() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator))
        return { status: 'unsupported' };
    let reg;
    let found = null;
    const onFound = () => {
        found = reg.installing || found;
    };
    try {
        reg = currentRegistration || (await navigator.serviceWorker.getRegistration());
        if (!reg) return { status: 'unsupported' };
        reg.addEventListener('updatefound', onFound);
        try {
            await reg.update();
        } catch (err) {
            console.warn('[pwa] update check failed', err);
            // Уже скачанную раньше версию можно поставить и без связи.
            if (!reg.waiting) {
                const url = reg.active?.scriptURL || new URL('sw.js', window.location.href).href;
                return await explainUpdateFailure(url);
            }
        }
        const installing = reg.installing || found;
        const finished = installing ? await waitForInstall(installing) : true;
        if (reg.waiting && navigator.serviceWorker.controller) {
            wiredWaiting = null;
            snoozedWaiting = null; // пользователь сам спросил — «Позже» больше не действует
            userInteracted = true; // пользователь сам нажал — показываем баннер, не перезагружаем
            wireWaitingWorker(reg);
            return { status: 'ready' };
        }
        if (!finished) return { status: 'downloading' };
        if (installing?.state === 'redundant') return { status: 'incomplete' };
        return { status: 'none' };
    } catch (err) {
        console.warn('[pwa] update check failed', err);
        return { status: 'failed' };
    } finally {
        reg?.removeEventListener?.('updatefound', onFound);
    }
}

/**
 * Итог проверки словами: short — на кнопке, note — что случилось и что делать.
 * @param {{status: string, code?: number}} result
 * @returns {{short: string, note: string}}
 */
export function describeUpdateCheck({ status, code }) {
    const failed = 'Не удалось проверить';
    const filter = 'Похоже на прокси, антивирус или сетевой фильтр.';
    const texts = {
        none: ['Установлена последняя версия', ''],
        ready: ['Новая версия готова — см. панель сверху', ''],
        downloading: [
            'Новая версия скачивается',
            'Сеть медленная. Когда загрузка закончится, сверху появится панель с кнопкой «Обновить».',
        ],
        incomplete: [
            'Новая версия не скачалась',
            'Она вышла, но часть файлов загрузить не удалось. Работает прежняя версия. Повторите через несколько минут.',
        ],
        offline: [failed, 'Нет подключения к интернету.'],
        unreachable: [
            failed,
            'Сайт приложения не отвечает. Проверьте интернет и VPN; возможно, доступ закрыт в рабочей сети.',
        ],
        refused: [
            failed,
            code >= 500
                ? `Сайт приложения временно не работает (код ${code}). Повторите позже.`
                : `Доступ к файлу обновления закрыт (код ${code}). ${filter}`,
        ],
        replaced: [failed, `Вместо файла обновления пришла другая страница. ${filter}`],
        failed: [failed, 'Сбой был временным. Повторите проверку.'],
        unsupported: ['Обновления недоступны в этом браузере', ''],
    };
    const [short, note] = texts[status] || texts.failed;
    return { short, note };
}

/**
 * Публичное состояние для диагностики (второй контур наблюдения).
 */
export function getPwaRuntimeSnapshot() {
    const sw = navigator.serviceWorker;
    const ctrl = sw && sw.controller;
    return {
        supported: Boolean(sw),
        controller: Boolean(ctrl),
        assetQueryVersion: ASSET_QUERY_VERSION,
        controllerScriptUrl: ctrl ? ctrl.scriptURL : null,
        controllerState: ctrl ? ctrl.state : null,
    };
}

/**
 * Снимок PWA для машинного отделения и diagnostic bundle: синхронные поля + регистрация SW.
 * @returns {Promise<Record<string, unknown>>}
 */
export async function getPwaCockpitBlock() {
    const snapshot = getPwaRuntimeSnapshot();
    if (!snapshot.supported) {
        return { ...snapshot, registration: null, note: 'Service Worker API недоступен' };
    }
    try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) {
            return {
                ...snapshot,
                registration: null,
                note: 'Регистрация SW не найдена',
            };
        }
        const slim = (w) =>
            w && typeof w === 'object' ? { state: w.state, scriptURL: w.scriptURL } : null;
        return {
            ...snapshot,
            registration: {
                scope: reg.scope,
                installing: slim(reg.installing),
                waiting: slim(reg.waiting),
                active: slim(reg.active),
            },
        };
    } catch (err) {
        return {
            ...snapshot,
            registration: null,
            registrationError: err?.message || String(err),
        };
    }
}

/**
 * Регистрация SW и проверка обновлений (фокус / видимость).
 */
export function initPwaShell() {
    if (!('serviceWorker' in navigator)) {
        return;
    }

    const swUrl =
        typeof window.__COPILOT_SW_URL__ === 'string' && window.__COPILOT_SW_URL__
            ? window.__COPILOT_SW_URL__
            : new URL('sw.js', window.location.href).href;
    const scope =
        typeof window.__COPILOT_SW_SCOPE__ === 'string' && window.__COPILOT_SW_SCOPE__
            ? window.__COPILOT_SW_SCOPE__
            : new URL('./', window.location.href).href;

    const hadController = Boolean(navigator.serviceWorker.controller);
    if (!window.__COPILOT_PWA_CONTROLLER_WATCH__) {
        window.__COPILOT_PWA_CONTROLLER_WATCH__ = true;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            // Первая установка SW (страница не была под контролем) — ничего не делаем.
            if (!hadController || selfInitiatedApply || reloading) return;
            showUpdatedElsewhereBanner();
        });
    }

    navigator.serviceWorker
        .register(swUrl, { scope, updateViaCache: 'none' })
        .then((registration) => {
            if (!registration) return;
            currentRegistration = registration;
            if (!registrationLifecycleWired) {
                registrationLifecycleWired = true;
                listenForInstallingWorker(registration);
            }
            if (registration.waiting) wireWaitingWorker(registration);

            const check = () => registration.update().catch(() => {});
            // Сразу после запуска: если вышла новая версия, она успеет установиться
            // и примениться в окне тихого обновления.
            check();
            if (!window.__COPILOT_PWA_LIFECYCLE_REFRESH__) {
                window.__COPILOT_PWA_LIFECYCLE_REFRESH__ = true;
                window.addEventListener('focus', check);
                window.addEventListener('online', check);
                // Вкладка может часами оставаться открытой без событий фокуса.
                every('app.update', check, {
                    ms: PWA_UPDATE_CHECK_INTERVAL_MS,
                    skipHidden: true,
                    onVisible: true,
                });
            }
        })
        .catch((err) => {
            console.warn('[pwa] service worker registration failed', err);
        });
}
