import { handleOpenModal, closeModal } from './modalHandler.js';
import { resolveDashboardAssetPath, showToast } from './utils.js';
import { deriveSurveyLifecycleMeta, USER_STATUSES } from './services/statusService.js';
import {
    ZIP_JOB_STATUSES,
    createDefaultImageZipConditions,
    downloadAllImageZipFiles,
    downloadImageZipFile,
    getImageZipJob,
    recreateFailedImageZipFiles,
    recreateImageZip,
    requestImageZip,
    subscribeImageZip
} from './services/imageZipService.js';
import {
    IMAGE_ZIP_VIEWS,
    hasSelectedKind,
    renderImageZipView,
    syncImageZipForm,
    updateImageZipProgress
} from './ui/imageZipView.js';

const DEFAULT_START_TIME = '00:00';
const DEFAULT_END_TIME = '24:00';

const MODAL_ID = 'downloadOptionsModal';
const VIEW_SELECT = 'select';
const VIEW_ZIP = 'zip';
const TITLE_SELECT = 'ダウンロードオプション';
const TITLE_ZIP = '画像データのダウンロード';
const ZIP_COMPLETED_TOAST_MS = 8000;

let currentSurvey = null;
let currentOptionStates = null;

// 画像データの画面の状態。ZIP の依頼そのものは services/imageZipService.js が持つ
let currentView = VIEW_SELECT;
let zipFormRequested = false; // 「条件を変更」で条件を選ぶ画面を出しているあいだ true
let zipForm = createZipFormState(null);
let zipReused = false; // 同じ条件の依頼を再利用して表示しているあいだ true
let imageUnavailableNoticeVisible = false;

/** 完了のお知らせからモーダルを開き直すために、依頼したアンケートを覚えておく */
const requestedSurveys = new Map();

let currentSurveyPeriod = {
    startDate: '',
    endDate: '',
    startDefaultDate: '',
    endDefaultDate: ''
}; // Stores survey specific period for date picker limits

function combineReasons(...reasons) {
    return reasons.filter(Boolean).join(' / ');
}

function safeNumber(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : 0;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
}

function summarizeDownloadState(optionStates) {
    const availability = Object.values(optionStates).map(option => Boolean(option.isAvailable));
    const allUnavailable = availability.every(isAvailable => !isAvailable);
    const anyUnavailable = availability.some(isAvailable => !isAvailable);

    if (allUnavailable) {
        return '現在ダウンロードできるデータがありません。';
    }
    if (anyUnavailable) {
        return 'ダウンロードできないデータがあります。理由をご確認ください。';
    }
    return 'ダウンロードするデータを選択してください。';
}

