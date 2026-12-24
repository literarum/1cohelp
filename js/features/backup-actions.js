'use strict';

/** Экспорт базы в сжатый зашифрованный файл (палитра команд). */

import { saveFile } from '../services/files.js';
import { State } from '../app/state.js';
import { buildExportDataObjectFromDb } from './import-export.js';
import { wrapBackup, promptBackupPassword } from './backup-envelope.js';
import { localFileTimestamp } from '../utils/datetime.js';

function notify(msg, type = 'info', opts = {}) {
    window.NotificationService?.add?.(msg, type, opts);
}

export async function exportEncryptedBackup() {
    if (!State.db) {
        notify('База данных ещё не готова.', 'error');
        return false;
    }
    const password = await promptBackupPassword({ confirm: true });
    if (!password) return false;
    notify('Подготовка зашифрованной копии…', 'info', { duration: 3000, id: 'enc-export-progress' });
    const data = await buildExportDataObjectFromDb(State.db, { quiet: true, readMode: 'batch' });
    if (!data) {
        notify('Нет данных для экспорта.', 'warning');
        return false;
    }
    const wrapped = await wrapBackup(JSON.stringify(data), { compress: true, password });
    const name = `1C_Support_Guide_Encrypted_${localFileTimestamp()}.json`;
    let result;
    try {
        result = await saveFile(wrapped, name, {
            mime: 'application/json',
            description: 'Резервная копия Copilot 1СО',
        });
    } catch (e) {
        notify(`Копия не сохранена: ${e?.message || e}.`, 'error', { duration: 8000 });
        return false;
    }
    const ok = result !== 'cancelled';
    if (ok) {
        notify(
            'Зашифрованная копия сохранена. Без пароля её открыть невозможно — храните пароль отдельно.',
            'success',
            { duration: 8000 },
        );
    }
    return ok;
}

if (typeof window !== 'undefined') window.exportEncryptedBackup = exportEncryptedBackup;
