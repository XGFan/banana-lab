import { test, expect, type Page } from '@playwright/test';
import { setPromptViaSdkModal } from './helpers/promptEditor';

// Relies on the repo-root config.yaml (git-ignored) enabling these model ids.
const REQUIRED_MODELS = ['gpt-image-2.6-sunburst', 'gemini-nano-banana-3'];

test.beforeEach(async ({ request }) => {
  const resp = await request.get('http://127.0.0.1:18080/api/models');
  const ids = ((await resp.json()).models as Array<{ id: string }>).map((m) => m.id);
  expect(ids, `config.yaml must enable ${REQUIRED_MODELS.join(', ')}`).toEqual(expect.arrayContaining(REQUIRED_MODELS));
});

async function selectModel(page: Page, provider: string, modelId: string) {
  const modelSelect = page.locator('#model-selector');
  await expect.poll(() => modelSelect.inputValue(), { timeout: 10000 }).not.toBe('');
  await expect(modelSelect.locator(`optgroup[label="${provider}"] option[value="${modelId}"]`)).toHaveCount(1);
  await modelSelect.selectOption(modelId);
}

async function generateAndReadLatestResult(page: Page, prompt: string) {
  await setPromptViaSdkModal(page, prompt);
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('result-grid').locator('img').first()).toBeVisible({ timeout: 20000 });

  const nodeId = new URL(page.url()).searchParams.get('node_id');
  expect(nodeId).toBeTruthy();
  const nodeResp = await page.request.get(`http://127.0.0.1:18080/api/nodes/${nodeId}`);
  expect(nodeResp.ok()).toBe(true);
  return (await nodeResp.json()).results?.[0];
}

test.describe('latest model params', () => {
  test('GPT Image 2.6 exposes complexity and GIF frame settings', async ({ page }) => {
    await page.goto('/txt2img');
    await selectModel(page, 'OpenAI', 'gpt-image-2.6-sunburst');

    await expect(page.locator('#param-complexity')).toHaveValue('high');
    await expect(page.locator('#param-frame_count')).toHaveCount(0);
    await expect(page.locator('#param-output_compression')).toHaveCount(0);

    await page.locator('#param-output_format').selectOption('gif');
    await expect(page.locator('#param-frame_count')).toBeVisible();
    await page.locator('#param-frame_count').fill('5');
    await page.locator('#param-complexity').selectOption('low');

    const latest = await generateAndReadLatestResult(page, 'latest model gif');
    expect(latest?.model_id).toBe('gpt-image-2.6-sunburst');
    expect(latest?.params).toMatchObject({ output_format: 'gif', frame_count: 5, complexity: 'low' });
    expect(latest?.params).not.toHaveProperty('output_compression');
  });

  test('Nano Banana 3 exposes background, 8K and extreme aspect ratios', async ({ page }) => {
    await page.goto('/txt2img');
    await selectModel(page, 'Google Gemini', 'gemini-nano-banana-3');

    await expect(page.locator('#param-thinking_level')).toHaveValue('medium');
    await expect(page.locator('#param-image_size option[value="8K"]')).toHaveCount(1);
    await expect(page.locator('#param-aspect_ratio option[value="1:8"]')).toHaveCount(1);
    await page.locator('#param-background').selectOption('transparent');

    const latest = await generateAndReadLatestResult(page, 'latest gemini transparent');
    expect(latest?.model_id).toBe('gemini-nano-banana-3');
    expect(latest?.params).toMatchObject({ background: 'transparent', thinking_level: 'medium' });
  });
});
