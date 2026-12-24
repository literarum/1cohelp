import { describe, expect, it } from 'vitest';
import { MAX_MY_LOOKS, cleanLookName, mergeMyLooks, nextLookName, sanitizeMyLooks } from './my-looks.js';
import { applyMyLook, defaultAppearance, lookThumb, pickAppearance } from './customization-studio.js';

const look = (id, name, appearance = {}) => ({ id, name, appearance, fonts: {} });

describe('«Мои образы»', () => {
    it('название: лишние пробелы, длина, свободный номер', () => {
        expect(cleanLookName('  Мой \n  вид ')).toBe('Мой вид');
        expect(cleanLookName('а'.repeat(99))).toHaveLength(30);
        expect(nextLookName([])).toBe('Мой образ');
        expect(nextLookName([look('a', 'Мой образ'), look('b', 'Мой образ 2')])).toBe('Мой образ 3');
    });

    it('повреждённые записи отбрасываются, значения проверяются, номера не повторяются', () => {
        const out = sanitizeMyLooks(
            [null, { name: '' }, { name: 'без вида' }, look('a', 'Один', { primaryColor: 'bad' }), look('a', 'Два'), look('"><b>', 'Три')],
            pickAppearance,
        );
        expect(out.map((l) => l.name)).toEqual(['Один', 'Два', 'Три']);
        expect(new Set(out.map((l) => l.id)).size).toBe(3);
        expect(out.every((l) => /^[\w-]+$/.test(l.id))).toBe(true);
        expect(out[0].appearance.primaryColor).toBe(defaultAppearance().primaryColor);
        expect(sanitizeMyLooks('x', pickAppearance)).toEqual([]);
    });

    it('добавление из файла: повторы пропускаются, предел соблюдается', () => {
        const mine = sanitizeMyLooks([look('a', 'Один')], pickAppearance);
        expect(mergeMyLooks(mine, mine).added).toBe(0);
        const many = sanitizeMyLooks(
            Array.from({ length: MAX_MY_LOOKS }, (_, i) => look(`n${i}`, `Образ ${i}`)),
            pickAppearance,
        );
        const res = mergeMyLooks(mine, many);
        expect(res.looks).toHaveLength(MAX_MY_LOOKS);
        expect(res.added).toBe(MAX_MY_LOOKS - 1);
    });

    it('применяется весь вид, кроме режима анимаций и шапки', () => {
        const cur = { theme: 'dark', isBackgroundCustom: true, backgroundColor: '#112233', motionMode: 'calm', staticHeader: true };
        const out = applyMyLook(cur, look('a', 'x', pickAppearance({ theme: 'light', motionMode: 'reduce' })));
        expect(out).toMatchObject({ theme: 'light', isBackgroundCustom: false, motionMode: 'calm', staticHeader: true });
        expect(out.backgroundColor).toBeUndefined();
        expect(lookThumb(out)[0]).toBe('#f3f4f6');
    });
});
