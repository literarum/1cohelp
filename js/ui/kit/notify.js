'use strict';

import { showNotification } from '../../services/notification.js';

/**
 * Уведомления (тосты) по смыслу, без ручных длительностей: у каждого типа своя
 * длительность и роль для экранного диктора (js/services/notification.js):
 * success 3,5 с, info 4,5 с, warning 6,5 с, error 9 с (role="alert").
 *
 *   notify.success('Закладка сохранена');
 *   notify.error('Не удалось сохранить', { important: true });
 *   notify.info(longText, { duration: 10000 });   // явная длительность — только для длинного текста
 */
const make = (type) => (message, options) => showNotification(message, type, options);

export const notify = Object.freeze({
    success: make('success'),
    info: make('info'),
    warning: make('warning'),
    error: make('error'),
});
