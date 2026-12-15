import { expect, test, type Locator } from '@playwright/test';

// joy 设计语言「页面宽度」：主区子页面用宽页容器（--joy-page-max 1280px，含左右 --joy-page-gutter），
// 1920 宽视口减去 240 侧栏后仍放得下，内容宽 1232px，各子页面的内容左边对齐。
const CONTENT_WIDTH = 1232;
const TOLERANCE = 0.5;

// 从元素往上找到限宽的页容器，返回去掉左右 padding 后的内容左边 x 与内容宽。
function pageContent(locator: Locator) {
  return locator.evaluate((el) => {
    let node: Element | null = el;
    while (node && getComputedStyle(node).maxWidth === 'none') node = node.parentElement;
    if (!node) throw new Error('no max-width container');
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const paddingLeft = parseFloat(style.paddingLeft);
    const paddingRight = parseFloat(style.paddingRight);
    return { x: rect.left + paddingLeft, width: rect.width - paddingLeft - paddingRight };
  });
}

test('1920 宽下子页面内容宽 1232px，首行与内容左边对齐', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });

  await page.goto('/txt2img');
  const firstRow = await pageContent(page.getByTestId('prompt'));
  const results = await pageContent(page.getByTestId('result-grid'));
  expect(Math.abs(firstRow.width - CONTENT_WIDTH)).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(results.width - CONTENT_WIDTH)).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(results.x - firstRow.x)).toBeLessThanOrEqual(TOLERANCE);

  await page.goto('/img2img');
  const img2img = await pageContent(page.getByTestId('result-grid'));
  expect(Math.abs(img2img.width - CONTENT_WIDTH)).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(img2img.x - firstRow.x)).toBeLessThanOrEqual(TOLERANCE);

  await page.goto('/archive');
  const archive = await pageContent(page.getByTestId('archive-page'));
  expect(Math.abs(archive.width - CONTENT_WIDTH)).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(archive.x - firstRow.x)).toBeLessThanOrEqual(TOLERANCE);
});
