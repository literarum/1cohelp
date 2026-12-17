import { describe, it, expect } from 'vitest';
import {
    buildPhoneBook,
    formatPhone,
    minePhones,
    normalizePhone,
    routeCall,
} from './novice-routing.js';
import {
    feedbackBoost,
    feedbackStats,
    feedbackSummary,
    isRejected,
    migrateHelpful,
    recordFeedback,
    rerank,
} from './novice-feedback.js';

describe('маршрутизация обращения', () => {
    it('Астрал Отчет — номер и перевод, номер из базы подставляется', () => {
        const phones = buildPhoneBook([
            {
                title: 'Номера поддержек',
                text: 'ТП Астрал.Отчет — 8 (800) 000-00-01\nТП 1С-ЭДО: 8-800-000-00-02',
            },
        ]);
        const [r] = routeCall('клиент работает в Астрал Отчет, не уходит отчет', { phones });
        expect(r.id).toBe('astral-report');
        expect(r.kind).toBe('transfer');
        expect(r.phone).toBe('88000000001');
        expect(r.say.join(' ')).toContain('8-800-000-00-01');
        expect(r.say.join(' ')).toMatch(/могу вас перевести/);
    });
    it('без номера в базе — подсказка взять номер из справочника', () => {
        const [r] = routeCall('астрал отчёт не открывается');
        expect(r.phone).toBe('');
        expect(r.say.join(' ')).toContain('[номер из справочника]');
    });
    it('переход с Астрал.Отчет на 1С-Отчетность — наш вопрос', () => {
        expect(
            routeCall('хотят перейти с астрал отчет на 1С-Отчетность').map((r) => r.id),
        ).not.toContain('astral-report');
    });
    it('1С-ЭДО — только номер, без перевода', () => {
        const [r] = routeCall('не может подписать УПД в 1С ЭДО');
        expect(r.id).toBe('1c-edo');
        expect(r.kind).toBe('dictate');
    });
    it('оплата и необработанное заявление — обслуживающая организация', () => {
        expect(routeCall('как оплатить продление?')[0].id).toBe('partner');
        expect(routeCall('заявление принято, но не обработано')[0].id).toBe('partner');
    });
    it('звонит партнёр — выделенная линия вместо «обслуживающей»', () => {
        const ids = routeCall('мы партнеры, клиент не может оплатить счет на оплату').map(
            (r) => r.id,
        );
        expect(ids).toContain('partner-line');
        expect(ids).not.toContain('partner');
    });
    it('сведения о руководителе в ошибке — не просьба позвать руководителя', () => {
        expect(routeCall('ошибка: неправильное указание сведений о руководителе')).toEqual([]);
        expect(routeCall('позовите руководителя')[0].id).toBe('senior');
    });
    it('переход из СБИС — не «другой оператор»', () => {
        expect(routeCall('переходит из сбис на 1со').map((r) => r.id)).not.toContain(
            'other-operator',
        );
        expect(routeCall('отчитываются через контур, вопрос по требованию')[0].id).toBe(
            'other-operator',
        );
    });
    it('обычное наше обращение — маршрутов нет', () => {
        expect(routeCall('не приходит квитанция из ФНС по НДС')).toEqual([]);
        expect(routeCall('')).toEqual([]);
    });
    it('номера: нормализация, формат, добыча из реплик', () => {
        expect(normalizePhone('+7 (800) 000-00-03')).toBe('88000000003');
        expect(formatPhone('88000000003')).toBe('8-800-000-00-03');
        const mined = minePhones([
            'Перевод на 1С ЭДО не делаем, диктуем номер ТП 1С ЭДО: 8 800 000 00 04',
        ]);
        expect(mined).toContainEqual({ route: '1c-edo', phone: '88000000004', n: 2 });
    });
});

describe('обучение с подкреплением (отзывы)', () => {
    it('👍 поднимает, 👎 опускает, по теме сильнее, чем вообще', () => {
        const l = {};
        recordFeedback(l, { kind: 'reply', item: 'a', ctx: 'cert', signal: 'up' });
        recordFeedback(l, { kind: 'reply', item: 'a', ctx: 'cert', signal: 'up' });
        recordFeedback(l, { kind: 'reply', item: 'b', ctx: 'cert', signal: 'down' });
        expect(feedbackBoost(l, 'reply', 'a', 'cert')).toBeGreaterThan(0);
        expect(feedbackBoost(l, 'reply', 'b', 'cert')).toBeLessThan(0);
        expect(feedbackBoost(l, 'reply', 'c', 'cert')).toBe(0);
        expect(feedbackStats(l, 'reply', 'a', 'cert').p).toBeGreaterThan(
            feedbackStats(l, 'reply', 'a', 'other').p - 1e-9,
        );
    });
    it('rerank: отмеченное 👍 выше, уверенно отвергнутое скрыто', () => {
        const l = {};
        for (let i = 0; i < 3; i++) recordFeedback(l, { kind: 'case', item: 'x', signal: 'down' });
        recordFeedback(l, { kind: 'case', item: 'z', signal: 'up' });
        recordFeedback(l, { kind: 'case', item: 'z', signal: 'up' });
        const list = [{ key: 'x' }, { key: 'y' }, { key: 'z' }];
        const out = rerank(list, {
            learning: l,
            kind: 'case',
            id: (x) => x.key,
            score: (x, i) => -0.35 * i,
        });
        expect(out.map((x) => x.key)).toEqual(['z', 'y']);
        expect(isRejected(l, 'case', 'x')).toBe(true);
    });
    it('одна 👎 не прячет подсказку насовсем', () => {
        const l = {};
        recordFeedback(l, { kind: 'route', item: 'partner', signal: 'down' });
        expect(isRejected(l, 'route', 'partner')).toBe(false);
    });
    it('опыт стареет: годовой отзыв слабее свежего', () => {
        const l = {};
        const yearAgo = Date.now() - 365 * 86400000;
        recordFeedback(l, { kind: 'tip', item: 'old', signal: 'up', now: yearAgo });
        recordFeedback(l, { kind: 'tip', item: 'new', signal: 'up' });
        expect(feedbackBoost(l, 'tip', 'old')).toBeLessThan(feedbackBoost(l, 'tip', 'new'));
    });
    it('старые отметки «Помогло» переносятся, сводка считает', () => {
        const l = migrateHelpful({ helpful: { 'cert|bm:1': 2 }, feedbackMigrated: false });
        expect(feedbackBoost(l, 'material', 'bm:1', 'cert')).toBeGreaterThan(0);
        expect(l.feedbackMigrated).toBe(true);
        const sum = feedbackSummary(l);
        expect(sum.byKind.material.up).toBeCloseTo(2, 1);
        expect(sum.best[0].item).toBe('bm:1');
    });
});
