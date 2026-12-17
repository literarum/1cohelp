import { describe, it, expect } from 'vitest';
import {
    CALL_SEPARATOR,
    currentCall,
    nextCallInsertion,
    splitCalls,
    stripCallSeparators,
} from './client-notes-calls.js';
import { splitIntoNumberedBlocks, splitIntoSegments } from './client-analytics-parse.js';

describe('Ctrl+Enter: новое обращение', () => {
    it('в пустых заметках — только первый пункт, без линии', () => {
        expect(nextCallInsertion('', 0)).toBe('1) ');
        expect(nextCallInsertion('   \n', 4)).toBe('1) ');
    });
    it('после текста — линия и следующий номер', () => {
        const v = '1) Клиент Иванов, не уходит отчёт';
        expect(nextCallInsertion(v, v.length)).toBe(`\n\n${CALL_SEPARATOR}\n2) `);
        expect(nextCallInsertion(`${v}\n`, v.length + 1)).toBe(`\n${CALL_SEPARATOR}\n2) `);
    });
    it('сохраняет формат номера «N.»', () => {
        const v = '3. первый звонок';
        expect(nextCallInsertion(v, v.length)).toMatch(/4\. $/);
    });
    it('линию, поставленную вручную, не дублирует', () => {
        const v = `1) текст\n${CALL_SEPARATOR}\n`;
        expect(nextCallInsertion(v, v.length)).toBe('2) ');
    });
});

describe('обращения в заметках', () => {
    const notes = `1) ООО Ромашка, ошибка подписи\n${CALL_SEPARATOR}\n2) Астрал Отчет, вопрос по тарифу\n${CALL_SEPARATOR}\n3) не проходит отчёт в СФР`;

    it('делит по линиям', () => {
        const calls = splitCalls(notes);
        expect(calls.map((c) => c.text)).toEqual([
            '1) ООО Ромашка, ошибка подписи',
            '2) Астрал Отчет, вопрос по тарифу',
            '3) не проходит отчёт в СФР',
        ]);
    });
    it('текущее — где курсор, по умолчанию последнее', () => {
        expect(currentCall(notes).text).toBe('3) не проходит отчёт в СФР');
        expect(currentCall(notes).total).toBe(3);
        const caret = notes.indexOf('Астрал') + 2;
        const c = currentCall(notes, caret);
        expect(c.index).toBe(1);
        expect(c.text).toMatch(/^2\) Астрал/);
    });
    it('без линий — одно обращение', () => {
        expect(currentCall('просто текст').total).toBe(1);
    });
    it('аналитика: линия не попадает в текст обращения и делит сегменты', () => {
        const blocks = splitIntoNumberedBlocks(notes);
        expect(blocks).toHaveLength(3);
        blocks.forEach((b) => expect(b).not.toContain('─'));
        expect(splitIntoSegments(`первый\n${CALL_SEPARATOR}\nвторой`)).toEqual([
            'первый',
            'второй',
        ]);
        expect(stripCallSeparators(`a\n${CALL_SEPARATOR}\nb`)).toBe('a\n\nb');
    });
});
