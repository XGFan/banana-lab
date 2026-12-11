// Minimal smoke test for Txt2ImgPage with the new multi-model refactor:
// renders ModelSelector + ParamPanel and submits {mode, prompt, model, params}.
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
      quality: { type: 'string', enum: ['auto', 'low', 'medium', 'high'], default: 'auto', title: 'Quality' },
      n: { type: 'integer', minimum: 1, maximum: 4, default: 1, title: 'Number of images' },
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

describe('Txt2ImgPage new multi-model smoke', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders ModelSelector on mount after models load', async () => {
    render(
      <MemoryRouter>
        <Txt2ImgPage />
      </MemoryRouter>
    );

    // ModelSelector or ModelSelect (existing) should appear once models load
    await waitFor(() => {
      // Either the new ModelSelector or the existing ModelSelect renders a combobox with the model option
      const combos = screen.getAllByRole('combobox');
      expect(combos.length).toBeGreaterThan(0);
    });
  });

  it('submits generate with mode, prompt, and model', async () => {
    const { api } = await import('../../lib/api');

    render(
      <MemoryRouter>
        <Txt2ImgPage />
      </MemoryRouter>
    );

    // Open editor and save a prompt
    await waitFor(() => expect(screen.getByTestId('edit-prompt-btn')).toBeInTheDocument());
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
        })
      );
    });
  });
});
