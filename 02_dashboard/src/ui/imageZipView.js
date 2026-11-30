/**
 * ダウンロードオプションのモーダルの中の「画像データのダウンロード」の画面を描く。
 * 条件を選ぶ（form）／作成中（creating）／完了（ready）／削除後（expired）の 4 つ。
 * 依頼の状態は services/imageZipService.js が持ち、ここは受け取った値を HTML にするだけ。
 */
import { escapeHtml } from '../shared/escape.js';
import { ZIP_FILE_STATUSES, ZIP_JOB_STATUSES } from '../services/imageZipService.js';

export const IMAGE_ZIP_VIEWS = Object.freeze({
  FORM: 'form',
  CREATING: 'creating',
  READY: 'ready',
  EXPIRED: 'expired',
});

const STEP_LABELS = ['条件を選ぶ', 'ZIPを作成', 'ダウンロード'];

const KIND_OPTIONS = [
  { key: 'front', label: '名刺表', icon: 'badge' },
  { key: 'back', label: '名刺裏', icon: 'flip_to_back' },
  { key: 'handwriting', label: '手書き回答画像', icon: 'draw' },
];

const KINDS_ERROR_ID = 'imageZipKindsError';

function icon(name, className = '') {
  return `<span class="material-icons ${className}" aria-hidden="true">${name}</span>`;
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('ja-JP');
}

