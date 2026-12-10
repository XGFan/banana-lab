// Tests that Img2ImgPage sends the correct multi-model generate request shape
// including reference_image_ids when a reference image is attached.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { Img2ImgPage } from '../Img2ImgPage';

vi.mock('../../lib/api', () => ({
  api: {
    generate: vi.fn().mockResolvedValue({
      node: { id: 'node-1', prompt: '' },
      images: [],
      results: [],
    }),
    reroll: vi.fn(),
    getPromptTree: vi.fn().mockResolvedValue({}),
    getNode: vi.fn(),
    upload: vi.fn(),
    listLibrary: vi.fn().mockResolvedValue([]),
    deleteResult: vi.fn(),
    deleteNode: vi.fn(),
    listPromptSnippets: vi.fn().mockResolvedValue([]),
    replacePromptSnippets: vi.fn().mockResolvedValue([]),
  },
  getModels: vi.fn().mockResolvedValue([
    { id: 'gpt-image-2', label: 'GPT Image 2', adapter: 'openai_images', enabled: true },
  ]),
  fetchParamsSchema: vi.fn().mockResolvedValue({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      size: { type: 'string', enum: ['auto', '1024x1024'], default: 'auto', title: 'Size' },
    },
  }),
  imageUrl: (img: { file_path?: string } | null) => img?.file_path || '',
}));

vi.mock('@xgfan/prompt-editor', () => ({
  PromptEditorSDK: ({ onCancel }: { onSave: (v: unknown) => void; onCancel: () => void }) => (
    <div data-testid="prompt-editor-sdk-modal">
      <button onClick={onCancel}>Cancel</button>
    </div>
  ),
}));

vi.mock('../../components/ImagePreviewModal', () => ({
  ImagePreviewModal: () => <div data-testid="image-preview-modal" />,
}));

vi.mock('../../components/LibraryModal', () => ({
  LibraryModal: () => null,
}));

describe('Img2ImgPage multi-model generate shape', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends {mode, model, params, reference_image_ids} with uploaded image id', async () => {
    const { api } = await import('../../lib/api');
    const mockImage = { id: 'img-ref-1', file_path: '/ref.png', created_at: '', origin: 'uploaded' as const };
    (api.upload as ReturnType<typeof vi.fn>).mockResolvedValue({ image: mockImage });

    render(
      <MemoryRouter>
        <Img2ImgPage />
      </MemoryRouter>
    );

    // Upload a reference image
    const fileInput = screen.getByTestId('file-input');
    fireEvent.change(fileInput, {
      target: { files: [new File([''], 'ref.png', { type: 'image/png' })] },
    });

    await waitFor(() => {
      expect(screen.getByAltText('ref-img-1')).toBeInTheDocument();
    });

    // Click Generate
    fireEvent.click(screen.getByTestId('generate'));

    await waitFor(() => {
      expect(api.generate).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'img2img',
          model: 'gpt-image-2',
          params: expect.any(Object),
          reference_image_ids: ['img-ref-1'],
        })
      );
    });

    const call = (api.generate as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.mode).toBe('img2img');
    expect(call.reference_image_ids).toEqual(['img-ref-1']);
    expect(call.model).toBe('gpt-image-2');
  });
});
