/**
 * survey-answer.js
 * アンケート回答画面のフロントエンドロジック
 */

import { resolveDashboardDataPath } from './utils.js';
import { normalizeQuestion } from './services/answerQuestion.js';
import { canAnswerAgain, openAnswerCarryover, sameAnswer } from './services/answerCarryover.js';
import { setupCarryoverForm } from './ui/answerCarryover.js';
import {
    LANGUAGE_LABELS,
    formatMessage,
    normalizeLocale,
    resolveLocalizedValue
} from './services/i18n/messages.js';

// --- 状態管理 ---
const state = {
    surveyId: null,
    surveyData: null,
    carryover: null,
    carryoverForm: null,
    answers: {},
    draftExists: false,
    sessionId: `session_${Date.now()}`,
    isSubmitting: false,
    pendingImageReads: 0,
    idleTimer: null,
    isIdle: false,
    currentLanguage: '',
    hasUnsavedChanges: false,
};

// --- 手書き設問（handwriting_space）の共有状態 ---
const HW_HISTORY_LIMIT = 20; // undo履歴の上限（ImageData の無制限保持を防ぐ）
const handwritingControllers = new Map(); // questionId -> controller（描画中の排他・復元委譲・リサイズ通知）
let hwGlobalHandlersBound = false;

function bindHandwritingGlobalHandlers() {
    if (hwGlobalHandlersBound) return;
    hwGlobalHandlersBound = true;

    // ポップオーバーは外側タップ・Escape で閉じる
    document.addEventListener('click', (e) => {
        handwritingControllers.forEach((controller) => controller.closePopovers(e.target));
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        handwritingControllers.forEach((controller) => controller.closePopovers(null, { restoreFocus: true }));
    });

    // 幅が変わったときだけ再スケール（モバイルのURLバー由来の高さ変化には反応させない）
    let resizeTimer = null;
    const onResize = () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            handwritingControllers.forEach((controller) => controller.handleResize());
        }, 200);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
}

// --- DOM要素 ---
let DOMElements = {}; // DOM要素の参照を保持するオブジェクト

function initializeDOMElements() {
    DOMElements = {
        loadingIndicator: document.getElementById('loading-indicator'),
        header: document.getElementById('survey-page-header'),
        headerText: document.getElementById('survey-header-text'),
        languageSelect: document.getElementById('language-select'),
        mainContent: document.getElementById('main-content'),
        errorContainer: document.getElementById('error-container'),
        surveyForm: document.getElementById('survey-form'),
        bizcardManualButton: document.getElementById('bizcard-manual-button'),
        bizcardCameraButton: document.getElementById('bizcard-camera-button'),
        submitSurveyButton: document.getElementById('submit-survey-button'),
        bizcardUploadModal: document.getElementById('bizcard-upload-modal'),
        manualInputModal: document.getElementById('manual-input-modal'),
        leaveConfirmModal: document.getElementById('leave-confirm-modal'),
        draftRestoreModal: document.getElementById('draft-restore-modal'),
        contactRequiredModal: document.getElementById('contact-required-modal'),
        toastNotification: document.getElementById('toast-notification'),
        toastMessage: document.getElementById('toast-message'),
        submittingModal: document.getElementById('submitting-modal'),
        submittingProgressBar: document.getElementById('submitting-progress-bar'),
        submittingPercentage: document.getElementById('submitting-percentage'),
        submittingText: document.getElementById('submitting-text'),

        // --- カラーピッカーテスト機能用要素 ---
        surveyMainWrapper: document.getElementById('survey-main-wrapper'),
    };
}

function getCurrentLocale() {
    return normalizeLocale(
        state.currentLanguage
        || state.surveyData?.defaultAnswerLocale
        || state.surveyData?.editorLanguage
        || 'ja'
    );
}

function t(path, params = {}) {
    return formatMessage(getCurrentLocale(), path, params);
}

function resolveSurveyText(value) {
    return resolveLocalizedValue(value, getCurrentLocale());
}

function isLocalizedTextObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const keys = Object.keys(value);
    if (!keys.length) {
        return false;
    }
    return keys.some((key) => Object.prototype.hasOwnProperty.call(LANGUAGE_LABELS, normalizeLocale(key))
        && typeof value[key] === 'string');
}

function collectLocalizedLocales(value, bucket) {
    if (!isLocalizedTextObject(value)) {
        return;
    }
    Object.keys(value).forEach((locale) => {
        const normalized = normalizeLocale(locale);
        if (Object.prototype.hasOwnProperty.call(LANGUAGE_LABELS, normalized)) {
            bucket.add(normalized);
        }
    });
}

function getSurveyAvailableLocales() {
    const locales = new Set(['ja']);
    const append = (locale) => {
        const normalized = normalizeLocale(locale);
        if (Object.prototype.hasOwnProperty.call(LANGUAGE_LABELS, normalized)) {
            locales.add(normalized);
        }
    };

    (state.surveyData?.settings?.supportedLocales || []).forEach(append);
    (state.surveyData?.activeLanguages || []).forEach(append);
    (state.surveyData?.languages || []).forEach(append);

    collectLocalizedLocales(state.surveyData?.displayTitle, locales);
    collectLocalizedLocales(state.surveyData?.description, locales);

    (state.surveyData?.questions || []).forEach((question) => {
        collectLocalizedLocales(question?.text, locales);
        (question?.options || []).forEach((option) => collectLocalizedLocales(option?.text, locales));
        (question?.rows || []).forEach((row) => collectLocalizedLocales(row?.text, locales));
        (question?.columns || []).forEach((column) => collectLocalizedLocales(column?.text, locales));
    });

    return [...locales];
}

function inferAvailableLanguages() {
    const candidates = [];
    const append = (locale) => {
        const normalized = normalizeLocale(locale);
        if (normalized && !candidates.includes(normalized)) {
            candidates.push(normalized);
        }
    };

    getSurveyAvailableLocales().forEach(append);

    return candidates;
}

function applyStaticTranslations() {
    document.documentElement.lang = getCurrentLocale();

    const submitLabel = DOMElements.submitSurveyButton?.querySelector('span:last-child');
    if (submitLabel) {
        submitLabel.textContent = t('surveyAnswer.submitButton');
    }

    updateBizcardButtonState();

    if (DOMElements.bizcardManualButton) {
        DOMElements.bizcardManualButton.textContent = t('surveyAnswer.bizcardManualButton');
    }

    if (DOMElements.submittingText) {
        DOMElements.submittingText.textContent = t('surveyAnswer.submitting');
    }

    // 名刺プレビューエリアの固定ラベル（HTML直書き分）
    const setText = (id, key) => {
        const el = document.getElementById(id);
        if (el) el.textContent = t(key);
    };
    setText('bizcard-preview-header-label', 'surveyAnswer.capturedBizcardHeader');
    setText('bizcard-preview-front-label', 'surveyAnswer.front');
    setText('bizcard-preview-back-label', 'surveyAnswer.back');
    setText('bizcard-preview-front-empty', 'surveyAnswer.addFrontSide');
    setText('bizcard-preview-back-empty', 'surveyAnswer.addBackSide');
    updateBizcardPreview();
}

// --- 初期化 ---
document.addEventListener('DOMContentLoaded', async () => {
    try {
        initializeDOMElements(); // DOMElements の初期化をここで行う
        showLoading(true); // 初期化後にローディングを表示
        initializeParams();
        await loadSurveyData();
        if (state.isPreviewMode) {
            renderSurvey();
            if (DOMElements.submitSurveyButton) {
                DOMElements.submitSurveyButton.addEventListener('click', handleSubmit);
            }
            if (DOMElements.bizcardCameraButton) {
                DOMElements.bizcardCameraButton.addEventListener('click', () => showToast(t('surveyAnswer.previewFeatureDisabled')));
            }
            if (DOMElements.bizcardManualButton) {
                // プレビューでもバリデーション動作を確認できるよう手入力モーダルは有効化
                DOMElements.bizcardManualButton.addEventListener('click', openManualInputModal);
            }
        } else if (state.surveyData.mockAnswerCarryover) {
            // 試用では通常のドラフト・回答履歴を作成しない。
            document.body.classList.add('carryover-trial');
            DOMElements.surveyForm.autocomplete = 'off';
            DOMElements.surveyForm.addEventListener('submit', event => event.preventDefault());
            setupEventListeners();
            renderSurvey();
            initCarryover();
            disablePullToRefresh();
        } else {
            setupEventListeners();
            await checkForDraft();
            renderSurvey();
            initCarryover();
            startAutoSaveTimer();
            setupLeaveConfirmation();
            // setupHeaderScrollBehavior();
            disablePullToRefresh();
            history.pushState(null, '', location.href); // <-- Add this line
        }

        // テキストエリアの自動リサイズ
        DOMElements.surveyForm.addEventListener('input', (e) => {
            if (e.target.tagName.toLowerCase() === 'textarea') {
                autoResizeTextarea(e.target);
            }
        });
    } catch (error) {
        console.error('初期化エラー:', error);
        displayError(error.message || t('surveyAnswer.loadingFailed'));
    } finally {
        showLoading(false);
    }
});

// --- 初期化ヘルパー関数 ---

function initCarryover() {
    if (!state.carryover) return;
    state.carryoverForm = setupCarryoverForm({
        store: state.carryover,
        form: DOMElements.surveyForm,
        surveyId: state.surveyId,
        answers: state.answers,
        trial: Boolean(state.surveyData.mockAnswerCarryover),
    });
}

function initializeParams() {
    const params = new URLSearchParams(window.location.search);
    state.isPreviewMode = params.get('preview') === '1';
    state.surveyId = params.get('surveyId') || (state.isPreviewMode ? '__preview__' : null);
    if (!state.surveyId) {
        throw new Error(formatMessage('ja', 'surveyAnswer.missingSurveyId'));
    }
    state.currentLanguage = normalizeLocale(params.get('answerLocale') || '');
}

async function loadSurveyData() {
    if (state.isPreviewMode) {
        const previewJson = localStorage.getItem('surveyPreviewData');
        if (!previewJson) {
            throw new Error('プレビューデータが見つかりません。');
        }
        state.surveyData = JSON.parse(previewJson);
    } else {
        const dataPath = resolveDashboardDataPath(`surveys/${state.surveyId}.json`);
        const response = await fetch(dataPath);
        if (!response.ok) {
            throw new Error(formatMessage('ja', 'surveyAnswer.surveyNotFound', { surveyId: state.surveyId }));
        }
        state.surveyData = await response.json();
        // 完了画面と同じ、型や選択肢を正規化する前の定義を照合する。
        const store = openAnswerCarryover(state.surveyId, state.surveyData);
        if (store.definitions.size || state.surveyData.mockAnswerCarryover) {
            state.carryover = store;
            // 初回の描画前だけ読み込む。下書きや入力途中の回答は後から上書きしない。
            state.answers = { ...Object.fromEntries(store.values), ...state.answers };
        }
    }

    // データ構造の正規化
    const rawQuestions = state.surveyData.questions || state.surveyData.details || [];
    state.surveyData.questions = rawQuestions.map((q, index) => normalizeQuestion(q, index));

    // プレミアム機能のチェックとUIの更新
    // NOTE: Temporarily calling this always for testing
    if (!state.currentLanguage) {
        state.currentLanguage = normalizeLocale(
            state.surveyData?.defaultAnswerLocale
            || state.surveyData?.editorLanguage
            || 'ja'
        );
    }
    setupPremiumFeatures();
}

function setupEventListeners() {
    DOMElements.surveyForm.addEventListener('click', (e) => {
        const header = e.target.closest('.accordion-header');
        if (!header) return;

        const fieldset = header.closest('.survey-question-card');
        if (!fieldset) return;

        const body = fieldset.querySelector('.accordion-body');
        const icon = header.querySelector('.accordion-icon');

        if (!body || !icon) return;

        const currentState = header.dataset.state;

        if (currentState === 'open') {
            body.classList.add('hidden');
            icon.textContent = 'expand_more';
            header.dataset.state = 'closed';
        } else {
            body.classList.remove('hidden');
            icon.textContent = 'expand_less';
            header.dataset.state = 'open';
        }
    });

    // 他の必須ボタンもガード
    if (DOMElements.submitSurveyButton) {
        DOMElements.submitSurveyButton.addEventListener('click', handleSubmit);
    }
    if (state.surveyData.mockAnswerCarryover) {
        // 試用中は名刺撮影・実情報の入力を既存のプレビュー案内に置き替える。
        const explainPreview = () => showToast(t('surveyAnswer.previewFeatureDisabled'));
        DOMElements.bizcardCameraButton?.addEventListener('click', explainPreview);
        DOMElements.bizcardManualButton?.addEventListener('click', explainPreview);
        return;
    }
    const isPreview = new URLSearchParams(window.location.search).get('preview') === '1';
    if (DOMElements.bizcardCameraButton) {
        DOMElements.bizcardCameraButton.addEventListener('click', () => {
            if (isPreview) { showToast(t('surveyAnswer.previewFeatureDisabled')); return; }
            startBizcardUploadFlow();
        });
    }
    initBizcardPreviewListeners();
    if (DOMElements.bizcardManualButton) {
        DOMElements.bizcardManualButton.addEventListener('click', openManualInputModal);
    }
}

