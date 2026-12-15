import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { Img2ImgPage } from '../Img2ImgPage';
import { api, type GenerateResponse, type Image } from '../../lib/api';
import type { PromptEditorSDKProps } from '@xgfan/prompt-editor';

// API fixtures only carry the fields the page reads; they are not complete responses.
type NodeResponse = Awaited<ReturnType<typeof api.getNode>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function LocationProbe() {
  const { search } = useLocation();
  return <div data-testid="location-search">{search}</div>;
}

vi.mock('../../lib/api', () => ({
  api: {
    generate: vi.fn(),
    reroll: vi.fn(),
    getPromptTree: vi.fn(),
    getNode: vi.fn(),
    upload: vi.fn(),
    listLibrary: vi.fn(),
    deleteResult: vi.fn(),
    deleteNode: vi.fn(),
    listPromptSnippets: vi.fn(),
  },
  getModels: vi.fn().mockResolvedValue([]),
  fetchParamsSchema: vi.fn().mockResolvedValue({ type: 'object', properties: {} }),
}));

vi.mock('@xgfan/prompt-editor', () => ({
  PromptEditorSDK: ({ onSave }: Pick<PromptEditorSDKProps, 'onSave'>) => (
    <div data-testid="prompt-editor-sdk-modal">
      <button 
        data-testid="sdk-save-btn" 
        onClick={() => {
          onSave({
            fragments: {
              groupOrder: ['g1'],
              groups: { 'g1': { id: 'g1', name: 'Default', promptIds: ['p1'], collapsed: false } },
              prompts: { 'p1': { id: 'p1', content: 'new prompt', createdAt: '2024-01-01', updatedAt: '2024-01-01' } }
            },
            promptText: 'new prompt',
          });
        }}
      >
        Save SDK
      </button>
    </div>
  ),
}));

