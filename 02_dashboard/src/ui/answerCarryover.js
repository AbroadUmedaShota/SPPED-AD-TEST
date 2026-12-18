import { sameAnswer } from '../services/answerCarryover.js';
import { formatMessage, resolveLocalizedValue } from '../services/i18n/messages.js';
import { setupCarryoverTrial } from './answerCarryoverTrial.js';

function watchChanges(store, onChange) {
  let timer;
  function check() {
    const update = store.refresh();
    onChange(update);
    window.clearTimeout(timer);
    if (store.available && store.definitions.size) {
      timer = window.setTimeout(check, Math.max(1, store.expiresAt - Date.now()));
    }
  }
  window.addEventListener('storage', event => {
    if (event.key === store.key || event.key === null) check();
  });
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  check();
  return check;
}

export function setupCarryoverForm({ store, form, surveyId, answers, trial }) {
  const selected = new Set();
  const pins = new Map();
  let failNextSubmission = false;

  // 復元時に下書きなどと値が異なる場合は、自動更新しない。
  for (const [id, value] of store.values) {
    if (sameAnswer(answers[id], value)) selected.add(id);
  }

  function syncPins() {
    for (const [id, pin] of pins) {
      if (!store.available) pin.remove();
      else pin.setAttribute('aria-pressed', String(selected.has(id)));
    }
  }

  // 別タブで更新・解除された設問は現在の値を残し、自動更新から外す。
  const checkExpiry = watchChanges(store, ({ changed, expired }) => {
    if (expired || !store.available) selected.clear();
    for (const id of changed) selected.delete(id);
    syncPins();
  });

  function renderPins() {
    for (const pin of pins.values()) pin.remove();
    pins.clear();
    if (!store.available) return;

    const action = formatMessage(document.documentElement.lang, 'surveyAnswer.carryoverPin');
    for (const fieldset of form.querySelectorAll('fieldset[data-question-id]')) {
      const id = fieldset.dataset.questionId;
      if (!store.definitions.has(id)) continue;
      const header = fieldset.querySelector('.accordion-header');
      const number = header?.querySelector('.flex > span:first-child');
      if (!number) continue;
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'answer-pin';
      pin.dataset.carryover = id;
      pin.setAttribute('aria-label', `${header.querySelector('p').textContent} ${action}`);
      pin.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <g transform="rotate(38 12 12)">
            <path d="M7 3h10v2l-1.5 1.5v5l2.5 2V15H6v-1.5l2.5-2v-5L7 5Z"/>
            <path d="M12 15v7"/>
          </g>
        </svg>
      `;
      pin.addEventListener('click', event => {
        event.stopPropagation();
        const wasSelected = selected.has(id);
        checkExpiry();
        if (!store.available || wasSelected !== selected.has(id)) return;
        if (wasSelected) {
          selected.delete(id);
          store.setSelected(id, '', false);
        } else {
          selected.add(id);
        }
        syncPins();
      });
      number.after(pin);
      pins.set(id, pin);
    }
    syncPins();
  }

  renderPins();
  if (trial) {
    setupCarryoverTrial({
      surveyId,
      page: 'answer',
      expire() {
        store.clear();
        selected.clear();
        syncPins();
      },
      disableStorage() {
        store.disable();
        checkExpiry();
      },
      failNext() { failNextSubmission = true; },
    });
  }

  return {
    checkExpiry,
    selected,
    renderPins,
    takeFailure() {
      const fail = failNextSubmission;
      failNextSubmission = false;
      return fail;
    },
  };
}

function showAnswer(target, question, value, locale) {
  const text = item => resolveLocalizedValue(item.text, locale);
  const options = (choices, selected) => choices
    .filter(choice => selected.includes(choice.value))
    .map(text).join(locale === 'en' ? ', ' : '、');

  switch (question.type) {
    case 'single_answer':
    case 'dropdown':
    case 'multi_answer':
      target.textContent = options(question.options, Array.isArray(value) ? value : [value]);
      break;
    case 'matrix_sa':
    case 'matrix_ma':
      target.textContent = question.rows.map((row, index) => {
        const selection = options(question.columns, value[index]);
        return selection ? `${text(row)} · ${selection}` : '';
      }).filter(Boolean).join('\n');
      break;
    case 'image_upload':
    case 'handwriting_space': {
      const preview = document.createElement('img');
      preview.alt = '';
      preview.src = value;
      target.append(preview);
      break;
    }
    case 'date_time':
      target.textContent = value.replace('T', ' ');
      break;
    case 'rating_scale':
      target.textContent = `${value} / ${question.meta.ratingScaleConfig?.points || 5}`;
      break;
    default:
      target.textContent = value;
  }
}

export function setupCarryoverCompletion({ store, surveyId, survey, button, isContinuous, sample }) {
  const candidates = sample
    ? new Map([['employee', '00123456'], ['booth', 'B'], ['memo', '展示会受付'], ['purpose', ['info', 'demo']]])
    : store.takeSubmittedAnswers();
  const group = document.createElement('fieldset');
  group.id = 'carryover-choices';
  const locale = document.documentElement.lang;
  const legend = document.createElement('legend');
  legend.textContent = formatMessage(locale, 'thankYouScreen.carryoverTitle');
  group.append(legend);
  const controls = new Map();

  for (const [id, value] of candidates) {
    const question = store.questions.get(id);
    if (!question) continue;

    const label = document.createElement('label');
    label.innerHTML = '<input type="checkbox" autocomplete="off"><span></span><strong></strong>';
    const checkbox = label.querySelector('input');
    checkbox.dataset.carryover = id;
    label.querySelector('span').textContent = resolveLocalizedValue(question.text || question.title, locale);
    showAnswer(label.querySelector('strong'), question, value, locale);
    checkbox.addEventListener('change', () => {
      const checked = checkbox.checked;
      checkExpiry();
      if (!group.isConnected) return;
      store.setSelected(id, value, checked);
      syncSelection();
    });
    controls.set(id, checkbox);
    group.append(label);
  }
  if (isContinuous && store.available && controls.size) button.before(group);

  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  notice.textContent = formatMessage(locale, 'thankYouScreen.carryoverSkipped');
  notice.hidden = true;
  if (isContinuous) button.before(notice);

  function syncSelection() {
    notice.hidden = !store.skipped;
    if (!store.available) group.remove();
    for (const [id, checkbox] of controls) {
      checkbox.checked = sameAnswer(store.values.get(id), candidates.get(id));
    }
  }

  const checkExpiry = watchChanges(store, ({ expired }) => {
    if (expired) {
      group.remove();
      notice.remove();
    } else syncSelection();
  });
  if (survey.mockAnswerCarryover) {
    setupCarryoverTrial({
      surveyId,
      page: 'complete',
      expire() {
        store.clear();
        group.remove();
        notice.remove();
      },
    });
  }
}