function computeOptionStates(survey) {
    const lifecycleMeta = deriveSurveyLifecycleMeta(survey);

    const answerCount = safeNumber(survey?.answerCount);
    const realtimeAnswers = safeNumber(survey?.realtimeAnswers);
    const totalAnswers = answerCount + realtimeAnswers;

    const bizcardEnabled = Boolean(survey?.bizcardEnabled);
    const bizcardRequested = safeNumber(survey?.bizcardRequest);
    const bizcardCompleted = safeNumber(survey?.bizcardCompletionCount);

    const isDownloadClosed = lifecycleMeta.status === USER_STATUSES.DOWNLOAD_CLOSED;

    const answer = {
        isAvailable: totalAnswers > 0,
        reason: totalAnswers > 0 ? '' : '回答がないためダウンロードできません。',
        meta: `回答数: ${answerCount}${realtimeAnswers > 0 ? ` (+${realtimeAnswers})` : ''}件`
    };

    let imageReason = '';
    if (!bizcardEnabled) {
        imageReason = '画像データの登録対象がないためダウンロードできません。';
    } else if (bizcardRequested <= 0) {
        imageReason = '画像データが登録されていないためダウンロードできません。';
    } else if (isDownloadClosed) {
        imageReason = '画像データのダウンロード期限を過ぎたためダウンロードできません。';
    }
    const image = {
        isAvailable: bizcardEnabled && bizcardRequested > 0 && !isDownloadClosed,
        reason: imageReason,
        meta: bizcardEnabled ? `画像登録: ${bizcardRequested}件` : '画像機能: 利用しない'
    };

    let businessCardReason = '';
    if (!bizcardEnabled) {
        businessCardReason = '名刺機能を利用していないためダウンロードできません。';
    } else if (bizcardRequested <= 0) {
        businessCardReason = '名刺が登録されていないためダウンロードできません。';
    } else if (isDownloadClosed) {
        businessCardReason = 'ダウンロード期限を過ぎたためダウンロードできません。';
    } else if (lifecycleMeta.status === USER_STATUSES.DATA_PROCESSING) {
        businessCardReason = '名刺データがまだ準備できていません。しばらくしてから再度お試しください。';
    } else if (lifecycleMeta.status === USER_STATUSES.PRE_PERIOD || lifecycleMeta.status === USER_STATUSES.IN_PERIOD) {
        businessCardReason = '会期終了後に名刺データが準備されます。';
    } else if (lifecycleMeta.status === USER_STATUSES.POST_PERIOD) {
        businessCardReason = '名刺データ化対象外のためダウンロードできません。';
    } else if (bizcardCompleted <= 0) {
        businessCardReason = '名刺データが存在しないためダウンロードできません。';
    } else if (!lifecycleMeta.isDownloadable) {
        businessCardReason = '名刺データがまだ準備できていません。しばらくしてから再度お試しください。';
    }

    const businessCard = {
        isAvailable: bizcardEnabled && bizcardRequested > 0 && bizcardCompleted > 0 && lifecycleMeta.isDownloadable,
        reason: businessCardReason,
        meta: bizcardEnabled
            ? `名刺データ化完了: ${bizcardCompleted}件 / 名刺登録: ${bizcardRequested}件`
            : '名刺機能: 利用しない'
    };

    const businessCardAnswer = {
        isAvailable: answer.isAvailable && businessCard.isAvailable,
        reason: combineReasons(
            answer.isAvailable ? '' : answer.reason,
            businessCard.isAvailable ? '' : businessCard.reason
        ),
        meta: `${answer.meta} | ${businessCard.meta}`
    };

    return {
        lifecycleMeta,
        optionStates: {
            answer,
            business_card_answer: businessCardAnswer,
            business_card: businessCard,
            image
        }
    };
}

function applyStatusBadge(modal, optionKey, optionState) {
    const badge = modal.querySelector(`[data-download-status="${optionKey}"]`);
    if (!badge) return;

    badge.textContent = optionState.isAvailable ? '利用可能' : '利用不可';
    badge.className = `download-card__status ${optionState.isAvailable ? 'download-card__status--available' : 'download-card__status--unavailable'}`;
    if (!optionState.isAvailable && optionState.reason) {
        badge.setAttribute('title', optionState.reason);
    } else {
        badge.removeAttribute('title');
    }
}

function resolveSurveyName(survey) {
    const name = survey?.name;
    if (name && typeof name === 'object') {
        const lang = typeof window.getCurrentLanguage === 'function' ? window.getCurrentLanguage() : 'ja';
        return name[lang] || name.ja || '';
    }
    return name || '';
}

function getSurveyInfo(survey) {
    return {
        surveyId: survey?.id ? String(survey.id) : '',
        surveyName: resolveSurveyName(survey),
        imageCount: safeNumber(survey?.bizcardRequest)
    };
}

function createZipFormState(job) {
    const conditions = job?.conditions || createDefaultImageZipConditions();
    return {
        kinds: { ...conditions.kinds },
        includeTest: Boolean(conditions.includeTest)
    };
}

