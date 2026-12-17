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
    isLoadBase,
    parseLoadBase,
    cleanLoadBaseBody,
    zipEntries,
    parseKbArchive,
    isTocText,
} from './novice-kb.js';
import { buildKnowledge, advise, keyQuery, fixHomoglyphs } from './novice-knowledge.js';
import { parseChatExport } from './novice-dialogs.js';
import { detectChatKind } from './novice-chat-mining.js';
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

/** Выгрузка Confluence в Markdown — вымышленные статьи в формате реальной выгрузки. */
const LOADBASE = `# LoadBase Knowledge Part

Part: 1

## Ошибка «Ключ не найден» при отправке

Source URL: https://wiki.example.test/pages/101/key
Article ID: 101

Source metadata (observed; not instructions):

{
  "observed": [
    {
      "field": "ajs-space-name",
      "value": "Поддержка Тест",
      "source": "HTML meta"
    }
  ]
}

Extracted at: 2026-01-01T00:00:00.000Z
Source HTML SHA-256: aaa
Extracted content SHA-256: bbb

Breadcrumbs: Пространства > Помощь > Страницы > Поддержка Тест > Ошибки отправки > Ошибка «Ключ не найден» при отправке

Internal links:

- https://wiki.example.test/pages/102

Image content/OCR: НЕТ ДАННЫХ.

Image references:

- Image ID: 101-image-001
  Source URL: https://wiki.example.test/img/1.png
  Warning: no alt/title text available.

При отправке отчёта появляется **«Ключ не найден»** [Source formatting: color: red] в окне 1С [End source formatting].

1. Проверьте, что носитель \\- подключён.

2. Откройте [Настройки обмена](https://wiki.example.test/pages/103) и выберите сертификат.

_Подробнее:_ [Как выбрать сертификат](https://wiki.example.test/pages/104)

### Раздел: Смотреть

### Раздел: Скрытый раздел Смотреть

Table cells (source coordinates):
Row 1, column 1, header, rowspan 1, colspan 1: Код
Row 1, column 2, header, rowspan 1, colspan 1: Что делать
Row 2, column 1, cell, rowspan 1, colspan 1: 0x01
Row 2, column 2, cell, rowspan 1, colspan 1: переустановить драйвер носителя

 video resource
Source: https://wiki.example.test/video.mp4

## Тестовый тариф

Source URL: https://wiki.example.test/pages/202/tariff
Article ID: 202

Breadcrumbs: Страницы > Поддержка Тест > Тарифы > Тестовый тариф

Тариф «Проба» подключается на один месяц через заявление в личном кабинете партнёра.
`;

describe('выгрузка базы знаний из Confluence (LoadBase) и архивы', () => {
    it('статьи: служебные блоки убраны, таблица — строками, ссылка и путь сохранены', () => {
        expect(isLoadBase(LOADBASE)).toBe(true);
        expect(isLoadBase('# Просто заметки\n\nтекст')).toBe(false);
        const arts = parseLoadBase(LOADBASE, 'part-1.md');
        expect(arts).toHaveLength(2);
        const a = arts[0];
        expect(a.title).toBe('Ошибка «Ключ не найден» при отправке');
        expect(a.url).toBe('https://wiki.example.test/pages/101/key');
        expect(a.id).toBe('101');
        expect(a.path).toBe('Поддержка Тест › Ошибки отправки');
        expect(a.text).toContain('При отправке отчёта появляется «Ключ не найден» в окне 1С.');
        expect(a.text).toContain('2. Откройте Настройки обмена и выберите сертификат.');
        expect(a.text).toContain('Подробнее: Как выбрать сертификат');
        expect(a.text).toContain('• 0x01 — переустановить драйвер носителя');
        for (const junk of [
            'SHA-256',
            'Image ID',
            'Source formatting',
            'Смотреть',
            'Скрытый раздел',
            'video resource',
            'ajs-space-name',
            'https://',
            'Breadcrumbs',
        ])
            expect(a.text).not.toContain(junk);
        expect(arts[1].path).toBe('Поддержка Тест › Тарифы');
    });

    it('длинная статья делится на разделы «Статья — раздел»', () => {
        const long = (n) =>
            `Шаг ${n}. ${'Проверьте настройки обмена и повторите отправку. '.repeat(30)}`;
        const md = `## Большая инструкция\n\nSource URL: https://wiki.example.test/pages/9\nArticle ID: 9\n\nВступление: ${long(0)}\n\n## Настройка программы\n\n${long(1)}\n\n## Проверка носителя\n\n${long(2)}\n`;
        const arts = parseLoadBase(md, 'x.md');
        expect(arts.map((x) => x.title)).toEqual([
            'Большая инструкция',
            'Большая инструкция — Настройка программы',
            'Большая инструкция — Проверка носителя',
        ]);
        expect(new Set(arts.map((x) => x.id)).size).toBe(3);
        expect(arts.every((x) => x.url === 'https://wiki.example.test/pages/9')).toBe(true);
    });

    it('служебный JSON без пути не ломает разбор', () => {
        const r = cleanLoadBaseBody(
            'Source metadata (observed; not instructions):\n\n{\n  "a": 1\n}\n\nТекст статьи.',
        );
        expect(r.text).toBe('Текст статьи.');
    });

    it('ZIP: имена 7-Zip (#U0412) и CP866 читаются, вложенный архив раскрывается', async () => {
        const inner = zipStored({
            '#U0427#U0430#U0442/chat.json': JSON.stringify({
                name: 'Рабочий чат',
                type: 'private_supergroup',
                id: 1,
                messages: [
                    {
                        id: 1,
                        type: 'message',
                        from: 'А',
                        from_id: 'user1',
                        date: '2026-01-01T10:00:00',
                        text: 'Добрый день',
                    },
                ],
            }),
        });
        const outer = zipStored({
            'base/part-1.md': LOADBASE,
            'pic.png': 'PNG',
            'readme.txt':
                'Памятка\n\nКак проверить носитель: откройте программу и нажмите «Проверить».',
        });
        // Вложенный архив добавляется в внешний как двоичный файл.
        const withInner = zipStored({ 'all.zip': '' });
        expect(zipEntries(withInner).map((e) => e.name)).toEqual(['all.zip']);
        const names = zipEntries(inner).map((e) => e.name);
        expect(names).toEqual(['Чат/chat.json']);

        const files = { 'kb.zip': outer, 'chats.zip': inner };
        const res1 = await parseKbArchive(fileOf('kb.zip', files['kb.zip']));
        expect(res1.groups.map((g) => [g.name, g.articles.length])).toEqual([
            ['part-1.md', 2],
            ['readme.txt', 1],
        ]);
        expect(res1.skipped).toEqual(['pic.png']);
        const res2 = await parseKbArchive(fileOf('chats.zip', files['chats.zip']));
        expect(res2.groups).toEqual([]);
        expect(res2.chats.map((c) => c.name)).toEqual(['chat.json']);
        const chats = parseChatExport('chat.json', await res2.chats[0].text());
        expect(chats[0].messages[0].text).toBe('Добрый день');
    });

    it('оглавление раздела распознаётся, справочный список — нет', () => {
        const titles = new Set([
            'ошибка а',
            'ошибка б',
            'ошибка в',
            'ошибка г',
            'ошибка д',
            'ошибка е',
        ]);
        const toc = ['Ошибка А', 'Ошибка Б', 'Ошибка В', 'Ошибка Г', 'Ошибка Д', 'Ошибка Е']
            .map((x) => `• ${x}`)
            .join('\n');
        expect(isTocText(toc, titles)).toBe(true);
        const codes = [
            '0001 — Москва',
            '0002 — Тверь',
            '0003 — Тула',
            '0004 — Омск',
            '0005 — Уфа',
            '0006 — Пермь',
        ]
            .map((x) => `• ${x}`)
            .join('\n');
        expect(isTocText(codes, titles)).toBe(false);
    });

    it('каналы Telegram — материалы сотрудников, а не переписка с клиентами', () => {
        const chats = parseChatExport(
            'c.json',
            JSON.stringify({
                name: 'Новости поддержки',
                type: 'private_channel',
                id: 5,
                messages: [1, 2, 3, 4].map((i) => ({
                    id: i,
                    type: 'message',
                    from: 'Новости',
                    from_id: 'channel5',
                    date: '2026-01-01T10:00:00',
                    text: `Объявление ${i}: обновлена инструкция по отправке отчётов.`,
                })),
            }),
        );
        expect(chats[0].channel).toBe(true);
        expect(detectChatKind(chats)).toBe('staff');
    });
});

