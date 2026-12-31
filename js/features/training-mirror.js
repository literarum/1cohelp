/**
 * Запасная копия учебных материалов в localStorage. Пишется не при каждом чтении и нажатии,
 * а после паузы и только если список изменился: в тестах бывают сотни вопросов.
 */

import { writeJsonSetting } from '../services/settings-store.js';

const DELAY = 900;

/**
 * @param {string} key настройка
 * @param {(list: object[]) => object} build список → содержимое копии
 */
export function createMirror(key, build) {
    let known = null;
    let timer = 0;
    const signature = (list) =>
        list.map((x) => `${x.id}|${x.updatedAt}|${x.archivedAt || ''}`).join('\n');
    const now = (list) => {
        clearTimeout(timer);
        timer = 0;
        known = signature(list);
        writeJsonSetting(key, build(list));
    };
    return {
        /** Сразу: после удаления прежняя копия вернула бы удалённое. */
        now,
        /** Отложенно; load отдаёт свежий список к моменту записи. */
        later(load) {
            clearTimeout(timer);
            timer = setTimeout(async () => {
                const list = await load();
                if (signature(list) !== known) now(list);
            }, DELAY);
        },
        isKnown: (list) => known === signature(list),
    };
}
