'use strict';

import { confirmCriticalDeletion } from '../ui/critical-confirm.js';
import {
    ingestRuntimeHubIssue,
    setRuntimeHubCockpitMirror,
    clearRuntimeHubBuffer,
    getRuntimeHubFaultEntries,
    getRuntimeHubBufferMeta,
} from './runtime-issue-hub.js';
import { mergeHubAndCockpitFaultRows } from './error-stream-merge.js';
import {
    buildCopilotDiagnosticBundle,
    diagnosticBundleToJsonString,
    suggestDiagnosticFilename,
} from './diagnostic-bundle.js';
import { getVisibleModals, getTopmostModal } from '../ui/modals-manager.js';
import {
    runManualHealthDiagnosticFromCockpit,
    buildManualDiagnosticFailureReport,
} from './engineering-cockpit-manual-health.js';
import { getPwaCockpitBlock } from '../app/pwa-register.js';
import { isEngineeringPassword } from './engineering-access.js';
import {
    buildData,
    buildErrors,
    buildOverview,
    buildSettings,
    groupErrorEntries,
} from './engineering-cockpit-dashboard.js';
import {
    buildCockpitLoggingCrosscheck,
    countCockpitLogLevels,
    formatCockpitLogDetail,
    formatCockpitLogNdjson,
    formatCockpitLogText,
    COCKPIT_LOG_FILTER_LEVELS,
    COCKPIT_LOG_LEVEL_LABELS,
    queryCockpitLogEntries,
} from './engineering-cockpit-logging.js';
import { createVirtualLogView } from './engineering-cockpit-logview.js';
import { bindEngineeringCockpitScrollNav } from './engineering-cockpit-scroll-nav.js';
import { getRuntimeTelemetrySupportSnapshot } from './runtime-telemetry-observers.js';
import { getRuntimeFetchInterceptMeta } from './runtime-fetch-intercept.js';
import { APP_VERSION } from '../app/app-version.js';

/** Буфер можно держать большим: список логов виртуализирован и не рисует всё сразу. */
const LOG_BUFFER_LIMIT = 3000;
const UNLOCK_MAX_ATTEMPTS = 5;
const UNLOCK_LOCK_MS = 30000;
const LIVE_RENDER_THROTTLE_MS = 300;

function pickNative(methodName) {
    if (typeof window !== 'undefined') {
        const mapped = window[`__ENGINEERING_NATIVE_${methodName.toUpperCase()}__`];
        if (typeof mapped === 'function') return mapped;
    }
    return typeof console[methodName] === 'function' ? console[methodName].bind(console) : () => {};
}

const nativeConsole = {
    log: pickNative('log'),
    info: pickNative('info'),
    warn: pickNative('warn'),
    error: pickNative('error'),
    debug: pickNative('debug'),
};

const state = {
    initialized: false,
    unlocked: false,
    logs: [],
    errors: [],
    dbSummary: [],
    currentTab: 'overview',
    /** Выбранные уровни (пусто = все). */
    logLevels: new Set(),
    logQuery: '',
    unlockFailures: 0,
    unlockLockedUntil: 0,
    /** Монотонный номер записи в буфере (устойчивый к обрезке хвоста при переполнении). */
    nextLogSeq: 0,
};

let deps = {
    State: null,
    storeConfigs: null,
    getAllFromIndexedDB: null,
    getFromIndexedDB: null,
    showNotification: null,
    /** Регистрирует window.showHealthReportModal (как после onload); вызывать до ручного прогона при гонке инициализации. */
    initUISettingsModalHandlers: null,
};

let refs = null;

/** @type {{ requestUpdate: () => void, detach: () => void } | null} */
let cockpitScrollNavUi = null;

function nowIso() {
    return new Date().toISOString();
}

function safeSerialize(value, maxLen = 900) {
    try {
        if (typeof value === 'string')
            return value.length > maxLen ? `${value.slice(0, maxLen)}…` : value;
        const json = JSON.stringify(value, null, 2);
        if (!json) return String(value);
        return json.length > maxLen ? `${json.slice(0, maxLen)}…` : json;
    } catch {
        return String(value);
    }
}

