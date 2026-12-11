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

// 编辑器 SDK 的样式只作用在 [data-prompt-editor] 内，不再带全局工具类，图库弹窗按 banana 自己的断点排版。
test('图库弹窗在 1440 宽下筛选行横排，网格列数按断点类生效', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const images = Array.from({ length: 12 }, (_, i) => ({
    id: `layout-img-${i}`,
    origin: 'generated',
    file_path: `/test/path/layout-${i}.png`,
    created_at: new Date().toISOString(),
  }));
  await page.route('**/api/library**', (route) => route.fulfill({ json: images }));

  await page.goto('/img2img');
  await page.getByTestId('upload-card').getByRole('button', { name: 'Library' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();

  const searchBox = await page.getByTestId('library-search').boundingBox();
  const dateBox = await page.getByTestId('library-date').boundingBox();
  const typeBox = await page.getByTestId('library-type').boundingBox();
  expect(Math.abs(searchBox!.y - dateBox!.y)).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(searchBox!.y - typeBox!.y)).toBeLessThanOrEqual(TOLERANCE);
  expect(searchBox!.x + searchBox!.width).toBeLessThanOrEqual(dateBox!.x);

  // 1440 宽命中 xl:grid-cols-6：第一行排满 6 张
  const tiles = page.getByTestId('library-grid').getByRole('button');
  await expect(tiles).toHaveCount(images.length);
  const boxes = await Promise.all((await tiles.all()).map((tile) => tile.boundingBox()));
  const firstRow = boxes.filter((box) => Math.abs(box!.y - boxes[0]!.y) <= TOLERANCE);
  expect(firstRow).toHaveLength(6);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
  for (const path of ['/txt2img', '/img2img']) {
    test(`编辑器弹窗在 ${viewport.width}×${viewport.height} 下三栏与底栏都在弹窗内（${path}）`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await page.getByTestId('new-node-btn').click();

      const dialog = page.getByTestId('sdk-modal-overlay').locator(':scope > div');
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId('sdk-editor-root')).toBeVisible();
      const dialogBox = (await dialog.boundingBox())!;

      // 编辑器最右一栏的右边缘不超出弹窗
      const panelRights = await Promise.all(
        ['panel-fragments', 'panel-text', 'panel-library'].map(async (id) => {
          const box = await page.getByTestId(id).boundingBox();
          expect(box).not.toBeNull();
          return box!.x + box!.width;
        }),
      );
      expect(Math.max(...panelRights)).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + TOLERANCE);

      // 底栏的 Save Changes 可见且落在弹窗内
      const save = page.getByTestId('sdk-save-btn');
      await expect(save).toBeVisible();
      await expect(save).toBeInViewport({ ratio: 1 });
      const saveBox = (await save.boundingBox())!;
      expect(saveBox.x).toBeGreaterThanOrEqual(dialogBox.x - TOLERANCE);
      expect(saveBox.y).toBeGreaterThanOrEqual(dialogBox.y - TOLERANCE);
      expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + TOLERANCE);
      expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + TOLERANCE);
    });
  }
}