// 「名刺が手元に無い方」モーダル（基本情報の手入力）
function openManualInputModal() {
            const formId = 'manual-bizcard-form';
            const body = `
            <form id="${formId}" class="space-y-4">
                <div class="grid grid-cols-2 gap-4">
                    <div>
                        <label for="manual-last-name" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.lastName')}</label>
                        <input type="text" id="manual-last-name" name="lastName" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                    </div>
                    <div>
                        <label for="manual-first-name" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.firstName')}</label>
                        <input type="text" id="manual-first-name" name="firstName" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                    </div>
                </div>
                <div>
                    <label for="manual-email" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.email')}</label>
                    <input type="email" id="manual-email" name="email" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-company" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.company')}</label>
                    <input type="text" id="manual-company" name="company" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-department" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.department')}</label>
                    <input type="text" id="manual-department" name="department" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-title" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.jobTitle')}</label>
                    <input type="text" id="manual-title" name="title" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-phone" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.phone')}</label>
                    <input type="tel" id="manual-phone" name="phone" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-mobile" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.mobile')}</label>
                    <input type="tel" id="manual-mobile" name="mobile" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-fax" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.fax')}</label>
                    <input type="tel" id="manual-fax" name="fax" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-postal-code" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.postalCode')}</label>
                    <input type="text" id="manual-postal-code" name="postalCode" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-address" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.address')}</label>
                    <input type="text" id="manual-address" name="address" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-building" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.building')}</label>
                    <input type="text" id="manual-building" name="building" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
                <div>
                    <label for="manual-url" class="block text-sm font-medium text-on-surface-variant">${t('surveyAnswer.manualInput.url')}</label>
                    <input type="url" id="manual-url" name="url" class="mt-1 block w-full rounded-md border-gray-300 shadow-sm">
                </div>
            </form>
        `;
            showModal(DOMElements.manualInputModal, t('surveyAnswer.manualInput.title'), body, {
                onSave: () => {
                    const form = document.getElementById(formId);
                    const formData = new FormData(form);
                    const manualInfo = {};
                    formData.forEach((value, key) => manualInfo[key] = value);

                    // 姓と名を結合してnameフィールドを作成
                    if (manualInfo.lastName || manualInfo.firstName) {
                        manualInfo.name = `${manualInfo.lastName || ''} ${manualInfo.firstName || ''}`.trim();
                    }

                    // 確認用のHTMLを生成
                    const confirmationBody = `
                        <div class="space-y-2 text-sm text-on-surface-variant">
                            ${Object.entries({
                                [t('surveyAnswer.manualInput.fullName')]: manualInfo.name,
                                [t('surveyAnswer.manualInput.email')]: manualInfo.email,
                                [t('surveyAnswer.manualInput.company')]: manualInfo.company,
                                [t('surveyAnswer.manualInput.department')]: manualInfo.department,
                                [t('surveyAnswer.manualInput.jobTitle')]: manualInfo.title,
                                [t('surveyAnswer.manualInput.phone')]: manualInfo.phone,
                                [t('surveyAnswer.manualInput.mobile')]: manualInfo.mobile,
                                [t('surveyAnswer.manualInput.fax')]: manualInfo.fax,
                                [t('surveyAnswer.manualInput.postalCode')]: manualInfo.postalCode,
                                [t('surveyAnswer.manualInput.address')]: manualInfo.address,
                                [t('surveyAnswer.manualInput.building')]: manualInfo.building,
                                [t('surveyAnswer.manualInput.url')]: manualInfo.url
                            }).map(([label, value]) => `<p><span class="font-semibold text-on-surface">${label}:</span> ${value || ''}</p>`).join('')}
                        </div>
                        <p class="mt-6 text-on-surface">${t('surveyAnswer.manualInput.confirmBody')}</p>
                    `;

                    // 既存の手入力モーダルを一旦隠す
                    DOMElements.manualInputModal.style.display = 'none';

                    // 確認モーダルを表示
                    showModal(DOMElements.leaveConfirmModal, t('surveyAnswer.manualInput.confirmTitle'), confirmationBody, {
                        saveText: t('surveyAnswer.modalSave'),
                        cancelText: t('surveyAnswer.manualInput.fix'),
                        onSave: () => {
                            // 元の保存処理
                            state.answers.manualBizcardInfo = manualInfo;
                            state.hasUnsavedChanges = true;
                            showToast(t('surveyAnswer.manualInput.saved'));
                            console.log('Manual bizcard info saved:', manualInfo);
                            DOMElements.leaveConfirmModal.style.display = 'none';
                        },
                        onCancel: () => {
                            // 手入力モーダルを再表示
                            DOMElements.leaveConfirmModal.style.display = 'none';
                            DOMElements.manualInputModal.style.display = 'flex';
                        }
                    });
                }
            });
}

// ... (他の関数の間)

/**
 * テキストエリアの高さを内容に応じて自動調整する
 * @param {HTMLTextAreaElement} element - 対象のテキストエリア
 */
function autoResizeTextarea(element) {
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
}

// --- 名刺アップロードフロー ---
// 表裏サムネイル共通の固定枠。画像サイズに関わらず枠が先にあり、画像は枠内に収める
const BIZCARD_FRAME_CLASS = 'w-full h-36 sm:h-48 bg-gray-100 rounded-md border border-gray-200 flex items-center justify-center overflow-hidden';

// ボタン状態更新関数を追加
function updateBizcardButtonState() {
    if (!DOMElements.bizcardCameraButton) return;
    const hasImages = state.answers.bizcardImages &&
                      (state.answers.bizcardImages.front || state.answers.bizcardImages.back);
    const textSpan = DOMElements.bizcardCameraButton.querySelector('span:nth-child(2)');
    if (textSpan) {
        textSpan.textContent = hasImages ? t('surveyAnswer.bizcardChangeButton') : t('surveyAnswer.bizcardCameraButton');
    }
    if (hasImages) {
        DOMElements.bizcardCameraButton.disabled = false;
        DOMElements.bizcardCameraButton.classList.remove('bg-gray-100', 'text-gray-400', 'cursor-not-allowed');
        DOMElements.bizcardCameraButton.classList.add('bg-blue-100', 'text-blue-800', 'hover:bg-blue-200');
    } else {
        DOMElements.bizcardCameraButton.disabled = false;
        DOMElements.bizcardCameraButton.classList.remove('bg-gray-100', 'text-gray-400', 'cursor-not-allowed');
        DOMElements.bizcardCameraButton.classList.add('bg-blue-100', 'text-blue-800', 'hover:bg-blue-200');
    }
}

// 名刺プレビューの開閉状態
let bizcardPreviewCollapsed = false;

function applyBizcardPreviewCollapsed() {
    const body = document.getElementById('bizcard-preview-body');
    const chevron = document.getElementById('bizcard-preview-chevron');
    if (body) body.classList.toggle('hidden', bizcardPreviewCollapsed);
    if (chevron) chevron.textContent = bizcardPreviewCollapsed ? 'expand_more' : 'expand_less';
}

// 名刺プレビューエリアを更新する
function updateBizcardPreview() {
    const previewArea = document.getElementById('bizcard-preview-area');
    const frontImg = document.getElementById('bizcard-preview-front');
    const frontEmpty = document.getElementById('bizcard-preview-front-empty');
    const backImg = document.getElementById('bizcard-preview-back');
    const backEmpty = document.getElementById('bizcard-preview-back-empty');
    if (!previewArea || !frontImg || !frontEmpty || !backImg || !backEmpty) return;

    const images = state.answers.bizcardImages;
    const hasFront = !!(images && images.front);
    const hasBack = !!(images && images.back);

    if (!hasFront && !hasBack) {
        previewArea.classList.add('hidden');
        return;
    }

    previewArea.classList.remove('hidden');

    // 表面
    if (hasFront) {
        frontImg.src = images.front;
        frontImg.classList.remove('hidden');
        frontEmpty.classList.add('hidden');
    } else {
        frontImg.classList.add('hidden');
        frontImg.removeAttribute('src');
        frontEmpty.classList.remove('hidden');
    }

    // 裏面
    if (hasBack) {
        backImg.src = images.back;
        backImg.classList.remove('hidden');
        backEmpty.classList.add('hidden');
    } else {
        backImg.classList.add('hidden');
        backImg.removeAttribute('src');
        backEmpty.classList.remove('hidden');
    }

    const summaryEl = document.getElementById('bizcard-preview-summary');
    if (summaryEl) {
        summaryEl.textContent = (hasFront && hasBack) ? t('surveyAnswer.previewSummaryBoth')
            : hasFront ? t('surveyAnswer.previewSummaryFront') : t('surveyAnswer.previewSummaryBack');
    }
    applyBizcardPreviewCollapsed();
}

// プレビューエリアのイベントリスナーを初期化する（一度だけ呼ぶ）
function initBizcardPreviewListeners() {
    // 撮影済み名刺ヘッダーで開閉（閉じるとフッターが縮み、上の設問に戻りやすい）
    const previewToggle = document.getElementById('bizcard-preview-toggle');
    if (previewToggle) previewToggle.addEventListener('click', () => {
        bizcardPreviewCollapsed = !bizcardPreviewCollapsed;
        applyBizcardPreviewCollapsed();
    });

    const frontImg = document.getElementById('bizcard-preview-front');
    const frontEmpty = document.getElementById('bizcard-preview-front-empty');
    const backImg = document.getElementById('bizcard-preview-back');
    const backEmpty = document.getElementById('bizcard-preview-back-empty');

    // コンテナクリック → 拡大表示
    const frontContainer = document.getElementById('bizcard-preview-front-container');
    const backContainer = document.getElementById('bizcard-preview-back-container');
    if (frontContainer) frontContainer.addEventListener('click', () => {
        if (frontImg && !frontImg.classList.contains('hidden') && frontImg.src) openMagnifyModal(frontImg.src);
    });
    if (backContainer) backContainer.addEventListener('click', () => {
        if (backImg && !backImg.classList.contains('hidden') && backImg.src) openMagnifyModal(backImg.src);
    });

    // 表面/裏面の「追加」クリック → 該当面の撮影フローを起動
    if (frontEmpty) frontEmpty.addEventListener('click', (e) => {
        e.stopPropagation();
        startBizcardUploadFlow('front');
    });
    if (backEmpty) backEmpty.addEventListener('click', (e) => {
        e.stopPropagation();
        startBizcardUploadFlow('back');
    });
}

let bizcardImages = { front: null, back: null };

