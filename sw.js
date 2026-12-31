/**
 * Service Worker: атомарные версии приложения (precache по манифесту с хешами).
 *
 * Как устроено обновление (см. также js/app/pwa-register.js):
 *  1. `npm run bump` вшивает ниже PRECACHE_MANIFEST — полный список файлов приложения с хешами
 *     содержимого. Любая правка любого файла меняет sw.js, поэтому браузер гарантированно
 *     замечает новую версию (проверка обновления сравнивает sw.js побайтно).
 *  2. install: новая версия целиком скачивается в свой кэш copilot-app-<VERSION>. Каждый файл
 *     сверяется с хешем из манифеста (устаревшую копию из HTTP-кэша или CDN не примем, повторим
 *     с обходом кэша). Неизменённые файлы переносятся из кэша предыдущей версии без сети.
 *     Если хоть один файл не скачался — установка не удаётся, остаётся прежняя целая версия.
 *  3. fetch: файлы приложения отдаются только из кэша своей версии (без учёта ?v=), поэтому
 *     страница никогда не получает смесь старых и новых модулей. Офлайн работает полностью.
 *  4. activate — только по SKIP_WAITING от страницы (она решает, когда применить обновление).
 *
 * Версию ASSET_QUERY_VERSION синхронизирует scripts/bump-version.mjs.
 */
'use strict';

/** @type {string} */
const ASSET_QUERY_VERSION = '20261231-1805';
/** Совпадает с query у main.css в index.html. */
const MAIN_CSS_QUERY_VERSION = '20261231-1805';
const VERSION = `20261231-1805`;
/** Библиотеки из vendor/ с версией в пути (неизменяемы) — общий кэш для всех версий. */
const CACHE_VENDOR = 'copilot-vendor-v1';
const HASH_HEADER = 'x-copilot-hash';
const INSTALL_CONCURRENCY = 6;

