import { useEffect, useRef, useState } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { useNavigate } from 'react-router-dom';
import type { Failure, PromptNode as APINode, Result, ModelInfo } from '../../lib/api';
import { ErrorText } from '../ErrorText';

export type PromptNodeData = {
  node: APINode;
  isSelected: boolean;
  // Results grouped by model (populated for selected node only)
  results?: Result[];
  models?: ModelInfo[];
  // Actions are available via selection context in parent
  onPin?: (id: string, pinned: boolean) => void;
  onArchive?: (id: string, archived: boolean) => void;
  onDelete?: (id: string) => void;
  // Resolves false when the title was not saved.
  onRename?: (id: string, title: string) => Promise<boolean>;
  onRerollGroup?: (nodeId: string, modelId: string, latestParams: Record<string, unknown>) => void;
  onGenerateWithModel?: (nodeId: string) => void;
  // Inline rename: the title turns into an input while isRenaming is set.
  isRenaming?: boolean;
  onRenameCancel?: () => void;
  // Failure of an action on this node (rename, reroll), shown on the card.
  error?: Failure;
};

export type AppNode = Node<PromptNodeData, 'promptNode'>;

export function PromptNode({ data }: NodeProps<AppNode>) {
  const navigate = useNavigate();
  const { node, results, models, onRerollGroup, onGenerateWithModel } = data;
  const isArchived = !!node.archived_at;
  const isPinned = node.pinned;

  // Group results by model_id for the selected node
  const modelGroups: Array<{ modelId: string; label: string; results: Result[]; latestParams: Record<string, unknown> }> = [];
  if (results && results.length > 0) {
    const seen = new Set<string>();
    results.forEach((r) => {
      const mid = r.model_id ?? 'unknown';
      if (!seen.has(mid)) {
        seen.add(mid);
        const label = models?.find((m) => m.id === mid)?.label ?? mid;
        modelGroups.push({ modelId: mid, label, results: [], latestParams: {} });
      }
      const group = modelGroups.find((g) => g.modelId === (r.model_id ?? 'unknown'))!;
      group.results.push(r);
      // Track latest params (last result wins since results are ordered asc by created_at)
      if (r.params) group.latestParams = r.params;
    });
  }

  return (
    <div className={`
      relative w-64 rounded-lg border px-4 py-3 transition-colors
      ${isArchived ? 'border-joy-border bg-joy-bg-subtle opacity-75' : 'border-joy-border-strong bg-joy-surface hover:border-joy-faint'}
      ${data.isSelected ? 'ring-2 ring-joy-accent-soft border-joy-accent' : ''}
    `}>
      <Handle type="target" position={Position.Top} />

      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            {data.isRenaming ? (
              <TitleInput
                initialTitle={node.title}
                onSubmit={(title) => data.onRename?.(node.id, title) ?? Promise.resolve(true)}
                onCancel={() => data.onRenameCancel?.()}
              />
            ) : (
              <h3 className="font-semibold leading-(--joy-title-sm-leading) text-joy-fg truncate" title={node.title || 'Untitled'}>
                {node.title || 'Untitled'}
              </h3>
            )}
            {isPinned && (
              <span className="text-xs text-joy-muted border border-joy-border-strong px-1.5 py-0.5 rounded-sm">Pinned</span>
            )}
            {isArchived && (
              <span className="text-xs text-joy-muted border border-joy-border-strong px-1.5 py-0.5 rounded-sm">Archived</span>
            )}
          </div>
          {data.error && (
            <div role="alert" data-testid={`node-error-${node.id}`} className="mt-1 text-xs text-joy-err-text break-words">
              <ErrorText error={data.error} />
            </div>
          )}
          <p className="mt-1 text-xs text-joy-muted line-clamp-2 whitespace-pre-line font-(family-name:--joy-font-mono) break-words" title={node.prompt}>
            {node.prompt}
          </p>

          {/* Model-grouped results (shown when node is selected and results are loaded) */}
          {modelGroups.length > 0 && (
            <div className="mt-2 flex flex-col gap-1" data-testid="model-groups">
              {modelGroups.map((group) => (
                <div key={group.modelId} data-testid={`model-group-${group.modelId}`} className="rounded-sm bg-joy-bg-subtle px-2 py-1">
                  <div className="flex items-center justify-between gap-1">
                    <div className="text-xs font-semibold text-joy-fg-secondary">{group.label}</div>
                    {onRerollGroup && (
                      <button
                        type="button"
                        data-testid={`reroll-group-${group.modelId}`}
                        className="text-xs text-joy-accent-text font-medium px-1 py-0.5 rounded-sm hover:bg-joy-hover transition-colors"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRerollGroup(node.id, group.modelId, group.latestParams);
                        }}
                      >
                        Reroll
                      </button>
                    )}
                  </div>
                  <div className="text-xs text-joy-muted tabular-nums">{group.results.length} result{group.results.length !== 1 ? 's' : ''}</div>
                </div>
              ))}
            </div>
          )}

          <div className="mt-2 flex items-center gap-1 flex-wrap">
            <button
              type="button"
              className="inline-flex h-(--joy-control-sm) items-center rounded-md border border-joy-border-strong bg-joy-surface px-2 text-xs font-medium text-joy-fg transition-colors hover:bg-joy-hover"
              onClick={(e) => {
                e.stopPropagation();
                const params = new URLSearchParams({ node_id: node.id });
                navigate(`/${node.mode}?${params.toString()}`);
              }}
            >
              查看详情
            </button>
            {onGenerateWithModel && (
              <button
                type="button"
                data-testid={`generate-with-model-${node.id}`}
                className="inline-flex h-(--joy-control-sm) items-center rounded-md border border-joy-border-strong bg-joy-surface px-2 text-xs font-medium text-joy-fg transition-colors hover:bg-joy-hover"
                onClick={(e) => {
                  e.stopPropagation();
                  onGenerateWithModel(node.id);
                }}
              >
                Generate with model...
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="absolute top-2 right-2 flex gap-1">
        {/* Status indicators */}
        <div className={`w-2 h-2 rounded-full ${node.mode === 'txt2img' ? 'bg-joy-accent' : 'border border-joy-accent'}`}
             title={node.mode} />
      </div>

      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

function TitleInput({ initialTitle, onSubmit, onCancel }: { initialTitle: string; onSubmit: (title: string) => Promise<boolean>; onCancel: () => void }) {
  const [value, setValue] = useState(initialTitle);
  const inputRef = useRef<HTMLInputElement>(null);
  // Enter has already saved and Esc cancels; a blur fired after either must not save again.
  // A failed Enter re-arms blur, so leaving the input still tries to save.
  const skipBlurRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <input
      ref={inputRef}
      type="text"
      aria-label="节点标题"
      data-testid="node-title-input"
      value={value}
      onChange={(e) => {
        skipBlurRef.current = false;
        setValue(e.target.value);
      }}
      onBlur={() => {
        if (!skipBlurRef.current) onSubmit(value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          skipBlurRef.current = true;
          void onSubmit(value).then((saved) => {
            if (!saved) skipBlurRef.current = false;
          });
        } else if (e.key === 'Escape') {
          skipBlurRef.current = true;
          onCancel();
        }
      }}
      onClick={(e) => e.stopPropagation()}
      className="nodrag mr-2 h-(--joy-control-sm) min-w-0 flex-1 rounded-sm border border-joy-accent bg-joy-surface px-1.5 text-(length:--joy-input-font) font-normal text-joy-fg"
    />
  );
}
