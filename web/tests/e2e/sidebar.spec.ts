import path from 'node:path';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { setPromptViaSdkModal } from './helpers/promptEditor';

const apiBase = 'http://127.0.0.1:18080';

async function createTxt2ImgNode(request: APIRequestContext, prompt: string): Promise<string> {
  const response = await request.post(`${apiBase}/api/generate`, {
    data: { mode: 'txt2img', prompt, model: 'gpt-image-2', params: { size: '1024x1024' }, reference_image_ids: [] },
  });
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { node: { id: string } }).node.id;
}

async function reloadSidebar(page: Page) {
  const listed = page.waitForResponse('**/api/prompts*');
  await page.reload();
  await listed;
}

async function archiveFromMenu(page: Page, nodeId: string) {
  const item = page.getByTestId(`sidebar-item-${nodeId}`);
  await item.hover();
  await item.getByLabel('Options').click();
  await page.getByTestId('menu-archive-btn').click();
}

const isPatchOf = (nodeId: string) => (resp: { url(): string; request(): { method(): string } }) =>
  resp.url().endsWith(`/api/prompts/${nodeId}`) && resp.request().method() === 'PATCH';

test.describe('Sidebar', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/txt2img');
  });

  test('tabs switching', async ({ page }) => {
    const tabTxt2Img = page.getByTestId('tab-txt2img');
    const tabImg2Img = page.getByTestId('tab-img2img');

    await expect(tabTxt2Img).toHaveAttribute('aria-current', 'page');
    await expect(tabImg2Img).not.toHaveAttribute('aria-current', 'page');

    await tabImg2Img.click();

    await expect(page).toHaveURL(/\/img2img/);
    await expect(tabImg2Img).toHaveAttribute('aria-current', 'page');
    await expect(tabTxt2Img).not.toHaveAttribute('aria-current', 'page');
  });

  test('generate prompts and display in sidebar', async ({ page }) => {
    const promptText = `E2E Test Prompt ${Math.random().toString(36).substring(7)}`;
    
    await setPromptViaSdkModal(page, promptText);
    
    await expect(page.getByTestId('generate')).toBeEnabled();
    const genPromise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await genPromise;
    
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });
    const nodeId = new URL(page.url()).searchParams.get('node_id');
    
    const promptsPromise = page.waitForResponse('**/api/prompts*');
    await page.reload();
    await promptsPromise;

    const sidebarList = page.getByTestId('prompts-list');
    await expect(sidebarList).toContainText(promptText);
    
    const item = page.getByTestId(`sidebar-item-${nodeId}`);
    await expect(item).toBeVisible();
  });

  test('navigation by clicking sidebar item', async ({ page }) => {
    // Node A
    await setPromptViaSdkModal(page, 'Node A');
    
    await expect(page.getByTestId('generate')).toBeEnabled();
    const genAPromise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await genAPromise;
    
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });
    const nodeAId = new URL(page.url()).searchParams.get('node_id');

    // New node
    await page.getByTestId('new-node-btn').click();
    await expect(page).not.toHaveURL(/node_id=/);
    
    // Node B
    await setPromptViaSdkModal(page, 'Node B');
    
    await expect(page.getByTestId('generate')).toBeEnabled();
    const genBPromise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await genBPromise;
    
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });
    const nodeBId = new URL(page.url()).searchParams.get('node_id');

    const promptsPromise = page.waitForResponse('**/api/prompts*');
    await page.reload();
    await promptsPromise;

    await page.getByTestId(`sidebar-item-${nodeAId}`).click();
    await expect(page).toHaveURL(new RegExp(`node_id=${nodeAId}`));
    // SDK editor may prepend a group header (e.g. "##Default\n"); match containment.
    await expect(page.getByTestId('prompt')).toHaveValue(/Node A/);

    await page.getByTestId(`sidebar-item-${nodeBId}`).click();
    await expect(page).toHaveURL(new RegExp(`node_id=${nodeBId}`));
    await expect(page.getByTestId('prompt')).toHaveValue(/Node B/);
  });

  test('menu actions: rename', async ({ page }) => {
    await setPromptViaSdkModal(page, 'To be renamed');
    
    await expect(page.getByTestId('generate')).toBeEnabled();
    const genPromise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await genPromise;
    
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });
    const nodeId = new URL(page.url()).searchParams.get('node_id');

    const promptsPromise = page.waitForResponse('**/api/prompts*');
    await page.reload();
    await promptsPromise;

    const item = page.getByTestId(`sidebar-item-${nodeId}`);
    await item.hover();
    await item.getByLabel('Options').click();
    await page.getByTestId('menu-rename-btn').click();
    
    const input = item.locator('input[type="text"]');
    await expect(input).toBeVisible();
    await input.fill('New Brilliant Title');
    
    const updatePromise = page.waitForResponse('**/api/prompts/*');
    await input.press('Enter');
    await updatePromise;

    await expect(item).toContainText('New Brilliant Title');
  });

  test('menu actions: pin', async ({ page }) => {
    // Node 1
    await setPromptViaSdkModal(page, 'Node 1');
    await expect(page.getByTestId('generate')).toBeEnabled();
    const gen1Promise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await gen1Promise;
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });
    const node1Id = new URL(page.url()).searchParams.get('node_id');

    // Node 2
    await page.getByTestId('new-node-btn').click();
    await setPromptViaSdkModal(page, 'Node 2');
    await expect(page.getByTestId('generate')).toBeEnabled();
    const gen2Promise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await gen2Promise;
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });

    const reloadPromise = page.waitForResponse('**/api/prompts*');
    await page.reload();
    await reloadPromise;

    const items = page.locator('[data-testid^="sidebar-item-"]');
    await expect(items.nth(0)).toContainText('Node 2');

    // Pin Node 1
    const item1 = page.getByTestId(`sidebar-item-${node1Id}`);
    await item1.hover();
    await item1.getByLabel('Options').click();
    
    const pinPromise = page.waitForResponse('**/api/prompts/*');
    const reloadAfterPin = page.waitForResponse('**/api/prompts*');
    await page.getByTestId('menu-pin-btn').click();
    await pinPromise;
    await reloadAfterPin;

    await expect(items.nth(0)).toContainText('Node 1');

    // Unpin Node 1
    await item1.hover();
    await item1.getByLabel('Options').click();
    const unpinPromise = page.waitForResponse('**/api/prompts/*');
    const reloadAfterUnpin = page.waitForResponse('**/api/prompts*');
    await page.getByTestId('menu-pin-btn').click();
    await unpinPromise;
    await reloadAfterUnpin;

    await expect(items.nth(0)).toContainText('Node 2');
  });

  test('menu actions: archive', async ({ page }) => {
    await setPromptViaSdkModal(page, 'To be archived');
    await expect(page.getByTestId('generate')).toBeEnabled();
    const genPromise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await genPromise;
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });
    const nodeId = new URL(page.url()).searchParams.get('node_id');

    const reloadPromise = page.waitForResponse('**/api/prompts*');
    await page.reload();
    await reloadPromise;

    const item = page.getByTestId(`sidebar-item-${nodeId}`);
    await item.hover();
    await item.getByLabel('Options').click();

    // 归档可撤销：菜单里是普通样式（不是危险色），直接执行，原位置留一行「已归档 · 撤销」，几秒后消失
    const colorOf = (testId: string) => page.getByTestId(testId).evaluate((el) => getComputedStyle(el).color);
    expect(await colorOf('menu-archive-btn')).toBe(await colorOf('menu-rename-btn'));
    const archivePromise = page.waitForResponse('**/api/prompts/*');
    await page.getByTestId('menu-archive-btn').click();
    const archiveResp = await archivePromise;
    expect(archiveResp.request().method()).toBe('PATCH');
    expect(archiveResp.request().postDataJSON()).toEqual({ archived: true });

    await expect(item).not.toBeVisible();
    await expect(page).not.toHaveURL(/node_id=/);
    const notice = page.getByTestId('sidebar-archived-notice');
    await expect(notice).toContainText('已归档');
    await expect(notice.getByTestId('sidebar-undo-archive')).toHaveText('撤销');
    await expect(notice).toBeHidden({ timeout: 8000 });
    await expect(item).not.toBeVisible();
  });

  test('menu actions: archive then undo', async ({ page }) => {
    await setPromptViaSdkModal(page, 'To be archived and restored');
    await expect(page.getByTestId('generate')).toBeEnabled();
    const genPromise = page.waitForResponse('**/api/generate');
    await page.getByTestId('generate').click();
    await genPromise;
    await expect(page).toHaveURL(/node_id=/, { timeout: 15000 });
    const nodeId = new URL(page.url()).searchParams.get('node_id');

    const reloadPromise = page.waitForResponse('**/api/prompts*');
    await page.reload();
    await reloadPromise;

    const item = page.getByTestId(`sidebar-item-${nodeId}`);
    await item.hover();
    await item.getByLabel('Options').click();
    const archivePromise = page.waitForResponse('**/api/prompts/*');
    await page.getByTestId('menu-archive-btn').click();
    await archivePromise;
    await expect(item).not.toBeVisible();

    const restorePromise = page.waitForResponse('**/api/prompts/*');
    await page.getByTestId('sidebar-undo-archive').click();
    const restoreResp = await restorePromise;
    expect(restoreResp.request().postDataJSON()).toEqual({ archived: false });

    await expect(item).toBeVisible();
    await expect(page.getByTestId('sidebar-archived-notice')).toHaveCount(0);

    // 恢复已落库：刷新后节点仍在列表里
    const afterReload = page.waitForResponse('**/api/prompts*');
    await page.reload();
    await afterReload;
    await expect(page.getByTestId(`sidebar-item-${nodeId}`)).toBeVisible();
  });

  test('menu actions: an undo in flight keeps the next archive notice and restores into list order', async ({ page, request }) => {
    const first = await createTxt2ImgNode(request, `Race A ${Date.now()}`);
    const second = await createTxt2ImgNode(request, `Race B ${Date.now()}`);
    await reloadSidebar(page);
    const itemA = page.getByTestId(`sidebar-item-${first}`);
    const itemB = page.getByTestId(`sidebar-item-${second}`);
    await expect(itemA).toBeVisible();
    await expect(itemB).toBeVisible();

    const archiveA = page.waitForResponse(isPatchOf(first));
    await archiveFromMenu(page, first);
    await archiveA;

    // A 的撤销请求先挂住，期间归档 B
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/prompts/${first}`, async (route) => {
      if (route.request().method() === 'PATCH') await gate;
      await route.fallback();
    });
    const undo = page.getByTestId('sidebar-undo-archive');
    await undo.click();
    await expect(undo).toHaveText('撤销中…');

    const archiveB = page.waitForResponse(isPatchOf(second));
    await archiveFromMenu(page, second);
    await archiveB;
    await expect(itemB).toHaveCount(0);

    const restoreA = page.waitForResponse(isPatchOf(first));
    release();
    await restoreA;
    await expect(itemA).toBeVisible();
    // B 的提示还在，仍可撤销
    await expect(page.getByTestId('sidebar-archived-notice')).toContainText('已归档');
    await expect(undo).toHaveText('撤销');

    // A 按列表顺序插回：和刷新后服务端给的顺序一致（刷新后第一页会多补进一项，只比前面这些）
    const order = () => page.locator('[data-testid^="sidebar-item-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    const restoredOrder = await order();
    await reloadSidebar(page);
    await expect(itemA).toBeVisible();
    expect((await order()).slice(0, restoredOrder.length)).toEqual(restoredOrder);
  });

  test('menu actions: a failed archive reads 归档失败 even after clicking undo, and can be closed', async ({ page, request }) => {
    const nodeId = await createTxt2ImgNode(request, `Archive fails ${Date.now()}`);
    await reloadSidebar(page);
    const item = page.getByTestId(`sidebar-item-${nodeId}`);
    await expect(item).toBeVisible();

    const patches: unknown[] = [];
    page.on('request', (req) => {
      if (req.method() === 'PATCH' && req.url().endsWith(`/api/prompts/${nodeId}`)) patches.push(req.postDataJSON());
    });
    await page.route(`**/api/prompts/${nodeId}`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.fulfill({ status: 500, json: { error: 'internal' } });
    });

    await archiveFromMenu(page, nodeId);
    // 归档请求还没返回就点撤销
    await page.getByTestId('sidebar-undo-archive').click();

    const notice = page.getByTestId('sidebar-archived-notice');
    await expect(notice).toContainText('归档失败');
    await expect(notice).toContainText('internal');
    await expect(notice).not.toContainText('撤销失败');
    expect(patches).toEqual([{ archived: true }]);
    await expect(item).toBeVisible();

    await notice.getByRole('button', { name: '关闭' }).click();
    await expect(notice).toHaveCount(0);
  });

  test('menu actions: a failed archive only changes its own notice; the next archive notice stays', async ({ page, request }) => {
    const first = await createTxt2ImgNode(request, `Fails A ${Date.now()}`);
    const second = await createTxt2ImgNode(request, `Stays B ${Date.now()}`);
    await reloadSidebar(page);
    const itemA = page.getByTestId(`sidebar-item-${first}`);
    const itemB = page.getByTestId(`sidebar-item-${second}`);
    await expect(itemA).toBeVisible();
    await expect(itemB).toBeVisible();

    // A 的归档请求先挂住，之后失败
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/prompts/${first}`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await gate;
      await route.fulfill({ status: 500, json: { error: 'internal' } });
    });

    await archiveFromMenu(page, first);
    const archiveB = page.waitForResponse(isPatchOf(second));
    await archiveFromMenu(page, second);
    await archiveB;
    const noticeA = page.locator(`[data-testid="sidebar-archived-notice"][data-node-id="${first}"]`);
    const noticeB = page.locator(`[data-testid="sidebar-archived-notice"][data-node-id="${second}"]`);
    await expect(noticeA).toContainText('已归档');
    await expect(noticeB).toContainText('已归档');

    const failA = page.waitForResponse(isPatchOf(first));
    release();
    await failA;
    await expect(noticeA).toContainText('归档失败');
    await expect(itemA).toBeVisible();
    // A 回到列表，紧跟在自己的失败提示下面
    await expect(noticeA.locator('xpath=following-sibling::*[1]')).toHaveAttribute('data-testid', `sidebar-item-${first}`);
    // B 的提示没被顶掉，仍可撤销
    const undoB = noticeB.getByTestId('sidebar-undo-archive');
    await expect(undoB).toHaveText('撤销');
    await expect(itemB).toHaveCount(0);

    const restoreB = page.waitForResponse(isPatchOf(second));
    await undoB.click();
    expect((await restoreB).request().postDataJSON()).toEqual({ archived: false });
    await expect(itemB).toBeVisible();
    await expect(noticeB).toHaveCount(0);
    await expect(noticeA).toContainText('归档失败');
  });

  test('banana lab overlap - sidebar header should contain title', async ({ page }) => {
    const header = page.getByTestId('sidebar-logo');
    const title = header.getByRole('heading', { name: /Banana Lab/i });
    const screenshotPath = path.resolve(process.cwd(), '..', '.sisyphus', 'evidence', 'sidebar-header-verification.png');

    await expect(header).toBeVisible();
    await expect(title).toBeVisible();

    const headerBox = await header.boundingBox();
    const titleBox = await title.boundingBox();

    await page.screenshot({ path: screenshotPath });

    if (!headerBox || !titleBox) {
      throw new Error('无法获取 sidebar header 或标题的 bounding box');
    }

    expect(titleBox.y).toBeGreaterThanOrEqual(headerBox.y);
    expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
  });
});
