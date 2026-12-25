import { describe, expect, it } from 'vitest';
import {
    linkReplacements,
    materialValidity,
    productVersions,
    versionMismatch,
} from './novice-validity.js';
import { applicability } from './novice-applicability.js';
import { caseFacets, materialFacets } from './novice-facets.js';

const now = Date.UTC(2026, 5, 15);
const status = (title, text = '') => materialValidity({ title, text }, now);

describe('действует ли материал', () => {
    it('возраст и отсутствие сведений — «неизвестно», а не «устарел»', () => {
        const v = status('Как отправить отчёт', 'Инструкция от 01.02.2019. Откройте раздел.');
        expect(v.status).toBe('unknown');
        expect(v.reason).toBe('');
    });

    it('пометка в названии и слова самой статьи', () => {
        expect(status('OLD Коды ошибок').status).toBe('historical');
        expect(status('Олды тут не при чём').status).toBe('unknown');
        expect(status('Коды', 'Информация в данной статье может быть не актуальной.').status).toBe(
            'historical',
        );
        expect(status('Токен', 'Сертификат устарел — выпустите новый.').status).toBe('unknown');
    });

    it('сроки: до даты, с даты, на дату', () => {
        expect(status('Т', 'Инструкция действует до 01.03.2026.')).toMatchObject({
            status: 'historical',
            reason: 'действовала до 01.03.2026',
        });
        expect(status('Т', 'Инструкция действует до 15.06.2026.').status).toBe('actual');
        expect(status('Т', '(актуально с 27.05.26)').status).toBe('actual');
        expect(status('Т', 'Памятка действует с 1 сентября 2026 года').status).toBe('unknown');
        expect(status('Т', 'Информация актуальна на 10.01.2026').status).toBe('unknown');
        // Срок сертификата или тарифа — не срок статьи.
        expect(status('Т', 'Сертификат действует до 01.03.2026.').status).toBe('unknown');
        expect(status('Т', 'Тариф «Пример» действует с 1 ноября 2020 года.').status).toBe(
            'unknown',
        );
    });

    it('заменяющий материал: названный в статье или с тем же названием', () => {
        const mk = (key, title, text = '') => ({ key, title, validity: status(title, text) });
        const list = [
            mk('a', 'OLD Обновление статуса заявления'),
            mk('b', 'Обновление статуса заявления'),
            mk('c', 'Подключение', 'Статья заменена на статью «Новое подключение к сервису».'),
            mk('d', 'Новое подключение к сервису'),
            mk('e', 'OLD Без замены'),
        ];
        expect(linkReplacements(list)).toBe(2);
        expect(list[0].replacement.key).toBe('b');
        expect(list[2].replacement.key).toBe('d');
        expect(list[4].replacement).toBeUndefined();
    });
});

describe('версии программ', () => {
    it('узнаёт программу и редакцию', () => {
        const ids = (t) => productVersions(t).map((v) => `${v.id} ${v.version}`);
        expect(ids('Удаление писем в БП 2.0 и ЗУП 2.5')).toEqual(['bp 2.0', 'zup 2.5']);
        expect(ids('«Бухгалтерия предприятия», редакция 3.0')).toEqual(['bp 3.0']);
        expect(ids('КриптоПро CSP 5 и платформа 8.3.9')).toEqual(['csp 5', 'plat 8.3.9']);
        expect(ids('Срок 01.02.2026, приказ 12.5')).toEqual([]);
    });

    it('другое поколение понижает материал и объясняется', () => {
        const kase = caseFacets('клиент в БП 3.0 не может удалить письмо');
        const mat = (title) => materialFacets({ title, text: '' });
        const bad = applicability(kase, mat('Удаление писем в БП 2.0'));
        const good = applicability(kase, mat('Удаление писем в БП 3.0'));
        expect(bad.factor).toBeLessThan(good.factor);
        expect(bad.reasons.join()).toContain('БП 2.0');
        expect(versionMismatch(productVersions('ЗУП 3.1'), productVersions('ЗУП 3.0'))).toBeNull();
        expect(
            versionMismatch(
                productVersions('платформа 8.2.19'),
                productVersions('платформа 8.3.6'),
            ),
        ).not.toBeNull();
        expect(versionMismatch(productVersions('БП 3.0'), productVersions('ЗУП 2.5'))).toBeNull();
    });
});