/** Сериализация аргументов console / объектов ошибок без потери DOM-событий и Error */
function cockpitSerialize(value, maxLen = 900) {
    if (value == null) return String(value);
    if (typeof value === 'string')
        return value.length > maxLen ? `${value.slice(0, maxLen)}…` : value;
    if (value instanceof Error) {
        const s = value.stack || value.message || String(value);
        return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
    }
    if (typeof Event !== 'undefined' && value instanceof Event) {
        const t = value.target;
        const bits = [`type=${value.type || '?'}`];
        if (t instanceof Element) {
            bits.push(`target=<${t.tagName.toLowerCase()}${t.id ? `#${t.id}` : ''}>`);
            if (t instanceof HTMLImageElement) {
                const src = (t.currentSrc || t.src || '').trim();
                if (src) bits.push(`src=${src.length > 500 ? `${src.slice(0, 500)}…` : src}`);
            }
        }
        if (typeof value.message === 'string' && value.message)
            bits.push(`message=${value.message}`);
        const s = bits.join(' ');
        return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
    }
    return safeSerialize(value, maxLen);
}

function pushBounded(arr, item) {
    arr.push(item);
    if (arr.length > LOG_BUFFER_LIMIT) {
        arr.splice(0, arr.length - LOG_BUFFER_LIMIT);
    }
}

function allocateLogSeq() {
    state.nextLogSeq += 1;
    return state.nextLogSeq;
}

let liveRenderTimer = null;

/** Живое обновление вкладки «Логи» (с троттлингом), пока кокпит открыт. */
function scheduleLiveLogRender() {
    if (liveRenderTimer || !refs || !state.unlocked || state.currentTab !== 'logs') return;
    if (refs.modal.classList.contains('hidden')) return;
    liveRenderTimer = setTimeout(() => {
        liveRenderTimer = null;
        if (refs && state.currentTab === 'logs' && !refs.modal.classList.contains('hidden')) {
            renderLogsPanel();
        }
    }, LIVE_RENDER_THROTTLE_MS);
}

function addLog(level, args) {
    pushBounded(state.logs, {
        seq: allocateLogSeq(),
        ts: nowIso(),
        level,
        args: Array.from(args).map((arg) => cockpitSerialize(arg, 2400)),
    });
    scheduleLiveLogRender();
}

function buildRuntimeErrorMessage(errorLike) {
    if (errorLike instanceof Error)
        return errorLike.stack || errorLike.message || String(errorLike);
    if (typeof errorLike === 'string') return errorLike;
    if (typeof Event !== 'undefined' && errorLike instanceof Event)
        return cockpitSerialize(errorLike, 4000);
    return errorLike?.stack || errorLike?.message || safeSerialize(errorLike, 4000);
}

function pushCockpitRuntimeError(source, errorLike, extra = null) {
    const message = buildRuntimeErrorMessage(errorLike);
    pushBounded(state.errors, {
        ts: nowIso(),
        source,
        message,
        extra,
    });
}

function addRuntimeError(source, errorLike, extra = null) {
    try {
        ingestRuntimeHubIssue(source, errorLike, extra, { mirror: true });
    } catch {
        pushCockpitRuntimeError(source, errorLike, extra);
    }
}

function installConsoleInterceptors() {
    if (console.__engineeringCockpitInstalled) return;

    // Как и загрузочный перехватчик в index.html: подробные log/debug попадают в DevTools только
    // при localStorage.copilotDebug === '1'. Раньше после установки кокпита сотни строк шли в консоль
    // всегда — это заметно тормозило страницу с открытыми DevTools. Журнал кокпита пишется всегда.
    let verbose = false;
    try {
        verbose = typeof localStorage !== 'undefined' && localStorage.getItem('copilotDebug') === '1';
    } catch {
        verbose = false;
    }
    const patchMethod = (method, nativeMethod) => {
        const forward = typeof nativeMethod === 'function' ? nativeMethod : nativeConsole.log;
        const quiet = (method === 'log' || method === 'debug') && !verbose;
        console[method] = (...args) => {
            addLog(method, args);
            if (method === 'error') {
                const text = args.map((a) => cockpitSerialize(a, 3500)).join('\n');
                addRuntimeError('console.error', text || '(пустой вызов console.error)');
            }
            if (!quiet) forward(...args);
        };
    };

    patchMethod('log', nativeConsole.log);
    patchMethod('info', nativeConsole.info);
    patchMethod('warn', nativeConsole.warn);
    patchMethod('error', nativeConsole.error);
    patchMethod('debug', nativeConsole.debug);

    console.__engineeringCockpitInstalled = true;
}

function importBootDiagnostics() {
    if (typeof window === 'undefined') return;

    const bootLogs = Array.isArray(window.__ENGINEERING_BOOTLOGS__)
        ? window.__ENGINEERING_BOOTLOGS__
        : [];
    const bootErrors = Array.isArray(window.__ENGINEERING_BOOTERRORS__)
        ? window.__ENGINEERING_BOOTERRORS__
        : [];

    bootLogs.forEach((entry) => {
        const args = Array.isArray(entry.args) ? entry.args : [entry.args];
        pushBounded(state.logs, {
            seq: allocateLogSeq(),
            ts: entry.ts || nowIso(),
            level: entry.level || 'boot',
            args: args.map((arg) => safeSerialize(arg)),
        });
    });

    bootErrors.forEach((entry) => {
        addRuntimeError(entry.source || 'bootstrap.error', safeSerialize(entry.args));
    });

    window.__ENGINEERING_BOOTLOGS__ = [];
    window.__ENGINEERING_BOOTERRORS__ = [];
}

function getDbStoreNames() {
    if (deps.State?.db?.objectStoreNames) {
        return Array.from(deps.State.db.objectStoreNames);
    }
    if (Array.isArray(deps.storeConfigs)) {
        return deps.storeConfigs.map((s) => s.name);
    }
    return [];
}

/** Число записей без чтения их самих; null — посчитать напрямую нельзя. */
function countStore(storeName) {
    const db = deps.State?.db;
    if (typeof db?.transaction !== 'function') return Promise.resolve(null);
    return new Promise((resolve) => {
        try {
            const req = db.transaction(storeName, 'readonly').objectStore(storeName).count();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function refreshDbSummary() {
    const storeNames = getDbStoreNames();
    const rows = [];

    for (const storeName of storeNames) {
        const row = { store: storeName, count: null, status: 'ok' };
        const direct = await countStore(storeName);
        if (direct !== null) {
            row.count = direct;
        } else if (typeof deps.getAllFromIndexedDB === 'function') {
            try {
                const items = await deps.getAllFromIndexedDB(storeName);
                row.count = Array.isArray(items) ? items.length : 0;
            } catch (error) {
                row.status = 'error';
                row.count = null;
                row.error = error?.message || String(error);
            }
        } else {
            row.status = 'unavailable';
            row.error = 'getAllFromIndexedDB dependency missing';
        }
        rows.push(row);
    }

    state.dbSummary = rows;
}

function getSystemOverview() {
    const memory = performance?.memory
        ? {
              usedJSHeapSize: performance.memory.usedJSHeapSize,
              totalJSHeapSize: performance.memory.totalJSHeapSize,
              jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
          }
        : 'memory API unavailable';

    return {
        timestamp: nowIso(),
        app: {
            url: window.location.href,
            userAgent: navigator.userAgent,
            language: navigator.language,
            online: navigator.onLine,
            viewport: { width: window.innerWidth, height: window.innerHeight },
        },
        runtime: {
            logsBuffered: state.logs.length,
            runtimeErrorsBuffered: state.errors.length,
            currentTab: state.currentTab,
            unlocked: state.unlocked,
        },
        logging: buildCockpitLoggingCrosscheck(
            state.logs,
            getRuntimeHubBufferMeta(),
            LOG_BUFFER_LIMIT,
        ),
        observability: {
            telemetryObservers: getRuntimeTelemetrySupportSnapshot(),
            fetchFailureReporting: getRuntimeFetchInterceptMeta(),
        },
        performance: {
            timeOrigin: performance.timeOrigin,
            now: performance.now(),
            memory,
        },
    };
}

function getStateSnapshot() {
    if (!deps.State) return { message: 'State dependency is unavailable' };

    const snapshot = {
        keys: Object.keys(deps.State),
        currentSection: deps.State.currentSection,
        isLoading: deps.State.isLoading,
        userPreferences: deps.State.userPreferences || null,
        dbAvailable: Boolean(deps.State.db),
    };
    return snapshot;
}

function buildMergedErrorsText() {
    return mergeHubAndCockpitFaultRows(getRuntimeHubFaultEntries(2000), state.errors);
}

function currentLogEntries() {
    return queryCockpitLogEntries(state.logs, { levels: state.logLevels, query: state.logQuery });
}

function describeLogFilter() {
    const lv = state.logLevels.size ? [...state.logLevels].join('+') : 'all';
    return state.logQuery ? `${lv}, «${state.logQuery}»` : lv;
}

function renderLogChips(counts) {
    if (!refs?.logChips) return;
    const mk = (id, label) => {
        const active = id === 'all' ? state.logLevels.size === 0 : state.logLevels.has(id);
        return `<button type="button" class="cockpit-chip cockpit-chip--${id}${active ? ' is-active' : ''}" data-cockpit-level="${id}" aria-pressed="${active}"><span>${label}</span><b>${counts[id] ?? 0}</b></button>`;
    };
    refs.logChips.innerHTML = COCKPIT_LOG_FILTER_LEVELS.map((id) =>
        mk(id, COCKPIT_LOG_LEVEL_LABELS[id]),
    ).join('');
}

/** Отрисовка только вкладки «Логи»: счётчики, фильтры, виртуализированный список. */
function renderLogsPanel() {
    if (!refs) return;
    const counts = countCockpitLogLevels(state.logs);
    renderLogChips(counts);
    const filtered = currentLogEntries();
    if (refs.logMeta) {
        refs.logMeta.textContent = !state.logs.length
            ? ''
            : filtered.length === state.logs.length
              ? `Записей: ${filtered.length}`
              : `Найдено ${filtered.length} из ${state.logs.length}`;
    }
    const emptyText = !state.logs.length
        ? 'Журнал пуст.'
        : 'Ничего не нашлось. Измените поиск или выберите «Все».';
    if (!logView && refs.logs) {
        logView = createVirtualLogView({
            viewport: refs.logs,
            onSelect: (entry) => {
                if (!refs.logDetail) return;
                refs.logDetail.hidden = !entry;
                if (refs.logDetailText) refs.logDetailText.textContent = formatCockpitLogDetail(entry);
            },
            onFollowChange: (v) => {
                if (refs.logFollow) refs.logFollow.checked = v;
            },
        });
        if (refs.logFollow) logView.setFollow(refs.logFollow.checked);
    }
    logView?.setEntries(filtered, { emptyText });
}

/** @type {ReturnType<typeof createVirtualLogView> | null} */
let logView = null;

/** Наглядная часть вкладки; технический текст рядом, в свёрнутом <pre>. */
function setView(tab, nodes) {
    refs.views[tab]?.replaceChildren(...nodes.filter(Boolean));
}

const errorGroups = () => groupErrorEntries(getRuntimeHubFaultEntries(2000), state.errors);

async function renderActiveTab() {
    if (!refs) return;
    const tab = state.currentTab;

    // Рисуем только активную вкладку: остальные не тратят время, особенно «Сводка» с async PWA-блоком
    if (tab === 'overview') {
        const overviewData = getSystemOverview();
        try {
            overviewData.pwa = await getPwaCockpitBlock();
        } catch (err) {
            overviewData.pwa = { error: err?.message || String(err) };
        }
        if (state.currentTab === 'overview') {
            refs.overview.textContent = safeSerialize(overviewData, 200000);
            setView(
                'overview',
                buildOverview(overviewData, {
                    dbRows: state.dbSummary,
                    errorKinds: errorGroups().length,
                    version: APP_VERSION,
                }),
            );
        }
    } else if (tab === 'logs') {
        renderLogsPanel();
    } else if (tab === 'errors') {
        setView('errors', buildErrors(errorGroups()));
        refs.errors.textContent = buildMergedErrorsText() || 'Ошибок не зафиксировано.';
    } else if (tab === 'db') {
        setView('db', buildData(state.dbSummary));
        refs.db.textContent = state.dbSummary.length
            ? state.dbSummary
                  .map((row) =>
                      row.status === 'ok'
                          ? `${row.store}: count=${row.count}`
                          : `${row.store}: ${row.status}${row.error ? ` (${row.error})` : ''}`,
                  )
                  .join('\n')
            : 'Сводка БД пока не собрана.';
    } else if (tab === 'state') {
        const snap = getStateSnapshot();
        setView('state', buildSettings(snap));
        refs.state.textContent = safeSerialize(snap, 200000);
    }
    cockpitScrollNavUi?.requestUpdate?.();
}

function activateTab(tabId) {
    state.currentTab = tabId;
    refs.tabButtons.forEach((btn) => {
        const on = btn.dataset.cockpitTab === tabId;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', String(on));
        btn.tabIndex = on ? 0 : -1;
    });
    refs.tabSections.forEach((section) => {
        section.classList.toggle('is-active', section.dataset.cockpitTab === tabId);
    });
    if (refs.cockpitContent) refs.cockpitContent.scrollTop = 0;
    void renderActiveTab();
}

let refreshInFlight = null;

async function refreshCockpitData() {
    // Один обход IndexedDB за раз: повторные клики присоединяются к текущему
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
        try {
            await refreshDbSummary();
            await renderActiveTab();
        } finally {
            refreshInFlight = null;
        }
    })();
    return refreshInFlight;
}

function closeEngineeringCockpit() {
    if (!refs) return;
    refs.modal.classList.add('hidden');
    document.body.classList.remove('modal-open');
}

async function tryUnlock() {
    if (!refs) return;
    const now = Date.now();
    if (state.unlockLockedUntil > now) {
        const sec = Math.ceil((state.unlockLockedUntil - now) / 1000);
        refs.authMessage.textContent = `Слишком много попыток. Повторите через ${sec} с.`;
        return;
    }
    const password = refs.passwordInput.value.trim();
    if (!isEngineeringPassword(password)) {
        state.unlockFailures += 1;
        if (state.unlockFailures >= UNLOCK_MAX_ATTEMPTS) {
            state.unlockFailures = 0;
            state.unlockLockedUntil = now + UNLOCK_LOCK_MS;
            refs.authMessage.textContent = 'Слишком много попыток. Подождите 30 с.';
        } else {
            refs.authMessage.textContent = `Неверный пароль. Осталось попыток: ${UNLOCK_MAX_ATTEMPTS - state.unlockFailures}.`;
        }
        addLog('warn', ['Инженерный режим: неверный пароль']);
        return;
    }
    state.unlockFailures = 0;

    state.unlocked = true;
    refs.auth.classList.add('hidden');
    refs.workspace.classList.remove('hidden');
    refs.shell?.classList.remove('engineering-cockpit-shell--compact');
    refs.passwordInput.value = '';
    refs.authMessage.textContent = '';
    await refreshCockpitData();
}

function bindUi() {
    const modal = document.getElementById('engineeringCockpitModal');
    refs = {
        modal,
        shell: modal?.querySelector('.engineering-cockpit-shell'),
        closeBtn: document.getElementById('engineeringCockpitCloseBtn'),
        auth: document.getElementById('engineeringCockpitAuth'),
        workspace: document.getElementById('engineeringCockpitWorkspace'),
        passwordInput: document.getElementById('engineeringCockpitPasswordInput'),
        unlockBtn: document.getElementById('engineeringCockpitUnlockBtn'),
        authMessage: document.getElementById('engineeringCockpitAuthMessage'),
        refreshBtn: document.getElementById('engineeringCockpitRefreshBtn'),
        runManualDiagnosticBtn: document.getElementById('engineeringCockpitRunManualDiagnosticBtn'),
        clearLogsBtn: document.getElementById('engineeringCockpitClearLogsBtn'),
        copySnapshotBtn: document.getElementById('engineeringCockpitCopySnapshotBtn'),
        exportDiagnosticBtn: document.getElementById('engineeringCockpitExportDiagnosticBtn'),
        tabButtons: Array.from(
            document.querySelectorAll('[data-cockpit-tab].engineering-cockpit-tab-btn'),
        ),
        tabSections: Array.from(
            document.querySelectorAll('.engineering-cockpit-tab[data-cockpit-tab]'),
        ),
        views: Object.fromEntries(
            Array.from(document.querySelectorAll('[data-cockpit-view]')).map((el) => [
                el.getAttribute('data-cockpit-view'),
                el,
            ]),
        ),
        overview: document.getElementById('engineeringCockpitOverview'),
        logs: document.getElementById('engineeringCockpitLogs'),
        logChips: document.getElementById('engineeringCockpitLogChips'),
        logSearch: document.getElementById('engineeringCockpitLogSearch'),
        logFollow: document.getElementById('engineeringCockpitLogFollow'),
        copyLogsBtn: document.getElementById('engineeringCockpitCopyLogsBtn'),
        exportLogsJsonBtn: document.getElementById('engineeringCockpitExportLogsJsonBtn'),
        logDetail: document.getElementById('engineeringCockpitLogDetail'),
        logDetailText: document.getElementById('engineeringCockpitLogDetailText'),
        logDetailCopy: document.getElementById('engineeringCockpitLogDetailCopy'),
        logMeta: document.getElementById('engineeringCockpitLogMeta'),
        logsScrollEndBtn: document.getElementById('engineeringCockpitLogsScrollEndBtn'),
        exportLogsBtn: document.getElementById('engineeringCockpitExportLogsBtn'),
        errors: document.getElementById('engineeringCockpitErrors'),
        db: document.getElementById('engineeringCockpitDb'),
        state: document.getElementById('engineeringCockpitState'),
        cockpitContent: modal?.querySelector('.engineering-cockpit-content'),
        scrollNav: document.getElementById('engineeringCockpitScrollNav'),
        scrollNavUp: document.getElementById('engineeringCockpitScrollUpBtn'),
        scrollNavDown: document.getElementById('engineeringCockpitScrollDownBtn'),
    };

    if (!refs.modal || !refs.closeBtn || !refs.unlockBtn || !refs.passwordInput) return false;

    refs.closeBtn.addEventListener('click', closeEngineeringCockpit);
    /* Закрытие кокпита только по кнопке закрытия и Esc — не по клику на оверлей. */
    const onCockpitDocumentEscape = (event) => {
        if (event.key !== 'Escape') return;
        if (!refs.modal || refs.modal.classList.contains('hidden')) return;
        const visible = getVisibleModals();
        const top = getTopmostModal(visible);
        if (!top || top.id !== refs.modal.id) return;
        event.preventDefault();
        event.stopPropagation();
        closeEngineeringCockpit();
    };
    document.addEventListener('keydown', onCockpitDocumentEscape, true);

    refs.unlockBtn.addEventListener('click', () => {
        void tryUnlock();
    });
    refs.passwordInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            void tryUnlock();
        }
    });

    const rerenderLogs = () => {
        if (state.currentTab === 'logs') renderLogsPanel();
    };

    refs.logChips?.addEventListener('click', (event) => {
        const btn = event.target instanceof Element ? event.target.closest('[data-cockpit-level]') : null;
        if (!btn) return;
        const id = btn.getAttribute('data-cockpit-level');
        if (id === 'all') state.logLevels.clear();
        else if (state.logLevels.has(id)) state.logLevels.delete(id);
        else state.logLevels.add(id);
        rerenderLogs();
    });

    let searchTimer = null;
    refs.logSearch?.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            state.logQuery = refs.logSearch.value.trim();
            rerenderLogs();
        }, 150);
    });

    refs.logFollow?.addEventListener('change', () => {
        logView?.setFollow(refs.logFollow.checked);
    });

    refs.logsScrollEndBtn?.addEventListener('click', () => {
        logView?.scrollToEnd();
    });

    const saveBlob = (text, mime, filename) => {
        const blob = new Blob([text], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const copyText = async (text, okMsg) => {
        if (!text.trim()) {
            deps.showNotification?.('Нечего копировать.', 'info');
            return;
        }
        try {
            if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
            await navigator.clipboard.writeText(text);
            deps.showNotification?.(okMsg, 'success');
        } catch {
            deps.showNotification?.('Не удалось скопировать.', 'error');
        }
    };

    refs.copyLogsBtn?.addEventListener('click', () => {
        const list = currentLogEntries();
        void copyText(formatCockpitLogText(list), `Скопировано записей: ${list.length}.`);
    });

    refs.logDetailCopy?.addEventListener('click', () => {
        void copyText(refs.logDetailText?.textContent || '', 'Запись скопирована.');
    });

    refs.exportLogsBtn?.addEventListener('click', () => {
        const filtered = currentLogEntries();
        const label = describeLogFilter();
        const header = `Copilot 1СО — инженерный режим · журнал\nфильтр: ${label}\nзаписей: ${filtered.length}\nсформировано: ${nowIso()}\n---\n`;
        const text = filtered.length ? header + formatCockpitLogText(filtered) : header + '(пусто)';
        try {
            saveBlob(text, 'text/plain;charset=utf-8', `copilot-cockpit-logs-${Date.now()}.txt`);
            deps.showNotification?.(`Файл журнала сохранён, записей: ${filtered.length}.`, 'success');
        } catch (err) {
            nativeConsole.error('[engineering-cockpit] log export failed', err);
            deps.showNotification?.('Не удалось сохранить журнал.', 'error');
        }
    });

    refs.exportLogsJsonBtn?.addEventListener('click', () => {
        const filtered = currentLogEntries();
        try {
            saveBlob(
                formatCockpitLogNdjson(filtered) + '\n',
                'application/x-ndjson;charset=utf-8',
                `copilot-cockpit-logs-${Date.now()}.ndjson`,
            );
            deps.showNotification?.(`Файл журнала сохранён, записей: ${filtered.length}.`, 'success');
        } catch (err) {
            nativeConsole.error('[engineering-cockpit] ndjson export failed', err);
            deps.showNotification?.('Не удалось сохранить журнал.', 'error');
        }
    });

    refs.refreshBtn?.addEventListener('click', () => {
        void refreshCockpitData();
    });

    refs.runManualDiagnosticBtn?.addEventListener('click', () => {
        void (async () => {
            const btn = refs.runManualDiagnosticBtn;
            if (!btn || btn.disabled) return;
            btn.disabled = true;
            btn.textContent = 'Проверяю…';
            try {
                if (
                    typeof window !== 'undefined' &&
                    typeof window.showHealthReportModal !== 'function' &&
                    typeof deps.initUISettingsModalHandlers === 'function'
                ) {
                    deps.initUISettingsModalHandlers();
                }
                await runManualHealthDiagnosticFromCockpit();
                await refreshCockpitData();
            } catch (err) {
                nativeConsole.error('[engineering-cockpit] manual diagnostic failed', err);
                if (
                    typeof window !== 'undefined' &&
                    typeof window.showHealthReportModal === 'function'
                ) {
                    window.showHealthReportModal(buildManualDiagnosticFailureReport(err));
                } else {
                    deps.showNotification?.(
                        `Диагностика недоступна: ${err?.message || err}`,
                        'error',
                    );
                }
            } finally {
                btn.disabled = false;
                btn.textContent = 'Проверить';
            }
        })();
    });

    refs.clearLogsBtn?.addEventListener('click', async () => {
        const ok = await confirmCriticalDeletion({
            title: 'Очистить журнал и ошибки?',
            what: 'Будут удалены журнал текущего запуска и список ошибок.',
            consequences: [
                'В отчёт для разработчика эти записи уже не попадут.',
                'Данные приложения (закладки, заметки, настройки) не затрагиваются.',
            ],
            hint: 'Если нужен отчёт для разработчика — сначала сохраните его.',
            confirmLabel: 'Да, очистить',
            ackText: 'Я понимаю, что журнал и ошибки будут удалены безвозвратно.',
        });
        if (!ok) return;
        state.logs = [];
        state.errors = [];
        if (refs.logDetail) refs.logDetail.hidden = true;
        clearRuntimeHubBuffer();
        if (typeof window !== 'undefined' && window.BackgroundStatusHUD?.touchRuntimeIssues) {
            try {
                window.BackgroundStatusHUD.touchRuntimeIssues();
            } catch {
                /* ignore */
            }
        }
        void renderActiveTab();
    });
    refs.copySnapshotBtn?.addEventListener('click', async () => {
        const overview = getSystemOverview();
        try {
            overview.pwa = await getPwaCockpitBlock();
        } catch (err) {
            overview.pwa = { error: err?.message || String(err) };
        }
        const snapshot = {
            overview,
            state: getStateSnapshot(),
            db: state.dbSummary,
            errorsMerged: buildMergedErrorsText(),
            errorsCockpit: state.errors.slice(-200),
            errorsHub: getRuntimeHubFaultEntries(200),
            logs: state.logs.slice(-500),
        };
        const text = safeSerialize(snapshot, 400000);
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                deps.showNotification?.(
                    'Снимок состояния скопирован.',
                    'success',
                );
            } else {
                throw new Error('Clipboard API unavailable');
            }
        } catch {
            deps.showNotification?.('Не удалось скопировать снимок состояния.', 'error');
        }
    });

    refs.exportDiagnosticBtn?.addEventListener('click', () => {
        void (async () => {
            try {
                const hud = window.BackgroundStatusHUD;
                const bundle = await buildCopilotDiagnosticBundle({
                    getFromIndexedDB: deps.getFromIndexedDB,
                    getLogs: () => state.logs.slice(-1500),
                    getCockpitErrors: () => state.errors.slice(),
                    getHubFaultEntries: () => getRuntimeHubFaultEntries(2000),
                    getSystemOverview: getSystemOverview,
                    getStateSnapshot: getStateSnapshot,
                    getDbSummary: () => state.dbSummary,
                    getHudDiagnostics: () =>
                        typeof hud?.getDiagnosticsSnapshot === 'function'
                            ? hud.getDiagnosticsSnapshot()
                            : null,
                    getWatchdog: () =>
                        typeof hud?.getWatchdogSnapshot === 'function'
                            ? hud.getWatchdogSnapshot()
                            : null,
                });
                const json = diagnosticBundleToJsonString(bundle);
                const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = suggestDiagnosticFilename();
                a.rel = 'noopener';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                {
                    const revokeHref = url;
                    setTimeout(() => URL.revokeObjectURL(revokeHref), 1000);
                }
                deps.showNotification?.('Отчёт для разработчика сохранён.', 'success');
            } catch (err) {
                nativeConsole.error('[engineering-cockpit] diagnostic export failed', err);
                deps.showNotification?.(
                    `Не удалось собрать отчёт: ${err?.message || err}`,
                    'error',
                );
            }
        })();
    });

    document.querySelectorAll('[data-cockpit-copy]').forEach((btn) => {
        if (btn.dataset.cockpitCopyWired === '1') return;
        btn.dataset.cockpitCopyWired = '1';
        btn.addEventListener('click', async () => {
            const targetId = btn.getAttribute('data-cockpit-copy');
            const el = targetId ? document.getElementById(targetId) : null;
            const text = el?.textContent ?? '';
            if (!text.trim()) {
                deps.showNotification?.('Нечего копировать.', 'info');
                return;
            }
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(text);
                    deps.showNotification?.('Скопировано.', 'success');
                } else {
                    throw new Error('Clipboard API unavailable');
                }
            } catch {
                deps.showNotification?.('Не удалось скопировать.', 'error');
            }
        });
    });

    refs.tabButtons.forEach((btn, i) => {
        btn.addEventListener('click', () => activateTab(btn.dataset.cockpitTab || 'overview'));
        btn.addEventListener('keydown', (event) => {
            const count = refs.tabButtons.length;
            const step = { ArrowRight: 1, ArrowLeft: count - 1 }[event.key];
            if (!step) return;
            event.preventDefault();
            const next = refs.tabButtons[(i + step) % count];
            next.focus();
            next.click();
        });
    });

    cockpitScrollNavUi?.detach();
    if (refs.cockpitContent && refs.scrollNav && refs.scrollNavUp && refs.scrollNavDown) {
        cockpitScrollNavUi = bindEngineeringCockpitScrollNav({
            modal: refs.modal,
            workspace: refs.workspace,
            contentWrap: refs.cockpitContent,
            container: refs.scrollNav,
            upBtn: refs.scrollNavUp,
            downBtn: refs.scrollNavDown,
        });
    } else {
        cockpitScrollNavUi = null;
    }

    return true;
}

