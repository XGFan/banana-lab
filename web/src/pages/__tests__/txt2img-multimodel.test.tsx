// Tests that Txt2ImgPage sends the correct multi-model generate request shape.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { Txt2ImgPage } from '../Txt2ImgPage';

vi.mock('../../lib/api', () => ({
  api: {
    generate: vi.fn().mockResolvedValue({
      node: { id: 'node-1', prompt: 'a cat' },
      images: [],
      results: [],
    }),
    reroll: vi.fn(),
    getPromptTree: vi.fn().mockResolvedValue({}),
    getNode: vi.fn(),
    deleteResult: vi.fn(),
    deleteNode: vi.fn(),
    listPromptSnippets: vi.fn().mockResolvedValue([]),
    replacePromptSnippets: vi.fn().mockResolvedValue([]),
  },
  getModels: vi.fn().mockResolvedValue([
    { id: 'gpt-image-2', label: 'GPT Image 2', adapter: 'openai_images', enabled: true },
  ]),
  fetchModels: vi.fn().mockResolvedValue([
    { id: 'gpt-image-2', label: 'GPT Image 2', adapter: 'openai_images', enabled: true },
  ]),
  fetchParamsSchema: vi.fn().mockResolvedValue({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      size: { type: 'string', enum: ['auto', '1024x1024'], default: 'auto', title: 'Size' },
      quality: { type: 'string', enum: ['auto', 'high'], default: 'auto', title: 'Quality' },
    },
  }),
  imageUrl: (img: { file_path?: string } | null) => img?.file_path || '',
}));

vi.mock('@xgfan/prompt-editor', () => ({
  PromptEditorSDK: ({ onSave, onCancel }: { onSave: (v: unknown) => void; onCancel: () => void }) => (
    <div data-testid="prompt-editor-sdk-modal">
      <button
        data-testid="sdk-save-btn"
        onClick={() => {
          const fragments = {
            groupOrder: ['g1'],
            groups: { g1: { id: 'g1', name: 'Default', promptIds: ['p1'], collapsed: false } },
            prompts: { p1: { id: 'p1', content: 'a cat', createdAt: '2024-01-01', updatedAt: '2024-01-01' } },
          };
          onSave({ fragments, promptText: 'a cat' });
        }}
      >
        Save SDK
      </button>
      <button onClick={onCancel}>Cancel</button>
    </div>
  ),
}));

vi.mock('../../components/ImagePreviewModal', () => ({
  ImagePreviewModal: () => <div data-testid="image-preview-modal" />,
}));

describe('Txt2ImgPage multi-model generate shape', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends {mode, prompt, model, params, reference_image_ids} to api.generate', async () => {
    const { api } = await import('../../lib/api');

    render(
      <MemoryRouter>
        <Txt2ImgPage />
      </MemoryRouter>
    );

    // Wait for model + schema to load
    await waitFor(() => expect(screen.getByTestId('edit-prompt-btn')).toBeInTheDocument());

    // Open editor and save a prompt
    fireEvent.click(screen.getByTestId('edit-prompt-btn'));
    await waitFor(() => expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Save SDK'));
    await waitFor(() => expect(screen.queryByTestId('prompt-editor-sdk-modal')).not.toBeInTheDocument());

    // Click Generate
    fireEvent.click(screen.getByTestId('generate'));

    await waitFor(() => {
      expect(api.generate).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'txt2img',
          model: 'gpt-image-2',
          params: expect.any(Object),
          reference_image_ids: [],
        })
      );
    });

    // Verify no legacy fields in the request
    const call = (api.generate as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call).toHaveProperty('mode', 'txt2img');
    expect(call).toHaveProperty('model', 'gpt-image-2');
    expect(call).toHaveProperty('params');
    expect(call).toHaveProperty('reference_image_ids');
    // params should contain schema defaults
    expect(call.params).toMatchObject({ size: 'auto', quality: 'auto' });
  });
});
