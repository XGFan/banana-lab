import { test, expect, type Page } from '@playwright/test';

// 图生图节点的参考图存在后端：重新打开节点时恢复，重跑与换模型生成都沿用
const apiBase = 'http://127.0.0.1:18080';

type NodePayload = {
  node: { id: string };
  images: Array<{ id: string }>;
  results: Array<{ reference_image_ids?: string[] }>;
  reference_images: Array<{ id: string }>;
};

async function generate(page: Page, mode: 'txt2img' | 'img2img', referenceImageIds: string[] = []): Promise<NodePayload> {
  const response = await page.request.post(`${apiBase}/api/generate`, {
    data: {
      mode,
      prompt: `restore-refs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      model: 'gpt-image-2',
      params: { size: '1024x1024' },
      reference_image_ids: referenceImageIds,
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as NodePayload;
}

async function nodeWithTwoReferences(page: Page): Promise<NodePayload> {
  const [first, second] = [await generate(page, 'txt2img'), await generate(page, 'txt2img')];
  const created = await generate(page, 'img2img', [first.images[0].id, second.images[0].id]);
  const response = await page.request.get(`${apiBase}/api/nodes/${created.node.id}`);
  return (await response.json()) as NodePayload;
}

test('重新打开图生图节点：参考图恢复；没改动时重跑，去掉一张后新建节点', async ({ page }) => {
  const saved = await nodeWithTwoReferences(page);
  const savedIds = saved.reference_images.map((image) => image.id);
  expect(savedIds).toEqual(saved.results[0].reference_image_ids);

  await page.goto(`/img2img?node_id=${saved.node.id}`);
  const references = page.getByTestId('reference-image');
  await expect(references).toHaveCount(2);
  for (const image of await references.locator('img').all()) {
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }

  const reroll = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${saved.node.id}/reroll`));
  await page.getByTestId('generate').click();
  expect((await reroll).status()).toBe(200);
  await expect(page.getByTestId('result-grid').locator('img')).toHaveCount(2);
  await expect(references).toHaveCount(2);

  await references.first().hover();
  await page.getByTestId('delete-ref-image').first().click();
  await expect(references).toHaveCount(1);
  const generated = page.waitForRequest('**/api/generate');
  await page.getByTestId('generate').click();
  expect((await generated).postDataJSON()).toMatchObject({
    parent_node_id: saved.node.id,
    reference_image_ids: [savedIds[1]],
  });
  await expect(page).not.toHaveURL(new RegExp(saved.node.id));
  await expect(references).toHaveCount(1);
});

test('切换节点：参考图换成新节点的，不留上一个节点的', async ({ page }) => {
  const two = await nodeWithTwoReferences(page);
  const one = await generate(page, 'img2img', [two.images[0].id]);

  await page.goto(`/img2img?node_id=${two.node.id}`);
  await expect(page.getByTestId('reference-image')).toHaveCount(2);
  await page.getByTestId(`sidebar-item-${one.node.id}`).click();
  await expect(page).toHaveURL(new RegExp(one.node.id));
  await expect(page.getByTestId('reference-image')).toHaveCount(1);
});

test('画布 Generate with model：图生图节点带上参考图', async ({ page }) => {
  const saved = await nodeWithTwoReferences(page);
  await page.route(
    (url) => url.pathname === '/api/prompts' && url.searchParams.has('include_archived'),
    async (route) => {
      const response = await route.fetch();
      const all = (await response.json()) as Array<{ id: string }>;
      await route.fulfill({ response, json: all.filter((n) => n.id === saved.node.id) });
    },
  );

  await page.goto('/prompts');
  const card = page.locator(`.react-flow__node[data-id="${saved.node.id}"]`);
  await card.locator('h3').click();
  await card.getByRole('button', { name: 'Generate with model' }).click();
  const generated = page.waitForRequest('**/api/generate');
  await page.getByTestId('generate-with-model-submit').click();
  expect((await generated).postDataJSON()).toMatchObject({
    mode: 'img2img',
    reference_image_ids: saved.reference_images.map((image) => image.id),
  });
});
