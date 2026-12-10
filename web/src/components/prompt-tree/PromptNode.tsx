import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { useNavigate } from 'react-router-dom';
import type { PromptNode as APINode, Result, ModelInfo } from '../../lib/api';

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
  onRename?: (id: string, title: string) => void;
  onRerollGroup?: (nodeId: string, modelId: string, latestParams: Record<string, unknown>) => void;
  onGenerateWithModel?: (nodeId: string) => void;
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
      relative w-64 rounded-lg border bg-white px-4 py-3 shadow-sm transition-all
      ${isArchived ? 'border-slate-200 bg-slate-50 opacity-75' : 'border-slate-300 hover:border-slate-400'}
      ${data.isSelected ? 'ring-2 ring-blue-500 border-blue-500' : ''}
    `}>
      <Handle type="target" position={Position.Top} className="!bg-slate-300" />

      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-medium text-slate-900 truncate text-sm" title={node.title || 'Untitled'}>
              {node.title || 'Untitled'}
            </h3>
            {isPinned && (
              <span className="text-xs text-yellow-600 bg-yellow-50 px-1.5 py-0.5 rounded">Pinned</span>
            )}
            {isArchived && (
              <span className="text-xs text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">Archived</span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500 line-clamp-2 whitespace-pre-line font-mono break-words" title={node.prompt}>
            {node.prompt}
          </p>

          {/* Model-grouped results (shown when node is selected and results are loaded) */}
          {modelGroups.length > 0 && (
            <div className="mt-2 flex flex-col gap-1" data-testid="model-groups">
              {modelGroups.map((group) => (
                <div key={group.modelId} data-testid={`model-group-${group.modelId}`} className="rounded border border-slate-100 bg-slate-50 px-2 py-1">
                  <div className="flex items-center justify-between gap-1">
                    <div className="text-xs font-semibold text-slate-600">{group.label}</div>
                    {onRerollGroup && (
                      <button
                        type="button"
                        data-testid={`reroll-group-${group.modelId}`}
                        className="text-xs text-indigo-600 hover:text-indigo-800 font-medium px-1 py-0.5 rounded hover:bg-indigo-50 transition-colors"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRerollGroup(node.id, group.modelId, group.latestParams);
                        }}
                      >
                        Reroll
                      </button>
                    )}
                  </div>
                  <div className="text-xs text-slate-400">{group.results.length} result{group.results.length !== 1 ? 's' : ''}</div>
                </div>
              ))}
            </div>
          )}

          <div className="mt-2 flex items-center gap-1 flex-wrap">
            <button
              type="button"
              className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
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
                className="inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 transition-colors"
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
        <div className={`w-2 h-2 rounded-full ${node.mode === 'txt2img' ? 'bg-indigo-400' : 'bg-purple-400'}`}
             title={node.mode} />
      </div>

      <Handle type="source" position={Position.Bottom} className="!bg-slate-300" />
    </div>
  );
}
