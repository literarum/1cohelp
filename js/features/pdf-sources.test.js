// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { algorithmEntry } from './pdf-sources.js';

it('оформление примера и дополнительной информации шага попадает в PDF', async () => {
    const steps = [
        {
            title: 'Шаг',
            description: 'Описание',
            example: 'Назовите ИНН',
            exampleHtml: '<p>Назовите <strong>ИНН</strong></p>',
            additionalInfoTopText: 'Сверху важно',
            additionalInfoTopHtml: '<p>Сверху <em>важно</em></p>',
            additionalInfoBottomText: 'Снизу просто',
        },
    ];
    const { blocks } = await algorithmEntry({ title: 'Главный', steps }, 'main').load();
    const json = JSON.stringify(blocks);
    const runs = [];
    JSON.parse(json, (k, v) => (k === 'runs' && runs.push(...v), v));
    expect(runs.find((r) => r.text === 'ИНН')?.bold).toBe(true);
    expect(runs.find((r) => r.text === 'важно')?.italic).toBe(true);
    expect(json).toContain('Снизу просто');
});