// <precache-manifest> — генерируется `npm run bump`, не редактировать вручную
const PRECACHE_MANIFEST = [
    ["client-notes-standalone.html", 'c267ebe1eeaa044a'],
    ["css/base/base.css", '63e118b57f6b7b1a'],
    ["css/components/app-polish-followup.css", '84631a0a04cd4db9'],
    ["css/components/app-toggle.css", '03db47fb327469ff'],
    ["css/components/birthday-mode.css", '71a2efabf36ad56c'],
    ["css/components/bookmark-inline-images.css", '7b6901749549cb84'],
    ["css/components/bookmark-rich-editor.css", 'fbd438c1d0793f52'],
    ["css/components/buttons.css", 'ea7c984243d05d12'],
    ["css/components/cards-timer.css", '59a30e602a5bcfd3'],
    ["css/components/changelog.css", '27963b4aca63aed8'],
    ["css/components/client-analytics-insights.css", 'e22a69deffff411f'],
    ["css/components/client-analytics.css", '0f458d28a329f56f'],
    ["css/components/color-picker.css", 'ccc30c6065a16cf4'],
    ["css/components/custom-select.css", 'e68a15bc1e7208e8'],
    ["css/components/customization-studio.css", '92c634982c980e63'],
    ["css/components/db-merge-modal.css", 'a89bd19f56ea4a57'],
    ["css/components/diagnostics.css", 'b7ef6404ccebc05c'],
    ["css/components/engineering-cockpit.css", '75791427bcbccc27'],
    ["css/components/folders-examples.css", '2e50beb4f20ab429'],
    ["css/components/font-settings.css", '1de29b7904f9a276'],
    ["css/components/glass-material.css", 'bdc6832508a838d0'],
    ["css/components/global-context-menu.css", 'eb5b24c57dd081a8'],
    ["css/components/header-layout-hotfix.css", '93f8d99578fadee2'],
    ["css/components/health-modal.css", '5d4c57229463b93c'],
    ["css/components/item-actions.css", 'b4fdc8893c0588f5'],
    ["css/components/layout-repair.css", '3e0f947e2ccdd3fc'],
    ["css/components/lightbox.css", 'a285d025b0db260d'],
    ["css/components/mobile-reading.css", '248d30e2c8234f61'],
    ["css/components/mobile.css", 'b0079bae8d497149'],
    ["css/components/modal-polish.css", 'd3a738cefd0f9e8b'],
    ["css/components/modal-windows.css", 'c20393f517cb84f2'],
    ["css/components/modals.css", '9e0883b1570ea8a5'],
    ["css/components/motion-premium.css", '92c16db6885a277c'],
    ["css/components/motion.css", 'f256ce4a49339ed7'],
    ["css/components/narrow-layout.css", '7fa8f624bc654f22'],
    ["css/components/new-year-mode.css", '4dcc12de53717ef6'],
    ["css/components/notification-settings.css", '369ec6ba9fce72c4'],
    ["css/components/novice.css", '250e196e224a8d3b'],
    ["css/components/onboarding-tour.css", '33cb4c607212ef21'],
    ["css/components/pdf-book.css", 'c2c846c24f27b8bc'],
    ["css/components/pdf-dropzone.css", 'c7b4515e0c46be72'],
    ["css/components/polish-v15.css", '5546f69fb2691983'],
    ["css/components/quality-pass.css", '8e17cda24be1acde'],
    ["css/components/quiz-player.css", 'cc18cf5527ecfd04'],
    ["css/components/records.css", '5286f897a2b93eb0'],
    ["css/components/reminders.css", '64237d928df25109'],
    ["css/components/requisites-check.css", '2a293953a5b07cda'],
    ["css/components/rows.css", 'dd9ef8f523d04311'],
    ["css/components/screenshot-attachment-field.css", 'b01f91070b6cca0e'],
    ["css/components/scroll-hygiene.css", '46365de15c3f5e03'],
    ["css/components/scrollbar.css", '67d7cd9d064b0321'],
    ["css/components/search-scope.css", '5c9606b0b6a8db32'],
    ["css/components/search.css", '71f276c1a0c23738'],
    ["css/components/selection.css", 'f178c8f2cc20a102'],
    ["css/components/settings-window.css", '9bd1ca7ede725001'],
    ["css/components/sortable.css", '1e01ca7f7a770287'],
    ["css/components/step-additional-info.css", '332a4995315e5e32'],
    ["css/components/tabs.css", '7e257787d9f1e6f3'],
    ["css/components/toasts.css", '8b820ba3819cdf84'],
    ["css/components/training-app.css", 'b3ef660337028bde'],
    ["css/components/training-mentor.css", 'da5b13f254e2020e'],
    ["css/components/training.css", '6cd2dfbb4ea876b5'],
    ["css/components/ui-kit.css", 'e773cc7ee9ebddc9'],
    ["css/components/virtual-grid.css", '0a86d3a9a770e9b7'],
    ["css/components/window-header-icons.css", '924566d9bc434679'],
    ["css/components/xml-analyzer.css", 'ab2797c8b7614fb3'],
    ["css/inline-styles.css", '1bc8ad1d30781637'],
    ["css/layout/copyright.css", 'ee2de2ed371b01d1'],
    ["css/layout/responsive.css", 'd12007a30b956733'],
    ["css/main.css", '895aafe11a296c57'],
    ["css/styles.css", '69adc8b1c81eee84'],
    ["css/tailwind-input.css", 'cc1a7ad0d019ddb1'],
    ["css/tailwind.generated.css", 'f37c4f71b1ab2c78'],
    ["css/theme/custom-theme.css", 'eb59f03890a3e997'],
    ["css/theme/dark-overrides.css", '84ea6c1d9f82dba6'],
    ["css/theme/refinement.css", 'bccf270d603ca6ed'],
    ["css/theme/variables.css", '10864ea412f6f027'],
    ["css/utilities/animations.css", '06c0f83498866d02'],
    ["css/utilities/elevation.css", '0a0da0f16e3f2573'],
    ["css/utilities/helpers.css", '1e1720d94b964be7'],
    ["css/utilities/tailwind-extra.css", 'b566c66624b743f5'],
    ["fonts/OFL-PT-fonts.txt", 'ddf311c28ddf5a5a'],
    ["fonts/PT_Mono.ttf", 'cbe732b3b8fd211f'],
    ["fonts/PT_Sans-Web-Bold.ttf", '3128bd5ecf01816e'],
    ["fonts/PT_Sans-Web-BoldItalic.ttf", '81ac221cdd02bccf'],
    ["fonts/PT_Sans-Web-Italic.ttf", '5a90fe2d0cd79870'],
    ["fonts/PT_Sans-Web-Regular.ttf", '9cc831490532009b'],
    ["fonts/PT_Serif-Web-Bold.ttf", '038ba7336bd7ea14'],
    ["fonts/PT_Serif-Web-BoldItalic.ttf", 'f003788ba08981eb'],
    ["fonts/PT_Serif-Web-Italic.ttf", 'f57e95ff9dc85691'],
    ["fonts/PT_Serif-Web-Regular.ttf", 'a4951fade06ff8f0'],
    ["icons/icon-128.png", '3024c456bff5d241'],
    ["icons/icon-144.png", 'd3552e44bbd3c6ad'],
    ["icons/icon-152.png", 'b67dfe5c4c48cee4'],
    ["icons/icon-167.png", '3c59b755e7fff5fa'],
    ["icons/icon-180.png", '9df614979ba53614'],
    ["icons/icon-192.png", '92c8a0cf17071a3a'],
    ["icons/icon-384.png", 'e054f14519679113'],
    ["icons/icon-48.png", 'e82436abb16aeb3e'],
    ["icons/icon-512.png", '8e5e75c6f2d9edca'],
    ["icons/icon-72.png", 'cc429a3cfbf7b914'],
    ["icons/icon-96.png", '35b04987413462b4'],
    ["index.html", '975797f3a604ce77'],
    ["js/app.js", '7c481757a6dce63e'],
    ["js/app/app-init.js", 'b58526ff9a055cd0'],
    ["js/app/app-version.js", 'cf191f73374a8dfa'],
    ["js/app/boot-profile.js", 'c3d33c2e2f6fbe1b'],
    ["js/app/data-clear.js", '23939439c8377b9c'],
    ["js/app/data-loader.js", '9b3698ecf1166b37'],
    ["js/app/deep-link.js", 'b1ffa491e8f9ed80'],
    ["js/app/onload-handler.js", '7d750fa78ba51099'],
    ["js/app/pwa-early-init.js", '0a8e3575fb1dd02f'],
    ["js/app/pwa-register.js", '31247f5ead16b615'],
    ["js/app/state.js", '73ee8fa314fefc00'],
    ["js/app/user-preferences-sanitize.js", '6339901fd15b757a'],
    ["js/app/user-preferences.js", 'f0c1acf6c2f711be'],
    ["js/components/algorithms-operations.js", '57df0eff44f98966'],
    ["js/components/algorithms-renderer.js", 'd18763f5dfa5296e'],
    ["js/components/algorithms-save.js", 'e6d9febf842befbb'],
    ["js/components/algorithms.js", '94ba22633842c4b5'],
    ["js/components/bookmarks.js", 'fb2d773a604b29b9'],
    ["js/components/client-data.js", '4e35c1e7dbf68247'],
    ["js/components/ext-links.js", '772baa58c8576b4f'],
    ["js/components/main-algo-collapse-persist.js", '396b80f79727eb94'],
    ["js/components/main-algo-inn-link.js", '38ec4e87c73d98be'],
    ["js/components/main-algorithm.js", '3e48b2ca12ed6a6d'],
    ["js/components/modals.js", '944070ae7030f7bc'],
    ["js/components/reglaments.js", '4bf8730ec7180413'],
    ["js/components/sedo.js", '552f2d1f934fa848'],
    ["js/components/step-additional-info.js", '2b6d438018db699d'],
    ["js/components/step-description.js", '61cd2fd7d8e31489'],
    ["js/components/step-rich-field.js", '6617194d4a29a177'],
    ["js/components/tabs.js", '5b8696d5e3a5e0e9'],
    ["js/components/theme-schedule.js", 'd5dd6a6eaded9b47'],
    ["js/components/theme.js", '4eac3055bccd7367'],
    ["js/config.js", '2616bef3f58715bc'],
    ["js/constants-pwa.js", '14a67061f89f7fa9'],
    ["js/constants.js", '1ffb3c3e84a01a1b'],
    ["js/core/kernel.js", 'ab0971cf727a7e47'],
    ["js/data/changelog.js", '76c8e2795017ab42'],
    ["js/data/novice-starter.js", '764f575c3a97580d'],
    ["js/db/favorites.js", 'ac084d5e56c315d0'],
    ["js/db/indexeddb.js", '32de3b3283541268'],
    ["js/db/reminders.js", 'f9b26f9af433592e'],
    ["js/db/seed-flags.js", '99ecc8c8401e1989'],
    ["js/db/stores.js", 'e638d6ce39ae160b'],
    ["js/entry.js", 'a7faef0a2234e186'],
    ["js/features/algorithm-step-execution.js", '529e97e9caaa4a7a'],
    ["js/features/app-link-picker.js", '9e056db937458ce7'],
    ["js/features/app-links.js", '37024feb8e033956'],
    ["js/features/app-reload.js", 'b5a01edf10264b05'],
    ["js/features/appeal-archive.js", '8f290652fc7e1f6e'],
    ["js/features/application-health-state.js", '9a230e7192a6cd4c'],
    ["js/features/auto-backup-ui.js", '08b7e3b29f0b3b53'],
    ["js/features/auto-backup.js", '0a781ca6b0c64a35'],
    ["js/features/background-health-tests-lazy.js", '24b95588b1102f11'],
    ["js/features/background-health-tests.js", 'b92b9e634c5e3c42'],
    ["js/features/background-image.js", '4f62b7376a46a3db'],
    ["js/features/background-poller.js", '441e890cb28ba497'],
    ["js/features/backup-actions.js", '8af9ba06c15b454b'],
    ["js/features/backup-envelope.js", '5b9ae76fb1d2cac5'],
    ["js/features/backup-reminder-defer.js", 'f5fd14d29e15a9d2'],
    ["js/features/backup-reminder.js", '161aa730b1a491fa'],
    ["js/features/birthday-mode.js", '5b5b3b8333e7e09d'],
    ["js/features/blacklist-excel.js", '2536693ac014941c'],
    ["js/features/blacklist.js", 'b1b0744b2f5f1973'],
    ["js/features/bookmark-image-crop.js", '28c6969ddbac7572'],
    ["js/features/bookmark-image-editor.js", 'faf016a4472b61b1'],
    ["js/features/bookmark-inline-images.js", 'f54af3a814416363'],
    ["js/features/bookmark-pdf-content.js", '196ad0d4d263c102'],
    ["js/features/bookmark-rich-editor.js", '321aeb75d49ef652'],
    ["js/features/bookmark-rich-text.js", 'bff872dbec491fff'],
    ["js/features/bookmarks-bulk.js", 'ab3037aa42920922'],
    ["js/features/bookmarks-delete.js", '538d5e8783d15fb9'],
    ["js/features/bookmarks-dom.js", '42d9d247ad01cf77'],
    ["js/features/bookmarks-form.js", 'cdab7575c017027a'],
    ["js/features/bookmarks-modal.js", '8934083978e50033'],
    ["js/features/bookmarks-tools-ui.js", '9de695cc77dd799b'],
    ["js/features/changelog-model.js", '2c2c79982c45fe1a'],
    ["js/features/changelog-render.js", '8a0b4290370c873c'],
    ["js/features/changelog-viewer.js", 'eba7750f6ca1ca61'],
    ["js/features/cib-links.js", '6e3396a548f7d689'],
    ["js/features/client-analytics-blacklist-crosscheck.js", 'e96d867d00567dcb'],
    ["js/features/client-analytics-calendar.js", '49fbef86467922f8'],
    ["js/features/client-analytics-charts.js", 'df2e366f18b5fda3'],
    ["js/features/client-analytics-dashboard.js", '3df23b5b256e8d11'],
    ["js/features/client-analytics-forecast.js", '5a0e0bb8b8f8f03b'],
    ["js/features/client-analytics-frogs.js", 'd638d745d9818f4e'],
    ["js/features/client-analytics-insights-worker.js", 'c0f802b79ec6b526'],
    ["js/features/client-analytics-insights.js", 'ee3782ea491b5d5e'],
    ["js/features/client-analytics-math.js", 'c32deacc7252534e'],
    ["js/features/client-analytics-organization.js", 'ee41541f83b4d644'],
    ["js/features/client-analytics-parse-worker.js", '415360aaf58972bf'],
    ["js/features/client-analytics-parse.js", '8c8727c277bcf571'],
    ["js/features/client-analytics-registry.js", '1c1dba85e1dfe6e9'],
    ["js/features/client-analytics-text.js", '579b0c4b449f53e1'],
    ["js/features/client-analytics.js", 'afad8ecb39d9d2eb'],
    ["js/features/client-data-init.js", '40d428d43fa8ffae'],
    ["js/features/client-data.js", '43f261007c97bff8'],
    ["js/features/client-notes-calls.js", '6b4e9f55b393b660'],
    ["js/features/client-notes-guard.js", 'ca39138dd7fe1d1c'],
    ["js/features/client-notes-input-debounce.js", '7c5fef2e39ac6e41'],
    ["js/features/client-notes-search-nav.js", '7698b7f67de2b46b'],
    ["js/features/client-notes-window.js", '734ae1376ced7411'],
    ["js/features/client-slo-budgets.js", 'c2ffe4e0a1f87301'],
    ["js/features/clipboard-health-probe.js", 'd0f7a007d8ee8bb4'],
    ["js/features/command-palette/actions.js", '96e84e62915945de'],
    ["js/features/command-palette/constants.js", '3ed9d5b87775049b'],
    ["js/features/command-palette/errors.js", '9e2c2e01b930f977'],
    ["js/features/command-palette/hotkey-hints.js", '20448a795318a8d1'],
    ["js/features/command-palette/index.js", '904d68f11bc8b29a'],
    ["js/features/command-palette/modal-commands.js", 'c491e496e928612b'],
    ["js/features/command-palette/recent.js", '432d5ece9bf1fb67'],
    ["js/features/command-palette/search.js", 'ae1a64956d6256b1'],
    ["js/features/command-palette/ui.js", 'e05f652ba3356752'],
    ["js/features/content-keyboard-arrow-scroll.js", '1ae9a8e2b6da6b6d'],
    ["js/features/context-reminders-core.js", 'edd8d3406ca49e11'],
    ["js/features/context-reminders.js", '689908c6cc2ab712'],
    ["js/features/contextual-back-navigation.js", '4a85a6e81d00227f'],
    ["js/features/data-integrity-pass.js", '0ba2da80db10deb3'],
    ["js/features/db-merge-combine.js", '1614b477348dc8aa'],
    ["js/features/db-merge-transaction.js", '5355ffc1762457d0'],
    ["js/features/db-merge-ui.js", 'db51d921e986e894'],
    ["js/features/db-merge.js", 'a0a7c2a030cc4bf5'],
    ["js/features/diagnostic-bundle.js", 'd19e2279d08239aa'],
    ["js/features/diagnostics-core.js", '7e38fa43fcde2906'],
    ["js/features/diagnostics-ui.js", 'b36526ce7d95c0e0'],
    ["js/features/domain-thesaurus.js", 'ae408096c81798f8'],
    ["js/features/employee-extension.js", 'd902432feb919699'],
    ["js/features/engineering-access.js", '77610b0d55a4e794'],
    ["js/features/engineering-cockpit-dashboard.js", 'b5cfd28687c5dcac'],
    ["js/features/engineering-cockpit-logging.js", '03463df801b3bde0'],
    ["js/features/engineering-cockpit-logview.js", '28e6b07b9d2e8cf0'],
    ["js/features/engineering-cockpit-manual-health.js", 'e27f189739545c8c'],
    ["js/features/engineering-cockpit-scroll-nav.js", '9812e09c18b0e519'],
    ["js/features/engineering-cockpit.js", 'e0957af4e9b87885'],
    ["js/features/error-stream-merge.js", 'a46a541b07cbafd0'],
    ["js/features/export-differential-check.js", 'c6d2574cca71b3e6'],
    ["js/features/ext-links-actions.js", '748446f4706c1174'],
    ["js/features/ext-links-categories.js", 'f38ecdb4c68890e5'],
    ["js/features/ext-links-form.js", '8d3f393e772528c3'],
    ["js/features/ext-links-init.js", 'bb5980330303415e'],
    ["js/features/ext-links-modal.js", '7b4ccc279116b77b'],
    ["js/features/favorites.js", 'b46294791ea73470'],
    ["js/features/global-context-menu-shared.js", '7edf99539d9d2746'],
    ["js/features/global-context-menu.js", 'ed7f87bb4778b46a'],
    ["js/features/global-semantic.js", 'dcbd9e7d7b0a5a3c'],
    ["js/features/global-tags.js", '6e527bfdb42e846b'],
    ["js/features/google-docs.js", '0e8607c17b1b8a82'],
    ["js/features/health-localstorage-probe.js", 'b362b6d44a20d7eb'],
    ["js/features/health-report-format.js", 'b2d52b7ff20fadc5'],
    ["js/features/import-export.js", 'fa9344aaa0585950'],
    ["js/features/lightbox.js", 'a464a3d0592804d0'],
    ["js/features/loading-overlay/calm-renderer.js", '01ec4765f7f0c44f'],
    ["js/features/loading-overlay/constants.js", 'fe71bf09a13eef3c'],
    ["js/features/loading-overlay/index.js", 'a44dbb2c1786fc6f'],
    ["js/features/loading-overlay/manager.js", '79e84baf4f3523a5'],
    ["js/features/loading-overlay/nova-renderer.js", 'a2e61a1e51ca1b14'],
    ["js/features/loading-overlay/overlay-settings-ui.js", '215a7bd75b1892d1'],
    ["js/features/loading-overlay/overlay-settings.js", '42ebc3719a47c5ae'],
    ["js/features/loading-overlay/particles-config.js", '5e5fa709b191c5f2'],
    ["js/features/loading-overlay/renderer-factory.js", '79edb4bd47bf7cd8'],
    ["js/features/loading-overlay/sphere-renderer.js", 'ad609b36d0e8e90e'],
    ["js/features/loading-overlay/theme-resolver.js", '2cbba63af5384bf3'],
    ["js/features/new-year-mode.js", '1aa93ec8064e2788'],
    ["js/features/new-year-snow-core.js", '96e589c6a5f1e1e6'],
    ["js/features/new-year-snow-worker.js", '3cc6d7fecab7cbb8'],
    ["js/features/notes-inn-check.js", '480c757a2beb9107'],
    ["js/features/notes-inn-context.js", 'aed88da13302d140'],
    ["js/features/notes-snippets.js", 'dcecfb65450ba877'],
    ["js/features/novice/novice-adapter.js", 'c31bb0dbdb465858'],
    ["js/features/novice/novice-answer.js", 'a46bd17c00b15b3a'],
    ["js/features/novice/novice-applicability.js", '885e15ec38ab2243'],
    ["js/features/novice/novice-ask-view.js", '971ec6234d8c3276'],
    ["js/features/novice/novice-assoc.js", 'd7cf17969aea9c4c'],
    ["js/features/novice/novice-bench.js", '91a78c572ce2c593'],
    ["js/features/novice/novice-bert-int8.js", 'f61099d88c7a8a7b'],
    ["js/features/novice/novice-bert-simd.js", 'edc59eff0e6ec8cc'],
    ["js/features/novice/novice-bert.js", '3593930a621fb197'],
    ["js/features/novice/novice-case.js", '38a8ef3243f36ba5'],
    ["js/features/novice/novice-chat-import.js", '3d9a30a12de7dbb3'],
    ["js/features/novice/novice-chat-meaning.js", 'ddd94a0c87c2f284'],
    ["js/features/novice/novice-chat-mining.js", '0f43559ede7bd1b5'],
    ["js/features/novice/novice-chat-worker.js", 'a3051c32674f10af'],
    ["js/features/novice/novice-chunking.js", '42fa44afff204146'],
    ["js/features/novice/novice-claims.js", '92532a5d37d64249'],
    ["js/features/novice/novice-context.js", '206176cb2065a2d9'],
    ["js/features/novice/novice-deep-worker.js", 'dee574cf515dac5f'],
    ["js/features/novice/novice-deep.js", 'b646877320d216fc'],
    ["js/features/novice/novice-diagnosis.js", 'a6ccef12c1866765'],
    ["js/features/novice/novice-dialogs.js", '0059e9d6d6b55997'],
    ["js/features/novice/novice-dictionary.js", '1b6d966c40cff620'],
    ["js/features/novice/novice-dislike.js", '996897fa509353e1'],
    ["js/features/novice/novice-facets.js", 'dc5b16fc8868ceef'],
    ["js/features/novice/novice-facts.js", 'e450612b7fef7cac'],
    ["js/features/novice/novice-failures.js", '3c454c3db4b11e91'],
    ["js/features/novice/novice-feedback.js", '5515e02710109f02'],
    ["js/features/novice/novice-graph.js", '1ace7850400b8cf9'],
    ["js/features/novice/novice-interview-data.js", '96915030cf0978b0'],
    ["js/features/novice/novice-interview.js", '77b4d57864ad80b5'],
    ["js/features/novice/novice-ivf.js", '7b61dc4d6beb23a0'],
    ["js/features/novice/novice-kb.js", '1481458e284a1323'],
    ["js/features/novice/novice-knowledge.js", 'a50d2f40e1895cc0'],
    ["js/features/novice/novice-learn-view.js", 'c6cef45811fdf332'],
    ["js/features/novice/novice-lm-context.js", '25bf55f11b17ecd8'],
    ["js/features/novice/novice-lm.js", '775cba1f6761f862'],
    ["js/features/novice/novice-memory.js", 'a66bb30899ee39cc'],
    ["js/features/novice/novice-mode.js", '75437c5bffab37bc'],
    ["js/features/novice/novice-model-info.js", '92bd00d287d3570d'],
    ["js/features/novice/novice-negation.js", '042fa694e8f058e0'],
    ["js/features/novice/novice-neural-files.js", '4b1a40f648b9545f'],
    ["js/features/novice/novice-neural-worker.js", 'c9b8448c4077032c'],
    ["js/features/novice/novice-neural.js", '0191e1dc670e48bd'],
    ["js/features/novice/novice-outcome.js", 'b5f6c0be9a821683'],
    ["js/features/novice/novice-panel-frame.js", 'ab749e562bc0422e'],
    ["js/features/novice/novice-panel.js", 'd3351a7fe05c7145'],
    ["js/features/novice/novice-passage.js", 'b4a46fa89b04654d'],
    ["js/features/novice/novice-passages.js", '69c260ed486c99cb'],
    ["js/features/novice/novice-pdf.js", '9276e06a23bec760'],
    ["js/features/novice/novice-profile.js", '38840227cf324b98'],
    ["js/features/novice/novice-public.js", '48be48c16d135764'],
    ["js/features/novice/novice-ranker-worker.js", 'e56a3a04aba20639'],
    ["js/features/novice/novice-related.js", 'a187d35054b98ce9'],
    ["js/features/novice/novice-reprocess.js", 'bdb9f167a917c0ab'],
    ["js/features/novice/novice-reranker.js", '8aeecf1c0435ce13'],
    ["js/features/novice/novice-rewrite.js", 'b70e5885812c7e91'],
    ["js/features/novice/novice-routing.js", '6489d5f2b41ba424'],
    ["js/features/novice/novice-slang.js", '779cecb058eae51d'],
    ["js/features/novice/novice-slice.js", '7586159c5797e41e'],
    ["js/features/novice/novice-solution.js", 'bc288aa326670052'],
    ["js/features/novice/novice-spell.js", 'b748050bf32293ee'],
    ["js/features/novice/novice-stability.js", '35c39f65171ea86d'],
    ["js/features/novice/novice-stem.js", 'ba548417c5383c3b'],
    ["js/features/novice/novice-store.js", 'cfa24fceae8bd942'],
    ["js/features/novice/novice-suitability.js", '36a4b5c330dacb14'],
    ["js/features/novice/novice-temporal.js", 'fe228defa5f58638'],
    ["js/features/novice/novice-terminology.js", '88191a40eed1fc3d'],
    ["js/features/novice/novice-text.js", '861e9c042d297c2b'],
    ["js/features/novice/novice-threads.js", 'aa3e906c4217b2f4'],
    ["js/features/novice/novice-trends.js", '22d712bff9fe2239'],
    ["js/features/novice/novice-validity.js", '70e1062217847f2e'],
    ["js/features/novice/novice-versions.js", '96db76e131b97765'],
    ["js/features/onboarding-tour.js", 'ae7ad4ec739eb60f'],
    ["js/features/pdf-attachments.js", '31ac5c84099a34f5'],
    ["js/features/pdf-book-dialog.js", '48dad9622e340c81'],
    ["js/features/pdf-book.js", '1e292173cab38be0'],
    ["js/features/pdf-export.js", '8014dc17769f42f1'],
    ["js/features/pdf-layout.js", 'da07c9c9f79dc0cd'],
    ["js/features/pdf-sources.js", '9db3b8b8c841bbaf'],
    ["js/features/pdf-typography.js", 'a0be976b7ec86ff9'],
    ["js/features/platform-health-probes.js", '66bc36f26781f1f6'],
    ["js/features/privacy.js", 'baec47333ba8560f'],
    ["js/features/recently-deleted.js", 'f50f2cdd5e00bec2'],
    ["js/features/requisites-check.js", '797d55a63c7d587b'],
    ["js/features/requisites-scan.js", 'bd73a178c3eacb49'],
    ["js/features/rich-text-engine.js", 'ca0dbb965321126a'],
    ["js/features/rich-text-format.js", 'fef6ebd03184f20e'],
    ["js/features/rich-text-paste.js", '5f53c845350854a9'],
    ["js/features/runtime-fetch-intercept.js", '1b8203b482df40d8'],
    ["js/features/runtime-issue-hub.js", '3b0fb7313ab05249'],
    ["js/features/runtime-telemetry-observers.js", '0162682ab714069d'],
    ["js/features/screenshots.js", '3b068af482c60e90'],
    ["js/features/search-filter.js", 'df9c0ece0437f74a'],
    ["js/features/search-health-tests.js", 'd02c1624e9290905'],
    ["js/features/search-hint.js", 'dac30f56429a21fc'],
    ["js/features/search-history.js", '5ac25cd3098c48dd'],
    ["js/features/search-normalize.js", 'c75626f4eebb89d7'],
    ["js/features/search-query-rewrite.js", 'e62ac1b3b33a4d3c'],
    ["js/features/search-ranking-rules.js", 'a220bdd328c3efc7'],
    ["js/features/search-results-keyboard.js", '073496f7f05c5457'],
    ["js/features/search-scope.js", 'f7b0111c95907728'],
    ["js/features/search-step-match.js", 'e5804944feaddc7b'],
    ["js/features/search-text-utils.js", '35d7eb2ac49afc07'],
    ["js/features/search.js", '61013b56812f5370'],
    ["js/features/sedo.js", '5840a2dd3c328608'],
    ["js/features/semantic-engine.js", '1664db445e111143'],
    ["js/features/smart-search.js", 'b699b567dd6e4958'],
    ["js/features/step-management.js", 'a450588ff542ac81'],
    ["js/features/storage-guard.js", 'caa674dc72a79aaf'],
    ["js/features/storage-overview.js", 'e6f7d734654cb9a8'],
    ["js/features/tabs-overflow.js", '9f2b152f657fe9f4'],
    ["js/features/textarea-heights-persistence.js", '2dd26704e4a8cc8c'],
    ["js/features/timer.js", '620f236a145e3feb'],
    ["js/features/training-builtin-curriculum.js", 'e0e67445b1efdb08'],
    ["js/features/training-curriculum.js", '69a012c7aa79894e'],
    ["js/features/training-diagnostics.js", '55cc972159f2c6b9'],
    ["js/features/training-fsrs.js", 'a9eb473d4da15e74'],
    ["js/features/training-journal.js", 'e343a442267602a8'],
    ["js/features/training-lazy.js", '3ac80debacd71e6f'],
    ["js/features/training-library.js", '6b4f2b355964eb7f'],
    ["js/features/training-mentor-packs.js", 'bfccf9b24489b08c'],
    ["js/features/training-mentor-view.js", '6d5be8a386ef3e0c'],
    ["js/features/training-mentor.js", 'f8fb71396dce43fd'],
    ["js/features/training-mirror.js", 'ffd3b750738c613d'],
    ["js/features/training-quiz-core.js", 'd4d2a9b4fff91214'],
    ["js/features/training-quiz-editor.js", 'dd5b54aba62c904d'],
    ["js/features/training-quiz-export.js", '670ac792056ef373'],
    ["js/features/training-quiz-generate.js", 'e243408ca0ed2920'],
    ["js/features/training-quiz-parse.js", 'a83cceb41d860096'],
    ["js/features/training-quiz-session.js", '004a9faefb6c2e23'],
    ["js/features/training-reset.js", 'cdc0c135c65e14f3'],
    ["js/features/training-rich-editor.js", '88db0aee6c9664d0'],
    ["js/features/training-srs-flip.js", 'eb3b71342e96b484'],
    ["js/features/training-srs-queue.js", '7bf84a7630a5fd33'],
    ["js/features/training-srs.js", '42f39ea949188a38'],
    ["js/features/training-store.js", '23c355194f669fc1'],
    ["js/features/training-studio.js", '8fc112990a50f8a6'],
    ["js/features/training-ui-modals.js", 'd6a930f5136ca3bf'],
    ["js/features/training-user-curriculum.js", '7651ef6eb92dc1bd'],
    ["js/features/training-view.js", '4f80c0750d81bc09'],
    ["js/features/training.js", 'b4881798266320e0'],
    ["js/features/ui-health-button-sweep.js", 'a609b2d20dbaa20e'],
    ["js/features/ui-health-index-ids.js", '5fc58d432998c590'],
    ["js/features/ui-health-surface-registry.js", 'c714f3b822399893'],
    ["js/features/ui-surface-health-suite.js", '24702bc3e03a9ecb'],
    ["js/features/whats-new.js", 'e5dad7683f211434'],
    ["js/features/xml-analyzer-adapter.js", 'e008570ce3fd8642'],
    ["js/features/xml-analyzer-app.js", '7e8eef0acf53dcc2'],
    ["js/features/xml-analyzer-crypto.js", 'd06c75cd4317cdb6'],
    ["js/features/xml-analyzer-explorer.js", '5ff30f51c719345b'],
    ["js/features/xml-analyzer-ids.js", '86b0bbf327b4d573'],
    ["js/features/xml-analyzer-insights.js", '4a79e8b6b3075c69'],
    ["js/features/xml-analyzer-model.js", '3d575bb353d47dc1'],
    ["js/features/xml-analyzer-sedo.js", '8dc18e1ba7d3b362'],
    ["js/features/xml-analyzer-zip.js", '7f4738db072ef523'],
    ["js/features/xml-analyzer.js", 'f3734db007011345'],
    ["js/history/algorithm-history-bridge.js", '31ca0bb95cd550ca'],
    ["js/history/entity-edit-history-core.js", 'bd1037b0463bfdaf'],
    ["js/history/entity-edit-history-idb.js", '88cffb483a5c89a2'],
    ["js/history/modal-entity-history-handlers.js", '345783b8ba735bbe'],
    ["js/history/modal-entity-history.js", 'ad2eb6f1907e0c76'],
    ["js/history/screenshot-history-backup.js", '72e74b0a50de81b0'],
    ["js/history/store-record-history.js", 'bbd83306655146c1'],
    ["js/search-startup.js", '2db6dc45bcc3ebcc'],
    ["js/services/background.js", 'ea97810e98609833'],
    ["js/services/export.js", '2cc477ba8f0532db'],
    ["js/services/files.js", '620a002c52c986bc'],
    ["js/services/hotkeys-registry.js", 'c24321e33c8a3f26'],
    ["js/services/hotkeys.js", 'fa65e3ac0a79e134'],
    ["js/services/notification-prefs.js", 'e3be3aa8c957ed76'],
    ["js/services/notification.js", 'c85c35a3d26ec606'],
    ["js/services/settings-registry.js", '056b0aca7f6e76ce'],
    ["js/services/settings-store.js", '425c6f6846499275'],
    ["js/services/xlsx.js", 'e861af12d1705819'],
    ["js/ui/a11y-keyboard.js", 'b198facd62c21f7c'],
    ["js/ui/algorithm-modal-controls.js", '18ba960c89b7e112'],
    ["js/ui/app-confirm-modal.js", 'efa019db058cd30a'],
    ["js/ui/app-toggle.js", 'd0589e44dcf5e7f7'],
    ["js/ui/appearance-profile.js", 'c23e1bca03a6a442'],
    ["js/ui/background-status-hud.js", '01377cba9a166d92'],
    ["js/ui/close-windows.js", '2f98c2e241dfc32a'],
    ["js/ui/color-picker.js", 'acbc5cdceb2360a4'],
    ["js/ui/color-settings-engine.js", '0c57104816b11a95'],
    ["js/ui/critical-confirm.js", '68fa5693a7135c60'],
    ["js/ui/custom-select.js", 'f738db71468db6ea'],
    ["js/ui/customization-studio.js", 'e457a1ba189c8f28'],
    ["js/ui/escape-handler.js", 'b8655865fe222bb9'],
    ["js/ui/font-settings.js", 'f929052b0c9f31f4'],
    ["js/ui/form-helpers.js", 'c3a0776e41859d80'],
    ["js/ui/form-modal-autoenhance.js", '3660459f9d244744'],
    ["js/ui/form-modal-kit.js", '6e1467c46b5d7e4d'],
    ["js/ui/glass-material.js", 'b383bdb59d6cf72b'],
    ["js/ui/google-script-settings-ui.js", '6125b93541c37eff'],
    ["js/ui/header-buttons.js", '78b88036054d3394'],
    ["js/ui/header-timer-visibility.js", 'ad248753988ae119'],
    ["js/ui/hotkeys-handler.js", 'c5e46fa41312202e'],
    ["js/ui/init.js", '19fbed21750522bd'],
    ["js/ui/kit/button.js", '4095f549fb24da16'],
    ["js/ui/kit/checkbox.js", '6a2b758142ca5235'],
    ["js/ui/kit/collection.js", 'efca141482691d5e'],
    ["js/ui/kit/component.js", '43f67cc4a8244f27'],
    ["js/ui/kit/dialog.js", 'fefd27b79d8795fa'],
    ["js/ui/kit/dom.js", '352b4145c66714d4'],
    ["js/ui/kit/feedback.js", '64225a51a81e7c9d'],
    ["js/ui/kit/field.js", '81116025a3e673df'],
    ["js/ui/kit/index.js", '1573e6124402c98e'],
    ["js/ui/kit/notify.js", '4308012b567a6316'],
    ["js/ui/kit/recipe.js", 'c23b4d2aaa69f7a9'],
    ["js/ui/kit/recipes.js", '922921a5c01582ce'],
    ["js/ui/kit/record.js", 'c389724804a99be3'],
    ["js/ui/kit/rows.js", 'f27f0c27aab193d0'],
    ["js/ui/kit/segmented.js", '1d1f5bcc8e6c50af'],
    ["js/ui/kit/sync.js", '1b9c38c4681b6b36'],
    ["js/ui/kit/tabs.js", 'a9038dc4766eab35'],
    ["js/ui/kit/toggle.js", 'd31a72288bbde5a3'],
    ["js/ui/mobile-shell.js", '0f910c0ea04a5e47'],
    ["js/ui/modal-choreographer.js", '3e792d467c0b9e62'],
    ["js/ui/modal-overlay-handler.js", 'bbde7fda44b2ab79'],
    ["js/ui/modal-windows.js", 'a0ac98ce45c2e5e5'],
    ["js/ui/modals-manager.js", '67674e05c3bf0c5e'],
    ["js/ui/motion-attach.js", '85acd8b870f89073'],
    ["js/ui/motion-engine.js", '320caa93777012b4'],
    ["js/ui/motion.js", '7948589482004e02'],
    ["js/ui/my-looks.js", '7044cbd8b94caf5c'],
    ["js/ui/notification-settings-ui.js", '87b2bf3c42374791'],
    ["js/ui/overlay-scrollbar.js", '99b54a5077aa1a2d'],
    ["js/ui/preview-settings.js", '1a10f99237401055'],
    ["js/ui/record-modes.js", 'dfc6441866ae16a0'],
    ["js/ui/scale-breakpoints.js", '797e8348546618e7'],
    ["js/ui/screenshot-attachment-field.js", '9172e49231b504ba'],
    ["js/ui/scroll-nav-placement.js", 'b02b16d3b36d0875'],
    ["js/ui/search-expand.js", 'ffb191f951d2625d'],
    ["js/ui/section-empty.js", '57ba8285ae59e642'],
    ["js/ui/section-engine.js", 'c59f37079bad7228'],
    ["js/ui/style-flags.js", '1493c1373815866f'],
    ["js/ui/systems-init.js", '6e148787022d8181'],
    ["js/ui/theme-color-meta.js", '91394649c1a50e8e'],
    ["js/ui/theme-toggle.js", '9c108c73660acb37'],
    ["js/ui/touch-gestures.js", 'cd8a20c714a564ff'],
    ["js/ui/ui-customization.js", '13e04fd9b4d7d853'],
    ["js/ui/ui-settings-modal-init.js", 'f69589eb1b376858'],
    ["js/ui/ui-settings-modal.js", '24576a2cc1455e75'],
    ["js/ui/ui-settings.js", '9015580df3e9c59f'],
    ["js/ui/unsaved-changes-registry.js", '05d507ffd18bddf9'],
    ["js/ui/unsaved-confirm-modal.js", '5008644a485d7a23'],
    ["js/ui/view-manager.js", 'b6a4886841960d7b'],
    ["js/ui/window-header-icons.js", '6f6355c2c5cb2664'],
    ["js/utils/clipboard.js", '2ac9f4f78412b840'],
    ["js/utils/color.js", '17699350c90d646a'],
    ["js/utils/content-arrow-scroll-step.js", 'af854fe31f8e9133'],
    ["js/utils/datetime.js", 'de73fae00d1186b9'],
    ["js/utils/folder-colors.js", '1703f9b79a628c23'],
    ["js/utils/format.js", '51858e1c8e9fa126'],
    ["js/utils/helpers.js", '3743ad13d4cd0119'],
    ["js/utils/html.js", '28804150a3540560'],
    ["js/utils/idle-warmup.js", '368691f975b6ba79'],
    ["js/utils/inn.js", 'bc1b41226252d7c3'],
    ["js/utils/json-chunks.js", 'eba9cb4dc8d4fc00'],
    ["js/utils/modal.js", '1d43dc02ec7e4549'],
    ["js/utils/motion-pref.js", 'db321ae15e390e37'],
    ["js/utils/plural.js", '3106aa8721dd9f53'],
    ["js/utils/pwa-scope-dir.js", 'e8f903c0746fdd8a'],
    ["js/utils/sha256.js", '2b3b6c7ba32497d3'],
    ["js/utils/text.js", '8052e897d721230c'],
    ["js/utils/ui-paint.js", '6bae8ec5d0e98188'],
    ["js/utils/user-idle.js", '344bd76b173efefd'],
    ["js/utils/virtual-grid.js", '05e2c4f090b06357'],
    ["js/utils/yield.js", '0f7ae04a5bf3b8cd'],
    ["js/vendor-config.js", '05444b600704357b'],
    ["js/vendor-loader.js", '21a4f56fa3bf3550'],
    ["manifest.webmanifest", '438e395aacef5fd5'],
    ["script.js", 'acbac3f8a6ec05c2'],
    ["vendor/driver.js/1.4.0/driver.css", '0a590aef664f0121'],
    ["vendor/driver.js/1.4.0/driver.js.iife.js", 'd8607e5adcca89b6'],
    ["vendor/fontawesome/6.4.0/css/all.min.css", '1fed8ed3ff2ee6b3'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-brands-400.ttf", '20c4a58bc9d1d69e'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-brands-400.woff2", '748332090c4b8e20'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-regular-400.ttf", '528d022dce6725f8'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-regular-400.woff2", '8e7e5ea1b15f62ab'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-solid-900.ttf", '67a65763c7f80903'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-solid-900.woff2", '7152a6933ee3d690'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-v4compatibility.ttf", '0515a423f828ce4e'],
    ["vendor/fontawesome/6.4.0/webfonts/fa-v4compatibility.woff2", '694a17c3d9d6c05f'],
    ["vendor/sortablejs/1.14.0/Sortable.min.js", '540e5dd53308a809'],
];
// </precache-manifest>

/**
 * Каталог приложения: /sw.js → / ; /1cohelp/sw.js → /1cohelp/
 * (см. js/utils/pwa-scope-dir.js — держать логику идентичной)
 * @returns {string}
 */
function serviceWorkerScopeDirPathname() {
    const p = self.location.pathname || '/';
    if (p === '/' || p === '') return '/';
    return p.replace(/\/[^/]+$/, '/');
}

const SCOPE_DIR = serviceWorkerScopeDirPathname();

/** @param {string} rel путь от каталога приложения → абсолютный URL без query */
function scopedAsset(rel) {
    return new URL(rel.replace(/^\//, ''), new URL(SCOPE_DIR, self.location.origin)).href;
}

/** path → hash */
const MANIFEST = new Map(PRECACHE_MANIFEST);

/** Короткий отпечаток манифеста (FNV-1a): два деплоя в одну минуту не делят один кэш. */
function manifestDigest(entries) {
    let h = 0x811c9dc5;
    for (const [p, hash] of entries) {
        const s = p + ':' + hash + ';';
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
    }
    return h.toString(16).padStart(8, '0');
}

/** Кэш файлов именно этой версии; другие версии не смешиваются. */
const CACHE_APP = `copilot-app-${VERSION}-${manifestDigest(PRECACHE_MANIFEST)}`;

/**
 * Путь файла приложения для запроса (без query), если он в манифесте; иначе null.
 * Навигация на каталог приложения → index.html.
 * @param {URL} url
 * @param {Request} request
 */
function manifestPathFor(url, request) {
    if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE_DIR)) return null;
    let rel = decodeURIComponent(url.pathname.slice(SCOPE_DIR.length));
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    if (MANIFEST.has(rel)) return rel;
    if (request.mode === 'navigate' && MANIFEST.has('index.html') && !/\.[a-z0-9]+$/i.test(rel)) {
        return 'index.html';
    }
    return null;
}

/** @param {ArrayBuffer} buf */
async function sha256Hex16(buf) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

/** Ответ для кэша: тело + заголовок с хешем (для переноса между версиями). */
function withHash(body, source, hash) {
    const headers = new Headers(source.headers);
    headers.set(HASH_HEADER, hash);
    return new Response(body, { status: 200, statusText: 'OK', headers });
}

/** Ищет файл с тем же хешем в кэшах предыдущих версий. */
async function reuseFromOldCaches(oldCaches, key, hash) {
    for (const c of oldCaches) {
        const r = await c.match(key);
        if (r && r.headers.get(HASH_HEADER) === hash) return r;
    }
    return null;
}

/**
 * Скачивает файл и проверяет хеш. Сначала — в обход HTTP-кэша браузера; при несовпадении
 * (CDN ещё отдаёт старую копию) — повтор с уникальным query, который CDN не кэшировал.
 */
async function fetchVerified(key, hash) {
    const attempts = [key, `${key}?__sw=${hash}`, `${key}?__sw=${hash}-${Date.now()}`];
    let lastError = null;
    for (const url of attempts) {
        try {
            const res = await fetch(url, { cache: 'reload', credentials: 'same-origin' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const buf = await res.arrayBuffer();
            const got = await sha256Hex16(buf);
            if (got === hash) return withHash(buf, res, hash);
            lastError = new Error(`хеш ${got} ≠ ${hash}`);
        } catch (err) {
            lastError = err;
        }
    }
    throw new Error(`[sw] ${key}: ${lastError?.message || lastError}`);
}

async function installVersion() {
    const cache = await caches.open(CACHE_APP);
    const keys = await caches.keys();
    const oldCaches = await Promise.all(
        keys.filter((k) => k.startsWith('copilot-app-') && k !== CACHE_APP).map((k) => caches.open(k)),
    );
    const entries = [...MANIFEST.entries()];
    let reused = 0;
    let downloaded = 0;
    for (let i = 0; i < entries.length; i += INSTALL_CONCURRENCY) {
        await Promise.all(
            entries.slice(i, i + INSTALL_CONCURRENCY).map(async ([path, hash]) => {
                const key = scopedAsset(path);
                const have = await cache.match(key);
                if (have && have.headers.get(HASH_HEADER) === hash) return;
                const old = await reuseFromOldCaches(oldCaches, key, hash);
                if (old) {
                    await cache.put(key, old);
                    reused += 1;
                    return;
                }
                await cache.put(key, await fetchVerified(key, hash));
                downloaded += 1;
            }),
        );
    }
    console.info(
        `[sw] версия ${VERSION} установлена: ${entries.length} файлов (скачано ${downloaded}, перенесено ${reused})`,
    );
}

self.addEventListener('install', (event) => {
    // Ошибка → установка не удалась, работает прежняя версия; браузер повторит при следующей проверке.
    event.waitUntil(installVersion());
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            const keys = await caches.keys();
            await Promise.all(
                keys
                    .filter(
                        (k) =>
                            k !== CACHE_APP &&
                            k !== CACHE_VENDOR &&
                            (k.startsWith('copilot-app-') ||
                                k.startsWith('copilot-shell-') ||
                                k.startsWith('copilot-runtime-')),
                    )
                    .map((k) => caches.delete(k)),
            );
            await self.clients.claim();
        })(),
    );
});

