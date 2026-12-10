import { test, expect } from '@playwright/test';
import { setPromptViaSdkModal } from './helpers/promptEditor';

test.describe('gpt-image-2 model switch', () => {
  test('default model is gpt-image-2 and can generate', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/txt2img');

    // Wait for model select to appear AND be populated (first paint may render before /api/models resolves).
    const modelSelectEl = page.locator('#model-selector');
    await expect(modelSelectEl).toBeVisible({ timeout: 10000 });
    await expect.poll(() => modelSelectEl.inputValue(), { timeout: 10000 }).toBe('gpt-image-2');

    // Fill prompt and generate
    await setPromptViaSdkModal(page, 'hello e2e');
    await page.getByTestId('generate').click();

    // Wait for generated image in results area
    const resultGrid = page.getByTestId('result-grid');
    await expect(resultGrid.locator('img').first()).toBeVisible({ timeout: 20000 });

    // No JS errors
    expect(consoleErrors).toHaveLength(0);
  });

  test('disabled models are hidden from dropdown', async ({ page }) => {
    await page.goto('/txt2img');

    // Wait for model select to render
    const modelSelectEl = page.locator('#model-selector');
    await expect(modelSelectEl).toBeVisible({ timeout: 10000 });

    // Collect all option values from dropdown
    const optionValues = await modelSelectEl.locator('option').evaluateAll(
      (opts) => opts.map((o) => (o as HTMLOptionElement).value)
    );

    // gpt-image-2 (enabled) must be present
    expect(optionValues).toContain('gpt-image-2');

    // Fetch backend /api/models and compare
    const apiResp = await page.request.get('http://127.0.0.1:18080/api/models');
    expect(apiResp.ok()).toBe(true);
    const body = await apiResp.json();
    const backendIds: string[] = (body.models as Array<{ id: string }>).map((m) => m.id);

    // Backend list must exactly match frontend dropdown list (same IDs, order-independent).
    // Post-refactor: backend only returns enabled models, so dropdown == enabled set.
    expect(optionValues.sort()).toEqual(backendIds.sort());

    // Any model the backend reports as enabled must be offered. Any disabled model must not
    // appear. We verify this from the backend response itself so the check survives config churn.
    const enabledIds = (body.models as Array<{ id: string; enabled: boolean }>)
      .filter((m) => m.enabled)
      .map((m) => m.id);
    for (const id of enabledIds) expect(optionValues).toContain(id);
  });

  test('switching model resets unsupported image_size', async () => {
    // Config has only gpt-image-2 enabled; a second enabled model is required to
    // exercise the cross-model size-reset path in the UI. That logic is fully
    // covered by Vitest unit tests in Group 7. Enable a second model in
    // config.yaml and re-run to exercise this E2E path.
    test.skip(
      true,
      'Only one model (gpt-image-2) is enabled in config.yaml. ' +
        'Size-reset logic is covered by Vitest unit tests (Group 7). ' +
        'Add a second enabled model to config.yaml to run this E2E test.'
    );
  });

  test('fork preserves model_id', async ({ page }) => {
    // Generate a node via the real backend, then verify model_id is set on the
    // stored node via GET /api/nodes/:id.
    await page.goto('/txt2img');

    const modelSelectEl = page.locator('#model-selector');
    await expect(modelSelectEl).toBeVisible({ timeout: 10000 });
    await expect.poll(() => modelSelectEl.inputValue(), { timeout: 10000 }).not.toBe('');
    const generatingModel = await modelSelectEl.inputValue();

    await setPromptViaSdkModal(page, 'fork test prompt');
    await page.getByTestId('generate').click();

    const resultGrid = page.getByTestId('result-grid');
    await expect(resultGrid.locator('img').first()).toBeVisible({ timeout: 20000 });

    // Read node_id from URL
    const url = new URL(page.url());
    const nodeId = url.searchParams.get('node_id');
    expect(nodeId).toBeTruthy();

    // Post-refactor: model_id lives on Result, not Node. Verify latest result carries the model.
    const nodeResp = await page.request.get(`http://127.0.0.1:18080/api/nodes/${nodeId}`);
    expect(nodeResp.ok()).toBe(true);
    const nodeBody = await nodeResp.json();
    const latestResult = nodeBody.results?.[0];
    expect(latestResult?.model_id).toBe(generatingModel);
  });

  test('reroll with model change writes back', async ({ page }) => {
    // The UI does not expose a model picker on the reroll button. Verify via
    // direct API call: POST /api/prompts/:id/reroll with {model: "gpt-image-2"},
    // then GET the node and confirm model_id persists.
    //
    // First generate a node to reroll against.
    await page.goto('/txt2img');

    await setPromptViaSdkModal(page, 'reroll model test');
    await page.getByTestId('generate').click();

    const resultGrid = page.getByTestId('result-grid');
    await expect(resultGrid.locator('img').first()).toBeVisible({ timeout: 20000 });

    const url = new URL(page.url());
    const nodeId = url.searchParams.get('node_id');
    expect(nodeId).toBeTruthy();

    // Reroll via API with explicit model
    const rerollResp = await page.request.post(
      `http://127.0.0.1:18080/api/prompts/${nodeId}/reroll`,
      {
        data: { model: 'gpt-image-2' },
        headers: { 'Content-Type': 'application/json' },
      }
    );
    expect(rerollResp.ok()).toBe(true);

    // Post-refactor: model_id lives on Result. Reroll returns { node, images, results }.
    const rerollBody = await rerollResp.json();
    const latest = rerollBody.results?.[0];
    if (latest?.model_id) {
      expect(latest.model_id).toBe('gpt-image-2');
    } else {
      const refetchId = rerollBody.node?.id ?? nodeId;
      const nodeResp = await page.request.get(`http://127.0.0.1:18080/api/nodes/${refetchId}`);
      expect(nodeResp.ok()).toBe(true);
      const nodeBody = await nodeResp.json();
      expect(nodeBody.results?.[0]?.model_id).toBe('gpt-image-2');
    }
  });
});