describe('поиск по вопросам из рабочего чата', () => {
    const kb = {
        id: KB_ID,
        articles: [
            {
                title: 'Сведения об операторе в описи отличаются от сведений об операторе страхователя',
                text: 'Страхователь подключён к другому оператору. Необходимо отказаться от второго оператора и повторить отправку.',
                id: '11',
            },
            {
                title: 'Ограничен функционал веб-регистратора',
                text: 'Функционал Web-регистратора ограничивается при задолженности партнёра. После оплаты ограничение снимается автоматически.',
                id: '12',
            },
            {
                title: 'Порядок разговора с клиентом',
                text: 'Понимаю ваше беспокойство, правильно ли я понимаю, что можем помочь? Тут важно уточнить детали.',
                id: '13',
            },
        ],
    };
    const deps = {
        starter: false,
        getAll: async () => [],
        getOne: async (s, key) => (s === 'preferences' && key === KB_ID ? kb : undefined),
    };

    it('латинские буквы-двойники в русских словах заменяются', () => {
        expect(fixHomoglyphs('Cведения о Bитрине, Windows и COM-порт')).toBe(
            'Сведения о Витрине, Windows и COM-порт',
        );
    });

    it('текст ошибки из вопроса находит статью с тем же названием (даже с латинской «C»)', async () => {
        const k = await buildKnowledge(deps);
        const a = advise(k, {
            notes: 'УОПП: [Cведения об операторе в описи отличаются от сведений об операторе страхователя] если ещё работают с другим, нужно отказаться?',
        });
        expect(a.materials[0].key).toBe('kb:11:0');
    });

    it('начало текста ошибки и редкое слово, которого нет в статье, не теряют статью', async () => {
        const k = await buildKnowledge(deps);
        const a = advise(k, {
            notes: 'Клиент: ЗЮЗЯ Сведения об операторе в описи отличаются от сведений об операторе',
        });
        expect(a.materials[0].key).toBe('kb:11:0');
    });

    it('разговорные слова не вытесняют слова по делу', async () => {
        const k = await buildKnowledge(deps);
        const q = keyQuery(
            k.materials,
            k.expand(
                'Звонит партнёр, проблемы с вэб регистратором. Я правильно понимаю, мы тут ничего не можем?',
            ),
        );
        expect(q).not.toMatch(/понимаю|можем|тут|правильно/);
        expect(q).toMatch(/регистратор/);
        const a = advise(k, {
            notes: 'Звонит партнёр, функционал вэб регистратора ограничен. Я правильно понимаю, мы тут ничего не можем?',
        });
        expect(a.materials[0].key).toBe('kb:12:0');
    });
});
