import { test, expect, type Locator, type Page } from '@playwright/test';

// 上游失败：页面只写简短原因，原因后的图标点开才显示上游错误原文
const apiBase = 'http://127.0.0.1:18080';
// mock-llm 见到带这个标记的提示词返回 400，走真实后端的失败链路
const rejectedPrompt = () => `mock:moderation_blocked ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

type GeneratePayload = { node: { id: string }; images: Array<{ id: string; file_path: string }> };

async function generate(page: Page, mode: 'txt2img' | 'img2img', prompt: string, referenceImageIds: string[] = []) {
  return page.request.post(`${apiBase}/api/generate`, {
    data: { mode, prompt, model: 'gpt-image-2', params: { size: '1024x1024' }, reference_image_ids: referenceImageIds },
  });
}

// 点图标弹出原文：完整落在窗口内、紧挨图标；Esc 与点外面都能关闭
async function expectDetailPopover(page: Page, scope: Locator) {
  const button = scope.getByTestId('error-detail-button');
  const detail = scope.getByTestId('error-detail');
  await expect(detail).toBeHidden();

  await button.click();
  await expect(detail).toBeVisible();
  await expect(detail).toContainText('"code":"moderation_blocked"');
  const viewport = page.viewportSize()!;
  const icon = (await button.boundingBox())!;
  const box = (await detail.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  const gap = Math.max(box.y - (icon.y + icon.height), icon.y - (box.y + box.height));
  expect(Math.abs(gap - 8)).toBeLessThanOrEqual(1);
  // 显示在最上层，没有被面板或画布挡住
  const onTop = await detail.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
  expect(onTop).toBe(true);

  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await button.click();
  await expect(detail).toBeVisible();
  await page.mouse.click(viewport.width - 5, viewport.height - 5);
  await expect(detail).toBeHidden();
}

for (const mode of ['txt2img', 'img2img'] as const) {
  test(`${mode} 上游失败：点原因后的图标查看上游错误详情`, async ({ page }) => {
    const source = (await (await generate(page, 'txt2img', 'upstream-error-source')).json()) as GeneratePayload;
    const prompt = rejectedPrompt();
    const failed = await generate(page, mode, prompt, mode === 'img2img' ? [source.images[0].id] : []);
    expect(failed.status()).toBe(502);
    // 整个响应体是一段合法 JSON：带错误码、上游原文和已保存的节点
    const body = await failed.json();
    expect(body).toMatchObject({ error: 'upstream', message: expect.stringContaining('moderation_blocked') });

    await page.goto(`/${mode}?node_id=${body.node.id}`);
    await expect(page.getByTestId('prompt')).toHaveValue(prompt);
    if (mode === 'img2img') {
      const image = await page.request.get(`${apiBase}/assets/${source.images[0].file_path}`);
      await page.getByTestId('file-input').setInputFiles({ name: 'ref.png', mimeType: 'image/png', buffer: await image.body() });
      await expect(page.getByTestId('reference-image')).toHaveCount(1);
    }
    await page.getByTestId('generate').click();

    await expect(page.getByText('Failed to generate: upstream service error')).toBeVisible();
    await expectDetailPopover(page, page.locator('body'));
  });
}

test('画布 Reroll 失败：节点卡片上点图标查看上游错误详情', async ({ page }) => {
  // 有结果的节点才有 Reroll 按钮，所以节点正常生成，只让 reroll 失败
  const { node } = (await (await generate(page, 'txt2img', 'upstream-error-canvas')).json()) as GeneratePayload;
  await page.route('**/api/prompts/*/reroll', (route) =>
    route.fulfill({ status: 502, json: { error: 'upstream', message: 'proxy response status 400: {"error":{"code":"moderation_blocked"}}', node } }),
  );
  await page.route(
    (url) => url.pathname === '/api/prompts' && url.searchParams.has('include_archived'),
    async (route) => {
      const response = await route.fetch();
      const all = (await response.json()) as Array<{ id: string }>;
      await route.fulfill({ response, json: all.filter((n) => n.id === node.id) });
    },
  );

  await page.goto('/prompts');
  const card = page.locator(`.react-flow__node[data-id="${node.id}"]`);
  await card.locator('h3').click();
  await card.getByTestId('reroll-group-gpt-image-2').click();

  const error = card.getByTestId(`node-error-${node.id}`);
  await expect(error).toContainText('Reroll 失败：上游生成失败');
  await expectDetailPopover(page, error);
});

test('非上游错误只有简短原因，没有详情图标', async ({ page }) => {
  const { node } = (await (await generate(page, 'txt2img', 'upstream-error-internal')).json()) as GeneratePayload;
  await page.route('**/api/prompts/*/reroll', (route) => route.fulfill({ status: 500, json: { error: 'internal' } }));

  await page.goto(`/txt2img?node_id=${node.id}`);
  await expect(page.getByTestId('result-grid').locator('img')).toHaveCount(1);
  await page.getByTestId('generate').click();

  await expect(page.getByTestId('generate-error')).toHaveText('Failed to generate: server error');
  await expect(page.getByTestId('error-detail-button')).toHaveCount(0);
});
