'use strict';

/**
 * Группы шагов в редакторе главного алгоритма (данные вымышленные). Группа шага сохраняется по
 * блоку, в котором он стоит, — поэтому выбор группы обязан переносить шаг в её блок.
 */

import { describe, it, expect } from 'vitest';
import { dissolveGroup, moveStepToGroup } from './algorithms-operations.js';
import { syncStepGroupSelect } from './algorithms.js';

const GROUPS = [
    { id: 'g1', title: 'Приветствие' },
    { id: 'g2', title: 'Проверка' },
];

function editor(names) {
    const box = document.createElement('div');
    for (const name of names) {
        const step = document.createElement('div');
        step.className = 'edit-step';
        step.dataset.name = name;
        step.innerHTML = `<select class="step-group-id"><option value=""></option><option value="g1"></option><option value="g2"></option></select>`;
        box.append(step);
    }
    document.body.replaceChildren(box);
    return box;
}
const step = (box, name) => box.querySelector(`[data-name="${name}"]`);
const layout = (box) =>
    [...box.children]
        .map((x) =>
            x.classList.contains('edit-step')
                ? x.dataset.name
                : `${x.dataset.groupId}(${[...x.querySelectorAll('.edit-step')].map((y) => y.dataset.name)})`,
        )
        .join(' ');

describe('группы главного алгоритма: выбор в списке шага', () => {
    it('новая группа без шагов: блок появляется на месте шага и раскрыт', () => {
        const box = editor(['а', 'б', 'в']);
        moveStepToGroup(box, step(box, 'б'), 'g1', GROUPS);
        expect(layout(box)).toBe('а g1(б) в');
        const block = box.querySelector('.edit-main-algo-group-block');
        expect(block.classList.contains('edit-main-algo-group-block-closed')).toBe(false);
        expect(block.querySelector('.edit-main-algo-group-title-input').value).toBe('Приветствие');
    });

    it('в готовую группу, в другую группу и обратно без группы', () => {
        const box = editor(['а', 'б', 'в']);
        moveStepToGroup(box, step(box, 'а'), 'g1', GROUPS);
        moveStepToGroup(box, step(box, 'в'), 'g1', GROUPS);
        expect(layout(box)).toBe('g1(а,в) б');
        moveStepToGroup(box, step(box, 'в'), 'g2', GROUPS);
        expect(layout(box)).toBe('g1(а) g2(в) б');
        moveStepToGroup(box, step(box, 'в'), '', GROUPS);
        expect(layout(box)).toBe('g1(а) g2() в б');
    });

    it('удалённая группа: шаги остаются на своих местах', () => {
        const box = editor(['а', 'б', 'в']);
        for (const n of ['а', 'б']) {
            step(box, n).querySelector('select').value = 'g1';
            moveStepToGroup(box, step(box, n), 'g1', GROUPS);
        }
        dissolveGroup(box, 'g1');
        expect(layout(box)).toBe('а б в');
        expect(step(box, 'а').querySelector('select').value).toBe('');
    });

    it('после перетаскивания список показывает группу блока', () => {
        const box = editor(['а', 'б']);
        moveStepToGroup(box, step(box, 'а'), 'g2', GROUPS);
        syncStepGroupSelect(step(box, 'а'));
        expect(step(box, 'а').querySelector('select').value).toBe('g2');
        box.append(step(box, 'а'));
        syncStepGroupSelect(step(box, 'а'));
        expect(step(box, 'а').querySelector('select').value).toBe('');
        expect(() => syncStepGroupSelect(undefined)).not.toThrow();
    });
});
