import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

// 管理页画布：重命名原地编辑、删除原地两步确认、归档直接执行（可撤销）
const apiBase = 'http://127.0.0.1:18080';

const unique = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function createNode(request: APIRequestContext, prompt: string): Promise<{ id: string; title: string }> {
  const response = await request.post(`${apiBase}/api/generate`, {
    data: { mode: 'txt2img', prompt, model: 'gpt-image-2', params: { size: '1024x1024' }, reference_image_ids: [] },
  });
  expect(response.ok()).toBeTruthy();
  const payload = (await response.json()) as { node: { id: string; title: string } };
  return payload.node;
}

// 画布只放本用例建的节点，避免其他用例留下的几十个节点把画布缩得太小
async function openCanvasWith(page: Page, nodeId: string, otherIds: string[] = []) {
  const shown = [nodeId, ...otherIds];
  await page.route(
    (url) => url.pathname === '/api/prompts' && url.searchParams.has('include_archived'),
    async (route) => {
      const response = await route.fetch();
      const all = (await response.json()) as Array<{ id: string }>;
      await route.fulfill({ response, json: all.filter((n) => shown.includes(n.id)) });
    },
  );
  await page.goto('/prompts');
  const node = page.locator(`.react-flow__node[data-id="${nodeId}"]`);
  await expect(node).toBeVisible();
  // 点标题选中节点：卡片中部可能是「查看详情」按钮，点到会跳走
  await node.locator('h3').click();
  await expect(page.getByRole('button', { name: '重命名', exact: true })).toBeVisible();
  return node;
}

async function nodeTitle(request: APIRequestContext, nodeId: string): Promise<string> {
  const response = await request.get(`${apiBase}/api/nodes/${nodeId}`);
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { node: { title: string } }).node.title;
}

test('画布重命名：标题原地变输入框，Enter 与失焦保存，Esc 取消', async ({ page, request }) => {
  const created = await createNode(request, unique('canvas-rename'));
  const node = await openCanvasWith(page, created.id);
  const renameButton = page.getByRole('button', { name: '重命名', exact: true });
  const input = node.getByTestId('node-title-input');

  await renameButton.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(created.title);
  await input.fill('Renamed on canvas');
  const enterSave = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${created.id}`) && resp.request().method() === 'PATCH');
  await input.press('Enter');
  expect((await enterSave).request().postDataJSON()).toEqual({ title: 'Renamed on canvas' });
  await expect(input).toHaveCount(0);
  await expect(node).toContainText('Renamed on canvas');

  const patches: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'PATCH') patches.push(req.url());
  });
  await renameButton.click();
  await input.fill('Should not be saved');
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(node).toContainText('Renamed on canvas');
  expect(patches).toHaveLength(0);

  await renameButton.click();
  await input.fill('Saved on blur');
  const blurSave = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${created.id}`) && resp.request().method() === 'PATCH');
  await input.blur();
  await blurSave;
  await expect(node).toContainText('Saved on blur');
  expect(await nodeTitle(request, created.id)).toBe('Saved on blur');
});

test('画布重命名失败：错误原因显示在标题输入框下方', async ({ page, request }) => {
  const created = await createNode(request, unique('canvas-rename-fail'));
  const node = await openCanvasWith(page, created.id);
  await page.route(`**/api/prompts/${created.id}`, (route) =>
    route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'internal' } }) : route.fallback(),
  );

  await page.getByRole('button', { name: '重命名', exact: true }).click();
  const input = node.getByTestId('node-title-input');
  await input.fill('Will fail');
  await input.press('Enter');

  const error = node.getByTestId(`node-error-${created.id}`);
  await expect(error).toContainText('重命名失败');
  await expect(error).toContainText('internal');
  await expect(input).toHaveValue('Will fail');
  expect(await nodeTitle(request, created.id)).toBe(created.title);

  // Enter 保存失败后，失焦照常再保存一次；仍失败时错误留在输入框下方
  const retry = page.waitForRequest((req) => req.url().endsWith(`/api/prompts/${created.id}`) && req.method() === 'PATCH');
  await input.blur();
  await retry;
  await expect(error).toContainText('重命名失败');
  await expect(input).toBeVisible();

  // 点画布空白处关闭输入框，节点上的错误一起清掉
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 300 } });
  await expect(input).toHaveCount(0);
  await expect(error).toHaveCount(0);
});

