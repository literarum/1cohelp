import { describe, it, expect } from 'vitest';
import { isNumbersOnlyStep, getMainStepDisplayTitle } from './main-algorithm.js';
import { isMainStepCollapsibleInView } from './main-algo-collapse-persist.js';

describe('блок с номерами телефонов в главном алгоритме', () => {
    it('своё название пользователя важнее «Телефоны»', () => {
        expect(getMainStepDisplayTitle({ title: 'Горячие линии', phoneNumbersEnabled: true }, 4)).toBe('Горячие линии');
    });
    it('без названия режим номеров называется «Телефоны»', () => {
        expect(getMainStepDisplayTitle({ title: '  ', phoneNumbersEnabled: true }, 4)).toBe('Телефоны');
    });
    it('обычный шаг без названия — «Шаг N»', () => {
        expect(getMainStepDisplayTitle({ title: '' }, 2)).toBe('Шаг 3');
    });
    it('режим номеров распознаётся по флагу', () => {
        expect(isNumbersOnlyStep({ phoneNumbersEnabled: true })).toBe(true);
        expect(isNumbersOnlyStep({ phoneNumbers: ['1'] })).toBe(false);
    });
    it('блок с номерами сворачиваемый по умолчанию и уважает явный выбор', () => {
        expect(isMainStepCollapsibleInView({ phoneNumbersEnabled: true })).toBe(true);
        expect(isMainStepCollapsibleInView({ phoneNumbersEnabled: true, isCollapsible: false })).toBe(false);
    });
});
