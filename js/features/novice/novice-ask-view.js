'use strict';

/**
 * «Спросите базу»: строка вопроса над подсказками и карточка ответа (novice-answer.js).
 * Ответ — дословно из материала, с источником; нет ответа — помощник так и говорит.
 */

import { h, icon } from '../../ui/kit/dom.js';
import { KIND_LABELS } from './novice-knowledge.js';

const LEVELS = {
    sure: ['fa-circle-check', 'Ответ из вашей базы'],
    maybe: ['fa-circle-question', 'Похоже на ответ — сверьте с источником'],
    none: ['fa-circle-info', 'Прямого ответа в базе не нашлось'],
};

/**
 * Строка вопроса.
 * @param {{ onAsk:(q:string)=>void, onClear:()=>void }} o
 */
export function askField({ onAsk, onClear }) {
    const input = h('input', {
        type: 'text',
        class: 'nv-askbar-input',
        id: 'nvAskInput',
        placeholder: 'Спросите базу: как, где, когда…',
        'aria-label': 'Вопрос к вашей базе',
        autocomplete: 'off',
        enterkeyhint: 'search',
        maxlength: 300,
        dataset: { noAppLinks: '' },
    });
    const clear = h(
        'button',
        {
            type: 'button',
            class: 'nv-askbar-btn',
            title: 'Убрать вопрос и ответ',
            'aria-label': 'Убрать вопрос и ответ',
            hidden: true,
            onClick: () => {
                input.value = '';
                sync();
                onClear();
                input.focus();
            },
        },
        icon('fas fa-xmark'),
    );
    const go = h(
        'button',
        {
            type: 'submit',
            class: 'nv-askbar-btn nv-askbar-go',
            title: 'Спросить (Enter)',
            'aria-label': 'Спросить',
        },
        icon('fas fa-arrow-up'),
    );
    const sync = () => {
        const has = !!input.value.trim();
        clear.hidden = !has;
        go.disabled = !has;
    };
    input.addEventListener('input', sync);
    const form = h(
        'form',
        { class: 'nv-askbar', role: 'search' },
        icon('fas fa-magnifying-glass'),
        input,
        clear,
        go,
    );
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (q) onAsk(q);
    });
    sync();
    return {
        el: form,
        set(q) {
            input.value = q;
            sync();
        },
    };
}

const place = (s) => (s.article && s.article !== s.title ? `${s.article} · ${s.title}` : s.title);

function sourceButton(s, open, note = '') {
    return h(
        'button',
        {
            type: 'button',
            class: 'nv-answer-src',
            disabled: !s.href && !s.url,
            onClick: () => open(s),
        },
        h('span', { class: 'nv-kind' }, `${KIND_LABELS[s.kind] || 'Материал'}${note}`),
        h('span', { class: 'nv-item-title' }, place(s)),
    );
}

/** Ответ одним текстом — для копирования и вставки. */
export const answerPlain = (a) =>
    [a.lead, ...a.steps.map((s, i) => `${i + 1}. ${s}`)].filter(Boolean).join('\n');

/**
 * Карточка ответа.
 * @param {{ q:string, busy?:boolean, error?:boolean, answer?:object }} ask
 * @param {{ open:(source:object)=>void, actions:(a:object)=>Array }} o
 */
export function answerCard(ask, { open, actions }) {
    const head = (ic, text) =>
        h('p', { class: 'nv-answer-head' }, icon(`fas ${ic}`), h('span', null, text));
    const card = (level, ...children) =>
        h(
            'section',
            { class: `nv-answer nv-answer--${level}`, 'aria-live': 'polite' },
            h('p', { class: 'nv-answer-q' }, ask.q),
            ...children,
        );
    if (ask.busy)
        return card(
            'busy',
            h(
                'p',
                { class: 'nv-answer-head' },
                h('span', { class: 'nv-status-spin', 'aria-hidden': 'true' }),
                h('span', null, 'Читаю материалы…'),
            ),
        );
    if (ask.error || !ask.answer)
        return card(
            'none',
            head('fa-circle-info', 'Не получилось найти ответ. Попробуйте ещё раз.'),
        );
    const a = ask.answer;
    const [ic, title] = LEVELS[a.level];
    if (a.level === 'none')
        return card(
            'none',
            head(ic, title),
            a.near.length
                ? h('p', { class: 'nv-muted nv-small' }, 'Ближе всего к вопросу:')
                : h(
                      'p',
                      { class: 'nv-muted nv-small' },
                      'Попробуйте назвать программу, ведомство или текст ошибки.',
                  ),
            a.near.map((s) => sourceButton(s, open)),
        );
    const others = a.also.filter((s) => s.same).length;
    return card(
        a.level,
        head(ic, title),
        a.lead ? h('p', { class: 'nv-answer-text' }, a.lead) : null,
        a.steps.length
            ? h(
                  'ol',
                  { class: 'nv-answer-steps' },
                  a.steps.map((s) => h('li', null, s)),
              )
            : null,
        a.more
            ? h('p', { class: 'nv-muted nv-small' }, `И ещё шагов в источнике: ${a.more}`)
            : null,
        sourceButton(
            a.source,
            open,
            `${a.source.date ? ` · ${a.source.date.split('-').reverse().join('.')}` : ''}${a.source.old ? ' · помечено как старое' : ''}${others ? ` · то же ещё в ${others}` : ''}`,
        ),
        a.differs
            ? h(
                  'div',
                  { class: 'nv-answer-differs' },
                  head('fa-triangle-exclamation', 'В другом материале сказано иначе'),
                  h('p', { class: 'nv-answer-text' }, a.differs.text),
                  sourceButton(a.differs.source, open),
              )
            : null,
        h('div', { class: 'nv-actions' }, actions(a)),
        a.also.length
            ? h(
                  'details',
                  { class: 'nv-answer-also' },
                  h('summary', null, 'Ещё по теме'),
                  a.also.map((s) => sourceButton(s, open)),
              )
            : null,
    );
}
