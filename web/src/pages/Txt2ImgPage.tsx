import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, getModels, fetchParamsSchema } from '../lib/api';
import type { ApiError, Image, ModelInfo, ParamsSchema, Result, PromptFragment, PromptSnippet } from '../lib/api';
import { imageUrl } from '../lib/imageUrl';
import { ModelSelector } from '../components/ModelSelector';
import { ParamPanel } from '../components/ParamPanel';
import { extractDefaults } from '../components/paramPanelUtils';
import { ImagePreviewModal } from '../components/ImagePreviewModal';
import { InlineConfirm } from '../components/InlineConfirm';
import { generateButtonClass, primaryButtonClass, quietButtonClass } from '../lib/buttonStyles';
import { PromptEditorSDK, type PromptEditorValue, type PromptEditorSDKHandle, type PromptEditorLibrary } from '@xgfan/prompt-editor';
import '@xgfan/prompt-editor/style.css';
import { toSdkValue, collectionToPlainPrompt, collectionFromPlainPrompt, snippetsFromLibrary, libraryFromSnippets } from '../lib/promptEditor/adapter';
import type { PromptCollectionState } from '../lib/promptEditor/types';

const EMPTY_COLLECTION: PromptCollectionState = {
  groupOrder: [],
  groups: {},
  prompts: {},
  version: 1,
};

