import { test, expect, type APIRequestContext } from '@playwright/test';

// 结果删除用原地两步确认；删除失败时原因就近显示（结果卡片、删除节点弹窗）
const apiBase = 'http://127.0.0.1:18080';

type NodePayload = {
  node: { id: string };
  images: Array<{ id: string }>;
  results?: Array<{ id: string; status: string }>;
};

const unique = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function generateNode(
  request: APIRequestContext,
  input: { mode: 'txt2img' | 'img2img'; prompt: string; referenceImageIds?: string[] },
): Promise<NodePayload> {
  const response = await request.post(`${apiBase}/api/generate`, {
    data: {
      mode: input.mode,
      prompt: input.prompt,
      model: 'gpt-image-2',
      params: { size: '1024x1024' },
      reference_image_ids: input.referenceImageIds ?? [],
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as NodePayload;
}

async function activeResultIds(request: APIRequestContext, nodeId: string): Promise<string[]> {
  const response = await request.get(`${apiBase}/api/nodes/${nodeId}`);
  expect(response.ok()).toBeTruthy();
  const payload = (await response.json()) as NodePayload;
  return (payload.results ?? []).filter((r) => r.status === 'active').map((r) => r.id);
}

test('图生图结果删除：原地两步确认，取消后结果还在，确认后删除', async ({ page, request }) => {
  const source = await generateNode(request, { mode: 'txt2img', prompt: unique('img2img-delete-source') });
  const target = await generateNode(request, {
    mode: 'img2img',
    prompt: unique('img2img-delete-target'),
    referenceImageIds: [source.images[0].id],
  });
  const [resultId] = await activeResultIds(request, target.node.id);
  expect(resultId).toBeTruthy();

  await page.goto(`/img2img?node_id=${target.node.id}`);
  const deleteButton = page.getByTestId(`result-delete-button-${resultId}`);
  const confirmButton = page.getByTestId(`result-delete-${resultId}-confirm`);
  const cancelButton = page.getByTestId(`result-delete-${resultId}-cancel`);
  await expect(deleteButton).toHaveCount(1);

  const deleteBox = (await deleteButton.boundingBox())!;
  await deleteButton.click({ force: true });
  await expect(confirmButton).toHaveText('Confirm Delete');
  await expect(cancelButton).toBeFocused();
  // 卡片右对齐：「取消」落在原删除按钮所在的右侧，「确认」在它左边
  const cancelBox = (await cancelButton.boundingBox())!;
  const confirmBox = (await confirmButton.boundingBox())!;
  expect(Math.abs(cancelBox.x + cancelBox.width - (deleteBox.x + deleteBox.width))).toBeLessThanOrEqual(1);
  expect(confirmBox.x + confirmBox.width).toBeLessThan(cancelBox.x + 1);
  await cancelButton.click();
  await expect(confirmButton).toHaveCount(0);
  await expect(deleteButton).toHaveCount(1);
  // 取消后焦点回到原删除按钮
  await expect(deleteButton).toBeFocused();
  expect(await activeResultIds(request, target.node.id)).toContain(resultId);

  await deleteButton.click({ force: true });
  const deleteResponse = page.waitForResponse((resp) => resp.url().endsWith(`/api/results/${resultId}`) && resp.request().method() === 'DELETE');
  await confirmButton.click();
  await deleteResponse;
  await expect(deleteButton).toHaveCount(0);
  expect(await activeResultIds(request, target.node.id)).not.toContain(resultId);
});

test('文生图结果删除失败：原因显示在结果卡片上', async ({ page, request }) => {
  const created = await generateNode(request, { mode: 'txt2img', prompt: unique('txt2img-delete-fail') });
  const [resultId] = await activeResultIds(request, created.node.id);
  await page.route(`**/api/results/${resultId}`, (route) => route.fulfill({ status: 500, json: { error: 'internal' } }));

  await page.goto(`/txt2img?node_id=${created.node.id}`);
  await page.getByTestId(`result-delete-button-${resultId}`).click({ force: true });
  await page.getByTestId(`result-delete-${resultId}-confirm`).click();

  const card = page.getByTestId('result-grid').locator('div.group').filter({ has: page.getByTestId(`result-delete-button-${resultId}`) });
  const error = card.getByRole('alert');
  await expect(error).toContainText('Failed to delete result');
  await expect(error).toContainText('internal');
  expect(await activeResultIds(request, created.node.id)).toContain(resultId);
});

test('删除节点失败：原因显示在删除节点弹窗里，弹窗保持打开', async ({ page, request }) => {
  const created = await generateNode(request, { mode: 'txt2img', prompt: unique('txt2img-delete-node-fail') });
  await page.route((url) => url.pathname === `/api/nodes/${created.node.id}`, (route) =>
    route.request().method() === 'DELETE' ? route.fulfill({ status: 500, json: { error: 'internal' } }) : route.fallback(),
  );

  await page.goto(`/txt2img?node_id=${created.node.id}`);
  await page.getByTestId('prompt-delete-button').click();
  await page.getByTestId('delete-mode-a').click();

  const error = page.getByTestId('delete-node-error');
  await expect(error).toContainText('Failed to delete prompt node');
  await expect(error).toContainText('internal');
  await expect(page.getByTestId('delete-mode-a')).toBeVisible();
  expect((await request.get(`${apiBase}/api/nodes/${created.node.id}`)).status()).toBe(200);
});

async function nodeWithResult(request: APIRequestContext, mode: 'txt2img' | 'img2img'): Promise<string> {
  const source = await generateNode(request, { mode: 'txt2img', prompt: unique(`${mode}-narrow-source`) });
  if (mode === 'txt2img') return source.node.id;
  const target = await generateNode(request, {
    mode: 'img2img',
    prompt: unique('img2img-narrow-target'),
    referenceImageIds: [source.images[0].id],
  });
  return target.node.id;
}

for (const mode of ['txt2img', 'img2img'] as const) {
  test(`结果卡片在 1100 宽下两步确认不换行，原删除按钮的中心落在「Cancel」上（${mode}）`, async ({ page, request }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    const nodeId = await nodeWithResult(request, mode);
    const [resultId] = await activeResultIds(request, nodeId);

    await page.goto(`/${mode}?node_id=${nodeId}`);
    const deleteButton = page.getByTestId(`result-delete-button-${resultId}`);
    await expect(deleteButton).toHaveCount(1);
    // 图生图的结果区在首屏以下；先滚进视口，elementFromPoint 才取得到
    await deleteButton.scrollIntoViewIfNeeded();
    // 这个宽度下卡片不超过 180px，正是原来会换行的情况
    const cardBox = (await deleteButton.locator('xpath=..').boundingBox())!;
    expect(cardBox.width).toBeLessThanOrEqual(180);
    const box = (await deleteButton.boundingBox())!;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

    await deleteButton.click({ force: true });
    const confirmButton = page.getByTestId(`result-delete-${resultId}-confirm`);
    const cancelButton = page.getByTestId(`result-delete-${resultId}-cancel`);
    await expect(cancelButton).toBeVisible();
    const cancelBox = (await cancelButton.boundingBox())!;
    const confirmBox = (await confirmButton.boundingBox())!;
    expect(Math.abs(cancelBox.y - confirmBox.y)).toBeLessThanOrEqual(1);

    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('data-testid'),
      center,
    );
    expect(hit).toBe(`result-delete-${resultId}-cancel`);
  });
}

test('文生图结果删除请求返回前，删除按钮保持禁用', async ({ page, request }) => {
  const created = await generateNode(request, { mode: 'txt2img', prompt: unique('txt2img-delete-pending') });
  const [resultId] = await activeResultIds(request, created.node.id);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/results/${resultId}`, async (route) => {
    await gate;
    await route.continue();
  });

  await page.goto(`/txt2img?node_id=${created.node.id}`);
  const deleteButton = page.getByTestId(`result-delete-button-${resultId}`);
  await deleteButton.click({ force: true });
  await page.getByTestId(`result-delete-${resultId}-confirm`).click();
  await expect(deleteButton).toBeDisabled();

  const deleteResponse = page.waitForResponse((resp) => resp.url().endsWith(`/api/results/${resultId}`) && resp.request().method() === 'DELETE');
  release();
  await deleteResponse;
  await expect(deleteButton).toHaveCount(0);
});
