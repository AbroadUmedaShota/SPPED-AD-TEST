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

// 表示幅によって折り返しが変わるため、文字数ではなく描画済みの高さで判定する。
function setupAnswerPreviews(group, locale) {
  const more = formatMessage(locale, 'thankYouScreen.showMore');
  const less = formatMessage(locale, 'thankYouScreen.showLess');
  const observer = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const row = target.closest('.carryover-row');
      const toggle = row.querySelector('.carryover-toggle');
      if (!row.classList.contains('is-expanded')) {
        toggle.hidden = target.scrollHeight <= target.clientHeight;
      }
    }
  });

  group.querySelectorAll('.carryover-row').forEach((row, index) => {
    const label = row.querySelector('label');
    const answer = label.querySelector('strong');
    if (answer.querySelector('img')) return;

    const title = label.querySelector('span');
    title.id = `carryover-title-${index}`;
    answer.id = `carryover-answer-${index}`;
    answer.className = 'carryover-text';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.hidden = true;
    toggle.className = 'carryover-toggle';
    toggle.textContent = more;
    toggle.setAttribute('aria-controls', answer.id);
    toggle.setAttribute('aria-describedby', title.id);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      const expanded = row.classList.toggle('is-expanded');
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? less : more;
      // 全文を選択・コピーしても保持のチェックが変わらないよう、ラベルの外に表示する。
      if (expanded) row.append(answer);
      else label.append(answer);
    });
    row.append(toggle);
    observer.observe(answer);
  });
  return observer;
}

export function setupCarryoverCompletion({ store, surveyId, survey, button, isContinuous, sample }) {
  const candidates = sample
    ? new Map([['employee', '00123456'], ['booth', 'B'], ['memo', '午前中は受付で製品のデモをご案内します。混雑している場合は、先に資料をお渡しください。\n午後は西ホールで個別相談を受け付けます。'], ['purpose', ['info', 'demo']]])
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
    const row = document.createElement('div');
    row.className = 'carryover-row';
    row.append(label);
    group.append(row);
  }

  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  notice.textContent = formatMessage(locale, 'thankYouScreen.carryoverSkipped');
  notice.hidden = true;
  let previews;
  if (isContinuous) {
    button.after(notice);
    if (store.available && controls.size) {
      notice.after(group);
      previews = setupAnswerPreviews(group, locale);
    }
  }

  function removeChoices() {
    previews?.disconnect();
    group.remove();
  }

  function syncSelection() {
    notice.hidden = !store.skipped;
    if (!store.available) removeChoices();
    for (const [id, checkbox] of controls) {
      checkbox.checked = sameAnswer(store.values.get(id), candidates.get(id));
    }
  }

  const checkExpiry = watchChanges(store, ({ expired }) => {
    if (expired) {
      removeChoices();
      notice.remove();
    } else syncSelection();
  });
  if (survey.mockAnswerCarryover) {
    setupCarryoverTrial({
      surveyId,
      page: 'complete',
      expire() {
        store.clear();
        removeChoices();
        notice.remove();
      },
    });
  }
}