function getCurrentZipJob() {
    if (!currentSurvey) return null;
    return getImageZipJob(getSurveyInfo(currentSurvey));
}

/**
 * 「画像データ」のカードのバッジ。依頼がなければ利用可否、作成中・完了後はその状態を出す。
 */
function applyImageStatusBadge(modal, optionState) {
    applyStatusBadge(modal, 'image', optionState);
    // 利用不可でもボタンは押せるままにする（押すと理由を出す）。状態はバッジの文言（aria-describedby）で伝える
    const badge = modal.querySelector('[data-download-status="image"]');
    if (!badge || !optionState.isAvailable) return;

    const job = getCurrentZipJob();
    if (job?.status === ZIP_JOB_STATUSES.CREATING) {
        badge.textContent = 'ZIP作成中';
        badge.className = 'download-card__status download-card__status--creating';
    } else if (job?.status === ZIP_JOB_STATUSES.READY) {
        badge.textContent = 'ZIP作成済み';
        badge.className = 'download-card__status download-card__status--available';
    }
}

function getSelectedDownloadType() {
    const selected = document.querySelector('input[name="download_type"]:checked');
    return selected?.value || '';
}

function updateDownloadButtonState(modal) {
    const downloadBtn = modal.querySelector('#downloadSubmitBtn');
    if (!downloadBtn) return;

    const selectedType = getSelectedDownloadType();
    const selectedState = selectedType && currentOptionStates ? currentOptionStates[selectedType] : null;
    const canDownload = Boolean(selectedState?.isAvailable);

    downloadBtn.disabled = !canDownload;
    downloadBtn.setAttribute('aria-disabled', canDownload ? 'false' : 'true');
    downloadBtn.classList.toggle('opacity-50', !canDownload);
    downloadBtn.classList.toggle('cursor-not-allowed', !canDownload);

    const typeMessageEl = modal.querySelector('#downloadOptionsTypeMessage');
    if (typeMessageEl) {
        const imageState = currentOptionStates?.image;
        let message = selectedState && !selectedState.isAvailable ? selectedState.reason : '';
        if (imageUnavailableNoticeVisible && imageState && !imageState.isAvailable) {
            // 「画像データ」を押したが利用できないときは、その理由を出す
            message = imageState.reason || '現在ダウンロードできません。';
        }
        typeMessageEl.textContent = message || '';
        typeMessageEl.classList.toggle('hidden', !message);
    }
}

function renderDownloadOptionsModal() {
    const modal = document.getElementById('downloadOptionsModal');
    if (!modal) return;

    const summaryMessageEl = modal.querySelector('#downloadOptionsSummaryMessage');
    const deadlineMessageEl = modal.querySelector('#downloadOptionsDeadlineMessage');

    if (!currentSurvey) {
        if (summaryMessageEl) summaryMessageEl.textContent = 'ダウンロードするアンケート情報がありません。';
        if (deadlineMessageEl) deadlineMessageEl.classList.add('hidden');

        const unavailableState = { isAvailable: false, reason: 'ダウンロードするアンケート情報がありません。', meta: '' };
        applyStatusBadge(modal, 'answer', unavailableState);
        applyStatusBadge(modal, 'business_card_answer', unavailableState);
        applyStatusBadge(modal, 'business_card', unavailableState);
        applyImageStatusBadge(modal, unavailableState);
        currentOptionStates = {
            answer: unavailableState,
            business_card_answer: unavailableState,
            business_card: unavailableState,
            image: unavailableState
        };
        updateDownloadButtonState(modal);
        return;
    }

    const { lifecycleMeta, optionStates } = computeOptionStates(currentSurvey);
    currentOptionStates = optionStates;

    if (summaryMessageEl) {
        summaryMessageEl.textContent = summarizeDownloadState(optionStates);
    }

    if (deadlineMessageEl) {
        const deadlineLabel = lifecycleMeta.downloadDeadlineLabel;
        if (deadlineLabel && Boolean(currentSurvey.bizcardEnabled)) {
            deadlineMessageEl.textContent = `画像データのダウンロード期限: ${deadlineLabel}`;
            deadlineMessageEl.classList.remove('hidden');
        } else {
            deadlineMessageEl.classList.add('hidden');
        }
    }

    applyStatusBadge(modal, 'answer', optionStates.answer);
    applyStatusBadge(modal, 'business_card_answer', optionStates.business_card_answer);
    applyStatusBadge(modal, 'business_card', optionStates.business_card);
    applyImageStatusBadge(modal, optionStates.image);

    updateDownloadButtonState(modal);
}