export function setEngineeringCockpitDependencies(newDeps) {
    deps = { ...deps, ...newDeps };
}

export function openEngineeringCockpit() {
    if (!refs) return;

    refs.modal.classList.remove('hidden');
    document.body.classList.add('modal-open');
    if (!state.unlocked) {
        refs.shell?.classList.add('engineering-cockpit-shell--compact');
        refs.auth.classList.remove('hidden');
        refs.workspace.classList.add('hidden');
        refs.passwordInput.focus();
        return;
    }
    refs.shell?.classList.remove('engineering-cockpit-shell--compact');
    refs.auth.classList.add('hidden');
    refs.workspace.classList.remove('hidden');
    activateTab(state.currentTab);
    void refreshCockpitData();
    requestAnimationFrame(() => cockpitScrollNavUi?.requestUpdate?.());
}

export function initEngineeringCockpit() {
    if (state.initialized) return;
    installConsoleInterceptors();
    importBootDiagnostics();
    if (!bindUi()) {
        nativeConsole.error('[engineering-cockpit] Required DOM elements not found.');
        return;
    }
    window.openEngineeringCockpit = openEngineeringCockpit;
    state.initialized = true;
    setRuntimeHubCockpitMirror((source, errorLike, extra) => {
        pushCockpitRuntimeError(source, errorLike, extra);
    });
    addLog('info', ['Инженерный режим готов']);
}
