// @ts-check
const { test, expect } = require('@playwright/test');

/**
 * 名刺画像 ZIP ダウンロード（SPDAD2026-209）の確認。
 * アンケート一覧の「ダウンロードオプション」モーダルの中で、条件を選ぶ → ZIPを作成 → ダウンロード まで完結する。
 *
 * - 操作は実際のクリックとキー入力だけで行う（DOM を書き換える回避策は使わない）。
 * - 取得に失敗・削除後・12 本の再現は、モックの切り替え（URL の imageZipScenario、
 *   または左下のテスト用パネルの「画像データZIPの再現」）を使う。
 * - タッチ操作の端末でダウンロードの入口が出ないことは survey-list-responsive.spec.js で確認している。
 */

test.setTimeout(60000);
test.use({ viewport: { width: 1440, height: 900 } });

const LIST_URL = '/02_dashboard/index.html';
const SAMPLE_NAME = 'SPEED ADアンケートサンプル';
const SAMPLE_ID = 'sv_0003_26010';
const MODAL_WIDTH = 672;
const MODAL_HEIGHT = 660;

/** @param {import('@playwright/test').Page} page */
function collectErrors(page) {
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return errors;
}

/**
 * 一覧を開き、キーワードで絞ってからダウンロードオプションを開く。
 * @param {import('@playwright/test').Page} page
 * @param {{scenario?: string, keyword?: string}} [options]
 */
async function openDownloadModal(page, { scenario = '', keyword = SAMPLE_NAME } = {}) {
  await page.goto(scenario ? `${LIST_URL}?imageZipScenario=${scenario}` : LIST_URL);
  await page.waitForFunction(() => document.querySelector('#user_select')?.options.length >= 4, null, { timeout: 30000 });
  await page.locator('#searchKeyword').fill(keyword);
  const row = page.locator('#surveyTableBody tr[data-id]', { hasText: keyword });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'データダウンロード' }).click();
  const modal = page.locator('#downloadOptionsModal');
  await expect(modal).toHaveAttribute('data-state', 'open');
  return modal;
}

/**
 * モーダルが閉じたこと。閉じたモーダルは、消えるアニメーションのあと DOM から取り除かれる。
 * @param {import('@playwright/test').Locator} modal
 */
async function expectClosed(modal) {
  await expect.poll(async () => {
    if ((await modal.count()) === 0) return 'closed';
    return modal.getAttribute('data-state').catch(() => 'closed');
  }).toBe('closed');
}

/** @param {import('@playwright/test').Page} page */
async function expectModalSize(page, width = MODAL_WIDTH, height = MODAL_HEIGHT) {
  const content = page.locator('#downloadOptionsModal > .download-modal');
  // 開くときの拡大のアニメーションが終わるまで待つ
  await expect.poll(async () => {
    const box = await content.boundingBox();
    return box ? `${Math.round(box.width)}x${Math.round(box.height)}` : '';
  }).toBe(`${width}x${height}`);
}

/**
 * ステップ表示の状態を返す（done: チェック済み、current: いまのステップ、todo: まだ）。
 * @param {import('@playwright/test').Page} page
 */
async function readSteps(page) {
  return page.locator('#imageZipBody .zip-step').evaluateAll((steps) => steps.map((step) => {
    if (step.classList.contains('is-done')) return 'done';
    if (step.classList.contains('is-current')) return 'current';
    return 'todo';
  }));
}

/** @param {import('@playwright/test').Page} page */
async function goToZipForm(page) {
  await page.locator('#downloadImageZipBtn').click();
  await expect(page.locator('#downloadOptionsModalTitle')).toHaveText('画像データのダウンロード');
  await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'form');
}

/** @param {import('@playwright/test').Page} page */
async function createZipAndWait(page) {
  await page.getByRole('button', { name: 'ZIPを作成' }).click();
  await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'creating');
  await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'ready', { timeout: 20000 });
}

