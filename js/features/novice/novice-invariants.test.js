import { describe, expect, it } from 'vitest';
import { lostInvariants, rewriteText } from './novice-rewrite.js';

describe('инварианты «Обработать»', () => {
    it('замечает пропавшие числа, коды, имена и отрицания', () => {
        expect(lostInvariants('срок 5 дней', 'срок несколько дней')).toContain('5');
        expect(lostInvariants('ошибка 0x80090016', 'ошибка криптопровайдера')).toContain(
            '0x80090016',
        );
        expect(lostInvariants('передайте, Марине', 'передайте коллеге')).toContain('Марине');
        expect(lostInvariants('отчёт не принят', 'отчёт принят')).toContain('не');
    });

    it('не путает части кодов, адресов и версий с именами', () => {
        expect(lostInvariants('ошибка 0x8009001D.', 'Ошибка 0x8009001D.')).toEqual([]);
        expect(lostInvariants('сайт online.1c-test.ru', 'Сайт online.1c-test.ru')).toEqual([]);
        expect(lostInvariants('стоит Win7', 'Стоит Win7')).toEqual([]);
        expect(lostInvariants('5,5 часа', '5.5 часа')).toEqual([]);
    });

    it('допускает вежливое «не могли бы» и повтор «не не»', () => {
        expect(lostInvariants('не могли бы вы прислать', 'пришлите, пожалуйста')).toEqual([]);
        expect(lostInvariants('это не не работает', 'это не работает')).toEqual([]);
    });

    it('сохраняет смысловые опоры в обычной обработке', () => {
        for (const t of [
            'Отчёт не отправлен, ошибка 0x80090016, срок 5 дней',
            'Использует Win7 и рутокен - не видит',
            'Ну Лена сказала что не надо',
        ]) {
            const r = rewriteText(t, { tone: 'professional' });
            expect(lostInvariants(t, r.text)).toEqual([]);
        }
    });

    it('не меняет пароль или идентификатор, если правка ломает опору', () => {
        const t = 'qwerty7Ab\nlogin_test';
        const r = rewriteText(t, { tone: 'professional' });
        expect(r.text).toBe(t);
    });
});
