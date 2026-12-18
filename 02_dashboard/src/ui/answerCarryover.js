import { setupCarryoverTrial } from './answerCarryoverTrial.js';

function statusLine(parent, before) {
  const line = document.createElement('p');
  line.className = 'carryover-message';
  line.setAttribute('role', 'status');
  parent.insertBefore(line, before);
  return line;
}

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

const storageNotice = '一時保存を利用できません。引き継ぎなしで回答できます。';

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
    const count = Array.from(selected).filter(id => store.values.has(id)).length;
    summary.hidden = !count;
    summary.querySelector('span').textContent = `本日使用中 ${count}件`;
  }

  // 保持の解除・更新では、今回の回答と編集中の入力欄には触れない。
  function deselect(id) {
    selected.delete(id);
    const checkbox = controls.get(id);
    if (checkbox) checkbox.checked = false;
  }

  function clearSelection() {
    for (const id of selected) deselect(id);
    updateSummary();
  }

  function disableStorage() {
    store.disable();
    clearSelection();
    for (const checkbox of controls.values()) checkbox.closest('.carryover-control').remove();
    status.textContent = storageNotice;
  }

  function clearAll() {
    store.clear();
    clearSelection();
    if (!store.available) disableStorage();
    else status.textContent = '保存をすべて解除しました。今回の入力は残ります。';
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
        <span>次回も使用する</span>
      </label>
    `;
    const checkbox = container.querySelector('input');
    const questionText = fieldset.querySelector('.accordion-header p').textContent;
    checkbox.checked = selected.has(id);
    checkbox.setAttribute('aria-label', `${questionText}を次回も使用する`);
    checkbox.addEventListener('change', event => {
      event.stopPropagation();
      const checked = checkbox.checked;
      checkExpiry();
      if (!store.available) return;
      status.textContent = '';
      if (checked) {
        selected.add(id);
        checkbox.checked = true;
      } else {
        deselect(id);
        store.remove(id);
        if (!store.available) disableStorage();
      }
      updateSummary();
    });
    if (inputs[0].type !== 'radio') {
      const help = document.createElement('p');
      help.id = `carryover-help-${id}`;
      help.textContent = '氏名・連絡先など、来場者ごとに変わる情報は引き継がないでください';
      checkbox.setAttribute('aria-describedby', help.id);
      container.appendChild(help);
    }
    fieldset.querySelector('.control-area').appendChild(container);
    controls.set(id, checkbox);
    if (store.values.has(id)) {
      const value = store.values.get(id);
      answers[id] = value;
      inputs.forEach(input => {
        if (input.type === 'radio') input.checked = input.value === value;
        else input.value = value;
      });
    }
  }

  summary.querySelector('button').addEventListener('click', clearAll);
  const checkExpiry = watchChanges(store, ({ changed, expired }) => {
    if (!store.available) {
      disableStorage();
      return;
    }
    if (expired) {
      clearSelection();
      status.textContent = '日付が変わったため、前日の保存を解除しました。';
    } else if (changed.length) {
      for (const id of changed) deselect(id);
      status.textContent = '別のタブで保存内容が変わりました。今回の入力は残ります。';
    }
    updateSummary();
  });
  setupCarryoverTrial({
    surveyId, page: 'answer', expire: clearAll, disableStorage,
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

export function setupCarryoverCompletion({ store, surveyId }) {
  watchChanges(store, () => {});
  setupCarryoverTrial({ surveyId, page: 'complete', expire: store.clear });
}