// targetSide: 'front' | 'back' | null
// nullの場合は通常の初回フロー（表面から開始）
function startBizcardUploadFlow(targetSide = null) {
    let localImages = { front: null, back: null };
    let currentSide = null; // New variable to track current side
    let isEditingSide = !!targetSide; // 特定の面だけを再撮影しているかのフラグ

    // 既存画像があればローカルにコピー
    if (state.answers.bizcardImages && (state.answers.bizcardImages.front || state.answers.bizcardImages.back)) {
        localImages = { ...state.answers.bizcardImages };
    }
    
    // Create a single hidden file input element and reuse it
    const hiddenFileInput = document.createElement('input');
    hiddenFileInput.type = 'file';
    hiddenFileInput.accept = 'image/*';
    hiddenFileInput.style.display = 'none'; // Hide it
    document.body.appendChild(hiddenFileInput); // Add to DOM once

    // Set onchange listener ONCE for hiddenFileInput
    hiddenFileInput.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) {
            return;
        }
        const reader = new FileReader();
        reader.onload = (event) => {
            localImages[currentSide] = event.target.result;
            if (currentSide === 'front') showFrontPreview();
            else showBackPreview();
        };
        reader.onerror = (error) => {
            console.error(`FileReader error for side: ${currentSide}`, error);
        };
        reader.readAsDataURL(file);
    };

    const triggerFileInput = (useCamera, side, isEdit = false) => {
        currentSide = side; 
        isEditingSide = isEdit;
        if (useCamera) {
            hiddenFileInput.setAttribute('capture', 'environment');
        } else {
            hiddenFileInput.removeAttribute('capture');
        }
        hiddenFileInput.click(); 
    };

    const showChoice = (side = 'front', isEdit = false) => {
        const titleText = isEdit ? t('surveyAnswer.bizcard.retakeTitle') : t('surveyAnswer.bizcard.captureTitle');
        const descriptionText = isEdit ? t('surveyAnswer.bizcard.chooseRetakeMethod') : t('surveyAnswer.bizcard.chooseMethod');
        
        let stepIndicatorHTML = '';
        if (!isEdit) {
            stepIndicatorHTML = `
                <!-- ステップインジケーター -->
                <div class="flex items-center justify-center mb-4">
                    <span class="w-8 h-8 rounded-full bg-primary text-white flex items-center justify-center">1</span>
                    <span class="flex-auto border-t-2 border-gray-200 mx-2"></span>
                    <span class="w-8 h-8 rounded-full bg-gray-200 text-gray-500 flex items-center justify-center">2</span>
                    <span class="flex-auto border-t-2 border-gray-200 mx-2"></span>
                    <span class="w-8 h-8 rounded-full bg-gray-200 text-gray-500 flex items-center justify-center">3</span>
                </div>
            `;
        }

        const body = `
            ${stepIndicatorHTML}
            <p class="text-center text-sm text-gray-600 mb-6">${descriptionText}</p>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <!-- ストレージから選択カード -->
                <div id="upload-storage" class="p-6 border rounded-lg text-center cursor-pointer hover:bg-gray-50 hover:border-primary transition-all">
                    <span class="material-icons text-4xl text-primary">folder_open</span>
                    <h3 class="font-semibold mt-2">${t('surveyAnswer.bizcard.fromStorage')}</h3>
                    <p class="text-xs text-gray-500 mt-1">${t('surveyAnswer.bizcard.fromStorageDesc')}</p>
                </div>
                <!-- カメラで撮影カード -->
                <div id="upload-camera" class="p-6 border rounded-lg text-center cursor-pointer hover:bg-gray-50 hover:border-primary transition-all">
                    <span class="material-icons text-4xl text-primary">photo_camera</span>
                    <h3 class="font-semibold mt-2">${t('surveyAnswer.bizcard.useCamera')}</h3>
                    <p class="text-xs text-gray-500 mt-1">${t('surveyAnswer.bizcard.useCameraDesc')}</p>
                </div>
            </div>
        `;
        showModal(DOMElements.bizcardUploadModal, titleText, body, { 
            cancelText: isEdit ? t('surveyAnswer.bizcard.backButton') : t('surveyAnswer.bizcard.closeButton'),
            onCancel: isEdit ? showBizcardEditModal : undefined
        });

        document.getElementById('upload-storage').addEventListener('click', () => triggerFileInput(false, side, isEdit));
        document.getElementById('upload-camera').addEventListener('click', () => triggerFileInput(true, side, isEdit));
    };

    const showFrontPreview = () => {
        if (isEditingSide) {
            const body = `
                <p class="text-center text-sm text-gray-600 mb-4">${t('surveyAnswer.bizcard.frontPreview')}</p>
                <div class="bg-gray-100 p-4 rounded-lg">
                    <img src="${localImages.front}" alt="${t('surveyAnswer.front')}" class="max-w-full max-h-[max(200px,calc(100dvh_-_375px))] object-contain mx-auto rounded-md shadow-md">
                </div>
            `;
            showModal(DOMElements.bizcardUploadModal, t('surveyAnswer.bizcard.confirmTitle'), body, {
                saveText: t('surveyAnswer.bizcard.decide'),
                cancelText: t('surveyAnswer.bizcard.retake'),
                onSave: () => {
                    if (!state.answers.bizcardImages) state.answers.bizcardImages = {};
                    state.answers.bizcardImages.front = localImages.front;
                    state.hasUnsavedChanges = true;
                    showToast(t('surveyAnswer.bizcard.frontUpdated'));
                    DOMElements.bizcardUploadModal.style.display = 'none';
                    updateBizcardButtonState();
                    updateBizcardPreview();
                },
                onCancel: () => showChoice('front', true)
            });
            return;
        }

        const body = `
            <!-- ステップインジケーター -->
            <div class="flex items-center justify-center mb-4">
                <span class="w-8 h-8 rounded-full bg-primary text-white flex items-center justify-center">1</span>
                <span class="flex-auto border-t-2 border-gray-200 mx-2"></span>
                <span class="w-8 h-8 rounded-full bg-primary text-white flex items-center justify-center">2</span>
                <span class="flex-auto border-t-2 border-gray-200 mx-2"></span>
                <span class="w-8 h-8 rounded-full bg-gray-200 text-gray-500 flex items-center justify-center">3</span>
            </div>
            <p class="text-center text-sm text-gray-600 mb-4">${t('surveyAnswer.bizcard.frontPreview')}</p>
            <div class="bg-gray-100 p-4 rounded-lg">
                <img src="${localImages.front}" alt="${t('surveyAnswer.front')}" class="max-w-full max-h-[max(150px,calc(100dvh_-_405px))] sm:max-h-[max(200px,calc(100dvh_-_375px))] object-contain mx-auto rounded-md shadow-md">
            </div>
            <p class="text-center text-sm mt-2 text-gray-500">${t('surveyAnswer.bizcard.ocrLanguage')}</p>
        `;
        showModal(DOMElements.bizcardUploadModal, t('surveyAnswer.bizcard.confirmTitle'), body, {
            saveText: t('surveyAnswer.bizcard.addBack'),
            cancelText: t('surveyAnswer.bizcard.retake'),
            onSave: () => showBackChoice(),
            onCancel: () => showChoice('front')
        });

        // フッターのボタンレイアウトを調整
        const footer = DOMElements.bizcardUploadModal.querySelector('.rounded-b-lg');
        if (footer) {
            // 1. フッターを完全にクリアして重複を防止
            footer.innerHTML = ''; 
            
            // 2. 正しいレイアウトを設定
            // スマホ幅では 3 ボタンを 1 行に並べると文言が文字単位で折り返すため、
            // 1 段目に「撮り直す」「裏面をスキップ」、2 段目に「裏面を追加する」を全幅で置く。sm 以上は従来どおり 1 行。
            // 1 段目の 2 ボタンは justify-self-stretch で列幅いっぱいに広げ、文言を列の中央に置く (文言の長さが違っても左右対称に見える)。
            footer.classList.remove('flex', 'justify-end');
            footer.classList.add('grid', 'grid-cols-2', 'sm:flex', 'sm:justify-between', 'w-full', 'items-center');

            // 3. 「撮り直す」ボタンを作成して追加 (左側)
            const retakeButton = document.createElement('button');
            retakeButton.className = 'justify-self-stretch whitespace-nowrap px-4 py-2 text-sm font-medium rounded-md hover:bg-surface-container-high';
            retakeButton.textContent = t('surveyAnswer.bizcard.retake');
            retakeButton.onclick = () => showChoice('front');
            footer.appendChild(retakeButton);

            // 4. 右側のボタン用コンテナを作成 (スマホ幅では contents にして子をフッターのグリッドに直接並べる)
            const rightContainer = document.createElement('div');
            rightContainer.className = 'contents sm:flex sm:items-center sm:gap-4';

            // 5. 「裏面をスキップ」ボタンを作成して追加
            const skipButton = document.createElement('button');
            skipButton.className = 'justify-self-stretch whitespace-nowrap px-4 py-2 sm:px-0 text-sm font-medium text-primary hover:underline';
            skipButton.textContent = t('surveyAnswer.bizcard.skipBack');
            skipButton.onclick = showFinalConfirmation;
            rightContainer.appendChild(skipButton);

            // 6. 「裏面を追加する」ボタンを作成して追加
            const addBackButton = document.createElement('button');
            addBackButton.className = 'col-span-2 whitespace-nowrap px-4 py-2 text-sm font-bold text-on-primary bg-primary rounded-md hover:bg-primary-dark';
            addBackButton.textContent = t('surveyAnswer.bizcard.addBack');
            addBackButton.onclick = showBackChoice;
            rightContainer.appendChild(addBackButton);

            // 7. 右側コンテナをフッターに追加
            footer.appendChild(rightContainer);
        }
    };

    const showBackChoice = () => {
        const body = `
            <div class="flex items-center justify-center mb-4">
                <span class="w-8 h-8 rounded-full border-2 border-primary flex items-center justify-center"><span class="material-icons text-primary">check</span></span>
                <span class="flex-auto border-t-2 border-primary mx-2"></span>
                <span class="w-8 h-8 rounded-full bg-primary text-white flex items-center justify-center">2</span>
                <span class="flex-auto border-t-2 border-gray-200 mx-2"></span>
                <span class="w-8 h-8 rounded-full bg-gray-200 text-gray-500 flex items-center justify-center">3</span>
            </div>
            <p class="text-center text-sm text-gray-600 mb-6">${t('surveyAnswer.bizcard.backChooseMethod')}</p>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div id="upload-storage-back" class="p-6 border rounded-lg text-center cursor-pointer hover:bg-gray-50 hover:border-primary transition-all">
                    <span class="material-icons text-4xl text-primary">folder_open</span>
                    <h3 class="font-semibold mt-2">${t('surveyAnswer.bizcard.fromStorage')}</h3>
                </div>
                <div id="upload-camera-back" class="p-6 border rounded-lg text-center cursor-pointer hover:bg-gray-50 hover:border-primary transition-all">
                    <span class="material-icons text-4xl text-primary">photo_camera</span>
                    <h3 class="font-semibold mt-2">${t('surveyAnswer.bizcard.useCamera')}</h3>
                </div>
            </div>
        `;
        showModal(DOMElements.bizcardUploadModal, t('surveyAnswer.bizcard.backChoiceTitle'), body, { cancelText: t('surveyAnswer.bizcard.backButton'), onCancel: showFrontPreview });
        
        // フッターのボタンレイアウトを調整し、スキップボタンを追加
        const footer = DOMElements.bizcardUploadModal.querySelector('.rounded-b-lg');
        if (footer) {
            // 現在の戻るボタン（左側）と新しいスキップボタン（右側）を配置するためにレイアウト変更
            footer.classList.remove('justify-end');
            footer.classList.add('justify-between', 'w-full', 'items-center');

            footer.innerHTML = ''; 

            const backButton = document.createElement('button');
            backButton.className = 'px-4 py-2 text-sm font-medium rounded-md hover:bg-surface-container-high';
            backButton.textContent = t('surveyAnswer.bizcard.backButton');
            backButton.onclick = showFrontPreview;
            footer.appendChild(backButton);

            const skipButtonContainer = document.createElement('div');
            const skipButton = document.createElement('button');
            skipButton.className = 'text-sm font-medium text-primary hover:underline px-4 py-2';
            skipButton.textContent = t('surveyAnswer.bizcard.skipBackToConfirm');
            skipButton.onclick = showFinalConfirmation;
            skipButtonContainer.appendChild(skipButton);
            footer.appendChild(skipButtonContainer);
        }
        
        const uploadStorageBack = document.getElementById('upload-storage-back');
        const uploadCameraBack = document.getElementById('upload-camera-back');
        
        if (uploadStorageBack) {
            uploadStorageBack.addEventListener('click', () => triggerFileInput(false, 'back'));
        }
        if (uploadCameraBack) {
            uploadCameraBack.addEventListener('click', () => triggerFileInput(true, 'back'));
        }
    };

    const showBackPreview = () => {
        if (isEditingSide) {
            const body = `
                <p class="text-center text-sm text-gray-600 mb-4">${t('surveyAnswer.bizcard.backPreview')}</p>
                <div class="bg-gray-100 p-4 rounded-lg">
                    <img src="${localImages.back}" alt="${t('surveyAnswer.back')}" class="max-w-full max-h-[max(200px,calc(100dvh_-_375px))] object-contain mx-auto rounded-md shadow-md">
                </div>
            `;
            showModal(DOMElements.bizcardUploadModal, t('surveyAnswer.bizcard.confirmTitle'), body, {
                saveText: t('surveyAnswer.bizcard.decide'),
                cancelText: t('surveyAnswer.bizcard.retake'),
                onSave: () => {
                    if (!state.answers.bizcardImages) state.answers.bizcardImages = {};
                    state.answers.bizcardImages.back = localImages.back;
                    state.hasUnsavedChanges = true;
                    showToast(t('surveyAnswer.bizcard.backUpdated'));
                    DOMElements.bizcardUploadModal.style.display = 'none';
                    updateBizcardButtonState();
                    updateBizcardPreview();
                },
                onCancel: () => showChoice('back', true)
            });
            return;
        }

        const body = `
            <div class="flex items-center justify-center mb-4">
                <span class="w-8 h-8 rounded-full border-2 border-primary flex items-center justify-center"><span class="material-icons text-primary">check</span></span>
                <span class="flex-auto border-t-2 border-primary mx-2"></span>
                <span class="w-8 h-8 rounded-full bg-primary text-white flex items-center justify-center">2</span>
                <span class="flex-auto border-t-2 border-gray-200 mx-2"></span>
                <span class="w-8 h-8 rounded-full bg-gray-200 text-gray-500 flex items-center justify-center">3</span>
            </div>
            <p class="text-center text-sm text-gray-600 mb-4">${t('surveyAnswer.bizcard.backPreview')}</p>
            <div class="bg-gray-100 p-4 rounded-lg">
                <img src="${localImages.back}" alt="${t('surveyAnswer.back')}" class="max-w-full max-h-[max(150px,calc(100dvh_-_405px))] sm:max-h-[max(200px,calc(100dvh_-_375px))] object-contain mx-auto rounded-md shadow-md">
            </div>
        `;
        showModal(DOMElements.bizcardUploadModal, t('surveyAnswer.bizcard.confirmTitle'), body, {
            saveText: t('surveyAnswer.bizcard.toFinalConfirm'),
            cancelText: t('surveyAnswer.bizcard.retake'),
            onSave: showFinalConfirmation,
            onCancel: showBackChoice
        });
    };

    const showFinalConfirmation = () => {
        const buildSideHTML = (src, altText) => src
            ? `<div class="${BIZCARD_FRAME_CLASS}"><img src="${src}" alt="${altText}" class="max-w-full max-h-full object-contain cursor-pointer bizcard-confirm-image"></div>`
            : `<div class="${BIZCARD_FRAME_CLASS} border-dashed border-gray-300"><p class="text-sm text-gray-500">${t('surveyAnswer.bizcard.noBack')}</p></div>`;
        const frontImageHTML = buildSideHTML(localImages.front, t('surveyAnswer.front'));
        const backImageHTML = buildSideHTML(localImages.back, t('surveyAnswer.back'));
        const body = `
            <div class="flex items-center justify-center mb-4">
                <span class="w-8 h-8 rounded-full border-2 border-primary flex items-center justify-center"><span class="material-icons text-primary">check</span></span>
                <span class="flex-auto border-t-2 border-primary mx-2"></span>
                <span class="w-8 h-8 rounded-full border-2 border-primary flex items-center justify-center"><span class="material-icons text-primary">check</span></span>
                <span class="flex-auto border-t-2 border-primary mx-2"></span>
                <span class="w-8 h-8 rounded-full bg-primary text-white flex items-center justify-center">3</span>
            </div>
            <p class="text-center text-sm text-gray-600 mb-4">${t('surveyAnswer.bizcard.finalDescription')}</p>
            <div class="grid grid-cols-2 gap-4">
                <div class="flex flex-col">
                    <p class="font-bold text-center mb-2">${t('surveyAnswer.front')}</p>
                    ${frontImageHTML}
                </div>
                <div class="flex flex-col">
                    <p class="font-bold text-center mb-2">${t('surveyAnswer.back')}</p>
                    ${backImageHTML}
                </div>
            </div>
        `;
        showModal(DOMElements.bizcardUploadModal, t('surveyAnswer.bizcard.finalTitle'), body, {
            saveText: t('surveyAnswer.bizcard.saveAndReturn'),
            cancelText: t('surveyAnswer.bizcard.backButton'),
            onSave: () => {
                state.answers.bizcardImages = { ...localImages };
                state.hasUnsavedChanges = true;
                showToast(t('surveyAnswer.bizcard.saved'));
                DOMElements.bizcardUploadModal.style.display = 'none';
                updateBizcardButtonState();
                updateBizcardPreview();
            },
            onCancel: () => localImages.back ? showBackPreview() : showFrontPreview()
        });

        // Add click listeners for magnification
        DOMElements.bizcardUploadModal.querySelectorAll('.bizcard-confirm-image').forEach(img => {
            img.addEventListener('click', (e) => {
                openMagnifyModal(e.target.src);
            });
        });
    };

    const showBizcardEditModal = () => {
        let editMode = null; // 'retake', 'delete', or null

        // 現在の画像を state から取得
        localImages = { ...(state.answers.bizcardImages || { front: null, back: null }) };

        const updateInstructionText = () => {
            const el = document.getElementById('bizcard-edit-instruction');
            if (!el) return;
            if (editMode === 'retake') {
                el.textContent = t('surveyAnswer.bizcard.editRetakeHint');
                el.className = 'text-center text-sm text-blue-600 font-bold mb-4';
            } else if (editMode === 'delete') {
                el.textContent = t('surveyAnswer.bizcard.editDeleteHint');
                el.className = 'text-center text-sm text-red-600 font-bold mb-4';
            } else {
                el.textContent = t('surveyAnswer.bizcard.editDefault');
                el.className = 'text-center text-sm text-gray-600 mb-4';
            }
        };

        const createSideHTML = (side, title) => {
            const hasImage = !!localImages[side];
            const imageHTML = hasImage
                ? `<div class="${BIZCARD_FRAME_CLASS}"><img src="${localImages[side]}" alt="${title}" class="max-w-full max-h-full object-contain cursor-pointer bizcard-confirm-image hover:opacity-80 transition-opacity" data-side="${side}"></div>`
                : `<div class="${BIZCARD_FRAME_CLASS} border-dashed border-gray-300 cursor-pointer bizcard-confirm-image hover:bg-gray-200 transition-colors" data-side="${side}"><p class="text-sm text-gray-500">${t('surveyAnswer.bizcard.noImageTapToCapture')}</p></div>`;

            return `
                <div class="flex flex-col items-center">
                    <p class="font-bold text-center mb-2 text-gray-700">${title}</p>
                    ${imageHTML}
                </div>
            `;
        };

        const body = `
            <p id="bizcard-edit-instruction" class="text-center text-sm text-gray-600 mb-4">${t('surveyAnswer.bizcard.editDefault')}</p>
            <div class="grid grid-cols-2 gap-4">
                ${createSideHTML('front', t('surveyAnswer.front'))}
                ${createSideHTML('back', t('surveyAnswer.back'))}
            </div>
        `;

        showModal(DOMElements.bizcardUploadModal, t('surveyAnswer.bizcard.editTitle'), body, {});

        // フッターのボタンレイアウトを調整
        const footer = DOMElements.bizcardUploadModal.querySelector('.rounded-b-lg');
        if (footer) {
            footer.classList.remove('justify-end');
            footer.classList.add('justify-between', 'w-full', 'items-center');
            footer.innerHTML = '';

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'px-4 py-2 text-sm font-bold text-white bg-red-600 rounded-md hover:bg-red-700 transition-colors';
            deleteBtn.textContent = t('surveyAnswer.bizcard.deleteButton');
            deleteBtn.onclick = () => {
                editMode = editMode === 'delete' ? null : 'delete';
                updateInstructionText();
                if(editMode === 'delete') {
                    deleteBtn.classList.add('ring-4', 'ring-red-300');
                    // 再撮影のリングを解除
                    const retakeBtn = footer.querySelector('.btn-retake-mode');
                    if(retakeBtn) retakeBtn.classList.remove('ring-4', 'ring-blue-300');
                } else {
                    deleteBtn.classList.remove('ring-4', 'ring-red-300');
                }
            };
            footer.appendChild(deleteBtn);

            const retakeBtn = document.createElement('button');
            retakeBtn.className = 'btn-retake-mode px-4 py-2 text-sm font-bold text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors';
            retakeBtn.textContent = t('surveyAnswer.bizcard.retakeTitle');
            retakeBtn.onclick = () => {
                editMode = editMode === 'retake' ? null : 'retake';
                updateInstructionText();
                if(editMode === 'retake') {
                    retakeBtn.classList.add('ring-4', 'ring-blue-300');
                    // 削除のリングを解除
                    deleteBtn.classList.remove('ring-4', 'ring-red-300');
                } else {
                    retakeBtn.classList.remove('ring-4', 'ring-blue-300');
                }
            };
            footer.appendChild(retakeBtn);
        }

        // 画像サムネイルのクリックイベント
        DOMElements.bizcardUploadModal.querySelectorAll('.bizcard-confirm-image').forEach(img => {
            img.addEventListener('click', (e) => {
                const target = e.currentTarget;
                const side = target.dataset.side;

                if (editMode === 'retake') {
                    showChoice(side, true); // true = isEdit
                } else if (editMode === 'delete') {
                    if (!localImages[side]) {
                        showToast(t('surveyAnswer.bizcard.nothingToDelete'));
                        return;
                    }
                    localImages[side] = null;
                    state.answers.bizcardImages[side] = null;
                    state.hasUnsavedChanges = true;
                    
                    // 両方削除されたら
                    if (!state.answers.bizcardImages.front && !state.answers.bizcardImages.back) {
                        state.answers.bizcardImages = null; // 完全にクリア
                        showToast(t('surveyAnswer.bizcard.allDeleted'));
                        DOMElements.bizcardUploadModal.style.display = 'none';
                        updateBizcardButtonState();
                        updateBizcardPreview();
                        return;
                    }

                    showToast(t('surveyAnswer.bizcard.sideDeleted', { side: side === 'front' ? t('surveyAnswer.front') : t('surveyAnswer.back') }));
                    showBizcardEditModal(); // 再描画してモードをリセット
                    updateBizcardButtonState();
                    updateBizcardPreview();
                } else {
                    // 通常時: 画像があれば拡大、なければ再撮影モード
                    if (target.tagName.toLowerCase() === 'img') {
                        openMagnifyModal(target.src);
                    } else {
                        showChoice(side, true);
                    }
                }
            });
        });
    };

    // targetSide が指定された場合はその面の選択から開始（再撮影・追加）
    // それ以外は表面の選択から開始
    if (targetSide) {
        showChoice(targetSide, true);
    } else if (state.answers.bizcardImages && (state.answers.bizcardImages.front || state.answers.bizcardImages.back)) {
        showBizcardEditModal();
    } else {
        showChoice();
    }
}