self.addEventListener('message', (event) => {
    const data = event.data;
    if (!data) return;
    if (data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    } else if (data.type === 'GET_VERSION') {
        event.ports?.[0]?.postMessage({
            version: VERSION,
            assetVersion: ASSET_QUERY_VERSION,
            cssVersion: MAIN_CSS_QUERY_VERSION,
            files: MANIFEST.size,
        });
    }
});

const offline = () =>
    new Response('Сеть недоступна и нет копии в кэше.', {
        status: 503,
        statusText: 'Offline',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });

/** Файл приложения — из кэша своей версии; если его там нет (установка прервана) — из сети. */
async function fromPrecache(path) {
    const key = scopedAsset(path);
    const cache = await caches.open(CACHE_APP);
    const hit = await cache.match(key);
    if (hit) return hit;
    try {
        const res = await fetch(key, { cache: 'no-cache', credentials: 'same-origin' });
        if (res.ok) {
            const buf = await res.clone().arrayBuffer();
            if ((await sha256Hex16(buf)) === MANIFEST.get(path)) {
                await cache.put(key, withHash(buf, res, MANIFEST.get(path))).catch(() => {});
            }
        }
        return res;
    } catch {
        return offline();
    }
}

/** vendor/<lib>/<версия>/… — неизменяемые файлы: из кэша, иначе из сети с сохранением. */
async function vendorCacheFirst(request) {
    const cache = await caches.open(CACHE_VENDOR);
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    try {
        const res = await fetch(request);
        if (res.ok && res.type === 'basic') await cache.put(request, res.clone()).catch(() => {});
        return res;
    } catch {
        return offline();
    }
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (request.headers.has('range')) return;
    if (url.pathname === new URL(self.location.href).pathname) return;
    if (url.searchParams.has('__sw')) return; // собственные запросы установки

    const path = manifestPathFor(url, request);
    if (path) {
        event.respondWith(fromPrecache(path));
        return;
    }
    if (url.pathname.startsWith(`${SCOPE_DIR}vendor/`)) {
        event.respondWith(vendorCacheFirst(request));
    }
    // Прочее (файлы для скачивания, пользовательские ресурсы) — обычная сеть браузера.
});