test('画布删除：原地两步确认，取消后节点还在，确认后删除', async ({ page, request }) => {
  const created = await createNode(request, unique('canvas-delete'));
  const node = await openCanvasWith(page, created.id);
  const deleteButton = page.getByRole('button', { name: '删除', exact: true });
  const confirmButton = page.getByTestId('node-delete-confirm');
  const cancelButton = page.getByTestId('node-delete-cancel');

  const deleteBox = (await deleteButton.boundingBox())!;
  await deleteButton.click();
  await expect(confirmButton).toHaveText('确认删除');
  await expect(cancelButton).toHaveText('取消');
  await expect(cancelButton).toBeFocused();
  await expect(deleteButton).toHaveCount(0);
  // 工具栏左对齐：「取消」落在原「删除」的位置上，「确认删除」在它右边，连点两下不会误删
  const cancelBox = (await cancelButton.boundingBox())!;
  const confirmBox = (await confirmButton.boundingBox())!;
  expect(Math.abs(cancelBox.x - deleteBox.x)).toBeLessThanOrEqual(1);
  expect(confirmBox.x).toBeGreaterThan(cancelBox.x + cancelBox.width - 1);

  await cancelButton.click();
  await expect(confirmButton).toHaveCount(0);
  await expect(deleteButton).toBeVisible();
  await expect(deleteButton).toBeFocused();
  await expect(node).toBeVisible();
  expect((await request.get(`${apiBase}/api/nodes/${created.id}`)).status()).toBe(200);

  await deleteButton.click();
  await page.keyboard.press('Escape');
  await expect(confirmButton).toHaveCount(0);
  await expect(deleteButton).toBeVisible();
  await expect(deleteButton).toBeFocused();

  await deleteButton.click();
  const deleteResponse = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${created.id}`) && resp.request().method() === 'DELETE');
  await confirmButton.click();
  await deleteResponse;
  await expect(node).toHaveCount(0);
  expect((await request.get(`${apiBase}/api/nodes/${created.id}`)).status()).toBe(404);
});

async function isArchived(request: APIRequestContext, nodeId: string): Promise<boolean> {
  const response = await request.get(`${apiBase}/api/prompts?limit=100&include_archived=true`);
  expect(response.ok()).toBeTruthy();
  const nodes = (await response.json()) as Array<{ id: string; archived_at?: string | null }>;
  const found = nodes.find((n) => n.id === nodeId);
  expect(found).toBeTruthy();
  return !!found!.archived_at;
}

test('画布归档：直接执行不确认，工具栏下方「已归档 · 撤销」，点撤销恢复', async ({ page, request }) => {
  const created = await createNode(request, unique('canvas-archive-undo'));
  const node = await openCanvasWith(page, created.id);

  const archiveResponse = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${created.id}`) && resp.request().method() === 'PATCH');
  await page.getByRole('button', { name: '归档', exact: true }).click();
  expect((await archiveResponse).request().postDataJSON()).toEqual({ archived: true });
  await expect(node).toHaveCount(0);
  expect(await isArchived(request, created.id)).toBe(true);

  const notice = page.getByTestId('graph-archived-notice');
  await expect(notice).toContainText('已归档');
  const restoreResponse = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${created.id}`) && resp.request().method() === 'PATCH');
  await notice.getByTestId('graph-undo-archive').click();
  expect((await restoreResponse).request().postDataJSON()).toEqual({ archived: false });

  await expect(node).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(await isArchived(request, created.id)).toBe(false);
});

test('画布归档：撤销提示几秒后消失，之后可在显示归档里取消归档', async ({ page, request }) => {
  const created = await createNode(request, unique('canvas-archive'));
  const node = await openCanvasWith(page, created.id);

  const archiveResponse = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${created.id}`) && resp.request().method() === 'PATCH');
  await page.getByRole('button', { name: '归档', exact: true }).click();
  expect((await archiveResponse).request().postDataJSON()).toEqual({ archived: true });
  await expect(node).toHaveCount(0);

  const notice = page.getByTestId('graph-archived-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toBeHidden({ timeout: 8000 });
  await expect(node).toHaveCount(0);

  await page.getByLabel('显示归档').check();
  await expect(node).toContainText('Archived');
  await node.locator('h3').click();
  const restoreResponse = page.waitForResponse((resp) => resp.url().endsWith(`/api/prompts/${created.id}`) && resp.request().method() === 'PATCH');
  await page.getByRole('button', { name: '取消归档', exact: true }).click();
  expect((await restoreResponse).request().postDataJSON()).toEqual({ archived: false });
  await expect(node).not.toContainText('Archived');
});