// ... (他の関数の間)

// --- モーダル制御 ---
function showModal(modalElement, title, body, options = {}) {
    const { onSave, onCancel, saveText = t('surveyAnswer.modalSave'), cancelText = t('surveyAnswer.modalCancel') } = options;

    const saveButtonHTML = onSave ? `<button id="modal-save-button" class="px-4 py-2 text-sm font-bold text-on-primary bg-primary rounded-md hover:bg-primary-dark">${saveText}</button>` : '';
    const cancelButtonHTML = onCancel ? `<button id="modal-cancel-button" class="px-4 py-2 text-sm font-medium rounded-md border border-outline-variant hover:bg-surface-container-high">${cancelText}</button>` : '';

    modalElement.innerHTML = `
        <div class="bg-surface rounded-lg shadow-xl max-w-lg md:max-w-2xl w-full my-4 mx-4 max-h-[calc(100dvh-2rem)] flex flex-col">
            <div class="flex justify-between items-center p-4 border-b border-outline-variant shrink-0">
                <h3 class="text-lg font-bold">${title}</h3>
                <button class="close-modal-button text-on-surface-variant hover:text-on-surface">&times;</button>
            </div>
            <div class="p-6 overflow-y-auto grow">${body}</div>
            <div class="flex justify-end items-center p-4 bg-surface-container rounded-b-lg gap-3 shrink-0">
                ${cancelButtonHTML}
                ${saveButtonHTML}
            </div>
        </div>
    `;
    modalElement.style.display = 'flex';
    // 通常は縦中央。縦にはみ出す場合のみ上寄せに切り替わり（safe center）、下部ボタンへスクロールで到達できる
    modalElement.style.alignItems = 'safe center';
    modalElement.style.overflowY = 'auto';

    if (onSave) {
        modalElement.querySelector('#modal-save-button').addEventListener('click', () => {
            onSave();
        });
    }

    if (onCancel) {
        modalElement.querySelector('#modal-cancel-button').addEventListener('click', () => {
            onCancel();
        });
    }

    modalElement.querySelectorAll('.close-modal-button').forEach(btn => {
        btn.addEventListener('click', () => {
            // キャンセルコールバックがあれば実行
            if (onCancel) onCancel();
            modalElement.style.display = 'none';
        });
    });

    modalElement.addEventListener('click', (e) => {
        if (e.target === modalElement) {
            if (onCancel) onCancel();
            modalElement.style.display = 'none';
        }
    });
}

function openMagnifyModal(src) {
    const modal = document.getElementById('image-magnify-modal');
    if (!modal) return;

    modal.innerHTML = `
        <button type="button" class="magnify-close-button absolute right-4 z-10 flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white text-4xl leading-none shadow-lg" style="top: calc(1rem + env(safe-area-inset-top, 0px));" aria-label="${t('surveyAnswer.bizcard.closeButton')}">&times;</button>
        <div class="magnify-image-container p-4">
            <img src="${src}" class="max-w-[90vw] max-h-[calc(100dvh-5rem)] object-contain">
        </div>
    `;
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    const closeModal = () => {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
        modal.innerHTML = '';
        // イベントリスナーはモーダルがクリアされると自動的に削除される
    };

    // 背景クリックで閉じる
    modal.addEventListener('click', closeModal);

    // Xボタンクリックで閉じる
    modal.querySelector('.magnify-close-button').addEventListener('click', (e) => {
        e.stopPropagation(); // 背景のクリックイベントを発火させない
        closeModal();
    });

    // 画像自体のクリックでは閉じないようにする
    modal.querySelector('.magnify-image-container').addEventListener('click', (e) => {
        e.stopPropagation();
    });
}


async function checkForDraft() {
    const draftKey = `survey_draft_${state.surveyId}_${state.sessionId}`;
    const draftData = localStorage.getItem(draftKey);
    if (draftData) {
        showModal(DOMElements.draftRestoreModal, t('surveyAnswer.draftRestore.title'), t('surveyAnswer.draftRestore.body'), {
            saveText: t('surveyAnswer.draftRestore.restore'),
            cancelText: t('surveyAnswer.draftRestore.startFresh'),
            onSave: () => {
                try {
                    const draft = JSON.parse(draftData);
                    // 下書きと異なる保持値を自動更新せず、下書きにない欄は維持する。
                    for (const [id, value] of Object.entries(draft)) {
                        if (!sameAnswer(state.answers[id], value)) state.carryoverForm?.selected.delete(id);
                    }
                    state.answers = { ...state.answers, ...draft };
                    populateFormWithAnswers();
                    state.carryoverForm?.renderPins();
                    showToast(t('surveyAnswer.draftRestore.restored'));
                    updateBizcardButtonState();
                } catch (e) {
                    console.error('ドラフトの解析に失敗しました:', e);
                    localStorage.removeItem(draftKey);
                } finally {
                    DOMElements.draftRestoreModal.style.display = 'none';
                }
            },
            onCancel: () => {
                DOMElements.draftRestoreModal.style.display = 'none';
                localStorage.removeItem(draftKey);
            }
        });
    }
}

function updateMultiLimit(container, maxSelections) {
    if (!(maxSelections > 0)) return;
    const full = container.querySelectorAll('input:checked').length >= maxSelections;
    container.querySelectorAll('input[type="checkbox"]').forEach(input => {
        input.disabled = full && !input.checked;
    });
}

function updateRatingStyle(container) {
    // peer-checked CSS のフォールバック。復元時にも現在の選択を反映する。
    container.querySelectorAll('label').forEach(label => {
        const selected = label.querySelector('input').checked;
        const circle = label.querySelector('span');
        for (const name of ['border-gray-400', 'text-gray-600']) circle.classList.toggle(name, !selected);
        for (const name of ['border-primary', 'bg-primary', 'text-white']) circle.classList.toggle(name, selected);
    });
}

function showAnswerImage(container, dataUrl) {
    const preview = container.querySelector('.image-preview');
    const image = preview.querySelector('img');
    preview.hidden = !dataUrl;
    if (dataUrl) image.src = dataUrl;
    else image.removeAttribute('src');
}

