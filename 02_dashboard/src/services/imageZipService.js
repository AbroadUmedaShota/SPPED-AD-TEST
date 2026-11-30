/**
 * 画像データ（名刺表・名刺裏・手書き回答画像）の ZIP 作成依頼を管理するサービス。
 *
 * バックエンドがないため、受付から完了までをタイマーで再現する。
 * 依頼の状態はこのモジュールが持ち、モーダルの DOM が取り除かれても作成は続く。
 * 本番では、公開している関数（getImageZipJob / requestImageZip / downloadImageZipFile /
 * recreateFailedImageZipFiles / recreateImageZip）の中身を API の呼び出しに差し替える。
 * ZIP の分割（1 本あたり最大 300 回答・160 MiB）と、取得時の権限・期限の確認はサーバー側の仕事。
 */

export const ZIP_JOB_STATUSES = Object.freeze({
  NONE: 'none',
  CREATING: 'creating',
  READY: 'ready',
  EXPIRED: 'expired',
});

export const ZIP_FILE_STATUSES = Object.freeze({
  PENDING: 'pending',
  DOWNLOADED: 'downloaded',
  FAILED: 'failed',
});

export const IMAGE_KINDS = Object.freeze(['front', 'back', 'handwriting']);

/** ZIP を残しておく時間（作成から 24 時間） */
export const ZIP_RETENTION_MS = 24 * 60 * 60 * 1000;

/** 手元で状態を再現するための切り替え */
export const ZIP_MOCK_SCENARIOS = Object.freeze({
  NORMAL: 'normal',
  MANY: 'many',
  FAILED: 'failed',
  FAILED_MULTI: 'failedMulti',
  EXPIRED: 'expired',
});

export const ZIP_MOCK_SCENARIO_OPTIONS = Object.freeze([
  { value: ZIP_MOCK_SCENARIOS.NORMAL, label: '通常（3本）' },
  { value: ZIP_MOCK_SCENARIOS.MANY, label: '本数が多い（12本）' },
  { value: ZIP_MOCK_SCENARIOS.FAILED, label: '取得に失敗（2本目）' },
  { value: ZIP_MOCK_SCENARIOS.FAILED_MULTI, label: '取得に失敗（2・3本目）' },
  { value: ZIP_MOCK_SCENARIOS.EXPIRED, label: '削除後（24時間経過）' },
]);

const MOCK_SCENARIO_STORAGE_KEY = 'dashboard.imageZipMockScenario';
const MOCK_SCENARIO_QUERY_KEY = 'imageZipScenario';

const PROGRESS_TICK_MS = 200;
const PROGRESS_STEP = 6;

// サーバーが返す値の代わり（サイズと先頭の回答 ID）
const MOCK_FILE_SIZES_DEFAULT = [127.9, 127.9, 102.2];
const MOCK_FILE_SIZES_MANY = [127.9, 127.9, 126.4, 127.9, 125.1, 127.9, 127.9, 124.8, 127.9, 126.7, 127.9, 102.2];
const MOCK_FIRST_ANSWER_IDS = [32138, 32729, 33377, 33981, 34590, 35204, 35811, 36420, 37033, 37645, 38251, 38866];
const MOCK_FAILING_FILE_NOS = Object.freeze({
  [ZIP_MOCK_SCENARIOS.FAILED]: [2],
  [ZIP_MOCK_SCENARIOS.FAILED_MULTI]: [2, 3],
});

/** @type {Map<string, object>} アンケート ID → 依頼 */
const jobs = new Map();
/** @type {Map<string, number>} */
const progressTimers = new Map();
/** @type {Map<string, number>} */
const expiryTimers = new Map();
/** @type {Set<Function>} */
const listeners = new Set();

let mockScenario = readInitialMockScenario();

function isKnownScenario(value) {
  return Object.values(ZIP_MOCK_SCENARIOS).includes(value);
}