export function Txt2ImgPage() {
  const [currentNodeId, setCurrentNodeId] = useState<string | undefined>(undefined);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [sdkValue, setSdkValue] = useState<PromptEditorValue | null>(null);
  const [sdkLibrary, setSdkLibrary] = useState<PromptEditorLibrary>(libraryFromSnippets([]));
  const sdkRef = useRef<PromptEditorSDKHandle>(null);
  const librarySnippetsRef = useRef<PromptSnippet[]>([]);
  const librarySyncQueueRef = useRef<Promise<void>>(Promise.resolve());

  const [prompt, setPrompt] = useState('');
  const [fragments, setFragments] = useState<PromptCollectionState | PromptFragment[]>([]);
  const [baselinePrompt, setBaselinePrompt] = useState('');
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [paramsSchema, setParamsSchema] = useState<ParamsSchema | null>(null);
  const [params, setParams] = useState<Record<string, unknown>>({});
  const [fieldErrors, setFieldErrors] = useState<Array<{ path: string; message: string }>>([]);
  const isDirty = prompt.trim() !== baselinePrompt.trim();
  
  const [rerollCount, setRerollCount] = useState('1');
  const [isLooping, setIsLooping] = useState(false);
  const [loopProgress, setLoopProgress] = useState({ current: 0, total: 0 });
  const stopLoopRef = useRef(false);

  const [images, setImages] = useState<Image[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [previewImage, setPreviewImage] = useState<Image | null>(null);
  const [showDeleteNodeModal, setShowDeleteNodeModal] = useState(false);
  const [deleteNodeError, setDeleteNodeError] = useState<string | null>(null);
  const [confirmingResultId, setConfirmingResultId] = useState<string | null>(null);
  const [resultDeleteError, setResultDeleteError] = useState<{ resultId: string; message: string } | null>(null);

  const [searchParams, setSearchParams] = useSearchParams();
  const skipNextClearRef = useRef(false);
  const lastHandledActionRef = useRef<string | null>(null);

  const isEmpty = !prompt.trim();

  const clearSelectedNode = useCallback(() => {
    setCurrentNodeId(undefined);
    setPrompt('');
    setFragments(EMPTY_COLLECTION);
    setBaselinePrompt('');
    setImages([]);
    setResults([]);
  }, []);

  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    getModels().then((ms) => {
      const enabled = ms.filter((m) => m.enabled);
      setModels(ms);
      const first = enabled[0] ?? ms[0];
      if (first) {
        setSelectedModel(first.id);
        fetchParamsSchema(first.id).then((schema) => {
          setParamsSchema(schema);
          setParams(extractDefaults(schema));
        }).catch(() => {
          setParamsSchema(null);
        });
      }
    }).catch(() => {
      // silently ignore — UI degrades gracefully with empty model list
    });
  }, []);

  const handleModelChange = (next: string) => {
    setSelectedModel(next);
    setFieldErrors([]);
    fetchParamsSchema(next).then((schema) => {
      setParamsSchema(schema);
      setParams(extractDefaults(schema));
    }).catch(() => {
      setParamsSchema(null);
      setParams({});
    });
  };

  const handleOpenEditor = useCallback(async (options?: { initialPrompt?: string; initialFragments?: PromptCollectionState | PromptFragment[]; readOnly?: boolean }) => {
    const openWith = (snippets: PromptSnippet[]) => {
      librarySnippetsRef.current = snippets;
      const p = options?.initialPrompt !== undefined ? options.initialPrompt : prompt;
      const f = options?.initialFragments !== undefined ? options.initialFragments : fragments;
      const initialValue = toSdkValue(p, f, snippets);
      setSdkValue(initialValue.value);
      setSdkLibrary(initialValue.library);
      setSaveError(null);
      setIsReadOnly(!!options?.readOnly);
      setIsModalOpen(true);
    };
    try {
      openWith(await api.listPromptSnippets());
    } catch (err) {
      console.error('Failed to load library:', err);
      setError('Failed to load snippet library');
      openWith([]);
    }
  }, [prompt, fragments]);

  const handleFork = useCallback(() => {
    if (!currentNodeId) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('action', 'fork');
      next.set('sourceNodeId', currentNodeId);
      next.set('sourcePrompt', prompt);
      return next;
    });
  }, [currentNodeId, prompt, setSearchParams]);

  useEffect(() => {
    const action = searchParams.get('action');
    if (!action) {
      lastHandledActionRef.current = null;
      return;
    }
    
    if (action === lastHandledActionRef.current) return;
    lastHandledActionRef.current = action;

    if (action === 'new') {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('action');
        return next;
      }, { replace: true });
      clearSelectedNode();
      void handleOpenEditor({ initialPrompt: '', initialFragments: EMPTY_COLLECTION });
    } else if (action === 'fork') {
      const sourceNodeId = searchParams.get('sourceNodeId');
      const sourcePrompt = searchParams.get('sourcePrompt');
      
      if (sourceNodeId && sourcePrompt) {
        skipNextClearRef.current = true;
        setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          next.delete('action');
          next.delete('sourceNodeId');
          next.delete('sourcePrompt');
          next.delete('node_id');
          return next;
        }, { replace: true });
        
        setPrompt(sourcePrompt);
        const forkFragments = collectionFromPlainPrompt(sourcePrompt);
        setFragments(forkFragments);
        setCurrentNodeId(sourceNodeId);
        setBaselinePrompt('');
        setImages([]);
        setResults([]);

        void handleOpenEditor({ initialPrompt: sourcePrompt, initialFragments: forkFragments });
      }
    }
  }, [searchParams, setSearchParams, handleOpenEditor, clearSelectedNode]);

  useEffect(() => {
    const nid = searchParams.get('node_id');
    const action = searchParams.get('action');

    if (action) return;

    if (nid) {
      setLoading(true);
      api.getPromptTree(nid)
        .then(() => api.getNode(nid))
        .then(({ node, images, results }) => {
          setCurrentNodeId(node.id);
          setPrompt(node.prompt);
          setFragments(node.fragments || []);
          setBaselinePrompt(node.prompt);
          setImages(images);
          setResults(results || []);
        })
        .catch((err: unknown) => {
          const apiError = err as ApiError;
          if (apiError?.status === 404 && apiError?.code === 'not_found') {
            setSearchParams((prev) => {
              const next = new URLSearchParams(prev);
              next.delete('node_id');
              return next;
            }, { replace: true });
            clearSelectedNode();
            setError(null);
            return;
          }
          setError('Failed to restore node');
        })
        .finally(() => {
          setLoading(false);
        });
    } else {
      if (skipNextClearRef.current) {
        skipNextClearRef.current = false;
      } else {
        clearSelectedNode();
      }
    }
  }, [clearSelectedNode, searchParams, setSearchParams]);

  const handleGenerate = useCallback(async (isReroll = false) => {
    if (loading || isLooping) return;
    if (isReroll && !currentNodeId) {
      setError('请先生成一个节点');
      return;
    }
    if (!prompt.trim()) {
      setError('请输入提示词');
      return;
    }
    
    setError(null);
    stopLoopRef.current = false;

    // Calculate count
    let count = 1;
    if (isReroll) {
      const parsed = parseInt(rerollCount, 10);
      count = isNaN(parsed) || parsed < 1 ? 1 : parsed;
    }

    if (count > 1) {
      setIsLooping(true);
      setLoopProgress({ current: 0, total: count });
    } else {
      setLoading(true);
    }
    
    try {
      let lastNodeId: string | undefined;

      for (let i = 0; i < count; i++) {
        if (stopLoopRef.current) break;
        
        if (count > 1) setLoopProgress(p => ({ ...p, current: i + 1 }));

        const res = isReroll
          ? await api.reroll(currentNodeId || '', { model: selectedModel, params })
          : await api.generate({
              mode: 'txt2img',
              parent_node_id: currentNodeId,
              prompt,
              fragments: Array.isArray(fragments) ? undefined : fragments,
              model: selectedModel,
              params,
              reference_image_ids: [],
            });

        setImages(res.images);
        setResults(res.results || []);
        setCurrentNodeId(res.node.id);
        setBaselinePrompt(prompt);
        setFragments(res.node.fragments || []);
        lastNodeId = res.node.id;
      }

      if (lastNodeId) {
        setSearchParams((prev) => {
          const nextParams = new URLSearchParams(prev);
          nextParams.set('node_id', lastNodeId);
          return nextParams;
        }, { replace: true });
      }

    } catch (err: unknown) {
      const apiErr = err as ApiError;
      // Backend committed the prompt before the upstream call failed — adopt
      // the saved node so the user keeps their prompt and can retry from it.
      if (apiErr?.node?.id) {
        const savedNode = apiErr.node;
        setCurrentNodeId(savedNode.id);
        setBaselinePrompt(savedNode.prompt);
        if (savedNode.fragments) setFragments(savedNode.fragments as unknown as PromptCollectionState);
        setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          next.set('node_id', savedNode.id);
          return next;
        }, { replace: true });
      }
      if (apiErr?.fields && apiErr.fields.length > 0) {
        setFieldErrors(apiErr.fields);
        setError(apiErr.fields[0].message);
      } else {
        setFieldErrors([]);
        setError(err instanceof Error ? err.message : '系统繁忙，请稍后重试');
      }
    } finally {
      setLoading(false);
      setIsLooping(false);
      setLoopProgress({ current: 0, total: 0 });
    }
  }, [currentNodeId, prompt, fragments, selectedModel, params, loading, isLooping, rerollCount, setSearchParams]);

  const handleStop = () => {
    stopLoopRef.current = true;
  };

  const handleRerollCountBlur = () => {
    const parsed = parseInt(rerollCount, 10);
    if (isNaN(parsed) || parsed < 1) {
        setRerollCount('1');
    }
  };

  const handleDeleteResult = async (resultId: string) => {
    setConfirmingResultId(null);
    try {
      await api.deleteResult(resultId);
      setResults(prev => prev.filter(r => r.id !== resultId));
    } catch (err) {
      setResultDeleteError({
        resultId,
        message: `Failed to delete result: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleDeleteNode = async (mode: 'A' | 'B') => {
    if (!currentNodeId) return;
    
    try {
      await api.deleteNode(currentNodeId, mode);
      setShowDeleteNodeModal(false);

      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('node_id');
        return next;
      });
      clearSelectedNode();
    } catch (err) {
      setDeleteNodeError(`Failed to delete prompt node: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleLibraryChange = async (nextLibrary: PromptEditorLibrary) => {
    setSdkLibrary(nextLibrary);
    const nextSnippets = snippetsFromLibrary(nextLibrary);

    librarySyncQueueRef.current = librarySyncQueueRef.current
      .then(async () => {
        const replaced = await api.replacePromptSnippets(
          nextSnippets.map((item) => ({
            id: item.id,
            name: item.name,
            content_fragments: item.content_fragments,
          })),
        );
        librarySnippetsRef.current = replaced;
      })
      .catch((e) => {
        console.error('Failed to sync snippet library:', e);
        setError('Failed to sync snippet library');
      });

    await librarySyncQueueRef.current;
  };

  const handleSaveClick = async () => {
      if (!sdkRef.current) return;
      const result = await sdkRef.current.requestSave();
      if (!result) return;

      if (result.ok) {
          handleSdkSave(result.value);
      } else {
          setSaveError(result.error.message);
      }
  };

  // SDK onSave actually passes { fragments, promptText } at runtime,
  // but its type declaration still says PromptCollectionState — accept both shapes.
  const handleSdkSave = (saveResult: unknown) => {
      const data = saveResult as Record<string, unknown>;
      if (data && typeof data === 'object' && 'promptText' in data && 'fragments' in data) {
          const promptText = data.promptText as string;
          const nextCollection = data.fragments as PromptCollectionState;
          setPrompt(promptText);
          setFragments(nextCollection);
      } else {
          // Fallback: old SDK shape (plain PromptCollectionState)
          const nextCollection = saveResult as PromptCollectionState;
          const nextPrompt = collectionToPlainPrompt(nextCollection);
          setPrompt(nextPrompt);
          setFragments(nextCollection);
      }
      setIsModalOpen(false);
  };

  const handleE2eApply = (text: string) => {
      setSdkValue(prev => {
          if (!prev) return prev;
          const fragments = collectionFromPlainPrompt(text);
          return {
              ...prev,
              fragments,
          };
      });
      if (saveError) setSaveError(null);
  };

  const displayItems = results.length > 0 
    ? results.map(r => {
        const img = images.find(i => i.id === r.asset_id);
        return img ? { ...img, resultId: r.id } : null;
      }).filter((item): item is Image & { resultId: string } => item !== null)
    : images.map(img => ({ ...img, resultId: undefined }));

  return (
    <div className="flex flex-col h-full w-full bg-joy-bg-subtle text-joy-fg overflow-hidden">
        <ImagePreviewModal 
        image={previewImage} 
        onClose={() => setPreviewImage(null)} 
      />

      {isModalOpen && sdkValue && (
        <div data-testid="sdk-modal-overlay" className="fixed inset-0 z-50 flex items-center justify-center bg-joy-overlay">
          <div className="bg-joy-surface rounded-xl shadow-(--joy-shadow-dialog) w-[90vw] h-[80vh] flex flex-col overflow-hidden">
              <PromptEditorSDK
                ref={sdkRef}
                value={sdkValue}
                initialLibrary={sdkLibrary}
                onLibraryChange={handleLibraryChange}
                onSave={handleSdkSave}
                onCancel={() => setIsModalOpen(false)}
                readOnly={isReadOnly}
              />
             <div className="px-4 py-3 border-t border-joy-border flex justify-between items-center gap-2 bg-joy-bg-subtle">
                <div className="flex-1 text-joy-err-text px-2">
                    {saveError && <span data-testid="sdk-save-error">{saveError}</span>}
                </div>
                <div className="flex gap-2">
                    <button
                        type="button"
                        onClick={() => setIsModalOpen(false)}
                        className={quietButtonClass}
                    >
                        {isReadOnly ? 'Close' : 'Cancel'}
                    </button>
                    {!isReadOnly && (
                        <button
                            type="button"
                            data-testid="sdk-save-btn"
                            onClick={handleSaveClick}
                            className={primaryButtonClass}
                        >
                            Save Changes
                        </button>
                    )}
                </div>
                {import.meta.env.VITE_E2E === '1' && (
                    <div className="absolute bottom-4 left-4 flex gap-2">
                        <input 
                            data-testid="e2e-sdk-prompt" 
                            className="h-(--joy-control-sm) border border-joy-border-strong bg-joy-surface text-joy-fg rounded-sm px-2 text-xs"
                            placeholder="E2E Prompt"
                            onChange={(e) => handleE2eApply(e.target.value)}
                        />
                        <button
                            type="button"
                            data-testid="e2e-sdk-apply"
                            className="h-(--joy-control-sm) bg-joy-hover text-joy-fg-secondary px-2 text-xs rounded-sm"
                            onClick={() => {}} 
                        >
                            Apply
                        </button>
                    </div>
                )}
             </div>
          </div>
        </div>
      )}



      {showDeleteNodeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-joy-overlay">
          <div className="bg-joy-surface rounded-xl shadow-(--joy-shadow-dialog) max-w-md w-full p-5">
            <h3 className="text-(length:--joy-title) leading-(--joy-title-leading) font-semibold text-joy-fg mb-2">Delete Prompt Node</h3>
            <p className="text-joy-fg-secondary text-md mb-6">
              How would you like to delete this prompt node?
            </p>
            
            <div className="flex flex-col gap-3">
              <button
                type="button"
                data-testid="delete-mode-a"
                onClick={() => handleDeleteNode('A')}
                className="flex items-start gap-3 p-3 rounded-lg border border-joy-border hover:border-joy-err hover:bg-joy-err-soft transition-colors text-left group"
              >
                <div className="p-2 bg-joy-err-soft text-joy-err-text rounded-md">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                  </svg>
                </div>
                <div>
                  <div className="font-semibold text-joy-fg group-hover:text-joy-err-text">Soft Delete (Mode A)</div>
                  <div className="text-xs text-joy-muted mt-1">Remove from result list. Images remain in storage.</div>
                </div>
              </button>

              <button
                type="button"
                data-testid="delete-mode-b"
                onClick={() => handleDeleteNode('B')}
                className="flex items-start gap-3 p-3 rounded-lg border border-joy-border hover:border-joy-warn hover:bg-joy-warn-soft transition-colors text-left group"
              >
                <div className="p-2 bg-joy-warn-soft text-joy-warn-text rounded-md">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="m20.25 7.5-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z" />
                  </svg>
                </div>
                <div>
                  <div className="font-semibold text-joy-fg group-hover:text-joy-warn-text">Archive (Mode B)</div>
                  <div className="text-xs text-joy-muted mt-1">Move to global archive. Hidden from session view.</div>
                </div>
              </button>
            </div>

            {deleteNodeError && (
              <p role="alert" data-testid="delete-node-error" className="mt-4 text-joy-err-text break-words">
                {deleteNodeError}
              </p>
            )}

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setShowDeleteNodeModal(false)}
                className={quietButtonClass}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="shrink-0 h-(--joy-header) px-6 border-b border-joy-border flex items-center space-x-2 text-joy-muted bg-joy-bg z-20" data-testid="breadcrumbs">
        <span className="hover:text-joy-fg cursor-pointer transition-colors">Home</span>
        <span>/</span>
        <span className="text-joy-fg font-medium">Text to Image</span>
      </div>

      <div className="flex-1 flex flex-col min-h-0">
          
        <div className="shrink-0 p-6 bg-joy-bg border-b border-joy-border z-10 h-[340px]">
             <div className="max-w-6xl mx-auto h-full grid grid-cols-2 gap-8">
                 <div className="flex flex-col gap-2 min-h-0">
                    <div className="flex justify-between items-center">
                        <div className="flex items-center gap-2">
                           <label htmlFor="prompt-input" className="text-xs font-semibold uppercase tracking-wider text-joy-muted">Prompt</label>
                           {currentNodeId && (
                             <button
                               type="button"
                               data-testid="prompt-delete-button"
                               onClick={() => {
                                 setDeleteNodeError(null);
                                 setShowDeleteNodeModal(true);
                               }}
                               className="inline-flex size-(--joy-control-sm) items-center justify-center text-joy-muted hover:text-joy-err-text transition-colors rounded-md hover:bg-joy-err-soft"
                               title="Delete Prompt Node"
                             >
                               <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-3.5 h-3.5" aria-hidden="true">
                                 <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                               </svg>
                             </button>
                           )}
                        </div>
                    </div>
                    <div className="relative group/prompt flex-1 flex flex-col">
                        <textarea 
                            id="prompt-input"
                            data-testid="prompt"
                            className="flex-1 w-full border border-joy-border-strong rounded-md px-3 py-2 text-joy-fg placeholder:text-joy-faint focus-visible:border-joy-accent min-h-40 resize-none text-(length:--joy-input-font) leading-(--joy-text-md-leading) bg-joy-surface cursor-default"
                            placeholder="Prompt will appear here..."
                            value={prompt}
                            readOnly
                            disabled={loading || isLooping}
                        />
                        <div className="absolute top-2 right-2 flex gap-1 transition-opacity opacity-0 group-hover/prompt:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                            {currentNodeId && images.length > 0 && (
                                <button 
                                    type="button"
                                    data-testid="view-prompt-btn"
                                    onClick={() => handleOpenEditor({ readOnly: true })}
                                    className="inline-flex size-(--joy-control) items-center justify-center bg-joy-surface hover:bg-joy-hover text-joy-muted hover:text-joy-fg rounded-md border border-joy-border-strong transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                                    title="View Prompt Details"
                                    disabled={loading || isLooping}
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.644C3.412 9.143 6.82 6.5 11.25 6.5s7.838 2.643 9.214 5.178c.154.283.154.628 0 .911-1.376 2.535-4.782 5.178-9.214 5.178s-7.838-2.643-9.214-5.178ZM11.25 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z" />
                                    </svg>
                                </button>
                            )}
                            {currentNodeId && images.length > 0 && (
                                <button 
                                    type="button"
                                    data-testid="fork-prompt-btn"
                                    onClick={handleFork}
                                    className="inline-flex size-(--joy-control) items-center justify-center bg-joy-surface hover:bg-joy-hover text-joy-muted hover:text-joy-fg rounded-md border border-joy-border-strong transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                                    title="Fork Prompt"
                                    disabled={loading || isLooping}
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4" aria-hidden="true">
                                        <circle cx="7.5" cy="5.25" r="2.25" />
                                        <circle cx="7.5" cy="18.75" r="2.25" />
                                        <circle cx="16.5" cy="5.25" r="2.25" />
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 7.5v9M16.5 7.5v3a3 3 0 0 1-3 3h-6" />
                                    </svg>
                                </button>
                            )}
                            {images.length === 0 && (
                            <button 
                                type="button"
                                data-testid="edit-prompt-btn"
                                onClick={() => handleOpenEditor()}
                                className="inline-flex size-(--joy-control) items-center justify-center bg-joy-surface hover:bg-joy-hover text-joy-muted hover:text-joy-fg rounded-md border border-joy-border-strong transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                                title="Open Prompt Editor"
                                disabled={loading || isLooping}
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" />
                                </svg>
                            </button>
                            )}
                        </div>
                    </div>
                 </div>

                 <div className="flex flex-col gap-3 min-h-0">
                     <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-y-auto pr-4">
                        <ModelSelector
                          models={models}
                          value={selectedModel}
                          onChange={handleModelChange}
                          disabled={loading || isLooping}
                        />
                        <ParamPanel
                          schema={paramsSchema}
                          value={params}
                          onChange={setParams}
                          disabled={loading || isLooping}
                        />
                        {fieldErrors.length > 0 && (
                          <div className="text-joy-err-text bg-joy-err-soft border border-joy-err rounded-md px-3 py-2">
                            {fieldErrors[0].message}
                          </div>
                        )}
                     </div>

                      <div className="shrink-0 flex flex-col gap-2">
                        <div className="flex flex-row gap-3">
                            <div className="flex-1 flex gap-2">
                                {isLooping ? (
                                    <button 
                                        type="button"
                                        data-testid="stop-reroll"
                                        className="flex-1 h-(--joy-control-lg) border border-joy-err text-joy-err hover:border-joy-err-fill hover:bg-joy-err-fill hover:text-joy-on-err text-md font-medium rounded-md transition-colors cursor-pointer"
                                        onClick={handleStop}
                                    >
                                        Stop
                                    </button>
                                ) : (
                                    <button 
                                        type="button"
                                        data-testid="generate"
                                        className={`flex-1 ${generateButtonClass}`}
                                        onClick={() => handleGenerate(!isDirty)}
                                        disabled={loading || isEmpty || (!isDirty && !currentNodeId)}
                                    >
                                        {loading ? 'Generating...' : 'Generate'}
                                    </button>
                                )}
                                {!isDirty && currentNodeId && !isLooping && (
                                    <input 
                                        type="number"
                                        data-testid="reroll-count"
                                        className="w-16 h-(--joy-control-lg) bg-joy-surface border border-joy-border-strong rounded-md px-2 text-center text-(length:--joy-input-font) font-medium text-joy-fg focus-visible:border-joy-accent disabled:cursor-not-allowed disabled:opacity-45"
                                        min="1"
                                        max="100"
                                        value={rerollCount}
                                        onChange={(e) => setRerollCount(e.target.value)}
                                        onBlur={handleRerollCountBlur}
                                        disabled={loading || isLooping}
                                        title="Batch count"
                                    />
                                )}
                            </div>
                        </div>
                        {isLooping && (
                            <div className="flex items-center justify-center gap-1.5 text-xs tabular-nums text-joy-fg-secondary">
                                <span className="size-2 rounded-full bg-joy-warn animate-pulse" aria-hidden="true" />
                                Processing: {loopProgress.current} / {loopProgress.total}
                            </div>
                        )}
                        {error && (
                            <div data-testid="generate-error" className="text-joy-err-text text-center">
                                {error}
                            </div>
                        )}
                     </div>
                 </div>
             </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 bg-joy-bg-subtle">
            <div className="max-w-6xl mx-auto flex flex-col gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-joy-muted mb-2">Results</h2>
                <div 
                data-testid="result-grid"
                className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 min-h-[300px]"
                >
                    {displayItems.length > 0 ? (
                        displayItems.map((img) => (
                        <div key={img.id} className="relative aspect-square group">
                            <button
                                type="button"
                                className="w-full h-full rounded-lg overflow-hidden bg-joy-surface cursor-zoom-in border border-joy-border transition-colors hover:border-joy-border-strong"
                                onClick={() => setPreviewImage(img)}
                            >
                                <img 
                                    src={imageUrl(img)} 
                                    alt={img.id} 
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                />
                                <div className="absolute inset-0 bg-joy-fg opacity-0 group-hover:opacity-10 transition-opacity" />
                            </button>
                            {img.resultId && confirmingResultId === img.resultId && (
                                <InlineConfirm
                                    className="absolute top-2 right-2 left-2 z-10"
                                    size="sm"
                                    confirmLabel="Confirm Delete"
                                    cancelLabel="Cancel"
                                    testId={`result-delete-${img.resultId}`}
                                    onConfirm={() => handleDeleteResult(img.resultId!)}
                                    onCancel={() => setConfirmingResultId(null)}
                                />
                            )}
                            {img.resultId && confirmingResultId !== img.resultId && (
                                <button
                                    type="button"
                                    data-testid={`result-delete-button-${img.resultId}`}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setResultDeleteError(null);
                                        setConfirmingResultId(img.resultId!);
                                    }}
                                    className="absolute top-2 right-2 inline-flex size-(--joy-control) items-center justify-center bg-joy-surface hover:bg-joy-err-soft text-joy-muted hover:text-joy-err-text border border-joy-border-strong rounded-md opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-[opacity,color,background-color] z-10"
                                    title="Delete Result"
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                                    </svg>
                                </button>
                            )}
                            {resultDeleteError && resultDeleteError.resultId === img.resultId && (
                                <p role="alert" className="absolute inset-x-2 bottom-2 z-10 rounded-md border border-joy-err bg-joy-surface px-2 py-1 text-xs text-joy-err-text break-words">
                                    {resultDeleteError.message}
                                </p>
                            )}
                        </div>
                        ))
                    ) : (
                        <div className="col-span-full flex flex-col items-center justify-center gap-1 text-joy-muted h-full min-h-[300px] border border-dashed border-joy-border-strong rounded-lg">
                        <p>No images generated yet</p>
                        <p className="text-xs">Enter a prompt and hit generate to see magic happen</p>
                        </div>
                    )}
                </div>
            </div>
        </div>
        
      </div>
    </div>
  );
}