/**
 * Updates the visual state of selection cards within a group.
 * @param {HTMLElement} groupElement The container element with [data-selection-group].
 */
function updateSelectionCards(groupElement) {
    const radioButtons = groupElement.querySelectorAll('input[type="radio"]');
    radioButtons.forEach(radio => {
        const label = radio.closest('.selection-card-label');
        if (label) {
            if (radio.checked) {
                label.classList.add('selected');
            } else {
                label.classList.remove('selected');
            }
        }
    });
}

/**
 * Initializes elements specific to the Download Options Modal.
 */
function initializeDownloadOptionsModal() {
    const modal = document.getElementById('downloadOptionsModal');
    if (!modal) {
        console.warn('Download Options Modal not found for initialization.');
        return;
    }
    const alreadyBound = modal.dataset.bound === 'true';

    const downloadForm = modal.querySelector('form');
    if (downloadForm && !alreadyBound) {
        downloadForm.addEventListener('change', (event) => {
            imageUnavailableNoticeVisible = false;
            handleDownloadFormChange(event);
            renderDownloadOptionsModal();
        });
        downloadForm.addEventListener('submit', (event) => {
            event.preventDefault();
            const selectedType = getSelectedDownloadType();
            const optionState = selectedType && currentOptionStates ? currentOptionStates[selectedType] : null;
            if (!selectedType) {
                showToast('ダウンロードするデータを選択してください。', 'error');
                return;
            }
            if (!optionState?.isAvailable) {
                showToast(optionState?.reason || '現在ダウンロードできません。', 'info');
                renderDownloadOptionsModal();
                return;
            }
            showToast('データダウンロード機能は未実装です。', 'info');
        });
    }

    // Setup selection cards
    const selectionGroups = modal.querySelectorAll('[data-selection-group]');
    selectionGroups.forEach(group => {
        // Set initial state
        updateSelectionCards(group);
        // Add event listener for changes (bind once)
        if (!alreadyBound) {
            group.addEventListener('change', () => updateSelectionCards(group));
        }
    });

    const closeBtn = modal.querySelector('#closeDownloadOptionsModalBtn');
    if (closeBtn && !alreadyBound) {
        closeBtn.addEventListener('click', () => closeModal('downloadOptionsModal'));
    }
    const cancelBtn = modal.querySelector('#cancelDownloadBtn');
    if (cancelBtn && !alreadyBound) {
        cancelBtn.addEventListener('click', () => closeModal('downloadOptionsModal'));
    }

    if (!alreadyBound) {
        bindImageZipEvents(modal);
    }

    modal.dataset.bound = 'true';
}

// --- 画像データのダウンロード（モーダルの中で画面を切り替える） ---

function getZipElements(modal) {
    return {
        bodyEl: modal.querySelector('#imageZipBody'),
        footerEl: modal.querySelector('#imageZipFooter')
    };
}

function announce(modal, message) {
    const region = modal.querySelector('#imageZipLiveRegion');
    if (region) region.textContent = message;
}

