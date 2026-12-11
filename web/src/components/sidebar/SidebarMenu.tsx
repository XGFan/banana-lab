import { useEffect, useRef } from 'react';

interface SidebarMenuProps {
  isOpen: boolean;
  onClose: () => void;
  onRename: () => void;
  onArchive: () => void;
  onPin: () => void;
  isPinned: boolean;
}

export function SidebarMenu({ isOpen, onClose, onRename, onArchive, onPin, isPinned }: SidebarMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      ref={menuRef}
      className="absolute right-2 top-8 w-32 bg-joy-surface rounded-lg shadow-(--joy-shadow-popover) z-50 p-1"
      onClick={(e) => e.stopPropagation()}
      data-testid="sidebar-menu"
    >
      <button
        className="w-full h-(--joy-row) text-left px-2 rounded-md text-joy-fg-secondary hover:bg-joy-hover hover:text-joy-fg transition-colors flex items-center gap-2"
        data-testid="menu-rename-btn"
        onClick={() => {
          onRename();
          onClose();
        }}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-joy-muted"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
        重命名
      </button>
      <button
        className="w-full h-(--joy-row) text-left px-2 rounded-md text-joy-fg-secondary hover:bg-joy-hover hover:text-joy-fg transition-colors flex items-center gap-2"
        data-testid="menu-pin-btn"
        onClick={() => {
          onPin();
          onClose();
        }}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-joy-muted"><line x1="12" x2="12" y1="17" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>
        {isPinned ? '取消置顶' : '置顶'}
      </button>
      <div className="h-px bg-joy-border my-1" />
      <button
        className="w-full h-(--joy-row) text-left px-2 rounded-md text-joy-fg-secondary hover:bg-joy-hover hover:text-joy-fg transition-colors flex items-center gap-2"
        data-testid="menu-archive-btn"
        onClick={() => {
          onArchive();
          onClose();
        }}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-joy-muted"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>
        归档
      </button>
    </div>
  );
}