function readInitialMockScenario() {
  if (typeof window === 'undefined') return ZIP_MOCK_SCENARIOS.NORMAL;
  try {
    const fromQuery = new URLSearchParams(window.location.search).get(MOCK_SCENARIO_QUERY_KEY);
    if (isKnownScenario(fromQuery)) return fromQuery;
    const stored = window.sessionStorage.getItem(MOCK_SCENARIO_STORAGE_KEY);
    if (isKnownScenario(stored)) return stored;
  } catch (error) {
    // sessionStorage が使えない環境では、既定の動きにする
  }
  return ZIP_MOCK_SCENARIOS.NORMAL;
}

function pad3(value) {
  return String(value).padStart(3, '0');
}

function normalizeSurveyInfo(surveyInfo) {
  if (typeof surveyInfo === 'string') {
    return { surveyId: surveyInfo, surveyName: '', imageCount: 0 };
  }
  return {
    surveyId: String(surveyInfo?.surveyId ?? ''),
    surveyName: String(surveyInfo?.surveyName ?? ''),
    imageCount: Number.isFinite(surveyInfo?.imageCount) ? surveyInfo.imageCount : 0,
  };
}

function normalizeConditions(conditions) {
  const period = conditions?.period?.type === 'custom'
    ? {
      type: 'custom',
      startDate: String(conditions.period.startDate ?? ''),
      startTime: String(conditions.period.startTime ?? ''),
      endDate: String(conditions.period.endDate ?? ''),
      endTime: String(conditions.period.endTime ?? ''),
    }
    : { type: 'all' };
  const kinds = {};
  IMAGE_KINDS.forEach((kind) => {
    kinds[kind] = Boolean(conditions?.kinds?.[kind]);
  });
  return { period, kinds, includeTest: Boolean(conditions?.includeTest) };
}

export function createDefaultImageZipConditions() {
  return normalizeConditions({
    period: { type: 'all' },
    kinds: { front: true, back: true, handwriting: true },
    includeTest: false,
  });
}

/**
 * 同じ条件かどうかを比べるためのキー（期間・画像の種類・テスト回答）。
 * @param {object} conditions
 * @returns {string}
 */
export function buildImageZipConditionKey(conditions) {
  const normalized = normalizeConditions(conditions);
  const period = normalized.period.type === 'custom'
    ? ['custom', normalized.period.startDate, normalized.period.startTime, normalized.period.endDate, normalized.period.endTime]
    : ['all'];
  const kinds = IMAGE_KINDS.map((kind) => (normalized.kinds[kind] ? '1' : '0'));
  return [...period, ...kinds, normalized.includeTest ? '1' : '0'].join('|');
}

function hasAnyKind(conditions) {
  return IMAGE_KINDS.some((kind) => conditions.kinds[kind]);
}

function buildMockFiles(info) {
  const sizes = mockScenario === ZIP_MOCK_SCENARIOS.MANY ? MOCK_FILE_SIZES_MANY : MOCK_FILE_SIZES_DEFAULT;
  return sizes.map((sizeMiB, index) => ({
    no: index + 1,
    fileName: `${info.surveyId}_${info.surveyName}_${pad3(index + 1)}.zip`,
    sizeMiB,
    firstAnswerId: MOCK_FIRST_ANSWER_IDS[index % MOCK_FIRST_ANSWER_IDS.length],
    status: ZIP_FILE_STATUSES.PENDING,
    recreated: false,
  }));
}

function buildJob(info, conditions, now) {
  const kindCount = IMAGE_KINDS.filter((kind) => conditions.kinds[kind]).length;
  return {
    surveyId: info.surveyId,
    surveyName: info.surveyName,
    imageCount: info.imageCount,
    status: ZIP_JOB_STATUSES.CREATING,
    conditions,
    conditionKey: buildImageZipConditionKey(conditions),
    acceptedAt: now,
    createdAt: null,
    expiresAt: null,
    progress: 0,
    totalItems: Math.max(1, info.imageCount) * Math.max(1, kindCount),
    files: buildMockFiles(info),
    recreate: null,
  };
}

