import { describe, it, expect } from 'vitest';
import { parseDeepLink } from './deep-link.js';

const tabs = ['main', 'bookmarks', 'reglaments'];
describe('parseDeepLink', () => {
    it('читает tab и action из query и hash', () => {
        expect(parseDeepLink('?tab=bookmarks', '', tabs)).toEqual({ tab: 'bookmarks', action: null, changelog: null });
        expect(parseDeepLink('', '#tab=reglaments&action=search', tabs)).toEqual({ tab: 'reglaments', action: 'search', changelog: null });
        expect(parseDeepLink('?tab=favorites', '', tabs).tab).toBe('favorites');
    });
    it('игнорирует неизвестные значения', () => {
        expect(parseDeepLink('?tab=evil&action=rm', '', tabs)).toEqual({ tab: null, action: null, changelog: null });
        expect(parseDeepLink('', '', tabs)).toEqual({ tab: null, action: null, changelog: null });
    });
    it('читает версию журнала изменений', () => {
        expect(parseDeepLink('', '#changelog=4.0.0', tabs)).toEqual({ tab: null, action: 'changelog', changelog: '4.0.0' });
        expect(parseDeepLink('?action=changelog', '', tabs).action).toBe('changelog');
        expect(parseDeepLink('', '#changelog=<script>', tabs).changelog).toBe(null);
    });
});
