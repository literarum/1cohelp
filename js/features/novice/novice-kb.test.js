'use strict';

import { describe, it, expect } from 'vitest';
import {
    KB_ID,
    htmlText,
    parseKbJson,
    parseKbText,
    parseKbHtml,
    parseCsv,
    rowsToArticles,
    unzipEntry,
    docxParagraphs,
    parseKbFile,
    mineSpeechTable,
} from './novice-kb.js';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { rewriteText } from './novice-rewrite.js';

/** ZIP без сжатия (method 0) — как минимальный DOCX. */
function zipStored(files) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const nameB = enc.encode(name);
        const data = enc.encode(content);
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true);
        local.setUint32(18, data.length, true);
        local.setUint32(22, data.length, true);
        local.setUint16(26, nameB.length, true);
        chunks.push(new Uint8Array(local.buffer), nameB, data);
        const cd = new DataView(new ArrayBuffer(46));
        cd.setUint32(0, 0x02014b50, true);
        cd.setUint32(20, data.length, true);
        cd.setUint32(24, data.length, true);
        cd.setUint16(28, nameB.length, true);
        cd.setUint32(42, offset, true);
        central.push(new Uint8Array(cd.buffer), nameB);
        offset += 30 + nameB.length + data.length;
    }
    const cdSize = central.reduce((n, c) => n + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, Object.keys(files).length, true);
    end.setUint16(10, Object.keys(files).length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    const all = [...chunks, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
    let p = 0;
    for (const c of all) {
        out.set(c, p);
        p += c.length;
    }
    return out.buffer;
}

const fileOf = (name, content) => ({
    name,
    text: async () => (typeof content === 'string' ? content : new TextDecoder().decode(content)),
    arrayBuffer: async () =>
        typeof content === 'string' ? new TextEncoder().encode(content).buffer : content,
});

describe('импорт базы знаний', () => {
    it('HTML → текст с абзацами и пунктами', () => {
        expect(
            htmlText('<p>Откройте <b>настройки</b></p><ul><li>Шаг 1</li><li>Шаг 2</li></ul>'),
        ).toBe('Откройте настройки\n• Шаг 1\n• Шаг 2');
    });

    it('JSON любой структуры: статьи по полям «заголовок/текст», вложенные уровни', () => {
        const data = {
            space: 'Поддержка',
            pages: [
                {
                    title: 'Ошибка 0x80090010 при подписании',
                    body: { storage: '<p>Сертификат просрочен — выпустите новый.</p>' },
                    children: [
                        {
                            name: 'Ошибка 401 в 1С-Отчетности',
                            solution: 'Проверьте логин и пароль учётной записи.',
                        },
                    ],
                },
            ],
        };
        // Вложенное поле body.storage не текстовое по имени, но body — текстовое.
        const arts = parseKbJson(data, 'kb.json');
        expect(arts.map((a) => a.title)).toEqual([
            'Ошибка 0x80090010 при подписании',
            'Ошибка 401 в 1С-Отчетности',
        ]);
        expect(arts[1].text).toContain('логин и пароль');
        expect(arts.every((a) => a.src === 'kb.json')).toBe(true);
    });

    it('резервная копия приложения: закладки и регламенты становятся статьями без дублей', () => {
        const backup = {
            data: {
                bookmarks: [
                    {
                        title: 'Настройка прокси',
                        description: 'Отключите прокси-сервер для адресов сервиса.',
                        descriptionHtml: '<p>Отключите прокси-сервер для адресов сервиса.</p>',
                    },
                ],
                reglaments: [
                    {
                        title: 'Перевод на ТП2',
                        content: 'Перевод только после согласования со старшим.',
                    },
                ],
            },
        };
        const arts = parseKbJson(backup);
        expect(arts).toHaveLength(2);
        expect(arts[0].text).toBe('Отключите прокси-сервер для адресов сервиса.');
    });

    it('Markdown и простой текст: разделы по заголовкам', () => {
        const md =
            '# Ошибка подписи\nПереустановите сертификат в хранилище.\n\n## Нет связи с сервером\nПроверьте порты 80 и 443.';
        expect(parseKbText(md).map((a) => a.title)).toEqual([
            'Ошибка подписи',
            'Нет связи с сервером',
        ]);
        const plain =
            'Не уходит отчет в СФР\nПроверьте, что подписан сертификатом руководителя.\n\nЗаявление отклонено\nИсправьте СНИЛС в карточке организации.';
        const arts = parseKbText(plain);
        expect(arts.map((a) => a.title)).toEqual(['Не уходит отчет в СФР', 'Заявление отклонено']);
    });

    it('HTML-страница: разделы по заголовкам', () => {
        const html =
            '<html><head><style>p{}</style></head><body><h2>Ошибка 0x2</h2><p>Переустановите криптопровайдер полностью.</p><h2>Ошибка 0x3</h2><p>Обновите сертификат организации.</p></body></html>';
        expect(parseKbHtml(html).map((a) => a.title)).toEqual(['Ошибка 0x2', 'Ошибка 0x3']);
    });

    it('CSV: кавычки, разделитель, колонки «Ошибка» и «Решение»', () => {
        const csv =
            'Ошибка;Решение;Комментарий\n"Нет связи; таймаут";"Проверьте ""прокси"" и порты";важно\nОтказ ФНС;Исправьте КПП в карточке;';
        const rows = parseCsv(csv);
        expect(rows[1][0]).toBe('Нет связи; таймаут');
        const arts = rowsToArticles(rows, 'kb.csv');
        expect(arts[0].title).toBe('Нет связи; таймаут');
        expect(arts[0].text).toContain('Решение: Проверьте "прокси" и порты');
        expect(arts[1].title).toBe('Отказ ФНС');
    });

    it('DOCX: заголовки (и русский стиль «1») делят документ на статьи', async () => {
        const xml =
            '<w:document><w:body>' +
            '<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>Ошибка отправки в ФНС</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>Проверьте сертификат и </w:t></w:r><w:r><w:t>повторите отправку.</w:t></w:r></w:p>' +
            '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Нет квитанции</w:t></w:r></w:p>' +
            '<w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Подождите сутки &amp; обновите статусы.</w:t></w:r></w:p>' +
            '</w:body></w:document>';
        expect(docxParagraphs(xml)[0]).toBe('# Ошибка отправки в ФНС');
        const zip = zipStored({ '[Content_Types].xml': '<x/>', 'word/document.xml': xml });
        expect(new TextDecoder().decode(await unzipEntry(zip, 'word/document.xml'))).toBe(xml);
        const arts = await parseKbFile(fileOf('kb.docx', zip));
        expect(arts.map((a) => a.title)).toEqual(['Ошибка отправки в ФНС', 'Нет квитанции']);
        expect(arts[0].text).toBe('Проверьте сертификат и повторите отправку.');
        expect(arts[1].text).toBe('• Подождите сутки & обновите статусы.');
    });

    it('таблица замен речевого стандарта: плохие варианты → рекомендуемый', () => {
        const text = [
            'Разговорная речь Официально-деловой стиль',
            '«Щас» «Сейчас»',
            '«Ток», «тока» «Только»',
            '«Кто-то полазил…» «Ранее были внесены изменения»',
            'Обычная строка без кавычек',
        ].join('\n');
        expect(mineSpeechTable(text)).toEqual([
            { phrase: 'Щас', better: 'Сейчас' },
            { phrase: 'Ток', better: 'Только' },
            { phrase: 'тока', better: 'Только' },
        ]);
    });

    it('таблица замен: варианты по порядку, названия и аббревиатуры — не разговорная речь', () => {
        const text = [
            '«Ок», «ладно» «Да», «хорошо»',
            '«1С» «Астрал Софт»',
            '«ФНС» «Налоговая»',
        ].join('\n');
        expect(mineSpeechTable(text)).toEqual([
            { phrase: 'Ок', better: 'Да' },
            { phrase: 'ладно', better: 'хорошо' },
        ]);
    });

    it('помощник находит статью базы знаний и берёт замены из стандарта', async () => {
        const kb = {
            id: KB_ID,
            articles: [
                {
                    title: 'Ошибка 0x80090010 при подписании отчета',
                    text: 'Сертификат просрочен или отозван. Необходимо выпустить новый сертификат и переподписать отчет.',
                    src: 'kb.json',
                },
                {
                    title: 'Стандарт общения',
                    text: '«Скинуть» (файл) «Передать»\n«Шлёпнуть» «Поставить отметку»',
                    src: 'Стандарт.docx',
                },
            ],
        };
        const k = await buildKnowledge({
            starter: false,
            getAll: async () => [],
            getOne: async (s, key) => (s === 'preferences' && key === KB_ID ? kb : undefined),
        });
        expect(k.counts.kbArticles).toBe(2);
        const a = advise(k, { notes: 'при подписании отчета ошибка 0x80090010' });
        expect(a.materials[0].kind).toBe('kb');
        expect(a.materials[0].title).toMatch(/0x80090010/);
        const r = rewriteText('Сейчас шлёпнем отметку', { bank: k.bank });
        // «Шлёпнуть» не встречается дословно — совета нет; «шлёпнуть» — есть.
        expect(r.advice.some((x) => x.replace)).toBe(false);
        const r2 = rewriteText('Нужно шлёпнуть галочку', { bank: k.bank });
        const tip = r2.advice.find((x) => x.replace);
        expect(tip.replace).toBe('поставить отметку');
        expect(tip.tip).toContain('Стандарт.docx');
    });
});
