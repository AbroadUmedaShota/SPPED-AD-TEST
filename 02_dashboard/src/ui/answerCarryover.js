import { setupCarryoverTrial } from './answerCarryoverTrial.js';

function statusLine(parent, before) {
  const line = document.createElement('p');
  line.className = 'carryover-message';
  line.setAttribute('role', 'status');
  parent.insertBefore(line, before);
  return line;
}

function watchExpiry(store, expire) {
  const check = () => {
    if (store.expired) expire();
  };
  if (store.values.size) {
    const timer = window.setTimeout(check, Math.max(0, store.expiresAt - Date.now()));
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pagehide', () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    }, { once: true });
  }
  // ブラウザの戻る・進むキャッシュにも過去の回答や操作を復活させない。
  window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload();
  });
  return check;
}

const storageNotice = '一時保存を利用できません。引き継ぎなしで回答できます。';
const expiryNotice = '30分が経過したため、前回の回答の引き継ぎを解除しました。';

export function setupCarryoverForm({ store, form, surveyId, answers }) {
  const selected = new Set(store.values.keys());
  const controls = new Map();
  const status = statusLine(form.parentNode, form);
  let failNextSubmission = false;

  const summary = document.createElement('div');
  summary.className = 'carryover-summary';
  summary.innerHTML = `
    <span></span>
    <button id="clear-all-carryover" type="button">すべて解除</button>
  `;
  form.before(summary);

  function updateSummary() {
    summary.hidden = !store.values.size;
    summary.querySelector('span').textContent = `引き継ぎ中 ${store.values.size}件`;
  }

  function release(id) {
    const control = controls.get(id);
    selected.delete(id);
    control.checkbox.checked = false;
    if (!store.values.has(id)) return;
    store.remove(id);
    delete answers[id];
    control.inputs.forEach(input => {
      if (input.type === 'radio') input.checked = false;
      else input.value = '';
    });
    control.updateLabel();
    updateSummary();
  }

  function clearSelection() {
    for (const id of selected) release(id);
  }

  function expire() {
    for (const id of store.values.keys()) release(id);
    status.textContent = expiryNotice;
  }

  function disableStorage() {
    clearSelection();
    store.disable();
    for (const control of controls.values()) control.container.remove();
    status.textContent = storageNotice;
  }

  for (const id of store.definitions.keys()) {
    const inputs = Array.from(form.elements).filter(input => input.name === id);
    const fieldset = inputs[0]?.closest('fieldset');
    if (!fieldset || !store.available) continue;
    const container = document.createElement('div');
    container.className = 'carryover-control';
    container.innerHTML = `
      <label>
        <input type="checkbox" data-carryover autocomplete="off">
        <span></span>
      </label>
    `;
    const checkbox = container.querySelector('input');
    const label = container.querySelector('span');
    const questionText = fieldset.querySelector('.accordion-header p').textContent;
    checkbox.checked = selected.has(id);
    function updateLabel() {
      const restored = store.values.has(id);
      label.classList.toggle('carryover-restored', restored);
      label.textContent = restored ? '前回の回答を引き継いでいます' : '次回の回答に引き継ぐ';
      checkbox.setAttribute('aria-label', restored
        ? `${questionText}、${label.textContent}。チェックを外すと引き継ぎを解除`
        : `${questionText}を次回の回答に引き継ぐ`);
    }
    updateLabel();
    checkbox.addEventListener('change', event => {
      event.stopPropagation();
      if (checkbox.checked) selected.add(id);
      else release(id);
    });
    if (inputs[0].type !== 'radio') {
      const help = document.createElement('p');
      help.id = `carryover-help-${id}`;
      help.textContent = '氏名・連絡先など、来場者ごとに変わる情報は引き継がないでください';
      checkbox.setAttribute('aria-describedby', help.id);
      container.appendChild(help);
    }
    fieldset.querySelector('.control-area').appendChild(container);
    controls.set(id, { inputs, checkbox, updateLabel, container });
    if (store.values.has(id)) {
      const value = store.values.get(id);
      answers[id] = value;
      inputs.forEach(input => {
        if (input.type === 'radio') input.checked = input.value === value;
        else input.value = value;
      });
    }
  }

  if (!store.available && store.definitions.size) status.textContent = storageNotice;
  updateSummary();
  summary.querySelector('button').addEventListener('click', () => {
    clearSelection();
    status.textContent = '引き継ぎをすべて解除しました。';
  });
  const checkExpiry = watchExpiry(store, expire);
  setupCarryoverTrial({
    surveyId, page: 'answer', expire, disableStorage,
    failNext() { failNextSubmission = true; },
  });

  return {
    checkExpiry,
    selected,
    takeFailure() {
      const fail = failNextSubmission;
      failNextSubmission = false;
      return fail;
    },
  };
}

export function setupCarryoverCompletion({ store, container, button, surveyId }) {
  const status = statusLine(container.parentNode, container);
  const regularLabel = button.textContent;
  const explanation = document.createElement('p');
  const fresh = document.createElement('button');
  fresh.id = 'fresh-answer-button';
  fresh.type = 'button';
  fresh.innerHTML = '<span>引き継がずに回答する</span><span>（担当者交代）</span>';
  fresh.setAttribute('aria-label', fresh.textContent);
  button.before(explanation);
  button.after(fresh);

  function updateActions() {
    const count = store.values.size;
    container.classList.toggle('has-carryover', count > 0);
    explanation.hidden = !count;
    fresh.hidden = !count;
    explanation.textContent = `このタブで${count}項目を30分間保持します`;
    button.textContent = count ? '引き継いで回答する' : regularLabel;
  }

  function expire() {
    store.clear();
    status.textContent = expiryNotice;
    updateActions();
  }

  const checkExpiry = watchExpiry(store, expire);
  button.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    checkExpiry();
    store.continueAnswer();
    window.location.replace(button.href);
  });
  fresh.addEventListener('click', () => {
    store.clear();
    window.location.replace(button.href);
  });
  setupCarryoverTrial({
    surveyId, page: 'complete', expire,
    disableStorage() {
      store.disable();
      status.textContent = storageNotice;
      updateActions();
    },
  });
  updateActions();
}
