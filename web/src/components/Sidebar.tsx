import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import { NavLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type PromptMode, type PromptNode } from '../lib/api';
import { SidebarItem } from './sidebar/SidebarItem';
import { secondaryButtonClass, smallQuietButtonClass } from '../lib/buttonStyles';

const PAGE_SIZE = 30;
const SCROLL_THRESHOLD = 200;
const UNDO_TIMEOUT_MS = 5000;

type PromptCache = {
  items: PromptNode[];
  offset: number;
  loading: boolean;
  initialized: boolean;
  hasMore: boolean;
  error?: string;
};

// 归档可撤销，所以直接执行，并在原位置留一行「已归档 · 撤销」。
type ArchivedNotice = {
  node: PromptNode;
  mode: PromptMode;
  index: number;
  status: 'archived' | 'restoring' | 'error';
  message?: string;
  // The archive PATCH; undo waits for it before restoring.
  request?: Promise<unknown>;
};

// Same order as GET /api/prompts: pinned first, then last_used_at and created_at, newest first.
function listsBefore(a: PromptNode, b: PromptNode): boolean {
  if (a.pinned !== b.pinned) return a.pinned;
  const used = Date.parse(a.last_used_at) - Date.parse(b.last_used_at);
  if (used !== 0) return used > 0;
  return Date.parse(a.created_at) > Date.parse(b.created_at);
}

const emptyCache: PromptCache = {
  items: [],
  offset: 0,
  loading: false,
  initialized: false,
  hasMore: true,
  error: undefined,
};