/** 例: 2026/8/20 12:03 */
export function formatZipDateTime(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${minutes}`;
}

function formatPeriod(period) {
  if (period?.type !== 'custom') return '全て';
  const start = `${period.startDate} ${period.startTime}`.trim();
  const end = `${period.endDate} ${period.endTime}`.trim();
  return `${start}〜${end}`;
}

function formatKinds(kinds) {
  return KIND_OPTIONS.filter((option) => kinds?.[option.key]).map((option) => option.label).join('・');
}

/** 長いファイル名でも連番が隠れないように、末尾の「_001.zip」を切り離す */
function splitFileName(fileName) {
  const match = /(_\d{3}\.zip)$/.exec(fileName);
  if (!match) return { head: fileName, tail: '' };
  return { head: fileName.slice(0, -match[1].length), tail: match[1] };
}

function renderSteps(view) {
  const currentNo = view === IMAGE_ZIP_VIEWS.FORM ? 1 : view === IMAGE_ZIP_VIEWS.CREATING ? 2 : 3;
  const items = STEP_LABELS.map((label, index) => {
    const no = index + 1;
    const isDone = no < currentNo || (view === IMAGE_ZIP_VIEWS.READY && no === 3);
    const isCurrent = !isDone && no === currentNo;
    const classes = ['zip-step'];
    if (isDone) classes.push('is-done');
    if (isCurrent) classes.push('is-current');
    if (no < currentNo) classes.push('has-done-line');
    const mark = isDone ? icon('check') : String(no);
    const stateText = isDone ? '（済み）' : isCurrent ? '（いまのステップ）' : '';
    return `
      <li class="${classes.join(' ')}"${isCurrent ? ' aria-current="step"' : ''}>
        <span class="zip-step__mark" aria-hidden="true">${mark}</span>
        <span class="zip-step__label">${label}<span class="sr-only">${stateText}</span></span>
      </li>`;
  }).join('');
  return `<ol class="zip-steps" aria-label="画像データのダウンロードの手順">${items}</ol>`;
}

function renderForm(form) {
  const tiles = KIND_OPTIONS.map((option) => {
    const checked = Boolean(form.kinds[option.key]);
    return `
      <label class="zip-kind${checked ? ' is-selected' : ''}">
        <input type="checkbox" class="zip-kind__input" name="zip_kind" value="${option.key}"${checked ? ' checked' : ''} data-focus-key="kind-${option.key}">
        ${icon(option.icon, 'zip-kind__icon')}
        <span class="zip-kind__name">${option.label}</span>
        <span class="zip-kind__box" aria-hidden="true">${icon('check')}</span>
      </label>`;
  }).join('');

  return `
    <div class="zip-form">
      <fieldset class="zip-field">
        <legend class="zip-heading">画像の種類</legend>
        <div class="zip-kinds">${tiles}</div>
      </fieldset>
      <div class="zip-switch-row">
        <span id="imageZipIncludeTestLabel">テスト回答を含める</span>
        <button type="button" class="zip-switch" role="switch" aria-checked="${form.includeTest ? 'true' : 'false'}" aria-labelledby="imageZipIncludeTestLabel" data-zip-action="toggle-test" data-focus-key="switch">
          <span class="zip-switch__thumb" aria-hidden="true"></span>
        </button>
      </div>
      <p class="zip-note">${icon('info')}<span>1つのZIPは最大300回答・160 MiBまでで、超える場合は複数のZIPに分かれます。同じ条件で作成すると、作成中または有効なZIPを再表示します。</span></p>
    </div>`;
}

function buildCreatingTexts(job) {
  if (job.recreate) {
    const file = job.files.find((item) => item.no === job.currentFileNo) || job.files[0];
    const { head, tail } = splitFileName(file.fileName);
    const total = job.recreate.fileNos.length;
    return {
      title: 'ZIPを再作成しています',
      nowHead: head,
      nowTail: `${tail} を再作成中`,
      nowFull: `${file.fileName} を再作成中`,
      meta: total > 1
        ? `再作成 ${job.recreateIndex + 1} / ${total} 本目・ほかのZIPはそのまま使えます`
        : 'ほかのZIPはそのまま使えます',
    };
  }
  const now = `全 ${job.files.length} 本のうち ${job.currentFileNo} 本目を作成中`;
  return {
    title: 'ZIPを作成しています',
    nowHead: now,
    nowTail: '',
    nowFull: now,
    meta: `${formatNumber(job.processedItems)} / ${formatNumber(job.totalItems)}点を処理済み`,
  };
}

function renderCreating(job, reused) {
  const texts = buildCreatingTexts(job);
  const progress = Math.round(job.progress);
  return `
    <div class="zip-creating">
      <div class="zip-progress">
        <div class="zip-progress__head">
          <span class="zip-progress__icon">${icon('folder_zip')}</span>
          <div class="zip-progress__text">
            <strong class="zip-progress__title" data-zip-title>${escapeHtml(texts.title)}</strong>
            <span class="zip-progress__now zip-ellipsis" data-zip-now title="${escapeHtml(texts.nowFull)}">
              <span class="zip-ellipsis__head" data-zip-now-head>${escapeHtml(texts.nowHead)}</span><span class="zip-ellipsis__tail" data-zip-now-tail>${escapeHtml(texts.nowTail)}</span>
            </span>
          </div>
          <span class="zip-progress__pct" data-zip-pct>${progress}%</span>
        </div>
        <div class="zip-progress__bar" role="progressbar" aria-label="ZIP作成の進み具合" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}" data-zip-bar>
          <div class="zip-progress__fill" data-zip-fill style="width: ${progress}%"></div>
        </div>
        <div class="zip-progress__meta">
          <span data-zip-meta>${escapeHtml(texts.meta)}</span>
          <span>受付 ${escapeHtml(formatZipDateTime(job.acceptedAt))}</span>
        </div>
        ${reused ? '<p class="zip-reused">同じ条件の依頼が作成中のため、その進み具合を表示しています。</p>' : ''}
      </div>
      <div class="zip-field">
        <div class="zip-heading">作成条件</div>
        <dl class="zip-conditions">
          <div class="zip-conditions__item"><dt>期間</dt><dd>${escapeHtml(formatPeriod(job.conditions.period))}</dd></div>
          <div class="zip-conditions__item"><dt>画像の種類</dt><dd>${escapeHtml(formatKinds(job.conditions.kinds))}</dd></div>
          <div class="zip-conditions__item"><dt>テスト回答</dt><dd>${job.conditions.includeTest ? '含む' : '除く'}</dd></div>
        </dl>
      </div>
      <p class="zip-note">${icon('info')}<span>この画面を閉じても作成は続きます。完了するとお知らせします。もう一度このアンケートの画像データを開くと、ここに戻れます。</span></p>
    </div>`;
}

function renderFileRow(file, isExpired) {
  const { head, tail } = splitFileName(file.fileName);
  const isFailed = !isExpired && file.status === ZIP_FILE_STATUSES.FAILED;
  const isDownloaded = !isExpired && file.status === ZIP_FILE_STATUSES.DOWNLOADED;
  const classes = ['zip-file'];
  if (isFailed) classes.push('is-failed');
  if (isExpired) classes.push('is-expired');

  const meta = isFailed
    ? '取得に失敗しました。再作成してください。'
    : `${Number(file.sizeMiB).toFixed(1)} MiB・先頭回答ID ${file.firstAnswerId}`;

  let status = '';
  if (isDownloaded) status = `<span class="zip-pill zip-pill--done">${icon('check')}取得済み</span>`;
  if (isExpired) status = '<span class="zip-pill zip-pill--expired">削除済み</span>';

  const safeName = escapeHtml(file.fileName);
  let button;
  if (isExpired) {
    button = `<button type="button" class="zip-file__btn" disabled aria-label="${safeName} をダウンロード（削除済み）">${icon('download')}ダウンロード</button>`;
  } else if (isFailed) {
    button = `<button type="button" class="zip-file__btn zip-file__btn--primary" data-zip-action="recreate" data-file-no="${file.no}" data-focus-key="file-${file.no}" aria-label="${safeName} を再作成">${icon('refresh')}再作成</button>`;
  } else {
    button = `<button type="button" class="zip-file__btn" data-zip-action="download" data-file-no="${file.no}" data-focus-key="file-${file.no}" aria-label="${safeName} をダウンロード">${icon('download')}ダウンロード</button>`;
  }

  return `
    <li class="${classes.join(' ')}" data-file-no="${file.no}">
      <span class="zip-file__icon">${icon('folder_zip')}</span>
      <div class="zip-file__text">
        <strong class="zip-file__name zip-ellipsis" title="${safeName}">
          <span class="zip-ellipsis__head">${escapeHtml(head)}</span><span class="zip-ellipsis__tail">${escapeHtml(tail)}</span>
        </strong>
        <span class="zip-file__meta">${escapeHtml(meta)}</span>
      </div>
      ${status}
      ${button}
    </li>`;
}

function renderResult(job, reused) {
  const isExpired = job.status === ZIP_JOB_STATUSES.EXPIRED;
  const createdAt = escapeHtml(formatZipDateTime(job.createdAt));
  const editButton = '<button type="button" class="zip-link" data-zip-action="edit-conditions" data-focus-key="edit-conditions">条件を変更</button>';

  const summary = isExpired
    ? `
      <div class="zip-banner zip-banner--expired">
        ${icon('schedule')}
        <strong class="zip-banner__title">ZIPは削除されました</strong>
        <span class="zip-banner__date">作成日時 ${createdAt}</span>
      </div>
      <div class="zip-result__note">
        ${icon('info')}
        <p>作成から24時間が過ぎたため、自動で削除されました。同じ条件でもう一度作成できます。</p>
        ${editButton}
      </div>`
    : `
      <div class="zip-banner zip-banner--done">
        ${icon('check_circle')}
        <strong class="zip-banner__title">作成完了</strong>
        <span class="zip-banner__divider" aria-hidden="true"></span>
        <span class="zip-banner__count">ZIP 全 ${job.files.length} 本</span>
        <span class="zip-banner__date">作成日時 ${createdAt}</span>
      </div>
      <div class="zip-result__note">
        ${icon('schedule')}
        <p>ZIPは作成から24時間後に自動で削除されます。</p>
        ${editButton}
      </div>`;

  const rows = job.files.map((file) => renderFileRow(file, isExpired)).join('');
  // 一覧の先頭に、ZIP の行と同じ見た目で「全件ダウンロード」の行を置く。取得に失敗した行は対象から外れる。
  // この行は一覧をスクロールしても先頭に残す（.zip-files__pinned）
  const hasDownloadable = job.files.some((file) => file.status !== ZIP_FILE_STATUSES.FAILED);
  const totalSize = job.files.reduce((sum, file) => sum + Number(file.sizeMiB || 0), 0);
  const downloadAllRow = isExpired
    ? ''
    : `
    <li class="zip-files__pinned">
      <div class="zip-file zip-file--all">
        <span class="zip-file__icon">${icon('folder_copy')}</span>
        <div class="zip-file__text">
          <strong class="zip-file__name">全件ダウンロード</strong>
          <span class="zip-file__meta">全 ${job.files.length} 本・合計 ${totalSize.toFixed(1)} MiB</span>
        </div>
        <button type="button" class="zip-file__btn" data-zip-action="download-all" data-focus-key="download-all" aria-label="全件ダウンロード"${hasDownloadable ? '' : ' disabled'}>${icon('download')}ダウンロード</button>
      </div>
    </li>`;
  const rowCount = job.files.length + (isExpired ? 0 : 1);
  return `
    <div class="zip-result">
      <div class="zip-result__summary">${summary}</div>
      ${reused && !isExpired ? '<p class="zip-reused">同じ条件のため、作成済みのZIPを表示しています。</p>' : ''}
      <ul class="zip-files${rowCount > 4 ? ' zip-files--scroll' : ''}" tabindex="0" aria-label="ZIPの一覧（全 ${job.files.length} 本）">${downloadAllRow}${rows}</ul>
    </div>`;
}

function renderFooter(view, form) {
  const closeButton = '<button type="button" class="download-modal__btn download-modal__btn--secondary" data-zip-action="close" data-focus-key="close">閉じる</button>';
  if (view === IMAGE_ZIP_VIEWS.FORM) {
    const noKinds = !hasSelectedKind(form);
    return `
      <p class="zip-footer__error" id="${KINDS_ERROR_ID}" role="alert"${noKinds ? '' : ' hidden'}>画像の種類を1つ以上選んでください。</p>
      <button type="button" class="download-modal__btn download-modal__btn--secondary" data-zip-action="cancel" data-focus-key="cancel">キャンセル</button>
      <button type="button" class="download-modal__btn download-modal__btn--primary" data-zip-action="create" data-focus-key="create" aria-describedby="${KINDS_ERROR_ID}"${noKinds ? ' disabled' : ''}>ZIPを作成</button>`;
  }
  if (view === IMAGE_ZIP_VIEWS.EXPIRED) {
    return `
      ${closeButton}
      <button type="button" class="download-modal__btn download-modal__btn--primary" data-zip-action="recreate-all" data-focus-key="recreate-all">同じ条件でもう一度作成</button>`;
  }
  return closeButton;
}

export function hasSelectedKind(form) {
  return KIND_OPTIONS.some((option) => Boolean(form?.kinds?.[option.key]));
}

/**
 * 画像データの画面（本文と下部ボタン）を描く。
 * @param {{bodyEl: HTMLElement, footerEl: HTMLElement}} elements
 * @param {{view: string, form: object, job: object | null, reused: boolean}} model
 */
export function renderImageZipView({ bodyEl, footerEl }, model) {
  const { view, form, job, reused } = model;
  let content = '';
  if (view === IMAGE_ZIP_VIEWS.FORM) {
    content = renderForm(form);
  } else if (view === IMAGE_ZIP_VIEWS.CREATING) {
    content = renderCreating(job, reused);
  } else {
    content = renderResult(job, reused);
  }
  bodyEl.dataset.zipView = view;
  bodyEl.innerHTML = `${renderSteps(view)}${content}`;
  footerEl.innerHTML = renderFooter(view, form);
}

/**
 * 作成中の進み具合だけを書き換える（描き直すとキーボードのフォーカスが外れるため）。
 * @returns {boolean} 書き換えられたら true。作成中の画面が出ていなければ false
 */
export function updateImageZipProgress(bodyEl, job) {
  const pct = bodyEl.querySelector('[data-zip-pct]');
  const bar = bodyEl.querySelector('[data-zip-bar]');
  const fill = bodyEl.querySelector('[data-zip-fill]');
  if (!pct || !bar || !fill) return false;

  const texts = buildCreatingTexts(job);
  const progress = Math.round(job.progress);
  pct.textContent = `${progress}%`;
  bar.setAttribute('aria-valuenow', String(progress));
  fill.style.width = `${progress}%`;

  const assign = (selector, value) => {
    const element = bodyEl.querySelector(selector);
    if (element && element.textContent !== value) element.textContent = value;
  };
  assign('[data-zip-title]', texts.title);
  assign('[data-zip-now-head]', texts.nowHead);
  assign('[data-zip-now-tail]', texts.nowTail);
  assign('[data-zip-meta]', texts.meta);
  const now = bodyEl.querySelector('[data-zip-now]');
  if (now && now.getAttribute('title') !== texts.nowFull) now.setAttribute('title', texts.nowFull);
  return true;
}

/**
 * 画像の種類の選択に合わせて、タイルの見た目と「ZIPを作成」の押せる・押せないを切り替える。
 * @param {{bodyEl: HTMLElement, footerEl: HTMLElement}} elements
 * @param {object} form
 */
export function syncImageZipForm({ bodyEl, footerEl }, form) {
  bodyEl.querySelectorAll('.zip-kind__input').forEach((input) => {
    const checked = Boolean(form.kinds[input.value]);
    if (input.checked !== checked) input.checked = checked;
    input.closest('.zip-kind')?.classList.toggle('is-selected', checked);
  });
  const switchButton = bodyEl.querySelector('[data-zip-action="toggle-test"]');
  if (switchButton) switchButton.setAttribute('aria-checked', form.includeTest ? 'true' : 'false');

  const noKinds = !hasSelectedKind(form);
  const error = footerEl.querySelector(`#${KINDS_ERROR_ID}`);
  if (error) error.hidden = !noKinds;
  const createButton = footerEl.querySelector('[data-zip-action="create"]');
  if (createButton) createButton.disabled = noKinds;
}
