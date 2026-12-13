'use strict';

import { getCoreService, notify } from '../core/kernel.js';
import { waitForUiPaint } from '../utils/ui-paint.js';

let deps = {
    NotificationService: null,
    loadingOverlayManager: null,
    appInit: null,
    initGoogleDocSections: null,
    setupTabsOverflow: null,
    initTabClickDelegation: null,
    updateVisibleTabs: null,
    initUISettingsModalHandlers: null,
    backgroundStatusHUD: null,
    /** Optional: array of functions to run after initUISettingsModalHandlers (e.g. PDF export) */
    afterInitCallbacks: null,
};

export function setOnloadHandlerDependencies(dependencies) {
    deps = { ...deps, ...dependencies };
}

export function registerOnloadHandler() {
    window.onload = async () => {
        console.log('window.onload: Страница полностью загружена.');
        const appContent = document.getElementById('appContent');
        const resolvedNotificationService =
            deps.NotificationService || getCoreService('NotificationService');

        // Показываем appContent за оверлеем сразу, чтобы во время appInit интерфейс реально загружался и отрисовывался; при снятии оверлея пользователь видит уже готовый UI.
        if (appContent) {
            appContent.classList.remove('hidden');
            appContent.style.display = '';
            appContent.style.visibility = 'visible';
            appContent.style.opacity = '1';
            console.log(
                '[window.onload] appContent показан за оверлеем для фоновой загрузки интерфейса.',
            );
        }

        if (resolvedNotificationService?.init) {
            resolvedNotificationService.init();
        } else {
            console.error('NotificationService не определен в window.onload!');
        }

        if (deps.loadingOverlayManager?.createAndShow) {
            if (!deps.loadingOverlayManager.overlayElement) {
                console.log('[window.onload] Overlay not shown by earlyAppSetup, creating it now.');
                deps.loadingOverlayManager.createAndShow();
            } else {
                console.log(
                    '[window.onload] Overlay already exists (presumably shown by earlyAppSetup).',
                );
            }
        }

        let appInitSuccessfully = false;

        const appLoadPromise = Promise.resolve().then(() => deps.appInit?.())
            .then((dbReady) => {
                appInitSuccessfully = dbReady;
                console.log(`[window.onload] appInit завершен. Статус готовности БД: ${dbReady}`);
            })
            .catch((err) => {
                console.error('appInit rejected in window.onload wrapper:', err);
                appInitSuccessfully = false;
            });

        return appLoadPromise
            .then(async () => {
                console.log(
                    '[window.onload Promise.all.then] Инициализация завершена; автоматически скрываем оверлей.',
                );

                if (
                    deps.loadingOverlayManager?.updateProgress &&
                    deps.loadingOverlayManager.overlayElement
                ) {
                    if (deps.loadingOverlayManager.currentProgressValue < 100) {
                        deps.loadingOverlayManager.updateProgress(100);
                    }
                }

                document.body.style.backgroundColor = '';

                // appContent уже видим за оверлеем с начала onload; при снятии оверлея только добавляем плавное появление и обновляем вложенные элементы.
                if (appContent) {
                    appContent.classList.add('content-fading-in');
                    const tabBarWrapper = appContent.querySelector('div.border-b');
                    if (tabBarWrapper) {
                        tabBarWrapper.style.visibility = 'visible';
                        tabBarWrapper.style.display = '';
                    }
                    const tabsNav = appContent.querySelector('nav.flex.flex-wrap');
                    if (tabsNav) {
                        tabsNav.style.visibility = 'visible';
                        tabsNav.style.display = 'flex';
                        tabsNav.style.flexWrap = 'nowrap';
                    }
                    console.log(
                        '[window.onload Promise.all.then] Оверлей снят; интерфейс уже загружен, применён content-fading-in.',
                    );

                    if (typeof deps.initGoogleDocSections === 'function') {
                        try {
                            deps.initGoogleDocSections();
                            if (!appInitSuccessfully) {
                                console.warn(
                                    '[window.onload] initGoogleDocSections выполнена в fallback-режиме (appInit без ready-статуса).',
                                );
                            }
                        } catch (error) {
                            console.error(
                                '[window.onload] Ошибка инициализации секций Google Docs:',
                                error,
                            );
                        }
                    } else {
                        console.error('Функция initGoogleDocSections не найдена в window.onload!');
                    }
                    // finishTask('app-init') вызывается в app-init.js при завершении инициализации

                    {
                        if (typeof deps.initTabClickDelegation === 'function') {
                            deps.initTabClickDelegation();
                        }
                        if (typeof deps.setupTabsOverflow === 'function') {
                            deps.setupTabsOverflow();
                        }

                        if (typeof deps.updateVisibleTabs === 'function') {
                            deps.updateVisibleTabs();
                            requestAnimationFrame(() => deps.updateVisibleTabs());
                            setTimeout(deps.updateVisibleTabs, 50);
                            setTimeout(deps.updateVisibleTabs, 150);
                            setTimeout(deps.updateVisibleTabs, 300);
                        }

                        if (typeof deps.initUISettingsModalHandlers === 'function') {
                            deps.initUISettingsModalHandlers();
                        }

                        if (typeof window.updateScrollNavVisibility === 'function') {
                            window.updateScrollNavVisibility();
                            setTimeout(window.updateScrollNavVisibility, 200);
                            setTimeout(window.updateScrollNavVisibility, 600);
                        }

                        if (Array.isArray(deps.afterInitCallbacks)) {
                            for (const fn of deps.afterInitCallbacks) {
                                if (typeof fn === 'function') fn();
                            }
                        }
                    }
                } else {
                    console.warn(
                        '[window.onload Promise.all.then] appContent не найден после appInit. UI может быть сломан.',
                    );
                }
                if (deps.loadingOverlayManager?.hideAndDestroy) {
                    await deps.loadingOverlayManager.hideAndDestroy();
                    console.log('[window.onload Promise.all.then] Оверлей плавно скрыт.');
                }
                // Запуск завершён — снять страховку запуска (index.html).
                window.__copilotBootGuardDone?.();

                await waitForUiPaint({ frames: 1 });
                import('../features/storage-guard.js')
                    .then((m) => m.initStorageGuard())
                    .catch((e) => console.warn('[storage-guard] init failed', e));
                Promise.all([import('./deep-link.js'), import('../config.js')])
                    .then(([dl, cfg]) =>
                        dl.applyDeepLinkOnStartup({
                            setActiveTab: window.setActiveTab,
                            knownTabs: cfg.tabsConfig.map((t) => t.id),
                        }),
                    )
                    .catch((e) => console.warn('[deep-link] failed', e));
                import('../features/whats-new.js')
                    .then((m) => m.initWhatsNew())
                    .catch((e) => console.warn('[whats-new] init failed', e));
                import('../features/privacy.js')
                    .then((m) => m.initPrivacy())
                    .catch((e) => console.warn('[privacy] init failed', e));
                import('../features/auto-backup.js')
                    .then((m) => m.initAutoBackupScheduler())
                    .catch((e) => console.warn('[auto-backup] init failed', e));
            })
            .catch(async (error) => {
                console.error('Критическая ошибка в Promise.all (window.onload):', error);
                if (deps.loadingOverlayManager?.hideAndDestroy) {
                    await deps.loadingOverlayManager.hideAndDestroy();
                }
                window.__copilotBootGuardDone?.();
                document.body.style.backgroundColor = '';
                if (appContent) {
                    appContent.classList.remove('hidden');
                }
                if (typeof deps.initGoogleDocSections === 'function') {
                    try {
                        deps.initGoogleDocSections();
                        console.warn(
                            '[window.onload catch] initGoogleDocSections выполнена как аварийный fallback после ошибки инициализации.',
                        );
                    } catch (fallbackError) {
                        console.error(
                            '[window.onload catch] Ошибка fallback-инициализации секций Google Docs:',
                            fallbackError,
                        );
                    }
                }
                const errorMessageText = error instanceof Error ? error.message : String(error);
                if (resolvedNotificationService?.add) {
                    resolvedNotificationService.add(
                        `Произошла ошибка при загрузке приложения: ${errorMessageText}.`,
                        'error',
                        { important: true, duration: 10000 },
                    );
                } else {
                    notify(
                        `Произошла ошибка при загрузке приложения: ${errorMessageText}.`,
                        'error',
                        { duration: 10000 },
                    );
                }
            });
    };
}