export function Sidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const activeNodeId = searchParams.get('node_id');
  const mode: PromptMode = location.pathname.startsWith('/img2img') ? 'img2img' : 'txt2img';

  const [promptsByMode, setPromptsByMode] = useState<Record<PromptMode, PromptCache>>({
    txt2img: { ...emptyCache },
    img2img: { ...emptyCache },
  });

  const [archivedNotice, setArchivedNotice] = useState<ArchivedNotice | null>(null);

  const promptsRef = useRef(promptsByMode);
  const loadingMapRef = useRef<Record<PromptMode, boolean>>({ txt2img: false, img2img: false });
  const scrollDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    promptsRef.current = promptsByMode;
  }, [promptsByMode]);

  const loadPrompts = useCallback(async (targetMode: PromptMode) => {
    const current = promptsRef.current[targetMode];
    if (loadingMapRef.current[targetMode] || current.loading || !current.hasMore) {
      return;
    }

    loadingMapRef.current[targetMode] = true;
    setPromptsByMode((prev) => ({
      ...prev,
      [targetMode]: { ...prev[targetMode], loading: true, error: undefined },
    }));

    try {
      const data = await api.listPrompts({
        mode: targetMode,
        limit: PAGE_SIZE,
        offset: current.offset,
      });

      setPromptsByMode((prev) => {
        const prevItems = prev[targetMode].items;
        const existingIds = new Set(prevItems.map(n => n.id));
        const newItems = data.filter(n => !existingIds.has(n.id));
        
        const nextItems = [...prevItems, ...newItems];
        
        return {
          ...prev,
          [targetMode]: {
            ...prev[targetMode],
            items: nextItems,
            offset: nextItems.length,
            loading: false,
            initialized: true,
            hasMore: data.length === PAGE_SIZE,
          },
        };
      });
    } catch {
      setPromptsByMode((prev) => ({
        ...prev,
        [targetMode]: {
          ...prev[targetMode],
          loading: false,
          initialized: true,
          error: '加载失败',
        },
      }));
    } finally {
      loadingMapRef.current[targetMode] = false;
    }
  }, []);

  const reloadPrompts = useCallback((targetMode: PromptMode) => {
    setPromptsByMode((prev) => ({
      ...prev,
      [targetMode]: { ...emptyCache },
    }));
  }, []);

  const currentState = promptsByMode[mode];

  useEffect(() => {
    if (!currentState.initialized && !currentState.loading) {
      void loadPrompts(mode);
    }
  }, [currentState.initialized, currentState.loading, loadPrompts, mode]);

  useEffect(() => {
    if (activeNodeId && currentState.initialized && !currentState.items.find(n => n.id === activeNodeId)) {
      reloadPrompts(mode);
    }
  }, [activeNodeId, currentState.initialized, currentState.items, mode, reloadPrompts]);

  const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    if (scrollDebounceRef.current) {
      window.clearTimeout(scrollDebounceRef.current);
    }

    scrollDebounceRef.current = window.setTimeout(() => {
      const distanceToBottom = target.scrollHeight - target.scrollTop - target.clientHeight;
      if (distanceToBottom < SCROLL_THRESHOLD) {
        void loadPrompts(mode);
      }
    }, 120);
  }, [loadPrompts, mode]);

  useEffect(() => {
    return () => {
      if (scrollDebounceRef.current) {
        window.clearTimeout(scrollDebounceRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (archivedNotice?.status !== 'archived') return;
    const timer = window.setTimeout(() => setArchivedNotice(null), UNDO_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [archivedNotice]);

  const handleRename = useCallback(async (id: string, newTitle: string) => {
    setArchivedNotice(null);
    setPromptsByMode((prev) => {
      const modeCache = prev[mode];
      const newItems = modeCache.items.map((item) => 
        item.id === id ? { ...item, title: newTitle } : item
      );
      return {
        ...prev,
        [mode]: { ...modeCache, items: newItems }
      };
    });

    try {
      await api.updatePrompt(id, { title: newTitle });
    } catch (error) {
      console.error('Rename failed', error);
      reloadPrompts(mode);
    }
  }, [mode, reloadPrompts]);

  const handleArchive = useCallback(async (id: string) => {
    const items = promptsRef.current[mode].items;
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) return;
    const request = api.updatePrompt(id, { archived: true });
    const notice: ArchivedNotice = { node: items[index], mode, index, status: 'archived', request };
    setArchivedNotice(notice);

    setPromptsByMode((prev) => {
      const modeCache = prev[mode];
      const newItems = modeCache.items.filter((item) => item.id !== id);
      return {
        ...prev,
        [mode]: { ...modeCache, items: newItems }
      };
    });

    if (activeNodeId === id) {
      navigate(`/${mode}`);
    }

    try {
      await request;
    } catch (error) {
      console.error('Archive failed', error);
      setArchivedNotice({ ...notice, status: 'error', message: `归档失败：${error instanceof Error ? error.message : String(error)}` });
      reloadPrompts(mode);
    }
  }, [mode, activeNodeId, navigate, reloadPrompts]);

  const handleUndoArchive = useCallback(async () => {
    if (!archivedNotice || archivedNotice.status !== 'archived') return;
    const notice = archivedNotice;
    setArchivedNotice({ ...notice, status: 'restoring' });

    // The archive request may still be in flight; restore only after it lands. If it failed,
    // handleArchive already reports 归档失败 and reloads the list, so there is nothing to undo.
    try {
      await notice.request;
    } catch {
      return;
    }

    try {
      const restored = await api.updatePrompt(notice.node.id, { archived: false });
      setPromptsByMode((prev) => {
        const modeCache = prev[notice.mode];
        if (modeCache.items.some((item) => item.id === restored.id)) return prev;
        // Other items may have moved meanwhile, so place it by the list order, not the old index.
        const newItems = [...modeCache.items];
        const at = newItems.findIndex((item) => listsBefore(restored, item));
        newItems.splice(at < 0 ? newItems.length : at, 0, restored);
        return {
          ...prev,
          [notice.mode]: { ...modeCache, items: newItems }
        };
      });
      // Another node may have been archived meanwhile; keep its notice.
      setArchivedNotice((current) => (current?.node.id === notice.node.id ? null : current));
    } catch (error) {
      console.error('Undo archive failed', error);
      setArchivedNotice({ ...notice, status: 'error', message: `撤销失败：${error instanceof Error ? error.message : String(error)}` });
    }
  }, [archivedNotice]);

  const handlePin = useCallback(async (id: string, pinned: boolean) => {
    setArchivedNotice(null);
    try {
      await api.updatePrompt(id, { pinned });
      reloadPrompts(mode);
    } catch (error) {
      console.error('Pin failed', error);
    }
  }, [mode, reloadPrompts]);

  const listContent = useMemo(() => {
    if (!currentState.initialized && currentState.loading) {
      return <div className="mt-8 text-center text-joy-muted">加载中…</div>;
    }

    if (currentState.initialized && !currentState.loading && currentState.items.length === 0) {
      return (
        <div className="mt-8 flex flex-col gap-1 text-center text-joy-muted">
          <p>暂无节点</p>
          <p className="text-xs">点「新建节点」开始创建</p>
        </div>
      );
    }

    const rows = currentState.items.map((promptNode) => {
      const isActive = promptNode.id === activeNodeId;
      return (
        <SidebarItem
          key={promptNode.id}
          node={promptNode}
          isActive={isActive}
          onNavigate={(id) => {
            const params = new URLSearchParams({ node_id: id });
            navigate(`/${promptNode.mode}?${params.toString()}`);
          }}
          onRename={handleRename}
          onArchive={handleArchive}
          onPin={handlePin}
        />
      );
    });
    if (archivedNotice && archivedNotice.mode === mode) {
      rows.splice(
        Math.min(archivedNotice.index, rows.length),
        0,
        <div
          key="archived-notice"
          data-testid="sidebar-archived-notice"
          className="flex min-h-(--joy-row) items-center gap-1.5 px-2.5 text-joy-muted"
        >
          {archivedNotice.status === 'error' ? (
            <>
              <p role="alert" className="min-w-0 flex-1 py-1.5 text-joy-err-text break-words">{archivedNotice.message}</p>
              <button type="button" onClick={() => setArchivedNotice(null)} className={smallQuietButtonClass}>
                关闭
              </button>
            </>
          ) : (
            <>
              <span>已归档</span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                data-testid="sidebar-undo-archive"
                onClick={handleUndoArchive}
                disabled={archivedNotice.status === 'restoring'}
                className="rounded-sm font-medium text-joy-accent-text underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:opacity-45"
              >
                {archivedNotice.status === 'restoring' ? '撤销中…' : '撤销'}
              </button>
            </>
          )}
        </div>,
      );
    }

    return (
      <div className="space-y-0.5 pb-20">
        {rows}
        {currentState.loading && currentState.items.length > 0 ? (
          <div className="py-3 text-center text-xs text-joy-muted">加载中…</div>
        ) : null}
        {currentState.error ? (
          <div className="py-2 text-center text-xs text-joy-err-text">{currentState.error}</div>
        ) : null}
      </div>
    );
  }, [activeNodeId, archivedNotice, currentState, handleArchive, handlePin, handleRename, handleUndoArchive, mode, navigate]);

  return (
    <nav className="h-screen w-(--joy-sidebar) flex flex-col bg-joy-bg-subtle border-r border-joy-border">
      <div className="h-(--joy-header) flex items-center px-4 shrink-0" data-testid="sidebar-logo">
        <h1 className="font-semibold text-joy-fg">
          Banana Lab<span className="text-joy-accent">.</span>
        </h1>
      </div>

      <div className="px-3 shrink-0 select-none">
        <div className="w-full bg-joy-hover p-0.5 rounded-md grid grid-cols-2 gap-0.5">
          <TabLink to="/txt2img" testId="tab-txt2img" icon={<TextIcon className="w-4 h-4" />} label="文生图" />
          <TabLink to="/img2img" testId="tab-img2img" icon={<ImageIcon className="w-4 h-4" />} label="图文生图" />
        </div>
      </div>

      <div className="p-3 shrink-0">
        <button
          type="button"
          data-testid="new-node-btn"
          onClick={() => navigate(`/${mode}?action=new`)}
          className={`w-full ${secondaryButtonClass}`}
        >
          <PlusIcon className="w-4 h-4" />
          新建节点
        </button>
      </div>

      <div className="px-4 py-2 flex items-center justify-between shrink-0">
        <span className="text-xs font-medium text-joy-muted">最近节点</span>
        <div className="flex gap-3">
          <NavLink
            to="/archive"
            data-testid="archive-link"
            className="text-xs font-medium text-joy-muted hover:text-joy-fg transition-colors"
          >
            归档
          </NavLink>
          <NavLink
            to="/prompts"
            data-testid="manage-prompts-btn"
            className="text-xs font-medium text-joy-muted hover:text-joy-fg transition-colors"
          >
            管理
          </NavLink>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-4" data-testid="prompts-list" onScroll={handleScroll}>
        {listContent}
      </div>
    </nav>
  );
}

function TabLink({ to, testId, icon, label }: { to: string; testId: string; icon: React.ReactNode; label: string }) {
  return (
    <NavLink
      to={to}
      data-testid={testId}
      className={({ isActive }) =>
        `w-full h-(--joy-control-sm) flex items-center justify-center gap-1.5 font-medium rounded-sm border transition-colors ${
          isActive
            ? 'border-joy-border-strong bg-joy-surface text-joy-fg'
            : 'border-transparent text-joy-muted hover:text-joy-fg'
        }`
      }
    >
      {({ isActive }) => (
        <>
          <span className={isActive ? 'text-joy-fg' : 'text-joy-muted'}>{icon}</span>
          {label}
        </>
      )}
    </NavLink>
  );
}

function TextIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <title>Text Icon</title>
      <path d="M17 6.1H3" />
      <path d="M21 12.1H3" />
      <path d="M15.1 18H3" />
    </svg>
  );
}

function ImageIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <title>Image Icon</title>
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </svg>
  );
}

function PlusIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <title>Plus Icon</title>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}