describe('Img2ImgPage UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.listLibrary).mockResolvedValue([]);
    vi.mocked(api.listPromptSnippets).mockResolvedValue([]);
    vi.mocked(api.getPromptTree).mockResolvedValue({ root_id: 'root-1', nodes: [] });
  });

  it('renders multi-reference image upload card', () => {
    render(
      <MemoryRouter>
        <Img2ImgPage />
      </MemoryRouter>
    );

    expect(screen.getByTestId('upload-card')).toBeInTheDocument();
  });

  it('uses reference_image_ids in generate payload', async () => {
    const mockImage: Image = { id: 'img-1', file_path: '/path/1.png', created_at: '', origin: 'uploaded' };
    vi.mocked(api.upload).mockResolvedValue({ image: mockImage });
    vi.mocked(api.generate).mockResolvedValue({
      node: { id: 'node-1', prompt: '' },
      images: [],
      results: [],
    } as unknown as GenerateResponse);

    render(
      <MemoryRouter>
        <Img2ImgPage />
      </MemoryRouter>
    );

    const fileInput = screen.getByTestId('file-input');
    fireEvent.change(fileInput, {
      target: { files: [new File([''], 'test1.png', { type: 'image/png' })] },
    });

    await waitFor(() => {
      expect(screen.getByAltText('ref-img-1')).toBeInTheDocument();
    });

    // Prompt is empty by default, so "Generate" might be disabled or allowed depending on logic.
    // Img2ImgPage: disabled={isGenerating} (doesn't check empty prompt explicitly in JSX, 
    // but handleGenerate checks reference images).
    // Prompt is required? handleGenerate checks:
    // if (sourceImages.length === 0) setError...
    // It does NOT check prompt empty for Img2Img (unlike Txt2Img).
    
    // We need to trigger a generate.
    const generateBtn = screen.getByTestId('generate');
    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(api.generate).toHaveBeenCalledWith(expect.objectContaining({
        reference_image_ids: ['img-1'],
      }));
    });
  });

  it('uses reroll endpoint when prompt not dirty and node selected', async () => {
    vi.mocked(api.getNode).mockResolvedValue({
      node: { id: 'node-1', prompt: 'keep same' },
      images: [],
      results: [],
      reference_images: [{ id: 'img-ref-1', file_path: '/path/1.png', created_at: '', origin: 'uploaded' }],
    } as unknown as NodeResponse);
    vi.mocked(api.reroll).mockResolvedValue({
      node: { id: 'node-1', prompt: 'keep same' },
      images: [],
      results: [],
    } as unknown as GenerateResponse);

    render(
      <MemoryRouter initialEntries={['/?node_id=node-1']}>
        <Img2ImgPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(api.getNode).toHaveBeenCalledWith('node-1');
    });

    // Ensure prompt is loaded
    expect(screen.getByTestId('prompt')).toHaveValue('keep same');

    // To verify reroll, we must ensure NOT dirty: prompt and reference images both match the node.
    await waitFor(() => {
      expect(screen.getByAltText('ref-img-1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('generate'));

    await waitFor(() => {
      expect(api.reroll).toHaveBeenCalledWith(
        'node-1',
        expect.objectContaining({ model: expect.any(String), params: expect.any(Object) }),
      );
      expect(api.generate).not.toHaveBeenCalled();
    });
  });
  
  // 生成请求或随后的节点加载未返回时去掉的参考图，回填后不能再出现；不改动时照常换成节点保存的参考图
  it.each([
    ['while generate is pending', 'generate'],
    ['while the node reloads', 'reload'],
    ['nowhere', null],
  ] as const)('generation backfill keeps reference images removed %s', async (_when, removeDuring) => {
    const refA: Image = { id: 'img-a', file_path: '/a.png', created_at: '', origin: 'uploaded' };
    const refB: Image = { id: 'img-b', file_path: '/b.png', created_at: '', origin: 'uploaded' };
    vi.mocked(api.upload).mockResolvedValueOnce({ image: refA }).mockResolvedValueOnce({ image: refB });
    const generated = deferred<GenerateResponse>();
    const reloaded = deferred<NodeResponse>();
    vi.mocked(api.generate).mockReturnValueOnce(generated.promise).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.reroll).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.getNode).mockReturnValueOnce(reloaded.promise);

    render(
      <MemoryRouter>
        <Img2ImgPage />
      </MemoryRouter>
    );

    const fileInput = screen.getByTestId('file-input');
    for (const [index, name] of ['a.png', 'b.png'].entries()) {
      fireEvent.change(fileInput, { target: { files: [new File([''], name, { type: 'image/png' })] } });
      await waitFor(() => expect(screen.getAllByTestId('reference-image')).toHaveLength(index + 1));
    }
    const removeA = () => fireEvent.click(screen.getAllByTestId('delete-ref-image')[0]);

    fireEvent.click(screen.getByTestId('generate'));
    expect(api.generate).toHaveBeenCalledWith(expect.objectContaining({ reference_image_ids: ['img-a', 'img-b'] }));
    if (removeDuring === 'generate') removeA();
    generated.resolve({ node: { id: 'node-1', prompt: '' }, images: [], results: [] } as unknown as GenerateResponse);

    await waitFor(() => expect(api.getNode).toHaveBeenCalledWith('node-1'));
    if (removeDuring === 'reload') removeA();
    reloaded.resolve({
      node: { id: 'node-1', prompt: '' },
      images: [{ id: 'out-1', file_path: '/out.png', created_at: '', origin: 'generated' }],
      results: [{ id: 'r-1', asset_id: 'out-1', status: 'active' }],
      reference_images: [{ ...refA, id: 'copy-a' }, { ...refB, id: 'copy-b' }],
    } as unknown as NodeResponse);
    await waitFor(() => expect(screen.getByAltText('Generated')).toBeInTheDocument());

    expect(screen.getAllByTestId('reference-image')).toHaveLength(removeDuring ? 1 : 2);
    fireEvent.click(screen.getByTestId('generate'));
    if (removeDuring) {
      expect(api.generate).toHaveBeenLastCalledWith(expect.objectContaining({
        parent_node_id: 'node-1',
        reference_image_ids: ['img-b'],
      }));
      expect(api.reroll).not.toHaveBeenCalled();
    } else {
      expect(api.reroll).toHaveBeenCalledWith('node-1', expect.any(Object));
      expect(api.generate).toHaveBeenCalledTimes(1);
    }
  });

  it('updates prompt via SDK and switches to generate mode (dirty state)', async () => {
     vi.mocked(api.getNode).mockResolvedValue({
      node: { id: 'node-1', prompt: 'initial' },
      images: [{ id: 'img-1', file_path: '/init.png' }],
      results: [{ id: 'r-1', image_id: 'img-1' }],
    } as unknown as NodeResponse);
    
    render(
      <MemoryRouter initialEntries={['/?node_id=node-1']}>
        <Img2ImgPage />
      </MemoryRouter>
    );
    
    await waitFor(() => {
      expect(screen.getByTestId('prompt')).toHaveValue('initial');
    });

    fireEvent.click(screen.getByTestId('fork-prompt-btn'));
    await waitFor(() => expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument());

    // Save changes -> "new prompt"
    fireEvent.click(screen.getByText('Save SDK'));
    await waitFor(() => expect(screen.queryByTestId('prompt-editor-sdk-modal')).not.toBeInTheDocument());

    // Verify prompt updated
    expect(screen.getByTestId('prompt')).toHaveValue('new prompt');

    // Add reference image to allow generate
    const mockImage: Image = { id: 'img-1', file_path: '/path/1.png', created_at: '', origin: 'uploaded' };
    vi.mocked(api.upload).mockResolvedValue({ image: mockImage });
    const fileInput = screen.getByTestId('file-input');
    fireEvent.change(fileInput, {
      target: { files: [new File([''], 'test1.png', { type: 'image/png' })] },
    });
    await waitFor(() => expect(screen.getByAltText('ref-img-1')).toBeInTheDocument());

    // Click generate
    fireEvent.click(screen.getByTestId('generate'));

    // Should call generate (because dirty: "new prompt" != "initial")
    await waitFor(() => {
        expect(api.generate).toHaveBeenCalledWith(expect.objectContaining({
            prompt: 'new prompt',
            parent_node_id: 'node-1'
        }));
        expect(api.reroll).not.toHaveBeenCalled();
    });
  });

  it('automatically opens PromptEditor modal when action=new is in URL', async () => {
    render(
      <MemoryRouter initialEntries={['/?action=new']}>
        <Img2ImgPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument();
    });
  });

  // Tests for legacy image_size/aspect_ratio reset on model change removed:
  // ParamPanel now owns these fields via per-model params_schema; the legacy
  // #image-size / #aspect-ratio selectors no longer exist in the UI.

  it('handles fork flow correctly: prefill, open modal, and maintain parent semantics', async () => {
    vi.mocked(api.getNode).mockResolvedValue({
      node: { id: 'source-id', prompt: 'source prompt' },
      images: [{ id: 'img-1', file_path: '/src.png' }],
      results: [{ id: 'r-1', image_id: 'img-1' }],
      reference_images: [{ id: 'img-ref-1', file_path: '/path/1.png', created_at: '', origin: 'uploaded' }],
    } as unknown as NodeResponse);
    vi.mocked(api.generate).mockResolvedValue({
      node: { id: 'forked-id', prompt: 'forked prompt' },
      images: [],
      results: [],
    } as unknown as GenerateResponse);

    render(
      <MemoryRouter initialEntries={['/?node_id=source-id']}>
        <LocationProbe />
        <Img2ImgPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(api.getNode).toHaveBeenCalledWith('source-id');
    });

    fireEvent.click(screen.getByTestId('fork-prompt-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument();
      const search = screen.getByTestId('location-search').textContent;
      expect(search).not.toContain('action=fork');
      expect(search).not.toContain('node_id=source-id');
    });

    fireEvent.click(screen.getByText('Save SDK'));

    await waitFor(() => {
      expect(screen.queryByTestId('prompt-editor-sdk-modal')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('generate'));

    await waitFor(() => {
      expect(api.generate).toHaveBeenCalledWith(expect.objectContaining({ 
        parent_node_id: 'source-id',
        prompt: 'new prompt',
        reference_image_ids: ['img-ref-1'],
      }));
    });
  });
});