// 初回表示・下書き復元・言語変更で共用する。復元を新しい入力として扱わない。
function populateFormWithAnswers() {
    DOMElements.surveyForm.querySelectorAll('fieldset[data-question-id]').forEach((card, index) => {
        const { id, type, meta } = state.surveyData.questions[index];
        if (!Object.hasOwn(state.answers, id)) return;
        const answer = state.answers[id];
        if (type === 'date_time') {
            const [first, second] = (answer || '').split('T');
            const timeOnly = first.includes(':');
            const date = card.querySelector('input[type="date"]');
            const time = card.querySelector('input[type="time"]');
            if (date) date.value = timeOnly ? '' : first;
            if (time) time.value = timeOnly ? first : second || '';
        } else if (type === 'handwriting_space') {
            // 初回はキャンバス初期化時に反映する。
            handwritingControllers.get(id)?.restoreFromDataUrl(answer);
        } else if (type === 'image_upload') {
            showAnswerImage(card, answer);
        } else if (type === 'matrix_sa' || type === 'matrix_ma') {
            card.querySelectorAll('tbody tr').forEach((row, rowIndex) => {
                row.querySelectorAll('input').forEach(input => {
                    input.checked = answer[rowIndex]?.includes(input.value) ?? false;
                });
            });
        } else if (['single_answer', 'multi_answer', 'rating_scale'].includes(type)) {
            const values = Array.isArray(answer) ? answer : [answer];
            card.querySelectorAll('input').forEach(input => {
                input.checked = values.includes(input.value);
            });
            if (type === 'multi_answer') updateMultiLimit(card, meta.maxSelections);
            if (type === 'rating_scale') updateRatingStyle(card.querySelector('.control-area'));
        } else {
            const field = card.querySelector('textarea, input, select');
            if (field) field.value = answer ?? '';
        }
    });
}

function startAutoSaveTimer() {
    setInterval(saveDraft, 30000); // 30秒ごとに自動保存
}

// --- 描画関数 ---

function renderSurvey() {
    applyStaticTranslations();
    renderHeader();
    renderSurveyTitle();
    renderQuestions();
    populateFormWithAnswers();
    updateDynamicColors('#FFFFFF'); // スタイルを再適用
}

function renderHeader() {
    const { displayTitle } = state.surveyData;
    // DOMElements.headerText.innerHTML = ''; // コンテンツを削除
    document.title = `SpeedAd - ${resolveSurveyText(displayTitle) || t('surveyAnswer.pageTitleFallback')}`;
}

function renderSurveyTitle() {
    const { displayTitle, description } = state.surveyData;
    const titleContainer = document.getElementById('survey-title-container');
    if (titleContainer) {
        titleContainer.innerHTML = `
            <div class="bg-white border-2 border-gray-200 rounded-lg shadow-md p-6">
                <h1 class="text-2xl sm:text-3xl font-bold text-gray-800 mb-2">${resolveSurveyText(displayTitle) || t('surveyAnswer.titleFallback')}</h1>
                <p class="text-gray-600 mt-2">${resolveSurveyText(description) || ''}</p>
            </div>
        `;
    }
}

function renderQuestions() {
    const form = DOMElements.surveyForm;
    form.innerHTML = ''; // 既存の設問をクリア
    handwritingControllers.clear(); // 全再生成（言語切替等）で古いクロージャを破棄

    if (!Array.isArray(state.surveyData.questions) || state.surveyData.questions.length === 0) {
        form.innerHTML = `<p class="text-center text-on-surface-variant">${t('common.noQuestions')}</p>`;
        return;
    }

    state.surveyData.questions.forEach((question, index) => {
        const questionElement = createQuestionElement(question, index);
        form.appendChild(questionElement);
    });
}

