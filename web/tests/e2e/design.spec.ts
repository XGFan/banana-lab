import { expect, test, type Locator } from '@playwright/test';

// joy 设计语言：同一行的输入框、下拉、按钮等高，桌面 30px（--joy-control），触屏放大到 44px。
const DESKTOP_HEIGHT = 30;
const COARSE_HEIGHT = 44;
const TOLERANCE = 0.5;

async function expectSameRow(controls: Locator[], targetHeight: number) {
  const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
  for (const box of boxes) {
    expect(box).not.toBeNull();
    expect(Math.abs(box!.height - targetHeight)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(box!.height - boxes[0]!.height)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(box!.y - boxes[0]!.y)).toBeLessThanOrEqual(TOLERANCE);
  }
}

test('参数面板同一行的下拉与数字输入框等高（桌面 30px，触屏 44px）', async ({ page }) => {
  await page.goto('/txt2img');

  const modelSelect = page.locator('#model-selector');
  await expect.poll(() => modelSelect.inputValue(), { timeout: 10000 }).not.toBe('');
  await modelSelect.selectOption('gpt-image-2');

  // gpt-image-2 的参数面板里，输出格式（下拉）与压缩率（数字输入框）排在同一行
  const outputFormat = page.locator('#param-output_format');
  const outputCompression = page.locator('#param-output_compression');
  await expect(outputFormat).toBeVisible();
  await expect(outputCompression).toBeVisible();

  await expectSameRow([outputFormat, outputCompression], DESKTOP_HEIGHT);
  const modelBox = await modelSelect.boundingBox();
  expect(Math.abs(modelBox!.height - DESKTOP_HEIGHT)).toBeLessThanOrEqual(TOLERANCE);

  await page.evaluate(() => document.documentElement.setAttribute('data-pointer', 'coarse'));
  await expectSameRow([outputFormat, outputCompression], COARSE_HEIGHT);
});

test('归档页筛选行的时间输入框与筛选按钮等高（桌面 30px）', async ({ page }) => {
  await page.goto('/archive');
  await expect(page.getByRole('heading', { name: '全局归档库' })).toBeVisible();

  await expectSameRow(
    [
      page.getByTestId('archive-filter-from'),
      page.getByTestId('archive-filter-to'),
      page.getByTestId('archive-filter-apply'),
    ],
    DESKTOP_HEIGHT,
  );
});
