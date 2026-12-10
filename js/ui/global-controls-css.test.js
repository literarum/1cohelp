import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

const cssRoot = join(dirname(fileURLToPath(import.meta.url)), '../../css');
const readCss = (path) => readFileSync(join(cssRoot, path), 'utf8');
const scrollbar = postcss.parse(readCss('components/scrollbar.css'));
const layout = postcss.parse(readCss('components/layout-repair.css'));
const followup = postcss.parse(readCss('components/app-polish-followup.css'));

function matchingRules(sheet, element, pseudo = '') {
    const matches = [];
    sheet.walkRules((rule) => {
        if (postcss.list.comma(rule.selector).some((selector) => {
            if (pseudo && !selector.endsWith(pseudo)) return false;
            if (!pseudo && selector.includes('::')) return false;
            const host = pseudo ? selector.slice(0, -pseudo.length) : selector;
            return element.matches(host);
        })) matches.push(rule);
    });
    return matches;
}

function hasDeclaration(rule, prop, value) {
    return rule.nodes.some((node) => node.type === 'decl' && node.prop === prop &&
        node.value === value && node.important);
}

describe('shared input and scrollbar styling contract', () => {
    it('nested regions keep a thin 8px gutter, but the thumb shows only on hover or focus (macOS-like)', () => {
        document.body.innerHTML = '<div><section><textarea></textarea><dialog><div></div></dialog>' +
            '<ul class="cs-list"></ul><nav class="ac-nav"></nav></section></div>';
        const regions = [document.body, ...document.body.querySelectorAll('*')];
        for (const region of regions) {
            const bars = matchingRules(scrollbar, region, '::-webkit-scrollbar');
            expect(bars.some((rule) => hasDeclaration(rule, 'width', '8px') &&
                hasDeclaration(rule, 'height', '8px') && hasDeclaration(rule, 'display', 'block'))).toBe(true);
            const thumbs = matchingRules(scrollbar, region, '::-webkit-scrollbar-thumb');
            expect(thumbs.some((rule) => hasDeclaration(rule, 'background', 'transparent'))).toBe(true);
            const buttons = matchingRules(scrollbar, region, '::-webkit-scrollbar-button');
            expect(buttons.some((rule) => hasDeclaration(rule, 'display', 'none'))).toBe(true);
        }
        const layer = scrollbar.nodes.find((node) => node.type === 'atrule' && node.name === 'layer');
        const shown = [];
        layer.walkRules((rule) => {
            if (rule.selector.includes(':hover::-webkit-scrollbar-thumb') &&
                rule.selector.includes(':focus-within::-webkit-scrollbar-thumb')) shown.push(rule);
        });
        expect(shown.some((rule) => hasDeclaration(rule, 'background-color', 'var(--app-scrollbar-thumb)'))).toBe(true);
    });

    it('hides the native window scrollbar (an overlay thumb replaces it) in Chromium and Firefox', () => {
        const layer = scrollbar.nodes.find((node) => node.type === 'atrule' && node.name === 'layer');
        expect(layer).toBeTruthy();
        const rootBars = matchingRules(layer, document.documentElement, '::-webkit-scrollbar');
        expect(rootBars.some((rule) => rule.selector === 'html::-webkit-scrollbar' &&
            hasDeclaration(rule, 'display', 'none') && hasDeclaration(rule, 'width', '0'))).toBe(true);
        const rootRules = layer.nodes.filter((node) => node.type === 'rule' && node.selector === 'html');
        expect(rootRules.some((rule) => hasDeclaration(rule, 'scrollbar-width', 'none'))).toBe(true);
        const chromium = layer.nodes.find((node) => node.type === 'atrule' && node.name === 'supports');
        expect(chromium?.params).toBe('selector(::-webkit-scrollbar)');
        const standardResets = matchingRules(chromium, document.body);
        expect(standardResets.some((rule) => hasDeclaration(rule, 'scrollbar-width', 'auto') &&
            hasDeclaration(rule, 'scrollbar-color', 'auto'))).toBe(true);
        // корневое правило скрытия идёт после общего сброса, иначе сброс вернул бы системную полосу
        const order = layer.nodes.indexOf(rootRules.at(-1)) > layer.nodes.indexOf(chromium);
        expect(order).toBe(true);
        expect(readCss('components/scrollbar.css')).toContain('.app-overlay-scrollbar__thumb');
    });

    it('keeps base text-field and validation styling, with the final quiet-focus layer covering commands', () => {
        document.body.innerHTML = '<input><input type="search"><input type="password"><textarea></textarea>' +
            '<select><option>One</option></select><div contenteditable="true" tabindex="0"></div>' +
            '<div role="textbox" tabindex="0"></div><button>Save</button><input type="checkbox">' +
            '<input class="form-field-invalid" aria-invalid="true">';
        for (const field of document.querySelectorAll('input:not([type=checkbox]), textarea, select, [contenteditable], [role=textbox]')) {
            field.focus();
            const rules = matchingRules(layout, field);
            expect(rules.some((rule) => hasDeclaration(rule, 'outline', 'none') &&
                hasDeclaration(rule, 'box-shadow', 'none'))).toBe(true);
        }
        const button = document.querySelector('button');
        button.focus();
        const buttonRules = matchingRules(layout, button);
        expect(buttonRules.some((rule) => hasDeclaration(rule, 'outline', 'none'))).toBe(false);
        expect(buttonRules.some((rule) => hasDeclaration(rule, 'outline', '2px solid var(--color-primary)'))).toBe(true);
        const finalButtonRules = matchingRules(followup, button);
        expect(finalButtonRules.some(rule => hasDeclaration(rule, 'outline', 'none') && hasDeclaration(rule, 'box-shadow', 'none'))).toBe(true);
        expect(finalButtonRules.some(rule => rule.parent.name === 'layer' && rule.parent.params === 'app-quiet-focus')).toBe(true);
        for (const control of document.querySelectorAll('input[type=checkbox], .form-field-invalid')) {
            control.focus();
            expect(matchingRules(layout, control).some((rule) =>
                hasDeclaration(rule, 'border-color', 'var(--color-border)'))).toBe(false);
        }
    });

    it('loads the production scrollbar sheet after the component styles that used to override it', () => {
        const main = postcss.parse(readCss('main.css'));
        const imports = main.nodes.filter((node) => node.type === 'atrule' && node.name === 'import');
        expect(imports.at(-1).params).toBe("url('./components/scrollbar.css')");
    });
});