function createQuestionElement(question, index) {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'survey-question-card';
    if (question.required) {
        fieldset.classList.add('is-required');
    }
    fieldset.dataset.questionId = question.id;

    const questionNumber = `Q.${String(index + 1).padStart(2, '0')}`;
    const requiredText = question.required ? `<span class="text-red-600 font-bold text-xs">${t('surveyAnswer.requiredBadge')}</span>` : '';
    
    const contentDiv = document.createElement('div');
    contentDiv.className = 'question-content';

    // 試用の説明カードには入力欄がないため、開閉見出しを重ねず本文だけ表示する。
    if (state.surveyData.mockAnswerCarryover && question.type === 'explanation_card') {
        contentDiv.textContent = resolveSurveyText(question.text);
        fieldset.appendChild(contentDiv);
        return fieldset;
    }

    contentDiv.innerHTML = `
        <div class="accordion-header flex justify-between items-start cursor-pointer mb-4" data-state="open">
            <div class="flex-grow">
                <div class="flex items-center">
                    <span class="text-lg font-bold text-gray-500 mr-3">${questionNumber}</span>${requiredText}
                </div>
                <p class="text-base font-semibold text-on-surface-variant mt-2">${resolveSurveyText(question.text)}</p>
            </div>
            <span class="material-icons accordion-icon text-on-surface-variant ml-4">expand_less</span>
        </div>
        <div class="control-area space-y-3 accordion-body"></div>
    `;
    
    fieldset.appendChild(contentDiv);
    const controlArea = fieldset.querySelector('.control-area');

    // 設問タイプに応じて入力コントロールを生成
    switch (question.type) {
        case 'free_answer': {
            const validation = question.meta?.validation?.text;
            const min = validation?.minLength;
            const max = validation?.maxLength;
            const multiline = validation?.multiline !== false;

            const field = multiline
                ? document.createElement('textarea')
                : document.createElement('input');
            field.name = question.id;
            field.className = 'w-full rounded-md border-gray-300 shadow-sm';
            if (multiline) {
                field.rows = 4;
                field.classList.add('resize-y');
            } else {
                field.type = 'text';
            }
            if (min > 0) field.minLength = min;
            if (state.surveyData.mockAnswerCarryover && validation?.pattern) {
                field.pattern = validation.pattern;
                field.autocomplete = 'off';
            }

            const warningDiv = document.createElement('div');
            warningDiv.className = 'text-error text-sm mt-1';
            warningDiv.style.display = 'none';

            controlArea.appendChild(field);
            controlArea.appendChild(warningDiv);

            field.addEventListener('input', () => {
                const len = field.value.length;
                let message = '';

                if (max > 0 && len > max) {
                    message = t('validation.maxLength', { count: len - max });
                } else if (min > 0 && len < min) {
                    message = t('validation.minLength', { count: min - len });
                }

                if (message) {
                    warningDiv.textContent = message;
                    warningDiv.style.display = 'block';
                } else {
                    warningDiv.style.display = 'none';
                }
            });
            break;
        }
        case 'single_answer':
        case 'multi_answer': {
            const multiple = question.type === 'multi_answer';
            question.options.forEach(opt => {
                const div = document.createElement('div');
                div.className = 'flex items-center gap-3';
                const input = document.createElement('input');
                input.type = multiple ? 'checkbox' : 'radio';
                input.id = `${question.id}-${opt.value}`;
                input.name = question.id;
                input.value = opt.value;
                input.className = `form-${input.type} text-primary w-5 h-5 shrink-0`;
                const label = document.createElement('label');
                label.htmlFor = input.id;
                label.className = 'flex-1 min-h-[44px] flex items-center py-2 cursor-pointer';
                label.textContent = resolveSurveyText(opt.text);
                div.append(input, label);
                controlArea.appendChild(div);
            });
            if (multiple) {
                controlArea.addEventListener('change', () => updateMultiLimit(controlArea, question.meta.maxSelections));
            }
            break;
        }
        case 'number_answer':
            controlArea.innerHTML = `<input type="number" name="${question.id}" class="w-full rounded-md border-gray-300 shadow-sm" min="${question.min}" max="${question.max}" step="${question.step || 1}">`;
            break;
        case 'date_time':
            const config = question.meta?.dateTimeConfig || { inputMode: 'datetime' };
            const mode = config.inputMode || 'datetime';

            let dateInputHTML = '';
            if (mode === 'date' || mode === 'datetime') {
                dateInputHTML = `<input type="date" name="${question.id}_date" class="w-full rounded-md border-gray-300 shadow-sm p-2" aria-label="Date" max="9999-12-31">`;
            }

            let timeInputHTML = '';
            if (mode === 'time' || mode === 'datetime') {
                timeInputHTML = `<input type="time" name="${question.id}_time" class="w-full rounded-md border-gray-300 shadow-sm p-2" aria-label="Time">`;
            }

            controlArea.innerHTML = `
              <div class="flex flex-col sm:flex-row gap-2">
                ${dateInputHTML}
                ${timeInputHTML}
              </div>
            `;
            break;
        case 'dropdown': {
            const select = document.createElement('select');
            select.name = question.id;
            select.className = 'w-full rounded-md border-gray-300 shadow-sm';
            select.add(new Option(t('surveyAnswer.chooseOption'), ''));
            question.options.forEach(opt => select.add(new Option(resolveSurveyText(opt.text), opt.value)));
            controlArea.appendChild(select);
            break;
        }
        case 'matrix_sa':
        case 'matrix_ma': {
            const isSingleAnswer = question.type === 'matrix_sa';
            controlArea.innerHTML = '<div class="overflow-x-auto"><table class="min-w-full border-collapse border border-outline-variant"><thead><tr></tr></thead><tbody></tbody></table></div>';
            const header = controlArea.querySelector('thead tr');
            const body = controlArea.querySelector('tbody');
            for (const label of ['', ...question.columns.map(col => resolveSurveyText(col.text))]) {
                const cell = document.createElement('th');
                cell.className = 'border border-outline-variant p-2 bg-surface-container text-sm font-medium';
                cell.textContent = label;
                header.appendChild(cell);
            }
            question.rows.forEach((row, rowIndex) => {
                const line = body.insertRow();
                const rowHeading = line.insertCell();
                rowHeading.className = 'border border-outline-variant p-2 text-sm font-medium';
                rowHeading.textContent = resolveSurveyText(row.text ?? row.label ?? row);
                const rowId = `${question.id}-${row.id ?? rowIndex}`;
                question.columns.forEach(col => {
                    const cell = line.insertCell();
                    cell.className = 'border border-outline-variant p-2 text-center';
                    const input = document.createElement('input');
                    input.type = isSingleAnswer ? 'radio' : 'checkbox';
                    input.id = `${rowId}-${col.id ?? col.value}`;
                    input.name = isSingleAnswer ? rowId : input.id;
                    input.value = col.value;
                    input.className = `form-${input.type} text-primary`;
                    input.setAttribute('aria-label', `${rowHeading.textContent} ${resolveSurveyText(col.text)}`);
                    cell.appendChild(input);
                });
            });
            break;
        }
        case 'rating_scale': {
            const rsCfg = question.meta?.ratingScaleConfig || {};
            const rsPoints = rsCfg.points || 5;
            const rsMinLabel = resolveSurveyText(rsCfg.minLabel) || '';
            const rsMaxLabel = resolveSurveyText(rsCfg.maxLabel) || '';
            const rsShowMid = !!rsCfg.showMidLabel;
            const rsMidLabel = rsShowMid ? (resolveSurveyText(rsCfg.midLabel) || '') : '';
            // 中間ラベルはスケールの視覚的中央に配置する。
            // flex-1 の等幅分割では行全体の中心は常に50%（偶数段階なら中央2つの間＝例:10段階は5と6の間、
            // 奇数段階なら中央の選択肢の真下＝例:5段階は3の下）。
            const rsMidPercent = 50;

            // 外枠コンテナ
            const rsContainer = document.createElement('div');
            rsContainer.className = 'border border-gray-200 rounded-xl px-2 py-5 sm:px-6';

            // ラジオボタン群（全幅・等幅分割。左右ラベルは下部へ逃がすので横幅を奪わない）
            const rsRadioGroup = document.createElement('div');
            rsRadioGroup.className = 'flex items-stretch';

            for (let i = 1; i <= rsPoints; i++) {
                const label = document.createElement('label');
                // ラベル全体をタップ領域に（縦44px確保・横は等幅分割で狭幅でも縮む）
                label.className = 'flex items-center justify-center cursor-pointer group flex-1 min-w-0 min-h-[44px]';

                const radio = document.createElement('input');
                radio.type = 'radio';
                radio.name = question.id;
                radio.value = String(i);
                radio.className = 'sr-only peer';

                // カスタムラジオ円（番号を内包）。モバイルは24px・sm以上で36pxに拡大
                const circle = document.createElement('span');
                circle.className = 'w-6 h-6 sm:w-9 sm:h-9 rounded-full border-2 border-gray-400 text-xs sm:text-sm text-gray-600 font-medium transition-all flex items-center justify-center group-hover:border-primary peer-checked:border-primary peer-checked:bg-primary peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40';
                circle.textContent = String(i);

                label.append(radio, circle);

                rsRadioGroup.appendChild(label);
            }
            rsRadioGroup.addEventListener('change', () => updateRatingStyle(rsRadioGroup));
            // 中間ラベル: 数字の上側・中央に配置してコンパクトにする
            if (rsShowMid && rsMidLabel) {
                const rsMidRow = document.createElement('div');
                rsMidRow.className = 'relative h-4 mb-1';
                const rsMidDisplay = document.createElement('span');
                rsMidDisplay.className = 'absolute -translate-x-1/2 text-xs text-gray-600 font-medium whitespace-nowrap';
                rsMidDisplay.style.left = `${rsMidPercent}%`;
                rsMidDisplay.textContent = rsMidLabel;
                rsMidRow.appendChild(rsMidDisplay);
                rsContainer.appendChild(rsMidRow);
            }

            rsContainer.appendChild(rsRadioGroup);

            // 左右ラベル: スケール直下の両端に配置（横並びで幅を奪わないので見切れない）
            if (rsMinLabel || rsMaxLabel) {
                const rsEnds = document.createElement('div');
                rsEnds.className = 'flex justify-between gap-2 mt-2';
                const rsMin = document.createElement('span');
                rsMin.className = 'text-xs text-gray-600 font-medium leading-snug max-w-[45%]';
                rsMin.textContent = rsMinLabel;
                const rsMax = document.createElement('span');
                rsMax.className = 'text-xs text-gray-600 font-medium leading-snug max-w-[45%] text-right';
                rsMax.textContent = rsMaxLabel;
                rsEnds.append(rsMin, rsMax);
                rsContainer.appendChild(rsEnds);
            }

            controlArea.appendChild(rsContainer);
            break;
        }
        case 'explanation_card':
            controlArea.innerHTML = `<p class="text-on-surface-variant">${resolveSurveyText(question.text)}</p>`;
            // 説明カードには凡例や枠線が不要な場合があるため、スタイルを調整
            break;
        case 'handwriting_space': {
            const canvasId = `${question.id}-canvas`;
            const handwritingConfig = question.meta?.handwritingConfig || { canvasHeight: 200 };
            const canvasHeight = handwritingConfig.canvasHeight || 200;
            const hw = (key) => t(`surveyAnswer.handwriting.${key}`);

            // 状態A(ロック中)=オーバーレイのみ / 状態B(描画中)=1段ツールバー
            controlArea.innerHTML = `
                <div class="handwriting-container">
                    <div id="${question.id}-toolbar" class="hw-toolbar" role="toolbar" aria-label="${hw('toolbarLabel')}" hidden>
                        <button type="button" id="${question.id}-pen-tool" class="hw-btn active" title="${hw('pen')}" aria-label="${hw('pen')}" aria-pressed="true">
                            <span class="material-icons">edit</span>
                        </button>
                        <button type="button" id="${question.id}-eraser-tool" class="hw-btn" title="${hw('eraser')}" aria-label="${hw('eraser')}" aria-pressed="false">
                            <span class="material-icons">layers_clear</span>
                        </button>
                        <span class="hw-divider" aria-hidden="true"></span>
                        <span class="hw-color-btn" title="${hw('color')}">
                            <span class="hw-color-ring" aria-hidden="true">
                                <span id="${question.id}-color-chip" class="hw-color-chip" style="background-color: #000000;"></span>
                            </span>
                            <input type="color" id="${question.id}-custom-color" class="hw-custom-color" value="#000000" aria-label="${hw('color')}">
                        </span>
                        <div class="hw-pop-wrap">
                            <button type="button" id="${question.id}-width-trigger" class="hw-btn" title="${hw('thickness')}" aria-label="${hw('thickness')}" aria-haspopup="true" aria-expanded="false">
                                <span id="${question.id}-thickness-chip" class="hw-thickness-chip" style="width: 9px; height: 9px;"></span>
                            </button>
                            <div id="${question.id}-width-popover" class="hw-popover" hidden>
                                <button type="button" class="hw-btn" data-width="2" title="${hw('thicknessThin')}" aria-label="${hw('thicknessThin')}"><span class="hw-thickness-dot" style="width: 4px; height: 4px;"></span></button>
                                <button type="button" class="hw-btn active" data-width="5" title="${hw('thicknessMedium')}" aria-label="${hw('thicknessMedium')}"><span class="hw-thickness-dot" style="width: 8px; height: 8px;"></span></button>
                                <button type="button" class="hw-btn" data-width="10" title="${hw('thicknessThick')}" aria-label="${hw('thicknessThick')}"><span class="hw-thickness-dot" style="width: 14px; height: 14px;"></span></button>
                            </div>
                        </div>
                        <span class="hw-divider" aria-hidden="true"></span>
                        <button type="button" id="${question.id}-undo-btn" class="hw-btn" title="${hw('undo')}" aria-label="${hw('undo')}">
                            <span class="material-icons">undo</span>
                        </button>
                        <button type="button" id="${question.id}-redo-btn" class="hw-btn" title="${hw('redo')}" aria-label="${hw('redo')}">
                            <span class="material-icons">redo</span>
                        </button>
                        <span class="hw-divider" aria-hidden="true"></span>
                        <button type="button" id="${question.id}-clear-btn" class="hw-btn" title="${hw('reset')}" aria-label="${hw('reset')}">
                            <span class="material-icons">delete</span>
                        </button>
                        <button type="button" id="${question.id}-done-btn" class="hw-done">
                            <span class="material-icons" aria-hidden="true">check</span><span class="hw-done-label">${hw('done')}</span>
                        </button>
                    </div>
                    <div class="relative">
                        <canvas id="${canvasId}" class="border border-gray-200 rounded-md w-full" style="touch-action: auto;" height="${canvasHeight}" role="img" aria-label="${hw('canvasLabel')}"></canvas>
                        <div id="${question.id}-overlay" class="hw-overlay">
                            <button type="button" id="${question.id}-start-btn" class="hw-start-btn" aria-describedby="${question.id}-scroll-hint">
                                <span class="material-icons" aria-hidden="true">edit</span>${hw('startDrawing')}
                            </button>
                            <p id="${question.id}-scroll-hint" class="hw-scroll-hint">${hw('scrollHint')}</p>
                        </div>
                    </div>
                    <span id="${question.id}-hw-status" class="sr-only" role="status" aria-live="polite"></span>
                </div>
            `;

            // setTimeoutを使用して、DOMがレンダリングされた後にCanvasの初期化を行う
            setTimeout(() => {
                const canvas = document.getElementById(canvasId);
                if (!canvas || !controlArea.contains(canvas)) return;
                const ctx = canvas.getContext('2d');

                // 描画状態
                let drawing = false;
                let tool = 'pen'; // 'pen' or 'eraser'
                let mode = 'locked'; // 'locked'(スクロール可) | 'drawing'(描画中)
                let currentColor = '#000000';
                let currentWidth = 5;
                let cssWidth = canvas.getBoundingClientRect().width;
                const cssHeight = canvasHeight;

                // DOM参照
                const toolbar = document.getElementById(`${question.id}-toolbar`);
                const overlay = document.getElementById(`${question.id}-overlay`);
                const startBtn = document.getElementById(`${question.id}-start-btn`);
                const doneBtn = document.getElementById(`${question.id}-done-btn`);
                const penTool = document.getElementById(`${question.id}-pen-tool`);
                const eraserTool = document.getElementById(`${question.id}-eraser-tool`);
                const colorChip = document.getElementById(`${question.id}-color-chip`);
                const customColor = document.getElementById(`${question.id}-custom-color`);
                const widthTrigger = document.getElementById(`${question.id}-width-trigger`);
                const widthPopover = document.getElementById(`${question.id}-width-popover`);
                const thicknessChip = document.getElementById(`${question.id}-thickness-chip`);
                const undoBtn = document.getElementById(`${question.id}-undo-btn`);
                const redoBtn = document.getElementById(`${question.id}-redo-btn`);
                const clearBtn = document.getElementById(`${question.id}-clear-btn`);
                const statusEl = document.getElementById(`${question.id}-hw-status`);

                // DPIスケーリングで高解像度ディスプレイに対応。
                // 表示サイズ(CSSピクセル)を固定し、描画バッファのみ dpr 倍にする。
                // （表示サイズを固定しないと iPhone 等で表示高さが dpr 倍に化ける）
                function setupBackingStore() {
                    const dpr = window.devicePixelRatio || 1;
                    canvas.style.width = `${cssWidth}px`;
                    canvas.style.height = `${cssHeight}px`;
                    canvas.width = Math.round(cssWidth * dpr);
                    canvas.height = Math.round(cssHeight * dpr);
                    ctx.setTransform(1, 0, 0, 1, 0, 0);
                    ctx.scale(dpr, dpr);
                    ctx.lineCap = 'round';
                    ctx.lineJoin = 'round';
                    ctx.strokeStyle = currentColor;
                    ctx.lineWidth = currentWidth;
                    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
                }
                setupBackingStore();

                // 履歴管理
                let history = [ctx.getImageData(0, 0, canvas.width, canvas.height)];
                let historyIndex = 0;
                let restoreVersion = 0;

                // --- 関数定義 ---

                function updateToolButtons() {
                    penTool.classList.toggle('active', tool === 'pen');
                    eraserTool.classList.toggle('active', tool === 'eraser');
                    penTool.setAttribute('aria-pressed', tool === 'pen' ? 'true' : 'false');
                    eraserTool.setAttribute('aria-pressed', tool === 'eraser' ? 'true' : 'false');
                }

                function updateHistoryButtons() {
                    undoBtn.disabled = historyIndex <= 0;
                    redoBtn.disabled = historyIndex >= history.length - 1;
                }

                function updateDrawingAnswer() {
                    restoreVersion++;
                    // 全消去、取り消し、消しゴムで透明になった画像を回答として残さない。
                    const pixels = new Uint32Array(history[historyIndex].data.buffer);
                    if (pixels.some(pixel => pixel !== 0)) state.answers[question.id] = canvas.toDataURL();
                    else delete state.answers[question.id];
                    state.hasUnsavedChanges = true;
                    validateField(question.id);
                }

                function pushHistory({ markDirty = true } = {}) {
                    // Redoの履歴を削除
                    if (historyIndex < history.length - 1) {
                        history = history.slice(0, historyIndex + 1);
                    }
                    history.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
                    historyIndex++;
                    // 上限超過分は古い方から捨てる
                    while (history.length > HW_HISTORY_LIMIT) {
                        history.shift();
                        historyIndex--;
                    }
                    updateHistoryButtons();

                    // 復元・リサイズだけでは、保存済みの画像を再エンコードしない。
                    if (markDirty) updateDrawingAnswer();
                }

                function restoreState(index) {
                    if (index < 0 || index >= history.length) return;
                    ctx.putImageData(history[index], 0, 0);
                    historyIndex = index;
                    updateHistoryButtons();

                    updateDrawingAnswer();
                }

                // ドラフト・言語切替からの復元。宛先サイズを指定して dpr・幅の違いを吸収し、
                // 復元結果を履歴の起点として積む（積まないと直後の undo で全消去される）
                function restoreFromDataUrl(dataUrl) {
                    if (!dataUrl) return;
                    const version = ++restoreVersion;
                    const img = new Image();
                    img.onload = () => {
                        if (version !== restoreVersion || drawing || !canvas.isConnected) return;
                        ctx.save();
                        ctx.setTransform(1, 0, 0, 1, 0, 0);
                        ctx.clearRect(0, 0, canvas.width, canvas.height);
                        ctx.globalCompositeOperation = 'source-over';
                        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                        ctx.restore();
                        pushHistory({ markDirty: false });
                    };
                    img.src = dataUrl;
                }

                // ポップオーバー開閉
                function setExpanded(trigger, popover, open) {
                    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
                    popover.hidden = !open;
                }

                function closePopovers(exceptTarget = null, { restoreFocus = false } = {}) {
                    [[widthTrigger, widthPopover]].forEach(([trigger, popover]) => {
                        if (popover.hidden) return;
                        if (exceptTarget && (popover.contains(exceptTarget) || trigger.contains(exceptTarget))) return;
                        setExpanded(trigger, popover, false);
                        if (restoreFocus) trigger.focus();
                    });
                }

                // 描画中にキャンバスが画面外へ出たら自動でロックへ戻す（「完了」押し忘れ対策）
                const visObserver = new IntersectionObserver((entries) => {
                    if (mode === 'drawing' && entries.some((entry) => !entry.isIntersecting)) {
                        setDrawMode('locked', { reason: 'scrollout' });
                    }
                }, { threshold: 0 });

                function setDrawMode(next, { reason = '' } = {}) {
                    if (mode === next) return;
                    mode = next;
                    // ツールバーとキャンバスを一体の枠に見せる角丸切替（toolbox.css）
                    toolbar.closest('.handwriting-container')?.classList.toggle('is-drawing', next === 'drawing');
                    if (next === 'drawing') {
                        // 同時に描画中にできる手書き設問は1問のみ
                        handwritingControllers.forEach((controller, id) => {
                            if (id !== question.id) controller.lock('exclusive');
                        });
                        overlay.hidden = true;
                        toolbar.hidden = false;
                        canvas.style.touchAction = 'none';
                        visObserver.observe(canvas);
                        statusEl.textContent = t('surveyAnswer.handwriting.drawingStatus');
                        penTool.focus();
                    } else {
                        drawing = false;
                        toolbar.hidden = true;
                        overlay.hidden = false;
                        canvas.style.touchAction = 'auto';
                        visObserver.disconnect();
                        closePopovers();
                        tool = 'pen';
                        ctx.globalCompositeOperation = 'source-over';
                        ctx.strokeStyle = currentColor;
                        updateToolButtons();
                        statusEl.textContent = t('surveyAnswer.handwriting.drawingEnded');
                        // 自動ロック（排他・スクロールアウト・リサイズ）ではフォーカスを奪わない
                        if (reason === 'done') startBtn.focus();
                    }
                }

                // 幅が実際に変わったときだけ再スケール（回転・リサイズで描画が破綻しないための最小対応。
                // 履歴は起点リセットし、直前の見た目だけ引き継ぐ）
                function handleResize() {
                    const newWidth = canvas.getBoundingClientRect().width;
                    if (!newWidth || Math.abs(newWidth - cssWidth) <= 1) return;
                    const snapshot = state.answers[question.id];
                    if (mode === 'drawing') setDrawMode('locked', { reason: 'resize' });
                    cssWidth = newWidth;
                    setupBackingStore();
                    history = [];
                    historyIndex = -1;
                    if (snapshot) restoreFromDataUrl(snapshot);
                    else pushHistory({ markDirty: false });
                }

                const getPos = (e) => {
                    const rect = canvas.getBoundingClientRect();
                    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
                    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
                    // ctx は既に dpr でスケール済みなので、描画座標は CSS ピクセルで渡す
                    // （ここで *dpr すると二重スケールになりタップ位置とズレる）
                    return {
                        x: clientX - rect.left,
                        y: clientY - rect.top
                    };
                };

                const startDrawing = (e) => {
                    if (mode !== 'drawing') return;
                    e.preventDefault();
                    // touchstart は preventDefault で click にならないため、ここでも閉じる
                    closePopovers();
                    drawing = true;
                    const pos = getPos(e);
                    ctx.beginPath();
                    ctx.moveTo(pos.x, pos.y);
                };

                const draw = (e) => {
                    if (!drawing || mode !== 'drawing') return;
                    e.preventDefault();
                    const pos = getPos(e);
                    ctx.lineTo(pos.x, pos.y);
                    ctx.stroke();
                };

                const stopDrawing = () => {
                    if (!drawing) return;
                    drawing = false;
                    ctx.closePath();
                    pushHistory();
                };

                // --- イベントリスナー設定 ---

                // 状態遷移
                startBtn.addEventListener('click', () => setDrawMode('drawing'));
                doneBtn.addEventListener('click', () => setDrawMode('locked', { reason: 'done' }));

                // ツール選択
                penTool.addEventListener('click', () => {
                    tool = 'pen';
                    ctx.globalCompositeOperation = 'source-over';
                    ctx.strokeStyle = currentColor;
                    updateToolButtons();
                });

                eraserTool.addEventListener('click', () => {
                    tool = 'eraser';
                    ctx.globalCompositeOperation = 'destination-out';
                    updateToolButtons();
                });

                // 色（ボタン自体がカラーピッカー。タップで OS のピッカーが直接開く）
                function applyColor(color) {
                    currentColor = color;
                    ctx.strokeStyle = color;
                    colorChip.style.backgroundColor = color;
                    // 色を選んだらペンに戻す
                    tool = 'pen';
                    ctx.globalCompositeOperation = 'source-over';
                    updateToolButtons();
                }

                customColor.addEventListener('input', (e) => applyColor(e.target.value));

                // 太さ（ポップオーバー・3プリセット）
                function applyWidth(width) {
                    currentWidth = width;
                    ctx.lineWidth = width;
                    // トリガーのドット直径を太さに追従させる（2/5/10px → 6/9/13px）
                    const chipSize = `${Math.min(width + 4, 14)}px`;
                    thicknessChip.style.width = chipSize;
                    thicknessChip.style.height = chipSize;
                    widthPopover.querySelectorAll('[data-width]').forEach((btn) => {
                        btn.classList.toggle('active', Number(btn.dataset.width) === width);
                    });
                }

                widthTrigger.addEventListener('click', () => {
                    const open = widthPopover.hidden;
                    closePopovers();
                    setExpanded(widthTrigger, widthPopover, open);
                });

                widthPopover.querySelectorAll('[data-width]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        applyWidth(Number(btn.dataset.width));
                        setExpanded(widthTrigger, widthPopover, false);
                    });
                });

                // 履歴操作
                undoBtn.addEventListener('click', () => {
                    if (historyIndex > 0) {
                        restoreState(historyIndex - 1);
                    }
                });

                redoBtn.addEventListener('click', () => {
                    if (historyIndex < history.length - 1) {
                        restoreState(historyIndex + 1);
                    }
                });

                clearBtn.addEventListener('click', () => {
                    ctx.save();
                    ctx.setTransform(1, 0, 0, 1, 0, 0);
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                    ctx.restore();
                    pushHistory(); // クリアした状態を保存
                });

                // 描画イベント
                canvas.addEventListener('mousedown', startDrawing);
                canvas.addEventListener('mousemove', draw);
                canvas.addEventListener('mouseup', stopDrawing);
                canvas.addEventListener('mouseleave', stopDrawing);
                canvas.addEventListener('touchstart', startDrawing, { passive: false });
                canvas.addEventListener('touchmove', draw, { passive: false });
                canvas.addEventListener('touchend', stopDrawing);

                updateHistoryButtons();

                // 排他・復元・リサイズを外部から扱えるようコントローラ登録
                handwritingControllers.set(question.id, {
                    closePopovers,
                    handleResize,
                    restoreFromDataUrl,
                    lock: (reason) => setDrawMode('locked', { reason }),
                });
                bindHandwritingGlobalHandlers();

                // 既存回答（ドラフト・言語切替前の入力）があれば復元する
                if (state.answers[question.id]) {
                    restoreFromDataUrl(state.answers[question.id]);
                }
            }, 0);
            break;
        }
        case 'image_upload': {
            const imageInput = document.createElement('input');
            imageInput.type = 'file';
            imageInput.accept = 'image/*';
            imageInput.name = question.id;
            imageInput.className = 'hidden';

            const previewArea = document.createElement('div');
            previewArea.className = 'image-preview mt-2';
            previewArea.hidden = true;
            const preview = document.createElement('img');
            preview.className = 'max-w-full max-h-64 rounded-lg mt-2';
            preview.alt = resolveSurveyText(question.text);
            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'text-sm text-blue-600 min-h-[44px]';
            removeBtn.textContent = t('surveyAnswer.removeImage');
            previewArea.append(preview, removeBtn);

            const uploadBtn = document.createElement('button');
            uploadBtn.type = 'button';
            uploadBtn.className = 'image-upload-button w-full p-6 border-2 border-dashed rounded-lg text-center cursor-pointer hover:bg-gray-50 hover:border-primary transition-all';
            uploadBtn.innerHTML = `
                <span class="material-icons text-4xl text-gray-400" aria-hidden="true">photo_camera</span>
                <span class="block text-sm text-gray-500 mt-2">${t('surveyAnswer.imageUploadPrompt')}</span>
            `;

            function updateImage(dataUrl) {
                if (dataUrl) state.answers[question.id] = dataUrl;
                else delete state.answers[question.id];
                showAnswerImage(controlArea, dataUrl);
                state.hasUnsavedChanges = true;
                validateField(question.id);
            }

            uploadBtn.addEventListener('click', () => imageInput.click());
            removeBtn.addEventListener('click', () => {
                updateImage(null);
                uploadBtn.focus();
            });
            imageInput.addEventListener('change', () => {
                const file = imageInput.files[0];
                if (!file) return;
                imageInput.value = '';
                if (!file.type.startsWith('image/') || !file.size) {
                    showToast(t('surveyAnswer.imageLoadFailed'));
                    return;
                }
                // 読込中の送信や言語切替で変更前の画像が使われることを防ぐ。
                const reader = new FileReader();
                state.pendingImageReads++;
                uploadBtn.disabled = removeBtn.disabled = true;
                DOMElements.submitSurveyButton.disabled = true;
                if (DOMElements.languageSelect) DOMElements.languageSelect.disabled = true;
                reader.onloadend = async () => {
                    try {
                        const image = new Image();
                        image.src = reader.result || '';
                        await image.decode();
                        updateImage(reader.result);
                    } catch {
                        showToast(t('surveyAnswer.imageLoadFailed'));
                    } finally {
                        state.pendingImageReads--;
                        uploadBtn.disabled = removeBtn.disabled = false;
                        DOMElements.submitSurveyButton.disabled = state.pendingImageReads > 0 || state.isSubmitting;
                        if (DOMElements.languageSelect) DOMElements.languageSelect.disabled = state.pendingImageReads > 0;
                    }
                };
                reader.readAsDataURL(file);
            });
            controlArea.append(imageInput, uploadBtn, previewArea);
            break;
        }
        default:
            controlArea.innerHTML = `<p class="text-sm text-error">${t('surveyAnswer.unsupportedQuestionType', { type: question.type })}</p>`;
    }
    
    fieldset.addEventListener('change', () => {
        // 画像と手書きは読込・描画の確定時に更新し、ファイルや色の変更イベントでは触らない。
        const { id, type } = question;
        if (type === 'handwriting_space' || type === 'image_upload') return;
        const checkedValues = container => Array.from(container.querySelectorAll('input:checked'), input => input.value);
        let answer;
        if (type === 'date_time') {
            const date = controlArea.querySelector('input[type="date"]')?.value;
            const time = controlArea.querySelector('input[type="time"]')?.value;
            answer = [date, time].filter(Boolean).join('T');
        } else if (type === 'matrix_sa' || type === 'matrix_ma') {
            // 未回答行の空配列も含めて保存し、行の位置がずれないようにする。
            const rows = Array.from(controlArea.querySelectorAll('tbody tr'), checkedValues);
            if (rows.some(row => row.length)) answer = rows;
        } else if (type === 'multi_answer') {
            const choices = checkedValues(controlArea);
            if (choices.length) answer = choices;
        } else if (type === 'single_answer' || type === 'rating_scale') {
            answer = controlArea.querySelector('input:checked')?.value;
        } else {
            answer = controlArea.querySelector('textarea, input, select')?.value;
        }
        if (answer !== undefined) state.answers[id] = answer;
        else delete state.answers[id];
        state.hasUnsavedChanges = true;
        validateField(id);
        if (!state.carryover) console.log('Answers updated:', state.answers);
    });

    return fieldset;
}

