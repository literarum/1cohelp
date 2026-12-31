'use strict';

/**
 * Книги Excel с оформлением: ширины, заливки, рамки, форматы, автофильтр, закреплённая шапка,
 * полосы данных и настройки печати. Собирает .xlsx напрямую (OOXML), без сторонних библиотек.
 *
 * Лист: { name, tab, cols: [ширина], rows: [{ h, cells: [ячейка] }], merges: ['A1:C1'],
 *   freeze: {row, col}, filter: 'A3:H20', landscape, titleRows: '3:3', bars: [{ref, color}] }.
 * Ячейка: значение или { v, s, f, link }; s — стиль { font, fill, border, align, fmt }.
 * Строки пишутся текстом: «=…», «+7…» и ИНН с ведущим нулём не превращаются в формулы и числа.
 */

import { buildZipStored } from '../features/xml-analyzer-zip.js';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const esc = (s) =>
    String(s)
        // Управляющие знаки, запрещённые в XML: Excel отказывается открывать такой файл.
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

/** 0 → A, 27 → AB. */
export function colName(i) {
    let s = '';
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26))
        s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
}

/** Дата в счёте Excel (дни с 30.12.1899) по местному времени. */
export function excelDate(value) {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return (d.getTime() - d.getTimezoneOffset() * 60000) / 86400000 + 25569;
}

/** Повторяющиеся описания (шрифты, заливки…) складываются в таблицу стилей один раз. */
function pool(initial) {
    const list = [...initial];
    const seen = new Map(list.map((x, i) => [x, i]));
    return {
        list,
        id(xml) {
            if (!seen.has(xml)) seen.set(xml, list.push(xml) - 1);
            return seen.get(xml);
        },
    };
}

function createStyles() {
    const fonts = pool(['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>']);
    const fills = pool([
        '<fill><patternFill patternType="none"/></fill>',
        '<fill><patternFill patternType="gray125"/></fill>',
    ]);
    const borders = pool(['<border><left/><right/><top/><bottom/><diagonal/></border>']);
    const fmts = pool([]);
    const xfs = pool(['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']);

    const fontXml = (f) =>
        `<font>${f.b ? '<b/>' : ''}${f.i ? '<i/>' : ''}${f.u ? '<u/>' : ''}<sz val="${f.sz || 11}"/>` +
        `<color rgb="FF${f.color || '1F2937'}"/><name val="${f.name || 'Calibri'}"/><family val="2"/></font>`;
    const side = (name, b) =>
        b
            ? `<${name} style="${b.style || 'thin'}"><color rgb="FF${b.color}"/></${name}>`
            : `<${name}/>`;

    return {
        id(s) {
            if (!s) return 0;
            const font = fonts.id(fontXml(s.font || {}));
            const fill = s.fill
                ? fills.id(
                      `<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/><bgColor indexed="64"/></patternFill></fill>`,
                  )
                : 0;
            const b = s.border || {};
            const border = borders.id(
                `<border>${side('left', b.left)}${side('right', b.right)}${side('top', b.top)}${side('bottom', b.bottom)}<diagonal/></border>`,
            );
            const fmt = s.fmt ? 164 + fmts.id(s.fmt) : 0;
            const a = s.align || {};
            const align = `<alignment vertical="${a.v || 'center'}"${a.h || a.indent ? ` horizontal="${a.h || 'left'}"` : ''}${a.wrap ? ' wrapText="1"' : ''}${a.indent ? ` indent="${a.indent}"` : ''}/>`;
            return xfs.id(
                `<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`,
            );
        },
        xml() {
            const block = (tag, p, map = (x) => x) =>
                p.list.length
                    ? `<${tag} count="${p.list.length}">${p.list.map(map).join('')}</${tag}>`
                    : '';
            return (
                `${HEAD}<styleSheet xmlns="${NS}">` +
                block(
                    'numFmts',
                    fmts,
                    (c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(c)}"/>`,
                ) +
                block('fonts', fonts) +
                block('fills', fills) +
                block('borders', borders) +
                '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
                block('cellXfs', xfs) +
                '<cellStyles count="1"><cellStyle name="Обычный" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
            );
        },
    };
}

function cellXml(cell, ref, styles, links) {
    if (cell === null || cell === undefined) return '';
    const c = typeof cell === 'object' ? cell : { v: cell };
    const s = styles.id(c.s);
    const attr = `r="${ref}"${s ? ` s="${s}"` : ''}`;
    if (c.link) links.push([ref, c.link]);
    if (c.f) return `<c ${attr}><f>${esc(c.f)}</f>${c.v === undefined ? '' : `<v>${c.v}</v>`}</c>`;
    if (c.v === undefined || c.v === null || c.v === '') return `<c ${attr}/>`;
    if (typeof c.v === 'number') return `<c ${attr}><v>${c.v}</v></c>`;
    // Предел Excel — 32 767 знаков в ячейке.
    return `<c ${attr} t="inlineStr"><is><t xml:space="preserve">${esc(String(c.v).slice(0, 32000))}</t></is></c>`;
}

