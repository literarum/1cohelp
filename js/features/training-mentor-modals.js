'use strict';

/** Редактор теста наставника: задание для ученика и вопросы. */

import {
    isRichTextMeaningfullyEmpty,
    sanitizeTrainingBodyHtml,
} from './training-user-curriculum.js';
import { mountTrainingRichEditor } from './training-rich-editor.js';
import { newMentorPackId } from './training-mentor-packs.js';
import { createQuizEditor } from './training-quiz-editor.js';
import {
    mountTrainingModal,
    closeTrainingModal,
    requestCloseTrainingModal,
} from './training-ui-modals.js';
import { animateShake } from '../ui/motion.js';
import { ui } from '../ui/kit/recipes.js';

/**
 * @typedef {import('./training-mentor-packs.js').MentorQuizPack} MentorQuizPack
 */

/**
 * @param {object} p
 * @param {MentorQuizPack | null} [p.initialPack]
 * @param {(pack: MentorQuizPack) => Promise<void>} p.onSave
 */
export function openMentorQuizPackEditorModal(p) {
    const initial = p.initialPack;
    /** @type {MentorQuizPack} */
    const draft = initial
        ? { ...initial, questions: [...initial.questions] }
        : {
              id: '',
              title: '',
              subtitle: '',
              instructionsHtml: '',
              questions: [],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
          };

    const wrap = document.createElement('div');
    wrap.className = 'training-mentor-editor space-y-4';
    const field = ui('field inset smooth', 'w-full text-sm');
    wrap.innerHTML = `
        <div>
            <label class="training-label" for="mqTitle">Название теста</label>
            <input id="mqTitle" type="text" maxlength="500" class="${field}" />
        </div>
        <div>
            <label class="training-label" for="mqSubtitle">Пояснение, если нужно</label>
            <input id="mqSubtitle" type="text" maxlength="500" class="${field}" />
        </div>
        <div>
            <span id="mqInstrLabel" class="training-label">Задание для ученика</span>
            <div id="mqInstrHost" class="training-rich-editor-host" role="group" aria-labelledby="mqInstrLabel"></div>
        </div>
        <div>
            <span class="training-label">Вопросы</span>
            <div id="mqQuestions"></div>
        </div>
        <div class="nvl-buttons">
            <button type="button" id="mqCancel" class="nvl-btn">Закрыть</button>
            <button type="button" id="mqSave" class="nvl-btn nvl-btn--primary">Сохранить тест</button>
        </div>`;

    const titleEl = /** @type {HTMLInputElement} */ (wrap.querySelector('#mqTitle'));
    const subEl = /** @type {HTMLInputElement} */ (wrap.querySelector('#mqSubtitle'));
    const instrHost = /** @type {HTMLElement} */ (wrap.querySelector('#mqInstrHost'));
    const quizBox = /** @type {HTMLElement} */ (wrap.querySelector('#mqQuestions'));

    titleEl.value = draft.title || '';
    subEl.value = draft.subtitle || '';

    const instrRich = mountTrainingRichEditor(instrHost, {
        ariaLabel: 'Инструкция для ученика',
        placeholder: 'Кратко опишите задание…',
    });
    instrRich.setHtml(draft.instructionsHtml || '');

    const quiz = createQuizEditor(
        draft.questions.length
            ? draft.questions
            : [{ question: '', options: ['', '', ''], correctIndex: 0 }],
    );
    quizBox.append(quiz.el);
    const state = () =>
        JSON.stringify([titleEl.value.trim(), subEl.value.trim(), instrRich.getHtml(), quiz.read()]);
    const saved = state();

    const shake = (/** @type {HTMLElement | null} */ el) =>
        animateShake(el);

    wrap.querySelector('#mqCancel')?.addEventListener('click', () => void requestCloseTrainingModal());

    wrap.querySelector('#mqSave')?.addEventListener('click', async () => {
        const tit = titleEl.value.trim();
        if (!tit) {
            shake(titleEl);
            titleEl.focus();
            return;
        }
        const body = instrRich.getHtml();
        if (isRichTextMeaningfullyEmpty(body)) {
            shake(instrHost);
            return;
        }
        const unfinished = quiz.incomplete();
        if (unfinished) {
            shake(unfinished);
            unfinished.scrollIntoView({ block: 'nearest' });
            return;
        }
        const qz = quiz.read();
        if (!qz.length) {
            shake(quizBox);
            return;
        }
        const now = new Date().toISOString();
        const packId =
            draft.id && String(draft.id).startsWith('mentor-') ? draft.id : newMentorPackId();
        /** @type {MentorQuizPack} */
        const out = {
            id: packId,
            title: tit,
            subtitle: subEl.value.trim() || undefined,
            instructionsHtml: sanitizeTrainingBodyHtml(body),
            questions: qz,
            createdAt: initial?.createdAt || now,
            updatedAt: now,
        };
        try {
            await p.onSave(/** @type {MentorQuizPack} */ (out));
            closeTrainingModal();
        } catch {
            // окно остаётся открытым
        }
    });

    mountTrainingModal({
        title: initial ? 'Изменить тест' : 'Новый тест',
        bodyEl: wrap,
        dirty: () => state() !== saved || !!quiz.incomplete(),
        ultraWide: true,
        showFullscreen: true,
        modalId: 'trainingMentorQuizModal',
    });
}