// --- 機能別ロジック ---

function setupPremiumFeatures() {
    // 多言語対応
    const { languageSelect } = DOMElements;
    if (!languageSelect) {
        console.error('Language select element not found.');
        return;
    }

    const availableLanguages = inferAvailableLanguages();
    const displayLanguages = availableLanguages.filter((locale) => locale !== 'ja');

    if (!availableLanguages.includes(state.currentLanguage)) {
        const requestedLocale = normalizeLocale(state.currentLanguage);
        state.currentLanguage = availableLanguages.includes(requestedLocale)
            ? requestedLocale
            : (availableLanguages[0] || 'ja');
    }

    languageSelect.innerHTML = ''; // 既存のオプションをクリア

    // デフォルトの「Language」オプションを追加
    const defaultOption = document.createElement('option');
    defaultOption.value = '';
    defaultOption.textContent = t('surveyAnswer.languageLabel');
    defaultOption.disabled = true;
    languageSelect.appendChild(defaultOption);

    availableLanguages.forEach(lang => {
        const langName = LANGUAGE_LABELS[lang] || lang;
        const option = document.createElement('option');
        option.value = lang;
        option.textContent = langName;
        languageSelect.appendChild(option);
    });

    // 現在の言語に基づいて選択状態を設定
    languageSelect.value = getCurrentLocale();

    // コンテナを表示
    const container = document.getElementById('language-switcher-container');
    if (container) {
        container.classList.toggle('hidden', availableLanguages.length <= 1);
    }

    // イベントリスナーを設定 (一度だけ)
    if (!languageSelect.dataset.listenerAttached) {
        languageSelect.dataset.listenerAttached = 'true';
        languageSelect.addEventListener('change', (e) => {
            const newLang = e.target.value;
            if (newLang !== state.currentLanguage) {
                state.currentLanguage = normalizeLocale(newLang);
                renderSurvey();
                state.carryoverForm?.renderPins();
                showToast(t('surveyAnswer.switchedLocale', { locale: LANGUAGE_LABELS[state.currentLanguage] || state.currentLanguage }));
            }
        });
    }
}

function saveDraft() {
    // 未保存の変更がない場合はスキップ
    if (!state.hasUnsavedChanges) {
        return;
    }

    const draftKey = `survey_draft_${state.surveyId}_${state.sessionId}`;
    
    // Create a copy of state.answers and remove bizcardImages for localStorage
    const answersToSave = { ...state.answers };
    if (answersToSave.bizcardImages) {
        delete answersToSave.bizcardImages;
    }

    localStorage.setItem(draftKey, JSON.stringify(answersToSave));
    state.hasUnsavedChanges = false;

    if (!state.carryover) console.log('自動保存: ドラフトを保存しました。', state.answers);
}

function validateField(questionId) {
    const question = state.surveyData.questions.find(q => q.id === questionId);
    const fieldset = document.querySelector(`fieldset[data-question-id="${CSS.escape(questionId)}"]`);
    if (!question || !fieldset) return;

    let isValid = true;
    if (question.required && question.type !== 'explanation_card') {
        const answer = state.answers[question.id];
        const isAnswered = answer && (Array.isArray(answer) ? answer.length > 0 : String(answer).trim() !== '');
        if (!isAnswered) {
            isValid = false;
        }
    }

    if (state.surveyData.mockAnswerCarryover && question.type === 'free_answer') {
        const input = fieldset.querySelector('input[type="text"]');
        if (input && input.pattern) {
            const warning = input.nextElementSibling;
            const invalid = input.validity.patternMismatch || !isValid;
            input.setAttribute('aria-invalid', String(invalid));
            warning.textContent = invalid ? '半角数字8桁で入力してください。' : '';
            warning.style.display = invalid ? 'block' : 'none';
            isValid = !invalid;
        }
    }

    if (isValid) {
        fieldset.classList.remove('border-error', 'border-2');
    } else {
        fieldset.classList.add('border-error', 'border-2');
    }
    return isValid;
}

function validateForm() {
    let isFormValid = true;
    state.surveyData.questions.forEach(question => {
        // validateFieldがエラー表示も担当する
        const isFieldValid = validateField(question.id);
        if (!isFieldValid) {
            isFormValid = false;
        }
    });
    return isFormValid;
}