const patchOf = (nodeId: string) => (resp: { url(): string; request(): { method(): string } }) =>
  resp.url().endsWith(`/api/prompts/${nodeId}`) && resp.request().method() === 'PATCH';

test('画布撤销归档进行中又归档了另一个节点：撤销完成后不会清掉后者的「已归档 · 撤销」', async ({ page, request }) => {
  const first = await createNode(request, unique('canvas-race-a'));
  const second = await createNode(request, unique('canvas-race-b'));
  const nodeA = await openCanvasWith(page, first.id, [second.id]);
  const nodeB = page.locator(`.react-flow__node[data-id="${second.id}"]`);
  const notice = page.getByTestId('graph-archived-notice');
  const undo = page.getByTestId('graph-undo-archive');

  const archiveA = page.waitForResponse(patchOf(first.id));
  await page.getByRole('button', { name: '归档', exact: true }).click();
  await archiveA;
  await expect(nodeA).toHaveCount(0);

  // A 的撤销请求先挂住
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/prompts/${first.id}`, async (route) => {
    if (route.request().method() === 'PATCH') await gate;
    await route.fallback();
  });
  await undo.click();
  await expect(undo).toHaveText('撤销中…');

  await nodeB.locator('h3').click();
  const archiveB = page.waitForResponse(patchOf(second.id));
  await page.getByRole('button', { name: '归档', exact: true }).click();
  await archiveB;
  await expect(nodeB).toHaveCount(0);
  await expect(undo).toHaveText('撤销');

  const restoreA = page.waitForResponse(patchOf(first.id));
  release();
  await restoreA;
  await expect(nodeA).toBeVisible();
  // B 的提示还在，仍可撤销
  await expect(notice).toContainText('已归档');
  await expect(undo).toHaveText('撤销');
  await expect(undo).toBeEnabled();
});

test('画布撤销归档失败：显示「撤销失败」，点关闭后消失', async ({ page, request }) => {
  const created = await createNode(request, unique('canvas-undo-fail'));
  const node = await openCanvasWith(page, created.id);
  const archive = page.waitForResponse(patchOf(created.id));
  await page.getByRole('button', { name: '归档', exact: true }).click();
  await archive;
  await expect(node).toHaveCount(0);

  await page.route(`**/api/prompts/${created.id}`, (route) =>
    route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'internal' } }) : route.fallback(),
  );
  const notice = page.getByTestId('graph-archived-notice');
  await page.getByTestId('graph-undo-archive').click();
  await expect(notice).toContainText('撤销失败');
  await expect(notice).toContainText('internal');
  await expect(node).toHaveCount(0);

  await notice.getByRole('button', { name: '关闭' }).click();
  await expect(notice).toHaveCount(0);
});