function resolveZipView(job) {
    if (zipFormRequested || !job) return IMAGE_ZIP_VIEWS.FORM;
    if (job.status === ZIP_JOB_STATUSES.CREATING) return IMAGE_ZIP_VIEWS.CREATING;
    if (job.status === ZIP_JOB_STATUSES.READY) return IMAGE_ZIP_VIEWS.READY;
    if (job.status === ZIP_JOB_STATUSES.EXPIRED) return IMAGE_ZIP_VIEWS.EXPIRED;
    return IMAGE_ZIP_VIEWS.FORM;
}

function updateModalHeader(modal) {
    const isZip = currentView === VIEW_ZIP;
    const titleEl = modal.querySelector('#downloadOptionsModalTitle');
    if (titleEl) titleEl.textContent = isZip ? TITLE_ZIP : TITLE_SELECT;

    const backBtn = modal.querySelector('#downloadZipBackBtn');
    if (backBtn) backBtn.hidden = !isZip;

    const surveyLabelEl = modal.querySelector('#downloadOptionsSurveyLabel');
    if (surveyLabelEl) {
        const info = getSurveyInfo(currentSurvey);
        const label = [info.surveyId, info.surveyName].filter(Boolean).join('｜');
        surveyLabelEl.textContent = label;
        surveyLabelEl.title = label;
        surveyLabelEl.hidden = !label;
    }
}

/**
 * モーダルの中の画面を切り替える。大きさは変えず、本文と下部ボタンだけを入れ替える。
 * @param {HTMLElement} modal
 * @param {'select' | 'zip'} view
 * @param {{focus?: boolean}} [options]
 */
function setModalView(modal, view, { focus = true } = {}) {
    currentView = view;
    const content = modal.querySelector('.download-modal');
    if (content) content.dataset.view = view;
    modal.querySelectorAll('[data-download-view]').forEach((element) => {
        element.hidden = element.dataset.downloadView !== view;
    });
    updateModalHeader(modal);

    if (view === VIEW_ZIP) {
        renderZipView(modal);
    } else {
        renderDownloadOptionsModal();
    }

    if (focus) {
        const target = view === VIEW_ZIP
            ? modal.querySelector('#downloadOptionsModalTitle')
            : modal.querySelector('#downloadImageZipBtn');
        target?.focus();
    }
}

/**
 * 画像データの画面を描き直す。描き直しでフォーカスが外れたときは、同じ役割の要素へ戻す。
 */
function renderZipView(modal) {
    const elements = getZipElements(modal);
    if (!elements.bodyEl || !elements.footerEl) return;

    const zipSection = modal.querySelector('[data-download-view="zip"]');
    const active = document.activeElement;
    const hadFocus = Boolean(zipSection && active && zipSection.contains(active));
    const focusKey = hadFocus ? active.dataset?.focusKey : '';

    // 描き直すと一覧のスクロール位置が先頭に戻るので、覚えておいて戻す
    const listScrollTop = elements.bodyEl.querySelector('.zip-files')?.scrollTop ?? 0;

    const job = getCurrentZipJob();
    const view = resolveZipView(job);
    renderImageZipView(elements, { view, form: zipForm, job, reused: zipReused });

    const list = elements.bodyEl.querySelector('.zip-files');
    if (list && listScrollTop > 0) list.scrollTop = listScrollTop;

    if (hadFocus) {
        const next = focusKey ? zipSection.querySelector(`[data-focus-key="${focusKey}"]:not([disabled])`) : null;
        (next || modal.querySelector('#downloadOptionsModalTitle'))?.focus({ preventScroll: Boolean(next) });
        if (list && listScrollTop > 0) list.scrollTop = listScrollTop;
    }
}

function readPeriodCondition() {
    const isCustom = Boolean(document.getElementById('period_custom')?.checked);
    if (!isCustom) return { type: 'all' };
    const valueOf = (id) => document.getElementById(id)?.value?.trim() || '';
    return {
        type: 'custom',
        startDate: valueOf('download_start_date'),
        startTime: valueOf('download_start_time'),
        endDate: valueOf('download_end_date'),
        endTime: valueOf('download_end_time')
    };
}