test.describe('画像データのZIPダウンロード（パソコン 1440×900）', () => {
  test('受入1〜4: 画像データを押すと同じ大きさのまま条件→作成中→完了へ進み、←でデータ選択に戻れる', async ({ page }) => {
    const errors = collectErrors(page);
    const modal = await openDownloadModal(page);
    await expectModalSize(page);
    await expect(page.locator('#downloadOptionsModalTitle')).toHaveText('ダウンロードオプション');
    await expect(page.locator('#downloadOptionsSurveyLabel')).toHaveText(`${SAMPLE_ID}｜${SAMPLE_NAME}`);
    await expect(modal.getByText('画像データは、次の画面で条件を選んでZIPを作成します。')).toBeVisible();
    await expect(page.locator('#downloadImageZipBtn')).toHaveAttribute('aria-label', '画像データ：条件を選んでZIPを作成する画面へ進む');
    await expect(modal.locator('[data-download-status="image"]')).toHaveText('利用可能');
    await expect(page.locator('#downloadZipBackBtn')).toBeHidden();

    // B. 条件を選ぶ: 期間の欄はなく、画像の種類は 3 つとも選択、テスト回答はオフ
    await goToZipForm(page);
    await expectModalSize(page);
    expect(await readSteps(page)).toEqual(['current', 'todo', 'todo']);
    await expect(page.locator('#downloadZipBackBtn')).toBeVisible();
    for (const name of ['名刺表', '名刺裏', '手書き回答画像']) {
      await expect(page.getByRole('checkbox', { name })).toBeChecked();
    }
    const testSwitch = page.getByRole('switch', { name: 'テスト回答を含める' });
    await expect(testSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('#imageZipBody').getByText('期間', { exact: true })).toHaveCount(0);

    // 受入3: 全部外すと「ZIPを作成」が押せず、案内が出る
    const createButton = page.getByRole('button', { name: 'ZIPを作成' });
    for (const name of ['名刺表', '名刺裏', '手書き回答画像']) {
      await page.locator('.zip-kind', { hasText: name }).click();
    }
    await expect(createButton).toBeDisabled();
    await expect(page.getByText('画像の種類を1つ以上選んでください。')).toBeVisible();
    await page.locator('.zip-kind', { hasText: '名刺表' }).click();
    await expect(createButton).toBeEnabled();
    await expect(page.getByText('画像の種類を1つ以上選んでください。')).toBeHidden();
    await testSwitch.click();
    await expect(testSwitch).toHaveAttribute('aria-checked', 'true');

    // 受入4: C. 作成中 → D. 完了
    await createButton.click();
    const body = page.locator('#imageZipBody');
    await expect(body).toHaveAttribute('data-zip-view', 'creating');
    await expectModalSize(page);
    expect(await readSteps(page)).toEqual(['done', 'current', 'todo']);
    await expect(body.getByText('ZIPを作成しています')).toBeVisible();
    await expect(body.locator('[data-zip-now-head]')).toHaveText(/^全 3 本のうち [1-3] 本目を作成中$/);
    await expect(body.locator('[data-zip-meta]')).toHaveText(/^[\d,]+ \/ [\d,]+点を処理済み$/);
    await expect(body.getByText(/^受付 \d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/)).toBeVisible();
    const conditions = body.locator('.zip-conditions__item dd');
    await expect(conditions).toHaveText(['全て', '名刺表', '含む']);
    const firstProgress = Number(await body.getByRole('progressbar').getAttribute('aria-valuenow'));
    await expect.poll(async () => Number(await body.getByRole('progressbar').getAttribute('aria-valuenow'))).toBeGreaterThan(firstProgress);
    await expect(page.locator('#imageZipFooter').getByRole('button')).toHaveText(['閉じる']);

    await expect(body).toHaveAttribute('data-zip-view', 'ready', { timeout: 20000 });
    await expectModalSize(page);
    expect(await readSteps(page), 'D ではステップ 3 にもチェックが入る').toEqual(['done', 'done', 'done']);
    await expect(body.getByText('作成完了')).toBeVisible();
    await expect(body.getByText('ZIP 全 3 本')).toBeVisible();
    await expect(body.getByText(/^作成日時 \d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/)).toBeVisible();
    await expect(body.getByText('ZIPは作成から24時間後に自動で削除されます。')).toBeVisible();
    await expect(body.locator('.zip-file[data-file-no]')).toHaveCount(3);
    await expect(page.locator('#imageZipFooter').getByRole('button')).toHaveText(['閉じる']);

    // 行の「ダウンロード」でその行が取得済みになる。ボタンは残る
    const firstRow = body.locator('.zip-file[data-file-no]').first();
    await firstRow.getByRole('button').click();
    await expect(firstRow.getByText('取得済み')).toBeVisible();
    await expect(firstRow.getByRole('button')).toContainText('ダウンロード');
    await expect(body.locator('.zip-file[data-file-no]').nth(1).getByText('取得済み')).toHaveCount(0);

    // 受入2: ←でデータ選択に戻る。依頼の状態は保たれ、バッジは「ZIP作成済み」
    await page.locator('#downloadZipBackBtn').click();
    await expect(page.locator('#downloadOptionsModalTitle')).toHaveText('ダウンロードオプション');
    await expectModalSize(page);
    await expect(modal.locator('[data-download-status="image"]')).toHaveText('ZIP作成済み');
    await page.locator('#downloadImageZipBtn').click();
    await expect(body).toHaveAttribute('data-zip-view', 'ready');
    await expect(body.locator('.zip-file[data-file-no]').first().getByText('取得済み')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('受入5: モーダルを閉じても作成が続き、完了のトーストの「結果を見る」と開き直しで完了の画面に戻れる', async ({ page }) => {
    const errors = collectErrors(page);
    const modal = await openDownloadModal(page);
    await goToZipForm(page);
    await page.getByRole('button', { name: 'ZIPを作成' }).click();
    await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'creating');

    // 作成中に閉じる。進み具合のバーが動いている最中でも、閉じたモーダルは DOM に残らない
    await page.locator('#imageZipFooter').getByRole('button', { name: '閉じる' }).click();
    await expectClosed(modal);
    await expect(modal).toHaveCount(0);

    const toast = page.locator('#toastNotification');
    await expect(toast).toContainText(`画像データのZIP作成が完了しました（${SAMPLE_ID}）`, { timeout: 20000 });
    await toast.getByRole('button', { name: '結果を見る' }).click();
    await expect(modal).toHaveAttribute('data-state', 'open');
    await expect(page.locator('#downloadOptionsModalTitle')).toHaveText('画像データのダウンロード');
    await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'ready');
    await expectModalSize(page);

    // 閉じて、一覧から開き直しても完了の画面に戻れる
    await page.locator('#closeDownloadOptionsModalBtn').click();
    await expectClosed(modal);
    await page.locator('#surveyTableBody tr[data-id]', { hasText: SAMPLE_NAME }).getByRole('button', { name: 'データダウンロード' }).click();
    await expect(modal).toHaveAttribute('data-state', 'open');
    await expect(modal.locator('[data-download-status="image"]')).toHaveText('ZIP作成済み');
    await page.locator('#downloadImageZipBtn').click();
    await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'ready');

    // 閉じたあとは、背面のスクロール停止が残らない
    await page.locator('#imageZipFooter').getByRole('button', { name: '閉じる' }).click();
    await expectClosed(modal);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
    expect(errors).toEqual([]);
  });

  test('受入6・7: ファイル名は「アンケートID_アンケート名_3桁連番.zip」。12 本のときは一覧の中だけがスクロールする', async ({ page }) => {
    const errors = collectErrors(page);
    await openDownloadModal(page, { scenario: 'many' });
    await goToZipForm(page);
    await createZipAndWait(page);

    const body = page.locator('#imageZipBody');
    await expect(body.getByText('ZIP 全 12 本')).toBeVisible();
    const rows = body.locator('.zip-file[data-file-no]');
    await expect(rows).toHaveCount(12);
    const names = await rows.locator('.zip-file__name').evaluateAll((elements) => elements.map((element) => element.getAttribute('title')));
    expect(names).toEqual(Array.from({ length: 12 }, (_, index) => `${SAMPLE_ID}_${SAMPLE_NAME}_${String(index + 1).padStart(3, '0')}.zip`));

    // 取得済みの印が出て名前の欄が狭くなっても、連番（_001.zip）は隠れない
    const firstRow = rows.first();
    await firstRow.getByRole('button').click();
    await expect(firstRow.getByText('取得済み')).toBeVisible();
    const head = firstRow.locator('.zip-ellipsis__head');
    const tail = firstRow.locator('.zip-ellipsis__tail');
    await expect(tail).toHaveText('_001.zip');
    expect(await head.evaluate((element) => element.scrollWidth > element.clientWidth), '名前の前半は「…」で省略される').toBe(true);
    expect(await tail.evaluate((element) => element.scrollWidth <= element.clientWidth), '連番は省略されない').toBe(true);
    const rowBox = await firstRow.boundingBox();
    const tailBox = await tail.boundingBox();
    if (!rowBox || !tailBox) throw new Error('ファイルの行が見つかりません');
    expect(tailBox.x + tailBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);

    // 一覧の中だけがスクロールし、帯と下部ボタンは動かない
    const list = body.locator('.zip-files');
    const banner = body.locator('.zip-banner');
    const closeButton = page.locator('#imageZipFooter').getByRole('button', { name: '閉じる' });
    const allRow = body.locator('.zip-file--all');
    const bannerBefore = await banner.boundingBox();
    const closeBefore = await closeButton.boundingBox();
    const allRowBefore = await allRow.boundingBox();
    await list.hover();
    await page.mouse.wheel(0, 500);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await body.evaluate((element) => element.scrollTop), '本文そのものは動かない').toBe(0);
    expect(await banner.boundingBox()).toEqual(bannerBefore);
    expect(await closeButton.boundingBox()).toEqual(closeBefore);
    // 「全件ダウンロード」の行は、一覧をスクロールしても先頭に残り、押せる
    expect(await allRow.boundingBox(), '全件ダウンロードの行は動かない').toEqual(allRowBefore);
    await expect(body.getByRole('button', { name: '全件ダウンロード' })).toBeInViewport({ ratio: 1 });
    await expect(rows.last().getByRole('button')).toBeVisible();

    // 下の行を取得しても、一覧のスクロール位置は先頭に戻らない
    // 押す前にボタンを見える位置まで送っておく（クリックの直前に自動で送られる分を、比較に混ぜないため）
    await rows.last().getByRole('button').scrollIntoViewIfNeeded();
    const scrollBefore = await list.evaluate((element) => element.scrollTop);
    expect(scrollBefore).toBeGreaterThan(0);
    await rows.last().getByRole('button').click();
    await expect(rows.last().getByText('取得済み')).toBeVisible();
    expect(await list.evaluate((element) => element.scrollTop)).toBe(scrollBefore);
    await expectModalSize(page);
    expect(errors).toEqual([]);
  });

  test('受入8: 取得に失敗した行の「再作成」は失敗したファイルだけを作り直し、ほかの行の状態は変えない', async ({ page }) => {
    const errors = collectErrors(page);
    await openDownloadModal(page, { scenario: 'failedMulti' });
    await goToZipForm(page);
    await createZipAndWait(page);

    const body = page.locator('#imageZipBody');
    const rows = body.locator('.zip-file[data-file-no]');
    await rows.nth(0).getByRole('button').click();
    await expect(rows.nth(0).getByText('取得済み')).toBeVisible();
    await rows.nth(1).getByRole('button').click();
    await rows.nth(2).getByRole('button').click();

    // E. 失敗した行だけ赤く表示。D の画面のまま
    for (const index of [1, 2]) {
      await expect(rows.nth(index)).toHaveClass(/is-failed/);
      await expect(rows.nth(index).getByText('取得に失敗しました。再作成してください。')).toBeVisible();
      await expect(rows.nth(index).getByRole('button')).toContainText('再作成');
    }
    await expect(rows.nth(0)).not.toHaveClass(/is-failed/);
    await expect(body).toHaveAttribute('data-zip-view', 'ready');

    // 「再作成」→ C に戻り、失敗したファイルだけを順番に作り直す
    await rows.nth(1).getByRole('button', { name: /再作成/ }).click();
    await expect(body).toHaveAttribute('data-zip-view', 'creating');
    await expect(body.getByText('ZIPを再作成しています')).toBeVisible();
    await expect(body.locator('[data-zip-now-tail]')).toHaveText('_002.zip を再作成中');
    await expect(body.locator('[data-zip-now]')).toHaveAttribute('title', `${SAMPLE_ID}_${SAMPLE_NAME}_002.zip を再作成中`);
    await expect(body.locator('[data-zip-meta]')).toHaveText('再作成 1 / 2 本目・ほかのZIPはそのまま使えます');
    await expect(body.locator('[data-zip-now-tail]')).toHaveText('_003.zip を再作成中', { timeout: 10000 });
    await expect(body.locator('[data-zip-meta]')).toHaveText('再作成 2 / 2 本目・ほかのZIPはそのまま使えます');
    await expectModalSize(page);

    // 100% で D に戻る。失敗の表示は消え、ダウンロードできる。1 本目は取得済みのまま
    await expect(body).toHaveAttribute('data-zip-view', 'ready', { timeout: 20000 });
    expect(await readSteps(page)).toEqual(['done', 'done', 'done']);
    await expect(rows.nth(0).getByText('取得済み')).toBeVisible();
    for (const index of [1, 2]) {
      await expect(rows.nth(index)).not.toHaveClass(/is-failed/);
      await expect(rows.nth(index).getByText('取得済み')).toHaveCount(0);
      await expect(rows.nth(index).getByRole('button')).toContainText('ダウンロード');
    }
    await rows.nth(1).getByRole('button').click();
    await expect(rows.nth(1).getByText('取得済み')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('一覧の先頭の「全件ダウンロード」の行で、取得に失敗していない ZIP をまとめて取得できる', async ({ page }) => {
    const errors = collectErrors(page);
    await openDownloadModal(page, { scenario: 'failed' });
    await goToZipForm(page);
    await createZipAndWait(page);

    const body = page.locator('#imageZipBody');
    const rows = body.locator('.zip-file[data-file-no]');
    const downloadAll = body.getByRole('button', { name: '全件ダウンロード' });

    // 一覧の先頭の行で、ZIP の行と同じ見た目（同じ幅・同じ高さ、ボタンの右端も同じ）
    const allRow = body.locator('.zip-files > li').first().locator('.zip-file--all');
    await expect(allRow).toBeVisible();
    await expect(allRow.locator('.zip-file__name')).toHaveText('全件ダウンロード');
    await expect(allRow.locator('.zip-file__meta')).toHaveText('全 3 本・合計 358.0 MiB');
    const allRowBox = await allRow.boundingBox();
    const firstRowBox = await rows.first().boundingBox();
    const allBox = await downloadAll.boundingBox();
    const firstButtonBox = await rows.first().getByRole('button').boundingBox();
    if (!allRowBox || !firstRowBox || !allBox || !firstButtonBox) throw new Error('全件ダウンロードの行が見つかりません');
    expect(allRowBox.y + allRowBox.height).toBeLessThanOrEqual(firstRowBox.y);
    expect(allRowBox.width).toBe(firstRowBox.width);
    expect(allRowBox.height).toBe(firstRowBox.height);
    expect(Math.round(allBox.x + allBox.width)).toBe(Math.round(firstButtonBox.x + firstButtonBox.width));

    // 2 本目だけ取得に失敗する再現。1・3 本目は取得済み、2 本目は失敗の表示になる
    await downloadAll.click();
    await expect(rows.nth(0).getByText('取得済み')).toBeVisible();
    await expect(rows.nth(2).getByText('取得済み')).toBeVisible();
    await expect(rows.nth(1)).toHaveClass(/is-failed/);
    await expect(rows.nth(1).getByRole('button')).toContainText('再作成');
    await expect(downloadAll).toBeEnabled();
    await expectModalSize(page);

    // 再作成のあとは、もう一度押すと全件が取得済みになる
    await rows.nth(1).getByRole('button', { name: /再作成/ }).click();
    await expect(body).toHaveAttribute('data-zip-view', 'ready', { timeout: 20000 });
    await body.getByRole('button', { name: '全件ダウンロード' }).click();
    for (let index = 0; index < 3; index += 1) {
      await expect(rows.nth(index).getByText('取得済み')).toBeVisible();
    }

    // 削除後の画面には出さない
    await page.locator('#imageZipScenarioSelect').selectOption('expired');
    await expect(body).toHaveAttribute('data-zip-view', 'expired');
    await expect(body.getByRole('button', { name: '全件ダウンロード' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('受入9: 同じ条件でもう一度「ZIPを作成」を押しても新しく作らず、いまの依頼を表示する', async ({ page }) => {
    const errors = collectErrors(page);
    await openDownloadModal(page);
    await goToZipForm(page);
    await createZipAndWait(page);

    const body = page.locator('#imageZipBody');
    await body.locator('.zip-file[data-file-no]').first().getByRole('button').click();
    await expect(body.locator('.zip-file[data-file-no]').first().getByText('取得済み')).toBeVisible();

    // 完了済みの依頼と同じ条件 → 作り直さず、取得済みの状態もそのまま
    await body.getByRole('button', { name: '条件を変更' }).click();
    await expect(body).toHaveAttribute('data-zip-view', 'form');
    await page.getByRole('button', { name: 'ZIPを作成' }).click();
    await expect(body).toHaveAttribute('data-zip-view', 'ready');
    await expect(body.getByText('同じ条件のため、作成済みのZIPを表示しています。')).toBeVisible();
    await expect(body.locator('.zip-file[data-file-no]').first().getByText('取得済み')).toBeVisible();

    // 条件を変えると新しく作る。作成中に画像データを開き直すと、その進み具合に戻る
    await body.getByRole('button', { name: '条件を変更' }).click();
    await page.locator('.zip-kind', { hasText: '名刺裏' }).click();
    await page.getByRole('button', { name: 'ZIPを作成' }).click();
    await expect(body).toHaveAttribute('data-zip-view', 'creating');
    await expect(body.getByText('同じ条件の依頼が作成中のため、その進み具合を表示しています。')).toHaveCount(0);
    await expect(body.locator('.zip-conditions__item dd').nth(1)).toHaveText('名刺表・手書き回答画像');
    await page.locator('#downloadZipBackBtn').click();
    await expect(page.locator('[data-download-status="image"]')).toHaveText('ZIP作成中');
    await page.locator('#downloadImageZipBtn').click();
    await expect(body).toHaveAttribute('data-zip-view', 'creating');
    expect(errors).toEqual([]);
  });

  test('受入10: 24 時間が過ぎた依頼は削除後の表示になり、「同じ条件でもう一度作成」で作り直せる', async ({ page }) => {
    const errors = collectErrors(page);
    await openDownloadModal(page);
    await goToZipForm(page);
    await createZipAndWait(page);

    // テスト用パネルで「削除後」に切り替える（作成済みの依頼が 24 時間を過ぎた状態になる）
    await page.locator('#imageZipScenarioSelect').selectOption('expired');
    const body = page.locator('#imageZipBody');
    await expect(body).toHaveAttribute('data-zip-view', 'expired');
    await expectModalSize(page);
    expect(await readSteps(page), 'F ではステップ 3 はいまのステップ（チェックなし）').toEqual(['done', 'done', 'current']);
    await expect(body.getByText('ZIPは削除されました')).toBeVisible();
    await expect(body.getByText('作成から24時間が過ぎたため、自動で削除されました。同じ条件でもう一度作成できます。')).toBeVisible();
    const rows = body.locator('.zip-file[data-file-no]');
    await expect(rows).toHaveCount(3);
    for (let index = 0; index < 3; index += 1) {
      await expect(rows.nth(index).getByText('削除済み')).toBeVisible();
      await expect(rows.nth(index).getByRole('button')).toBeDisabled();
    }
    await expect(page.locator('#imageZipFooter').getByRole('button')).toHaveText(['閉じる', '同じ条件でもう一度作成']);

    await page.locator('#imageZipScenarioSelect').selectOption('normal');
    await page.getByRole('button', { name: '同じ条件でもう一度作成' }).click();
    await expect(body).toHaveAttribute('data-zip-view', 'creating');
    await expect(body.getByText('ZIPを作成しています')).toBeVisible();
    await expect(body).toHaveAttribute('data-zip-view', 'ready', { timeout: 20000 });
    await expect(rows.first().getByRole('button')).toBeEnabled();
    expect(errors).toEqual([]);
  });

  test('受入11: 回答データ・名刺入力データの選択と期間、利用できないときの理由の表示は変わらない', async ({ page }) => {
    const errors = collectErrors(page);
    const modal = await openDownloadModal(page);
    await expect(page.locator('#download_answer')).toBeChecked();
    await expect(page.locator('#period_all')).toBeChecked();
    for (const key of ['answer', 'business_card_answer', 'business_card']) {
      await expect(modal.locator(`[data-download-status="${key}"]`)).toHaveText('利用可能');
    }

    await page.locator('label[for="download_business_card"]').click();
    await expect(page.locator('#download_business_card')).toBeChecked();
    await expect(page.locator('label[for="download_business_card"]')).toHaveClass(/selected/);
    await page.locator('label[for="period_custom"]').click();
    await expect(page.locator('#download_start_date')).toHaveValue('2026-06-01');
    await expect(page.locator('#download_end_date')).toHaveValue('2026-06-15');
    await expect(page.locator('#download_start_time')).toHaveValue('00:00');
    await expect(page.locator('#download_end_time')).toHaveValue('24:00');
    await expectModalSize(page);

    // 期間指定は、画像データの作成条件にもそのまま使う
    await page.locator('#downloadImageZipBtn').click();
    await page.getByRole('button', { name: 'ZIPを作成' }).click();
    await expect(page.locator('#imageZipBody .zip-conditions__item dd').first()).toHaveText('2026-06-01 00:00〜2026-06-15 24:00');
    await page.locator('#downloadZipBackBtn').click();
    await expect(page.locator('#download_business_card')).toBeChecked();
    await expect(page.locator('#period_custom')).toBeChecked();

    await page.locator('#downloadSubmitBtn').click();
    await expect(page.locator('#toastNotification')).toHaveText('データダウンロード機能は未実装です。');
    await page.locator('#cancelDownloadBtn').click();
    await expectClosed(modal);
    expect(errors).toEqual([]);
  });

  test('画像データが利用不可のアンケートでは次の画面へ進まず、理由を出す', async ({ page }) => {
    const errors = collectErrors(page);
    const modal = await openDownloadModal(page, { keyword: 'sv_0001_26008' });
    await expect(modal.locator('[data-download-status="image"]')).toHaveText('利用不可');
    const message = page.locator('#downloadOptionsTypeMessage');
    await expect(message).toBeHidden();

    await page.locator('#downloadImageZipBtn').click();
    await expect(page.locator('#downloadOptionsModalTitle')).toHaveText('ダウンロードオプション');
    await expect(page.locator('#imageZipBody')).toBeHidden();
    await expect(message).toBeVisible();
    await expect(message).toHaveText(/ダウンロードできません。$/);
    expect(errors).toEqual([]);
  });

  test('受入14: キーボードだけで、画像の種類・スイッチ・各ボタンを操作できる', async ({ page }) => {
    const errors = collectErrors(page);
    await openDownloadModal(page);
    await page.locator('#downloadImageZipBtn').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'form');

    // 画面が切り替わった直後はタイトルにフォーカスがあり、Tab で × → 画像の種類 → スイッチ → ボタンの順に進む
    await expect(page.locator('#downloadOptionsModalTitle')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#closeDownloadOptionsModalBtn')).toBeFocused();
    await page.keyboard.press('Tab');
    const front = page.getByRole('checkbox', { name: '名刺表' });
    await expect(front).toBeFocused();
    await page.keyboard.press('Space');
    await expect(front).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(front).toBeChecked();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const testSwitch = page.getByRole('switch', { name: 'テスト回答を含める' });
    await expect(testSwitch).toBeFocused();
    await page.keyboard.press('Space');
    await expect(testSwitch).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Enter');
    await expect(testSwitch).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'キャンセル' }).last()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'ZIPを作成' })).toBeFocused();
    await page.keyboard.press('Enter');

    // 作成中 → 完了。描き直しのあともフォーカスはモーダルの中に残る
    const body = page.locator('#imageZipBody');
    await expect(body).toHaveAttribute('data-zip-view', 'creating');
    await expect(body).toHaveAttribute('data-zip-view', 'ready', { timeout: 20000 });
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#downloadOptionsModal'))), 'フォーカスはモーダルの中').toBe(true);

    const firstDownload = body.locator('.zip-file[data-file-no]').first().getByRole('button');
    await firstDownload.focus();
    await page.keyboard.press('Enter');
    await expect(body.locator('.zip-file[data-file-no]').first().getByText('取得済み')).toBeVisible();
    await expect(firstDownload, '描き直しのあとも同じ行のボタンにフォーカスが残る').toBeFocused();

    await page.locator('#downloadZipBackBtn').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#downloadOptionsModalTitle')).toHaveText('ダウンロードオプション');
    await expect(page.locator('#downloadImageZipBtn')).toBeFocused();
    await page.keyboard.press('Escape');
    await expectClosed(page.locator('#downloadOptionsModal'));
    expect(errors).toEqual([]);
  });
});

const SIZES = [
  { name: '1440×900', width: 1440, height: 900, modalHeight: MODAL_HEIGHT },
  { name: '1280×800', width: 1280, height: 800, modalHeight: MODAL_HEIGHT },
  { name: '1024×768', width: 1024, height: 768, modalHeight: MODAL_HEIGHT },
  // 画面の高さが足りないときは、上下 16px ずつ空けた高さまで縮む
  { name: '1024×650（高さが足りない画面）', width: 1024, height: 650, modalHeight: 650 - 32 },
];

for (const size of SIZES) {
  test.describe(`受入13: ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test('横スクロールが出ず、下部ボタンが画面内にある（データ選択・条件・作成中・12 本の完了）', async ({ page }) => {
      const errors = collectErrors(page);
      const modal = await openDownloadModal(page, { scenario: 'many' });
      const content = modal.locator('> .download-modal');

      const expectFits = async (label) => {
        await expectModalSize(page, MODAL_WIDTH, size.modalHeight);
        const box = await content.boundingBox();
        if (!box) throw new Error('モーダルが見つかりません');
        expect(box.y, `${label}: 上端が画面内`).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, `${label}: 下端が画面内`).toBeLessThanOrEqual(size.height);
        const overflow = await page.evaluate(() => {
          const overlay = document.getElementById('downloadOptionsModal');
          const dialog = overlay?.querySelector('.download-modal');
          const bodies = Array.from(overlay?.querySelectorAll('.download-modal__body') || []);
          return {
            page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            overlay: overlay ? overlay.scrollWidth - overlay.clientWidth : 0,
            dialog: dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
            body: Math.max(0, ...bodies.map((element) => element.scrollWidth - element.clientWidth)),
          };
        });
        expect(overflow, `${label}: 横スクロール`).toEqual({ page: 0, overlay: 0, dialog: 0, body: 0 });
      };

      await page.locator('label[for="period_custom"]').click();
      await expect(page.locator('#download_start_date')).toBeVisible();
      await expectFits('データ選択');
      await expect(page.locator('#cancelDownloadBtn')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#downloadSubmitBtn')).toBeInViewport({ ratio: 1 });

      await page.locator('#downloadImageZipBtn').click();
      await expectFits('条件を選ぶ');
      const createButton = page.getByRole('button', { name: 'ZIPを作成' });
      await expect(createButton).toBeInViewport({ ratio: 1 });

      await createButton.click();
      await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'creating');
      await expectFits('作成中');
      const closeButton = page.locator('#imageZipFooter').getByRole('button', { name: '閉じる' });
      await expect(closeButton).toBeInViewport({ ratio: 1 });

      await expect(page.locator('#imageZipBody')).toHaveAttribute('data-zip-view', 'ready', { timeout: 20000 });
      await expectFits('完了（12 本）');
      await expect(closeButton).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#imageZipBody .zip-banner')).toBeInViewport({ ratio: 1 });
      expect(errors).toEqual([]);
    });
  });
}