function sheetXml(sheet, styles) {
    const links = [];
    const rows = sheet.rows
        .map((row, r) => {
            const cells = (row.cells || [])
                .map((c, i) => cellXml(c, `${colName(i)}${r + 1}`, styles, links))
                .join('');
            const h = row.h ? ` ht="${row.h}" customHeight="1"` : '';
            return cells || h ? `<row r="${r + 1}"${h}>${cells}</row>` : '';
        })
        .join('');
    const fr = sheet.freeze;
    const pane = fr
        ? `<pane${fr.col ? ` xSplit="${fr.col}"` : ''}${fr.row ? ` ySplit="${fr.row}"` : ''} topLeftCell="${colName(fr.col || 0)}${(fr.row || 0) + 1}" activePane="${fr.col ? 'bottomRight' : 'bottomLeft'}" state="frozen"/>`
        : '';
    const bars = (sheet.bars || [])
        .map(
            (b, i) =>
                `<conditionalFormatting sqref="${b.ref}"><cfRule type="dataBar" priority="${i + 1}"><dataBar showValue="0"><cfvo type="num" val="0"/><cfvo type="max"/><color rgb="FF${b.color}"/></dataBar></cfRule></conditionalFormatting>`,
        )
        .join('');
    const xml =
        `${HEAD}<worksheet xmlns="${NS}" xmlns:r="${REL}">` +
        `<sheetPr>${sheet.tab ? `<tabColor rgb="FF${sheet.tab}"/>` : ''}<pageSetUpPr fitToPage="1"/></sheetPr>` +
        `<sheetViews><sheetView showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews>` +
        '<sheetFormatPr defaultRowHeight="15"/>' +
        `<cols>${sheet.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
        `<sheetData>${rows}</sheetData>` +
        (sheet.filter ? `<autoFilter ref="${sheet.filter}"/>` : '') +
        (sheet.merges?.length
            ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
            : '') +
        bars +
        (links.length
            ? `<hyperlinks>${links.map(([ref, to]) => `<hyperlink ref="${ref}" location="${esc(to)}" display=""/>`).join('')}</hyperlinks>`
            : '') +
        '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
        `<pageSetup paperSize="9" orientation="${sheet.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>` +
        '<headerFooter><oddFooter>&amp;L&amp;8Copilot 1CO&amp;R&amp;8Страница &amp;P из &amp;N</oddFooter></headerFooter>' +
        '</worksheet>';
    return xml;
}

/**
 * Собрать книгу.
 * @param {{ title?: string, sheets: object[] }} book
 * @returns {Uint8Array}
 */
export function buildXlsx({ title = '', sheets }) {
    const styles = createStyles();
    const pages = sheets.map((s) => sheetXml(s, styles));
    const quoted = (n) => `'${n.replace(/'/g, "''")}'`;
    const abs = (ref) => ref.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
    const names = sheets
        .flatMap((s, i) => [
            s.filter &&
                `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(quoted(s.name))}!${abs(s.filter)}</definedName>`,
            s.titleRows &&
                `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(quoted(s.name))}!${s.titleRows.replace(/\d+/g, '$$$&')}</definedName>`,
        ])
        .filter(Boolean)
        .join('');
    const files = {
        '[Content_Types].xml':
            `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
            sheets
                .map(
                    (_, i) =>
                        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
                )
                .join('') +
            '</Types>',
        '_rels/.rels': `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
        'docProps/core.xml': `${HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>Copilot 1CO</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`,
        'xl/workbook.xml':
            `${HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>` +
            sheets
                .map(
                    (s, i) =>
                        `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
                )
                .join('') +
            `</sheets>${names ? `<definedNames>${names}</definedNames>` : ''}<calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`,
        'xl/_rels/workbook.xml.rels': `${HEAD}<Relationships xmlns="${PKG}/relationships">${sheets
            .map(
                (_, i) =>
                    `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
            )
            .join(
                '',
            )}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
        'xl/styles.xml': styles.xml(),
    };
    pages.forEach((xml, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = xml));
    const enc = new TextEncoder();
    return buildZipStored(
        Object.entries(files).map(([name, xml]) => ({ name, data: enc.encode(xml) })),
        { paths: true },
    );
}