function openZipView(modal, { focus = true } = {}) {
    const job = getCurrentZipJob();
    zipFormRequested = false;
    zipReused = false;
    zipForm = createZipFormState(job);
    setModalView(modal, VIEW_ZIP, { focus });
}

function handleImageCardClick(modal) {
    const imageState = currentOptionStates?.image;
    if (!currentSurvey || !imageState?.isAvailable) {
        // 利用できないときは次の画面へ進まず、理由を出す
        imageUnavailableNoticeVisible = true;
        updateDownloadButtonState(modal);
        return;
    }
    imageUnavailableNoticeVisible = false;
    openZipView(modal);
}

function handleCreateZip(modal) {
    if (!currentSurvey || !hasSelectedKind(zipForm)) return;
    const info = getSurveyInfo(currentSurvey);
    const conditions = {
        period: readPeriodCondition(),
        kinds: { ...zipForm.kinds },
        includeTest: zipForm.includeTest
    };
    requestedSurveys.set(info.surveyId, currentSurvey);
    zipFormRequested = false;
    zipReused = false;
    const { reused } = requestImageZip(info, conditions);
    zipReused = reused;
    renderZipView(modal);
    announce(modal, reused
        ? '同じ条件の依頼があるため、その状態を表示しています。'
        : 'ZIPの作成を受け付けました。');
}

async function handleZipAction(modal, action, trigger) {
    const surveyId = currentSurvey?.id ? String(currentSurvey.id) : '';
    switch (action) {
        case 'cancel':
            setModalView(modal, VIEW_SELECT);
            break;
        case 'close':
            closeModal(MODAL_ID);
            break;
        case 'create':
            handleCreateZip(modal);
            break;
        case 'toggle-test':
            zipForm.includeTest = !zipForm.includeTest;
            syncImageZipForm(getZipElements(modal), zipForm);
            break;
        case 'edit-conditions':
            zipFormRequested = true;
            zipReused = false;
            renderZipView(modal);
            modal.querySelector('#downloadOptionsModalTitle')?.focus();
            break;
        case 'download': {
            if (!surveyId) break;
            const result = await downloadImageZipFile(surveyId, Number(trigger.dataset.fileNo));
            if (result.ok) {
                announce(modal, 'ZIPを取得しました。');
            } else if (result.reason === 'failed') {
                announce(modal, '取得に失敗しました。再作成してください。');
            }
            break;
        }
        case 'download-all': {
            if (!surveyId) break;
            const result = await downloadAllImageZipFiles(surveyId);
            if (result.failedCount > 0) {
                announce(modal, `${result.downloadedCount} 本を取得しました。${result.failedCount} 本は取得に失敗しました。再作成してください。`);
            } else if (result.downloadedCount > 0) {
                announce(modal, `${result.downloadedCount} 本のZIPを取得しました。`);
            }
            break;
        }
        case 'recreate':
            if (!surveyId) break;
            zipReused = false;
            requestedSurveys.set(surveyId, currentSurvey);
            recreateFailedImageZipFiles(surveyId);
            announce(modal, '失敗したZIPの再作成を受け付けました。');
            break;
        case 'recreate-all':
            if (!surveyId) break;
            zipReused = false;
            zipFormRequested = false;
            requestedSurveys.set(surveyId, currentSurvey);
            recreateImageZip(surveyId);
            announce(modal, 'ZIPの作成を受け付けました。');
            break;
        default:
            break;
    }
}

