import type { PromptMode } from '../../lib/api';
import { dangerButtonClass, quietButtonClass } from '../../lib/buttonStyles';
import { NativeSelect } from '../NativeSelect';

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
}

export function GraphControls({ 
  mode, setMode, 
  showArchived, setShowArchived,
  selectedNodeId,
  onRename, onPin, onArchive, onDelete,
  isPinned, isArchived
}: ControlsProps) {
  return (
    <div className="absolute top-4 left-4 z-10 flex flex-col gap-2">
      <div className="flex items-center gap-2 bg-joy-surface p-1 rounded-lg border border-joy-border shadow-(--joy-shadow-sm)">
        <NativeSelect 
          value={mode} 
          onChange={(e) => setMode(e.target.value as any)}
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
          <button onClick={onDelete} className={dangerButtonClass}>
            删除
          </button>
        </div>
      )}
    </div>
  );
}
