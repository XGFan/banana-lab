import type { PromptMode } from '../../lib/api';
import { dangerButtonClass, quietButtonClass, smallQuietButtonClass } from '../../lib/buttonStyles';
import { InlineConfirm } from '../InlineConfirm';
import { NativeSelect } from '../NativeSelect';

export interface ArchivedNoticeView {
  nodeId: string;
  title: string;
  status: 'archived' | 'restoring' | 'error';
  message?: string;
}

interface ControlsProps {
  mode: PromptMode | 'all';
  setMode: (mode: PromptMode | 'all') => void;
  showArchived: boolean;
  setShowArchived: (show: boolean) => void;
  selectedNodeId?: string;
  onRename?: () => void;
  onPin?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  isPinned?: boolean;
  isArchived?: boolean;
  error?: string | null;
  archivedNotices?: ArchivedNoticeView[];
  onUndoArchive?: (nodeId: string) => void;
  onDismissArchivedNotice?: (nodeId: string) => void;
}

export function GraphControls({ 
  mode, setMode, 
  showArchived, setShowArchived,
  selectedNodeId,
  onRename, onPin, onArchive, onDelete,
  isPinned, isArchived,
  error,
  archivedNotices = [], onUndoArchive, onDismissArchivedNotice,
}: ControlsProps) {
  return (
    <div className="absolute top-4 left-4 z-10 flex flex-col gap-2">
      <div className="flex items-center gap-2 bg-joy-surface p-1 rounded-lg border border-joy-border shadow-(--joy-shadow-sm)">
        <NativeSelect 
          value={mode} 
          onChange={(e) => setMode(e.target.value as PromptMode | 'all')}
        >
          <option value="all">全部模式</option>
          <option value="txt2img">文生图</option>
          <option value="img2img">图生图</option>
        </NativeSelect>
        <div className="w-px h-4 bg-joy-border mx-1" />
        <label className="flex h-(--joy-control) items-center gap-1.5 text-joy-fg-secondary px-2 cursor-pointer select-none">
          <input 
            type="checkbox" 
            checked={showArchived} 
            onChange={(e) => setShowArchived(e.target.checked)}
            className="accent-joy-accent"
          />
          显示归档
        </label>
      </div>

      {selectedNodeId && (
        <div className="flex items-center gap-1 bg-joy-surface p-1 rounded-lg border border-joy-border shadow-(--joy-shadow-sm)">
          <button onClick={onRename} className={quietButtonClass}>
            重命名
          </button>
          <button onClick={onPin} className={quietButtonClass}>
            {isPinned ? '取消置顶' : '置顶'}
          </button>
          <button onClick={onArchive} className={quietButtonClass}>
            {isArchived ? '取消归档' : '归档'}
          </button>
          <div className="w-px h-4 bg-joy-border mx-1" />
          <InlineConfirm
            align="start"
            confirmLabel="确认删除"
            cancelLabel="取消"
            testId="node-delete"
            onConfirm={() => onDelete?.()}
            triggerClassName={dangerButtonClass}
          >
            删除
          </InlineConfirm>
        </div>
      )}

      {selectedNodeId && error && (
        <p role="alert" data-testid="graph-action-error" className="max-w-md rounded-md border border-joy-err bg-joy-err-soft px-3 py-2 text-joy-err-text break-words">
          {error}
        </p>
      )}

      {/* 归档可撤销：直接执行后在这里每个节点留一行「已归档 标题 · 撤销」 */}
      {archivedNotices.map((notice) => (notice.status === 'error' ? (
        <div
          key={notice.nodeId}
          data-testid="graph-archived-notice"
          data-node-id={notice.nodeId}
          className="flex max-w-md items-center gap-3 rounded-md border border-joy-err bg-joy-err-soft px-3 py-2 text-joy-err-text"
        >
          <p role="alert" className="min-w-0 flex-1 break-words">{notice.message}</p>
          <button type="button" onClick={() => onDismissArchivedNotice?.(notice.nodeId)} className={smallQuietButtonClass}>
            关闭
          </button>
        </div>
      ) : (
        <div
          key={notice.nodeId}
          data-testid="graph-archived-notice"
          data-node-id={notice.nodeId}
          className="flex max-w-md items-center gap-1.5 self-start rounded-lg border border-joy-border bg-joy-surface px-3 py-1.5 text-joy-muted shadow-(--joy-shadow-sm)"
        >
          <span className="shrink-0">已归档</span>
          <span className="min-w-0 truncate text-joy-fg-secondary" title={notice.title || 'Untitled'}>{notice.title || 'Untitled'}</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            data-testid="graph-undo-archive"
            onClick={() => onUndoArchive?.(notice.nodeId)}
            disabled={notice.status === 'restoring'}
            className="shrink-0 rounded-sm font-medium text-joy-accent-text underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:opacity-45"
          >
            {notice.status === 'restoring' ? '撤销中…' : '撤销'}
          </button>
        </div>
      )))}
    </div>
  );
}