function bindImageZipEvents(modal) {
    const imageButton = modal.querySelector('#downloadImageZipBtn');
    if (imageButton) {
        imageButton.addEventListener('click', () => handleImageCardClick(modal));
    }

    const backBtn = modal.querySelector('#downloadZipBackBtn');
    if (backBtn) {
        backBtn.addEventListener('click', () => setModalView(modal, VIEW_SELECT));
    }

    const zipSection = modal.querySelector('[data-download-view="zip"]');
    if (!zipSection) return;

    // 進み具合のバーなど、画面の中の部品のアニメーション終了を外へ伝えない。
    // closeModal は最初に届いた transitionend 1 回でモーダルを取り除くかを決めるため、
    // 作成中に閉じるとバーの分が先に届き、閉じたモーダルが DOM に残ってしまう
    zipSection.addEventListener('transitionend', (event) => event.stopPropagation());

    zipSection.addEventListener('click', (event) => {
        const trigger = event.target.closest('[data-zip-action]');
        if (!trigger || trigger.disabled || !zipSection.contains(trigger)) return;
        handleZipAction(modal, trigger.dataset.zipAction, trigger);
    });

    zipSection.addEventListener('change', (event) => {
        const input = event.target;
        if (!input.classList?.contains('zip-kind__input')) return;
        zipForm.kinds[input.value] = input.checked;
        syncImageZipForm(getZipElements(modal), zipForm);
    });
}

function notifyZipCompleted(surveyId) {
    const survey = requestedSurveys.get(surveyId);
    showToast(`画像データのZIP作成が完了しました（${surveyId}）`, 'success', ZIP_COMPLETED_TOAST_MS, {
        action: {
            label: '結果を見る',
            onClick: () => {
                if (survey) openDownloadModal(survey, { view: 'imageZip' });
            }
        }
    });
}

// ZIP の状態の変化を受け取る。モーダルを閉じていても（DOM がなくても）完了は知らせる
subscribeImageZip((event) => {
    const modal = document.getElementById(MODAL_ID);
    const isShowingSurvey = Boolean(
        modal
        && modal.dataset.state === 'open'
        && currentSurvey
        && String(currentSurvey.id) === event.surveyId
    );
    const isShowingZip = isShowingSurvey && currentView === VIEW_ZIP;

    if (isShowingZip && event.type === 'progress') {
        // 進み具合は、出ている数字とバーだけを書き換える（条件を選んでいる最中は何もしない）
        if (!zipFormRequested && !updateImageZipProgress(getZipElements(modal).bodyEl, event.job)) {
            renderZipView(modal);
        }
    } else if (isShowingZip) {
        // 「再利用した」の案内は、再利用して開いたその状態のあいだだけ出す
        if (event.type === 'completed' || event.type === 'expired') zipReused = false;
        renderZipView(modal);
        if (event.type === 'completed') announce(modal, 'ZIPの作成が完了しました。');
        if (event.type === 'expired') announce(modal, 'ZIPは削除されました。');
    } else if (isShowingSurvey && event.type !== 'progress') {
        renderDownloadOptionsModal();
    }

    // 結果の画面をいま見ている場合は、画面の切り替わりで分かるのでお知らせは出さない
    const isWatchingResult = isShowingZip && !zipFormRequested;
    if (event.type === 'completed' && !isWatchingResult) {
        notifyZipCompleted(event.surveyId);
    }
});

function handleDownloadFormChange(event) {
    const periodCustomRadio = document.getElementById('period_custom');
    const customPeriodInputs = document.getElementById('customPeriodInputs');
    if (!periodCustomRadio || !customPeriodInputs) {
        return;
    }

    // Only handle the logic for showing/hiding the custom period inputs
    if (event.target.name === 'download_period') {
        if (periodCustomRadio.checked) {
            customPeriodInputs.classList.remove('hidden');
            initializeDatepickers(); // Re-initialize datepickers if needed
        } else {
            customPeriodInputs.classList.add('hidden');
        }
    }
}

/**
 * Initializes or re-initializes the date pickers for the modal.
 */