// --- 連絡先（名刺画像 or 基本情報）バリデーション ---

// 回答送信に連絡先が必須か（設定が無ければ既定で有効）
function isContactInfoRequired() {
    return state.surveyData?.settings?.requireContactInfo !== false;
}

// 名刺画像（表・裏いずれか）が登録済みか
function hasBizcardImage() {
    const images = state.answers.bizcardImages;
    return !!(images && (images.front || images.back));
}

// 「名刺が手元に無い方」モーダルの基本4項目のうち、未入力の項目を返す
const CONTACT_FIELD_KEYS = {
    name: 'surveyAnswer.manualInput.fullName',
    email: 'surveyAnswer.manualInput.email',
    company: 'surveyAnswer.manualInput.company',
    phone: 'surveyAnswer.manualInput.phone',
};

function getMissingContactFields() {
    const info = state.answers.manualBizcardInfo || {};
    return Object.keys(CONTACT_FIELD_KEYS)
        .filter((key) => String(info[key] || '').trim() === '');
}

// 送信可否: 名刺画像あり、または基本4項目すべて入力済みならOK
function validateContactInfo() {
    if (!isContactInfoRequired()) return true;
    if (hasBizcardImage()) return true;
    return getMissingContactFields().length === 0;
}

// 不足項目を伝えるモーダルを表示
function showContactRequiredModal() {
    const missing = getMissingContactFields();
    const listHTML = missing.map((key) => `
        <li class="flex items-center gap-2 text-sm text-red-700">
            <span class="material-icons text-[18px]">error_outline</span>
            <span>${t(CONTACT_FIELD_KEYS[key])}</span>
        </li>
    `).join('');

    const body = `
        <div class="space-y-4">
            <p class="text-sm text-gray-700 leading-relaxed">
                ${t('surveyAnswer.contactRequired.descriptionHtml')}
            </p>
            <div class="bg-red-50 border border-red-200 rounded-lg p-4">
                <p class="text-xs font-bold text-red-700 mb-2">${t('surveyAnswer.contactRequired.missingHeader')}</p>
                <ul class="space-y-1.5">${listHTML}</ul>
            </div>
            <p class="text-xs text-gray-500">${t('surveyAnswer.contactRequired.note')}</p>
        </div>
    `;

    showModal(DOMElements.contactRequiredModal, t('surveyAnswer.contactRequired.title'), body, {
        saveText: t('surveyAnswer.contactRequired.openManualInput'),
        cancelText: t('surveyAnswer.contactRequired.close'),
        onSave: () => {
            DOMElements.contactRequiredModal.style.display = 'none';
            openManualInputModal();
        },
        onCancel: () => {
            DOMElements.contactRequiredModal.style.display = 'none';
        },
    });
}

async function handleSubmit() {
    if (state.isSubmitting || state.pendingImageReads) return;

    if (state.carryoverForm) {
        state.carryoverForm.checkExpiry();
        DOMElements.errorContainer.classList.add('hidden');
    }
    if (!validateForm()) {
        const invalid = state.carryoverForm && DOMElements.surveyForm.querySelector('[aria-invalid="true"]');
        if (invalid) {
            const card = invalid.closest('fieldset');
            card.querySelector('.accordion-header[data-state="closed"]')?.click();
            invalid.focus();
        } else {
            showToast(t('common.required'));
        }
        return;
    }

    // 名刺画像も基本情報も無い場合は送信を止め、不足項目を提示する
    if (!validateContactInfo()) {
        showContactRequiredModal();
        return;
    }

    state.isSubmitting = true;
    DOMElements.submitSurveyButton.disabled = true;
    showSubmittingModal(true);

    try {
        // 回答データを収集
        const finalAnswers = {
            surveyId: state.surveyId,
            submittedAt: new Date().toISOString(),
            answerLocale: getCurrentLocale(),
            answers: { ...state.answers },
        };

        // ダミーのアップロード処理
        await simulateUpload(finalAnswers);

        if (state.surveyData.mockAnswerCarryover) {
            if (state.carryoverForm.takeFailure()) {
                DOMElements.errorContainer.textContent = '送信に失敗しました。入力内容を確認して、もう一度送信してください。';
                DOMElements.errorContainer.classList.remove('hidden');
                DOMElements.errorContainer.scrollIntoView({ block: 'center' });
                state.isSubmitting = false;
                DOMElements.submitSurveyButton.disabled = false;
                showSubmittingModal(false);
                return;
            }
            state.carryoverForm.checkExpiry();
            if (!validateForm()) {
                state.isSubmitting = false;
                DOMElements.submitSurveyButton.disabled = false;
                showSubmittingModal(false);
                DOMElements.surveyForm.querySelector('[aria-invalid="true"]')?.focus();
                return;
            }
            await state.carryover.saveSuccessfulAnswer(finalAnswers.answers, state.carryoverForm.selected);
            const params = new URLSearchParams({ surveyId: state.surveyId, answerLocale: getCurrentLocale() });
            if (canAnswerAgain(state.surveyData, state.surveyId)) params.set('continuous', 'true');
            window.location.replace(`thankYouScreen.html?${params}`);
            return;
        }

        // ローカルストレージに保存
        const responseKey = `survey_response_${state.surveyId}_${Date.now()}`;
        localStorage.setItem(responseKey, JSON.stringify(finalAnswers));

        // ドラフトを削除
        localStorage.removeItem(`survey_draft_${state.surveyId}_${state.sessionId}`);
        state.hasUnsavedChanges = false;
        if (state.carryover) {
            await state.carryover.saveSuccessfulAnswer(finalAnswers.answers, state.carryoverForm.selected);
        }

        // サンクス画面へ遷移
        const thankYouSettings = state.surveyData.thankYouScreenSettings || state.surveyData.settings?.thankYouScreen || {};

        if (state.isPreviewMode) {
            // プレビュー: iframe内でサンクス画面をインライン描画
            const thankYouMessage = (thankYouSettings.thankYouMessage
                ? (typeof thankYouSettings.thankYouMessage === 'object'
                    ? (thankYouSettings.thankYouMessage[getCurrentLocale()] || thankYouSettings.thankYouMessage.ja || '')
                    : thankYouSettings.thankYouMessage)
                : '') || formatMessage(getCurrentLocale(), 'thankYouScreen.body');
            document.open();
            document.write(`<!DOCTYPE html><html lang="ja"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<script src="https://cdn.tailwindcss.com"><\/script>
</head><body class="bg-blue-50 min-h-screen flex items-center justify-center py-12 px-4">
<div class="max-w-md w-full bg-white rounded-lg shadow-xl p-10 text-center space-y-4">
  <svg class="mx-auto w-16 h-16 text-green-400" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
    <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
  </svg>
  <h2 class="text-2xl font-extrabold text-gray-900">${t('surveyAnswer.previewCompletedTitle')}</h2>
  <p class="text-sm text-gray-600">${thankYouMessage}</p>
  <p class="text-xs text-amber-600 font-bold mt-4">${t('surveyAnswer.previewCompletedNote')}</p>
</div>
</body></html>`);
            document.close();
            return;
        }

        let thankYouUrl = thankYouSettings.url || 'thankYouScreen.html';
        thankYouUrl += `?surveyId=${state.surveyId}`;
        thankYouUrl += `&answerLocale=${encodeURIComponent(getCurrentLocale())}`;
        if (canAnswerAgain(state.surveyData, state.surveyId)) {
            thankYouUrl += '&continuous=true';
        }
        window.location.href = thankYouUrl;

    } catch (error) {
        console.error('送信エラー:', error);
        displayError(t('surveyAnswer.submitFailed'));
        state.isSubmitting = false;
        DOMElements.submitSurveyButton.disabled = false;
        showSubmittingModal(false);
    }
}

async function simulateUpload(data) {
    let progress = 0;
    DOMElements.submittingProgressBar.style.width = '0%';
    DOMElements.submittingPercentage.textContent = '0%';

    return new Promise(resolve => {
        const interval = setInterval(() => {
            progress += Math.random() * 20;
            if (progress > 100) progress = 100;
            
            DOMElements.submittingProgressBar.style.width = `${progress}%`;
            DOMElements.submittingPercentage.textContent = `${Math.round(progress)}%`;

            if (progress >= 100) {
                clearInterval(interval);
                setTimeout(resolve, 300); // 100%表示を少し見せる
            }
        }, 200);
    });
}


// --- UIフィードバック関数 ---

function showToast(message) {
    if (!DOMElements.toastNotification || !DOMElements.toastMessage) {
        console.error('Toast elements not initialized.');
        return;
    }
    
    DOMElements.toastMessage.textContent = message;
    DOMElements.toastNotification.classList.remove('hidden');
    
    // 3秒後に非表示にする
    setTimeout(() => {
        DOMElements.toastNotification.classList.add('hidden');
    }, 3000);
}

function showLoading(show) {
    DOMElements.loadingIndicator.style.display = show ? 'flex' : 'none';
}

function showSubmittingModal(show) {
    DOMElements.submittingModal.style.display = show ? 'flex' : 'none';
}

function displayError(message) {
    DOMElements.surveyForm.classList.add('hidden');
    DOMElements.errorContainer.innerHTML = `<p>${message}</p>`;
    DOMElements.errorContainer.classList.remove('hidden');
}

// --- その他のユーティリティ ---

function setupHeaderScrollBehavior() {
    // Header has been removed.
}

function setupLeaveConfirmation() {


    // 戻るボタン対策
    window.addEventListener('popstate', (e) => {
        console.log('popstate event fired. hasUnsavedChanges:', state.hasUnsavedChanges); // <-- Add this line
        if (state.hasUnsavedChanges) {
            showModal(DOMElements.leaveConfirmModal, t('surveyAnswer.leaveConfirm.title'), t('surveyAnswer.leaveConfirm.body'), {
                saveText: t('surveyAnswer.leaveConfirm.leave'),
                cancelText: t('surveyAnswer.leaveConfirm.stay'),
                onSave: () => {
                    state.hasUnsavedChanges = false; // 離脱を許可
                    DOMElements.leaveConfirmModal.style.display = 'none'; // <-- Add this line
                    history.back(); // <-- 実際に前のページに戻る
                },
                onCancel: () => {
                    // 留まる場合、何もしない。ユーザーは既に現在のページに留まっている。
                    DOMElements.leaveConfirmModal.style.display = 'none'; // モーダルを閉じる
                    history.pushState(null, '', location.href); // <-- この行を追加: 履歴ポインタを現在のページに戻す
                }
            });
        } else {
            // 変更がない場合は、そのまま前のページに戻る
            // 何もしないことで、ブラウザのデフォルトの戻る動作が実行される
        }
    });

    // ページ内リンク対策
    document.body.addEventListener('click', (e) => {
        if (!state.hasUnsavedChanges) return;

        const anchor = e.target.closest('a');
        if (anchor && anchor.href && anchor.target !== '_blank') {
            if (location.origin !== anchor.origin || !anchor.hash) {
                 e.preventDefault();
                 showModal(DOMElements.leaveConfirmModal, t('surveyAnswer.leaveConfirm.title'), t('surveyAnswer.leaveConfirm.body'), {
                    saveText: t('surveyAnswer.leaveConfirm.leave'),
                    cancelText: t('surveyAnswer.leaveConfirm.stay'),
                    onSave: () => {
                        state.hasUnsavedChanges = false; // 離脱を許可
                        window.location.href = anchor.href;
                    },
                    onCancel: () => {}
                });
            }
        }
    }, true);
}

function disablePullToRefresh() {
    document.body.style.overscrollBehaviorY = 'contain';
}

function adjustColor(color, amount) {
    // Handles hex, rgb, and rgba colors
    let r, g, b;

    if (color.startsWith('#')) {
        color = color.slice(1);
        if (color.length === 3) {
            color = color.split('').map(c => c + c).join('');
        }
        r = parseInt(color.substring(0, 2), 16);
        g = parseInt(color.substring(2, 4), 16);
        b = parseInt(color.substring(4, 6), 16);
    } else if (color.startsWith('rgb')) {
        const parts = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        r = parseInt(parts[1], 10);
        g = parseInt(parts[2], 10);
        b = parseInt(parts[3], 10);
    } else {
        // Return a default if color format is unknown
        return { hex: '#4285F4', rgb: { r: 66, g: 133, b: 244 } };
    }
    
    r = Math.max(0, Math.min(255, r - amount));
    g = Math.max(0, Math.min(255, g - amount));
    b = Math.max(0, Math.min(255, b - amount));

    const hex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
    return { hex, rgb: { r, g, b } };
}

function updateDynamicColors(backgroundColor) {
    const darkerColor = adjustColor(backgroundColor, 40);

    // Update left border for required questions
    const requiredElements = document.querySelectorAll('.is-required');
    requiredElements.forEach(el => {
        el.style.borderLeftColor = darkerColor.hex;
    });

    // Create/update style tag for focus-within styles
    let styleTag = document.getElementById('dynamic-styles');
    if (!styleTag) {
        styleTag = document.createElement('style');
        styleTag.id = 'dynamic-styles';
        document.head.appendChild(styleTag);
    }
    
    const { r, g, b } = darkerColor.rgb;

    styleTag.innerHTML = `
        .survey-question-card:focus-within {
            border-color: ${darkerColor.hex};
            transform: translateY(-3px);
            box-shadow: 0 4px 12px 0 rgba(${r}, ${g}, ${b}, 0.25);
        }
    `;
}
