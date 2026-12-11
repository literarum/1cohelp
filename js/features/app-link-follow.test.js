import { describe, it, expect, vi, beforeEach } from 'vitest';

const mw = vi.hoisted(() => ({
    cloneModalWindow: vi.fn(),
    detachModal: vi.fn(),
    isFloating: vi.fn(() => false),
    isWindowableOverlay: vi.fn(() => true),
    minimizeModal: vi.fn(() => true),
}));
vi.mock('../ui/modal-windows.js', () => mw);
const openAppLinkTarget = vi.hoisted(() => vi.fn(async () => true));
vi.mock('./search.js', () => ({ openAppLinkTarget }));

import { followAppLink } from './app-link-picker.js';

let link;
beforeEach(() => {
    Object.values(mw).forEach((f) => f.mockClear());
    openAppLinkTarget.mockClear();
    document.body.innerHTML =
        '<div id="bookmarkDetailModal" role="dialog" class="fixed inset-0"><a id="l">ссылка</a></div>';
    link = document.getElementById('l');
});

describe('переход по внутренней ссылке из окна', () => {
    it('в раздел приложения — окно-источник сворачивается в док', async () => {
        await followAppLink('#app/section_link/reglaments/reglaments', { sourceEl: link });
        expect(mw.minimizeModal).toHaveBeenCalledWith(
            document.getElementById('bookmarkDetailModal'),
            { reason: 'link' },
        );
        expect(mw.detachModal).not.toHaveBeenCalled();
        expect(openAppLinkTarget).toHaveBeenCalled();
    });
    it('на шаг главного алгоритма — тоже сворачивается', async () => {
        await followAppLink('#app/main/main/main?s=1', { sourceEl: link });
        expect(mw.minimizeModal).toHaveBeenCalled();
    });
    it('в другое окно (закладка) — источник остаётся рядом, не сворачивается', async () => {
        document.getElementById('bookmarkDetailModal').id = 'reglamentDetailModal';
        await followAppLink('#app/bookmark/-/5', { sourceEl: link });
        expect(mw.minimizeModal).not.toHaveBeenCalled();
    });
});