function snapshot(job) {
  if (!job) return null;
  const copy = {
    ...job,
    conditions: normalizeConditions(job.conditions),
    files: job.files.map((file) => ({ ...file })),
    recreate: job.recreate ? { fileNos: [...job.recreate.fileNos] } : null,
  };
  const ratio = Math.min(1, Math.max(0, job.progress / 100));
  if (job.recreate) {
    const total = job.recreate.fileNos.length;
    const index = Math.min(total - 1, Math.floor(ratio * total));
    copy.recreateIndex = index;
    copy.currentFileNo = job.recreate.fileNos[index];
  } else {
    copy.recreateIndex = null;
    copy.currentFileNo = Math.min(job.files.length, Math.floor(ratio * job.files.length) + 1);
  }
  copy.processedItems = Math.round(job.totalItems * ratio);
  return copy;
}

function emit(type, job) {
  const event = { type, surveyId: job.surveyId, job: snapshot(job) };
  listeners.forEach((listener) => {
    try {
      listener(event);
    } catch (error) {
      console.error('[imageZipService] listener failed:', error);
    }
  });
}

function stopProgress(surveyId) {
  const timerId = progressTimers.get(surveyId);
  if (timerId !== undefined) {
    clearInterval(timerId);
    progressTimers.delete(surveyId);
  }
}

function clearExpiry(surveyId) {
  const timerId = expiryTimers.get(surveyId);
  if (timerId !== undefined) {
    clearTimeout(timerId);
    expiryTimers.delete(surveyId);
  }
}

function markExpired(job) {
  clearExpiry(job.surveyId);
  if (job.status !== ZIP_JOB_STATUSES.READY) return;
  job.status = ZIP_JOB_STATUSES.EXPIRED;
  emit('expired', job);
}

function scheduleExpiry(job) {
  clearExpiry(job.surveyId);
  const delay = Math.max(0, job.expiresAt - Date.now());
  const timerId = setTimeout(() => {
    const current = jobs.get(job.surveyId);
    if (current === job) markExpired(job);
  }, delay);
  expiryTimers.set(job.surveyId, timerId);
}

/** タイマーが遅れた場合に備えて、読むときにも期限を確かめる */
function refreshExpiry(job) {
  if (job && job.status === ZIP_JOB_STATUSES.READY && job.expiresAt !== null && Date.now() >= job.expiresAt) {
    markExpired(job);
  }
  return job;
}

function completeJob(job) {
  stopProgress(job.surveyId);
  const now = Date.now();
  job.progress = 100;
  job.status = ZIP_JOB_STATUSES.READY;
  if (job.recreate) {
    // 作り直したのは失敗したファイルだけ。ほかのファイルの状態は変えない
    const targets = new Set(job.recreate.fileNos);
    job.files.forEach((file) => {
      if (targets.has(file.no)) {
        file.status = ZIP_FILE_STATUSES.PENDING;
        file.recreated = true;
      }
    });
    job.recreate = null;
  } else {
    job.createdAt = now;
    job.expiresAt = now + ZIP_RETENTION_MS;
  }
  if (now >= job.expiresAt) {
    job.status = ZIP_JOB_STATUSES.EXPIRED;
    emit('expired', job);
    return;
  }
  scheduleExpiry(job);
  emit('completed', job);
}

function startProgress(job) {
  stopProgress(job.surveyId);
  const timerId = setInterval(() => {
    const current = jobs.get(job.surveyId);
    if (current !== job || job.status !== ZIP_JOB_STATUSES.CREATING) {
      stopProgress(job.surveyId);
      return;
    }
    job.progress = Math.min(100, job.progress + PROGRESS_STEP);
    if (job.progress >= 100) {
      completeJob(job);
    } else {
      emit('progress', job);
    }
  }, PROGRESS_TICK_MS);
  progressTimers.set(job.surveyId, timerId);
}

function startNewJob(info, conditions) {
  stopProgress(info.surveyId);
  clearExpiry(info.surveyId);
  const job = buildJob(info, conditions, Date.now());
  jobs.set(info.surveyId, job);
  startProgress(job);
  emit('updated', job);
  return job;
}

