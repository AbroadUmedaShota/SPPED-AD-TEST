// @ts-check
const { test, expect } = require('@playwright/test');

const LIST_URL = '/02_dashboard/index.html';
const LONG_ACCOUNT = 'sample-account-with-a-long-address-for-the-layout-check-sample-account-with-a-long-address-for-the-layout-check@example.comさん';

for (const width of [320, 375, 767, 768, 820, 1440]) {
  test.describe(`アンケート一覧ヘッダー ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, reducedMotion: 'reduce', hasTouch: width < 1024 });

    test('幅に応じたロゴを表示し、アカウントとサイドバーを操作できる', async ({ page }, testInfo) => {
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/common/header.html*', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace('user@example.comさん', LONG_ACCOUNT);
        await route.fulfill({ response, body });
      });
      await page.goto(LIST_URL, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#surveyTableBody tr[data-id]').first()).toBeVisible({ timeout: 20000 });
      const header = page.locator('#header-placeholder header');
      const brand = header.getByRole('img', { name: 'SPEED AD', exact: true });
      const mark = brand.locator('img[src$="speed-ad-emblem-white.svg"]');
      const wordmark = brand.locator('img[src$="speed-ad-wordmark-horizontal-white.svg"]');
      const account = header.getByRole('link', { name: '現在のユーザー情報' });
      const showWordmark = width >= 768;
      await expect(brand.locator('img:visible')).toHaveCount(showWordmark ? 2 : 1);
      if (showWordmark) {
        await expect(wordmark).toBeVisible();
        await expect(wordmark).toHaveJSProperty('complete', true);
        expect(await wordmark.evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth > 0)).toBe(true);
      } else {
        await expect(wordmark).toBeHidden();
      }
      await expect(mark).toBeVisible();
      expect(await mark.evaluate((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)).toBe(true);
      const brandBox = await brand.boundingBox();
      const accountBox = await account.boundingBox();
      expect(await mark.boundingBox()).toMatchObject({ width: 32, height: 32 });
      if (!brandBox || !accountBox) throw new Error('ヘッダーの表示領域を取得できません');
      expect(brandBox.x + brandBox.width).toBeLessThan(accountBox.x);
      expect(accountBox.x + accountBox.width).toBeLessThanOrEqual(width);
      await expect(account).toHaveText(LONG_ACCOUNT);
      await expect(account).toHaveCSS('white-space', 'nowrap');
      await expect(account).toHaveCSS('text-overflow', 'ellipsis');
      if (width < 1024) {
        expect(await account.evaluate((link) => link.scrollWidth - link.clientWidth)).toBeGreaterThan(0);
      }

      const title = page.locator('.survey-list-title-row');
      if (width === 375 || width === 820) {
        expect((await title.boundingBox())?.x).toBe(width === 375 ? 16 : 24);
      }
      const menu = page.locator('#sidebarToggleMobile');
      const sidebar = page.locator('#sidebar');
      const overlay = page.locator('#mobileSidebarOverlay');
      if (width < 1024) {
        const expectSidebarClosed = async () => {
          await expect(sidebar).not.toHaveClass(/is-open-mobile/);
          await expect(overlay).not.toHaveClass(/is-visible/);
          await expect.poll(() => sidebar.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
        };
        await expectSidebarClosed();
        await menu.tap();
        await expect(sidebar).toHaveClass(/is-open-mobile/);
        await expect(overlay).toHaveClass(/is-visible/);
        await overlay.tap({ position: { x: width - 8, y: 130 } });
        await expectSidebarClosed();
      } else {
        await expect(menu).toBeHidden();
        await expect(sidebar).toBeVisible();
      }

      if (process.env.SPEED_AD_HEADER_EVIDENCE && testInfo.project.name === 'chrome') {
        await page.screenshot({ path: `${process.env.SPEED_AD_HEADER_EVIDENCE}/header-${width}.png` });
      }

      await (width < 1024 ? account.tap() : account.click());
      await expect(page.locator('#accountInfoModal')).toHaveAttribute('data-state', 'open');
      await expect(page.getByRole('heading', { name: 'アカウント情報' })).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}

test('ご請求内容一覧の共通ヘッダーには文字ロゴも表示する', async ({ page }) => {
  await page.goto('/02_dashboard/invoiceList.html', { waitUntil: 'domcontentloaded' });
  const brand = page.locator('#header-placeholder header').getByRole('img', { name: 'SPEED AD', exact: true });
  await expect(brand.locator('img[src$="speed-ad-wordmark-horizontal-white.svg"]')).toBeVisible();
  await expect(brand.locator('img[src$="speed-ad-emblem-white.svg"]')).toBeVisible();
});
