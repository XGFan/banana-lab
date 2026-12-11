import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { api, type PromptSnippet, type PromptTreeResponse } from '../../lib/api';
import type { PromptEditorSaveData, PromptEditorSDKProps } from '@xgfan/prompt-editor';
import { MemoryRouter } from 'react-router-dom';

// API fixtures only carry the fields the page reads; they are not complete responses.
type NodeResponse = Awaited<ReturnType<typeof api.getNode>>;
type MockSdkProps = Pick<PromptEditorSDKProps, 'onLibraryChange' | 'value' | 'initialLibrary' | 'readOnly'>;
type MockSdkHandle = { requestSave: () => Promise<unknown> };

// Mock API before importing Img2ImgPage
vi.mock('../../lib/api', () => ({
  api: {
    listPromptSnippets: vi.fn(),
    replacePromptSnippets: vi.fn(),
    createPromptSnippet: vi.fn(),
    updatePromptSnippet: vi.fn(),
    deletePromptSnippet: vi.fn(),
    generate: vi.fn(),
    getPromptTree: vi.fn(),
    getNode: vi.fn(),
    reroll: vi.fn(),
    deleteResult: vi.fn(),
    deleteNode: vi.fn(),
    listLibrary: vi.fn(),
    upload: vi.fn(),
  },
  getModels: vi.fn().mockResolvedValue([]),
  fetchParamsSchema: vi.fn().mockResolvedValue({ type: 'object', properties: {} }),
  imageUrl: (img: { file_path?: string } | undefined) => img?.file_path || '',
}));

vi.mock('@xgfan/prompt-editor', async () => {
  const { forwardRef, useImperativeHandle, useState } = await import('react');
  
  return {
    PromptEditorSDK: forwardRef<MockSdkHandle, MockSdkProps>(({ onLibraryChange, value, initialLibrary, readOnly }, ref) => {
      const [saveData, setSaveData] = useState<PromptEditorSaveData>({ fragments: value.fragments, promptText: value.promptText ?? '' });
      const [shouldFail, setShouldFail] = useState(false);

      useImperativeHandle(ref, () => ({
        requestSave: async () => {
          if (shouldFail) {
              return { ok: false, error: { message: 'Mock validation error' }, value: saveData };
           }
          return { ok: true, value: saveData };
        }
      }));
  
      return (
        <div data-testid="prompt-editor-sdk-modal">
          {readOnly && <div data-testid="sdk-readonly-mode">ReadOnly Mode</div>}
          <button
            type="button"
            data-testid="sdk-set-value-btn"
            disabled={readOnly}
            onClick={() => {
               setShouldFail(false);
               setSaveData({
                 fragments: {
                   groupOrder: ['g1'],
                   groups: { 'g1': { id: 'g1', name: 'Default', promptIds: ['p1'], collapsed: false } },
                   prompts: { 'p1': { id: 'p1', content: 'new sdk prompt', createdAt: '2024-01-01', updatedAt: '2024-01-01' } },
                 },
                 promptText: 'new sdk prompt',
               });
            }}
          >
              Set Valid Value
          </button>
          <button
            type="button"
            data-testid="sdk-set-invalid-btn"
            disabled={readOnly}
            onClick={() => {
               setShouldFail(true);
            }}
          >
              Set Invalid Value
          </button>
          <button
              type="button"
              data-testid="sdk-add-lib-btn"
              disabled={readOnly}
              onClick={() => {
                  const newLibItem = {
                    groupOrder: ['new-snippet-id'],
                    groups: { 'new-snippet-id': { id: 'new-snippet-id', name: 'New Snippet', promptIds: ['p1'], collapsed: false } },
                    prompts: { 'p1': { id: 'p1', content: 'snippet content', type: 'text', createdAt: '2024-01-01', updatedAt: '2024-01-01' } }
                  };
                  
                  const currentLib = initialLibrary || { groupOrder: [], groups: {}, prompts: {} };
                  const newLibrary = {
                      ...currentLib,
                      groupOrder: [...currentLib.groupOrder, 'new-snippet-id'],
                      groups: { ...currentLib.groups, ...newLibItem.groups },
                      prompts: { ...currentLib.prompts, ...newLibItem.prompts }
                  };
                  onLibraryChange?.(newLibrary);
               }}
           >
               Add Lib Item
           </button>
        </div>
      );
    }),
  };
});