function initializeDatepickers() {
    const startInput = document.getElementById('download_start_date');
    const endInput = document.getElementById('download_end_date');
    const startTimeInput = document.getElementById('download_start_time');
    const endTimeInput = document.getElementById('download_end_time');

    const startDefault = currentSurveyPeriod.startDefaultDate || currentSurveyPeriod.startDate;
    const endDefault = currentSurveyPeriod.endDefaultDate || currentSurveyPeriod.endDate || currentSurveyPeriod.startDate;

    if (startTimeInput) startTimeInput.value = DEFAULT_START_TIME;
    if (endTimeInput) endTimeInput.value = DEFAULT_END_TIME;

    let endDatePicker;
    let startDatePicker;

    if (startInput) {
        startDatePicker = flatpickr(startInput, {
            dateFormat: 'Y-m-d',
            minDate: currentSurveyPeriod.startDate || null,
            maxDate: endDefault || null,
            defaultDate: startDefault,
            onChange(selectedDates) {
                if (selectedDates[0] && endDatePicker) {
                    endDatePicker.set('minDate', selectedDates[0]);
                }
            }
        });
    }

    if (endInput) {
        endDatePicker = flatpickr(endInput, {
            dateFormat: 'Y-m-d',
            minDate: currentSurveyPeriod.startDate || null,
            maxDate: endDefault || null,
            defaultDate: endDefault,
            onChange(selectedDates) {
                if (selectedDates[0] && startDatePicker) {
                    startDatePicker.set('maxDate', selectedDates[0]);
                }
            }
        });
    }
}

/**
 * Opens the download options modal and renders availability/reasons based on survey data.
 * @param {object | null} survey Survey object.
 * @param {{view?: 'imageZip'}} [options] `view: 'imageZip'` を渡すと、画像データの画面で開く。
 */
export async function openDownloadModal(survey, options = {}) {
    // すでに開いているとき（完了のお知らせの「結果を見る」など）は開き直さない。
    // 開く処理を重ねると、背面のスクロール停止が 1 回分残るため
    const existingModal = document.getElementById(MODAL_ID);
    const isAlreadyOpen = existingModal?.dataset.state === 'open';
    if (existingModal && !isAlreadyOpen) {
        // 閉じる途中（または閉じたまま残った）モーダルは使い回さない。使い回すと、閉じるときに仕掛けた
        // 「消えるアニメーションのあとで取り除く」処理が、開き直したモーダルを取り除いてしまう
        existingModal.remove();
    }
    if (!isAlreadyOpen) {
        await handleOpenModal('downloadOptionsModal', resolveDashboardAssetPath('modals/downloadOptionsModal.html'));
    }

    currentSurvey = survey || null;
    currentView = VIEW_SELECT;
    zipFormRequested = false;
    zipReused = false;
    zipForm = createZipFormState(null);
    imageUnavailableNoticeVisible = false;

    // Set checked states before initializing
    const periodAllRadio = document.getElementById('period_all');
    if (periodAllRadio) periodAllRadio.checked = true;

    const defaultAnswerRadio = document.getElementById('download_answer');
    if (defaultAnswerRadio) defaultAnswerRadio.checked = true;

    // Hide custom period inputs initially
    const customPeriodInputsEl = document.getElementById('customPeriodInputs');
    if (customPeriodInputsEl) customPeriodInputsEl.classList.add('hidden');

    // Store survey period for date pickers
    currentSurveyPeriod = {
        startDate: currentSurvey?.periodStart || '',
        endDate: currentSurvey?.periodEnd || '',
        startDefaultDate: currentSurvey?.periodStart || '',
        endDefaultDate: currentSurvey?.periodEnd || currentSurvey?.periodStart || ''
    };

    // Initialize all modal components, including selection cards and datepickers
    initializeDownloadOptionsModal();

    const modal = document.getElementById(MODAL_ID);
    if (!modal) return;
    setModalView(modal, VIEW_SELECT, { focus: false });

    if (options.view === 'imageZip' && currentOptionStates?.image?.isAvailable) {
        openZipView(modal);
    }
}