/** 「削除後」の再現: 作成から 24 時間が過ぎた依頼を用意する */
function seedExpiredJob(info) {
  const conditions = createDefaultImageZipConditions();
  const createdAt = Date.now() - ZIP_RETENTION_MS - 5 * 60 * 1000;
  const job = buildJob(info, conditions, createdAt - 2 * 60 * 1000);
  job.status = ZIP_JOB_STATUSES.EXPIRED;
  job.progress = 100;
  job.createdAt = createdAt;
  job.expiresAt = createdAt + ZIP_RETENTION_MS;
  jobs.set(info.surveyId, job);
  return job;
}

/**
 * アンケートの依頼の状態を返す。依頼がなければ null。
 * @param {{surveyId: string, surveyName?: string, imageCount?: number} | string} surveyInfo
 * @returns {object | null}
 */
export function getImageZipJob(surveyInfo) {
  const info = normalizeSurveyInfo(surveyInfo);
  if (!info.surveyId) return null;
  let job = jobs.get(info.surveyId) || null;
  if (!job && mockScenario === ZIP_MOCK_SCENARIOS.EXPIRED) {
    job = seedExpiredJob(info);
  }
  return snapshot(refreshExpiry(job));
}

/**
 * ZIP の作成を依頼する。同じ条件で作成中または完了済みの依頼があれば、新しく作らずにそれを返す。
 * @param {{surveyId: string, surveyName?: string, imageCount?: number}} surveyInfo
 * @param {object} conditions 期間・画像の種類・テスト回答
 * @returns {{job: object, reused: boolean}}
 */
export function requestImageZip(surveyInfo, conditions) {
  const info = normalizeSurveyInfo(surveyInfo);
  const normalized = normalizeConditions(conditions);
  if (!info.surveyId) {
    throw new Error('アンケート ID がありません。');
  }
  if (!hasAnyKind(normalized)) {
    throw new Error('画像の種類が選ばれていません。');
  }
  const existing = refreshExpiry(jobs.get(info.surveyId) || null);
  const reusable = existing
    && existing.conditionKey === buildImageZipConditionKey(normalized)
    && (existing.status === ZIP_JOB_STATUSES.CREATING || existing.status === ZIP_JOB_STATUSES.READY);
  if (reusable) {
    return { job: snapshot(existing), reused: true };
  }
  return { job: snapshot(startNewJob(info, normalized)), reused: false };
}

/**
 * 同じ条件で、全体を作り直す（削除後の「同じ条件でもう一度作成」）。
 * @param {string} surveyId
 * @returns {object | null}
 */
export function recreateImageZip(surveyId) {
  const existing = jobs.get(surveyId);
  if (!existing) return null;
  if (existing.status === ZIP_JOB_STATUSES.CREATING) return snapshot(existing);
  const info = normalizeSurveyInfo(existing);
  return snapshot(startNewJob(info, normalizeConditions(existing.conditions)));
}

/**
 * 取得に失敗したファイルだけを作り直す。ほかのファイルの状態は変えない。
 * @param {string} surveyId
 * @returns {object | null}
 */
export function recreateFailedImageZipFiles(surveyId) {
  const job = refreshExpiry(jobs.get(surveyId) || null);
  if (!job) return null;
  if (job.status !== ZIP_JOB_STATUSES.READY) return snapshot(job);
  const failedNos = job.files
    .filter((file) => file.status === ZIP_FILE_STATUSES.FAILED)
    .map((file) => file.no);
  if (failedNos.length === 0) return snapshot(job);
  clearExpiry(job.surveyId);
  job.status = ZIP_JOB_STATUSES.CREATING;
  job.progress = 0;
  job.acceptedAt = Date.now();
  job.recreate = { fileNos: failedNos };
  startProgress(job);
  emit('updated', job);
  return snapshot(job);
}

/**
 * ZIP を 1 本取得する。結果（取得済み／取得に失敗）をファイルの状態に残す。
 * @param {string} surveyId
 * @param {number} fileNo
 * @returns {Promise<{ok: boolean, reason?: string, job: object | null}>}
 */
