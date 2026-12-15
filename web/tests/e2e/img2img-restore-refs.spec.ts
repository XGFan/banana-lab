import { test, expect, type Page } from '@playwright/test';
import { setPromptViaSdkModal } from './helpers/promptEditor';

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

// 生成请求或生成后的节点加载还没返回时去掉一张参考图：回填后它不再出现，下一次生成也不带它
for (const phase of ['generate', 'reload'] as const) {
  test(`等待${phase === 'generate' ? '生成请求' : '节点加载'}时去掉的参考图，回填后不恢复`, async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/generate', async (route) => {
      const response = await route.fetch();
      if (phase === 'generate') await held;
      await route.fulfill({ response });
    }, { times: 1 });
    // 给节点响应的提示词加标记：页面显示出标记，说明回填已经渲染
    await page.route('**/api/nodes/*', async (route) => {
      const response = await route.fetch();
      if (phase === 'reload') await held;
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, node: { ...json.node, prompt: `${json.node.prompt} [reloaded]` } } });
    }, { times: 1 });

    await page.goto('/img2img');
    const buffer = Buffer.from(await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
      canvas.getContext('2d')!.fillRect(0, 0, 64, 64);
      return canvas.toDataURL('image/png').split(',')[1];
    }), 'base64');
    const references = page.getByTestId('reference-image');
    for (const [index, name] of ['a.png', 'b.png'].entries()) {
      await page.getByTestId('file-input').setInputFiles({ name, mimeType: 'image/png', buffer });
      await expect(references).toHaveCount(index + 1);
    }
    await setPromptViaSdkModal(page, `backfill-${phase}-${Date.now()}`);

    const firstRequest = page.waitForRequest('**/api/generate');
    const firstResponse = page.waitForResponse('**/api/generate');
    const nodeRequest = page.waitForRequest('**/api/nodes/*');
    await page.getByTestId('generate').click();
    const submittedIds: string[] = (await firstRequest).postDataJSON().reference_image_ids;
    expect(submittedIds).toHaveLength(2);
    if (phase === 'reload') await nodeRequest;

    await references.first().hover();
    await page.getByTestId('delete-ref-image').first().click();
    await expect(references).toHaveCount(1);
    release();
    const nodeId = ((await (await firstResponse).json()) as NodePayload).node.id;
    await expect(page.getByTestId('prompt')).toHaveValue(/\[reloaded\]$/);
    await expect(references).toHaveCount(1);

    const secondRequest = page.waitForRequest('**/api/generate');
    await page.getByTestId('generate').click();
    expect((await secondRequest).postDataJSON()).toMatchObject({
      parent_node_id: nodeId,
      reference_image_ids: [submittedIds[1]],
    });
  });
}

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
