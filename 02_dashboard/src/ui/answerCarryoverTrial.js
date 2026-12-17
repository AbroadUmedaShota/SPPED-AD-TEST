const demoSurveyId = 'carryover_demo';

function startSurvey(surveyId) {
  window.location.replace(`survey-answer.html?surveyId=${encodeURIComponent(surveyId)}`);
}

function addAction(container, label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', onClick);
  container.append(button);
  return button;
}

export function setupCarryoverTrial({ surveyId, page, expire, failNext, disableStorage }) {
  if (!/^carryover_(demo|other|basic|off)$/.test(surveyId)) return;

  const bar = document.createElement('aside');
  bar.className = 'trial-bar';
  bar.setAttribute('aria-label', '試用設定');
  bar.innerHTML = `
    <div class="trial-toolbar">
      <span class="trial-brand" role="img" aria-label="SPEED AD">
        <img src="assets/svg/brand/speed-ad-emblem-color.svg" width="26" height="26" alt="">
        <img src="assets/svg/brand/speed-ad-wordmark-horizontal-black.svg" height="14" alt="">
      </span>
      <details class="trial-settings">
        <summary>試用メニュー</summary>
        <div class="trial-controls">
          <p class="trial-guide">社員コードに「00123456」を入力し、担当ブースを選びます。両方の「次回の回答に引き継ぐ」にチェックを付けて送信してください。</p>
          <div class="trial-simulations"></div>
          <p class="trial-label">入力をリセットして開始</p>
          <div class="trial-starts"></div>
        </div>
      </details>
    </div>
    <p class="trial-feedback" role="status" hidden></p>
  `;
  document.body.prepend(bar);
  const menu = bar.querySelector('.trial-settings');
  const status = bar.querySelector('.trial-feedback');
  const actions = bar.querySelector('.trial-simulations');
  const starters = bar.querySelector('.trial-starts');
  const continuous = surveyId === demoSurveyId || surveyId === 'carryover_other';

  function runSimulation(label, simulate, message) {
    if (!simulate) return;
    const button = addAction(actions, label, () => {
      simulate();
      menu.open = false;
      status.textContent = message;
      status.hidden = false;
      menu.querySelector('summary').focus({ preventScroll: true });
      if (simulate === disableStorage) button.disabled = true;
    });
  }

  if (page === 'answer') {
    const employee = document.querySelector('input[name="employee"]');
    if (employee) {
      employee.placeholder = '例）00123456';
      employee.inputMode = 'numeric';
      employee.autocomplete = 'off';
      employee.setAttribute('aria-label', '社員コード（半角数字8桁）');
    }
    runSimulation('次の送信を失敗させる', failNext, '次の送信は1回だけ失敗します。入力した内容で再試行できます。');
    if (continuous) {
      runSimulation('一時保存を使えない状態にする', disableStorage, '一時保存を停止しました。このまま回答を送信できます。');
    }
  }
  if (continuous && page === 'complete') {
    runSimulation('30分経過させる', expire, '保持期限が過ぎた状態です。次の回答は空欄から始まります。');
  }
  if (!continuous) {
    bar.querySelector('.trial-guide').textContent = '連続回答が使えない場合の表示です。社員コード「00123456」で送信を試せます。';
  }

  addAction(starters, 'QRから新規開始', () => startSurvey(surveyId));
  if (surveyId !== demoSurveyId) addAction(starters, '通常の連続回答', () => startSurvey(demoSurveyId));
  if (surveyId !== 'carryover_other') addAction(starters, '別のアンケート', () => startSurvey('carryover_other'));
  if (surveyId !== 'carryover_off') addAction(starters, '連続回答OFF', () => startSurvey('carryover_off'));
  if (surveyId !== 'carryover_basic') addAction(starters, '対象外プラン', () => startSurvey('carryover_basic'));

  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target)) menu.open = false;
  });
}