export async function downloadImageZipFile(surveyId, fileNo) {
  const job = refreshExpiry(jobs.get(surveyId) || null);
  if (!job) return { ok: false, reason: 'not-found', job: null };
  if (job.status === ZIP_JOB_STATUSES.EXPIRED) return { ok: false, reason: 'expired', job: snapshot(job) };
  if (job.status !== ZIP_JOB_STATUSES.READY) return { ok: false, reason: 'not-ready', job: snapshot(job) };
  const file = job.files.find((item) => item.no === Number(fileNo));
  if (!file) return { ok: false, reason: 'not-found', job: snapshot(job) };
  if (file.status === ZIP_FILE_STATUSES.FAILED) return { ok: false, reason: 'failed', job: snapshot(job) };

  const failingNos = MOCK_FAILING_FILE_NOS[mockScenario] || [];
  const failed = failingNos.includes(file.no) && !file.recreated;
  file.status = failed ? ZIP_FILE_STATUSES.FAILED : ZIP_FILE_STATUSES.DOWNLOADED;
  emit('updated', job);
  return failed
    ? { ok: false, reason: 'failed', job: snapshot(job) }
    : { ok: true, job: snapshot(job) };
}

/**
 * 取得に失敗していない ZIP をすべて取得する。結果はファイルごとの状態に残す。
 * @param {string} surveyId
 * @returns {Promise<{ok: boolean, reason?: string, downloadedCount: number, failedCount: number, job: object | null}>}
 */
export async function downloadAllImageZipFiles(surveyId) {
  const job = refreshExpiry(jobs.get(surveyId) || null);
  const empty = { downloadedCount: 0, failedCount: 0 };
  if (!job) return { ok: false, reason: 'not-found', ...empty, job: null };
  if (job.status === ZIP_JOB_STATUSES.EXPIRED) return { ok: false, reason: 'expired', ...empty, job: snapshot(job) };
  if (job.status !== ZIP_JOB_STATUSES.READY) return { ok: false, reason: 'not-ready', ...empty, job: snapshot(job) };

  const failingNos = MOCK_FAILING_FILE_NOS[mockScenario] || [];
  let downloadedCount = 0;
  let failedCount = 0;
  job.files.forEach((file) => {
    if (file.status === ZIP_FILE_STATUSES.FAILED) return;
    const failed = failingNos.includes(file.no) && !file.recreated;
    file.status = failed ? ZIP_FILE_STATUSES.FAILED : ZIP_FILE_STATUSES.DOWNLOADED;
    if (failed) {
      failedCount += 1;
    } else {
      downloadedCount += 1;
    }
  });
  emit('updated', job);
  return { ok: failedCount === 0, reason: failedCount > 0 ? 'failed' : undefined, downloadedCount, failedCount, job: snapshot(job) };
}

/**
 * 依頼の状態の変化を受け取る。
 * イベントの type は progress（作成中の進み具合）／completed（作成または再作成の完了）／
 * updated（受付・取得結果の反映）／expired（24 時間が過ぎて削除）。
 * @param {(event: {type: string, surveyId: string, job: object}) => void} listener
 * @returns {() => void} 購読をやめる関数
 */
export function subscribeImageZip(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getImageZipMockScenario() {
  return mockScenario;
}

/**
 * 手元で状態を再現するための切り替え。
 * 「削除後」を選ぶと、いまある作成済みの依頼を 24 時間が過ぎた状態にする
 * （依頼がないアンケートは、開いたときに削除後の依頼を用意する）。
 * @param {string} scenario
 */
export function setImageZipMockScenario(scenario) {
  mockScenario = isKnownScenario(scenario) ? scenario : ZIP_MOCK_SCENARIOS.NORMAL;
  try {
    window.sessionStorage.setItem(MOCK_SCENARIO_STORAGE_KEY, mockScenario);
  } catch (error) {
    // 保存できなくても、このページの中では切り替わる
  }
  if (mockScenario === ZIP_MOCK_SCENARIOS.EXPIRED) {
    jobs.forEach((job) => {
      if (job.status === ZIP_JOB_STATUSES.READY) {
        job.expiresAt = Date.now() - 1;
        markExpired(job);
      }
    });
  }
}