vi.mock('../../components/ImagePreviewModal', () => ({
  ImagePreviewModal: () => <div data-testid="image-preview-modal" />,
}));

import { Img2ImgPage } from '../Img2ImgPage';

describe('Img2ImgPage SDK Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.listPromptSnippets).mockResolvedValue([]);
    vi.mocked(api.replacePromptSnippets).mockImplementation(async (payload) => payload as PromptSnippet[]);
    vi.mocked(api.getPromptTree).mockResolvedValue({} as PromptTreeResponse);
    vi.mocked(api.getNode).mockResolvedValue({ node: { id: 'test-node', prompt: 'test' }, images: [], results: [] } as unknown as NodeResponse);
    vi.mocked(api.listLibrary).mockResolvedValue([]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('opens SDK modal when edit button is clicked', async () => {
    render(
      <MemoryRouter>
        <Img2ImgPage />
      </MemoryRouter>
    );

    const editBtn = screen.getByTestId('edit-prompt-btn');
    expect(editBtn).toBeInTheDocument();

    fireEvent.click(editBtn);

    await waitFor(() => {
        expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument();
    });
  });

  it('updates prompt when saved successfully from SDK', async () => {
    render(
      <MemoryRouter>
        <Img2ImgPage />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByTestId('edit-prompt-btn'));
    await waitFor(() => expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('sdk-set-value-btn'));

    const saveBtn = screen.getByText('Save Changes');
    fireEvent.click(saveBtn);

    await waitFor(() => {
        expect(screen.queryByTestId('prompt-editor-sdk-modal')).not.toBeInTheDocument();
    });

    const textarea = screen.getByTestId('prompt');
    await waitFor(() => {
      expect(textarea).toHaveValue('new sdk prompt');
    });
  });

  it('displays error message when SDK save fails', async () => {
    render(
        <MemoryRouter>
          <Img2ImgPage />
        </MemoryRouter>
      );
  
      fireEvent.click(screen.getByTestId('edit-prompt-btn'));
      await waitFor(() => expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument());
  
      fireEvent.click(screen.getByTestId('sdk-set-invalid-btn'));
  
      const saveBtn = screen.getByText('Save Changes');
      fireEvent.click(saveBtn);
  
      await waitFor(() => {
          expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument();
          expect(screen.getByTestId('sdk-save-error')).toHaveTextContent('Mock validation error');
      });
  });

  it('syncs library changes to backend', async () => {
    render(
      <MemoryRouter>
        <Img2ImgPage />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByTestId('edit-prompt-btn'));

    await waitFor(() => {
        expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('sdk-add-lib-btn'));

    await waitFor(() => {
        expect(api.replacePromptSnippets).toHaveBeenCalledWith(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'New Snippet',
              content_fragments: [expect.objectContaining({ type: 'text', text: 'snippet content' })],
            }),
          ]),
        );
    });
  });

  it('opens SDK modal in readOnly mode when view button is clicked', async () => {
    vi.mocked(api.getNode).mockResolvedValue({ 
      node: { id: 'test-node', prompt: 'test prompt' }, 
      images: [{ id: 'img-1', file_path: '/test.png' }], 
      results: [{ id: 'r-1', image_id: 'img-1' }] 
    } as unknown as NodeResponse);

    render(
      <MemoryRouter initialEntries={['/?node_id=test-node']}>
        <Img2ImgPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('view-prompt-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('view-prompt-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('prompt-editor-sdk-modal')).toBeInTheDocument();
      expect(screen.getByTestId('sdk-readonly-mode')).toBeInTheDocument();
      expect(screen.queryByTestId('sdk-save-btn')).not.toBeInTheDocument();
      expect(screen.getByText('Close')).toBeInTheDocument();
    });
  });
});
