import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  useNodesState,
  useEdgesState,
  type Edge,
  type Node,
  ReactFlowProvider,
  MarkerType,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { api, errorReason, upstreamDetail, getModels, type Failure, type ModelInfo, type PromptNode as APINode, type PromptMode, type Result } from '../lib/api';
import { PromptNode, type AppNode } from '../components/prompt-tree/PromptNode';
import { GraphControls, type ArchivedNoticeView } from '../components/prompt-tree/Controls';
import { GenerateWithModelModal } from '../components/prompt-tree/GenerateWithModelModal';

const NODE_WIDTH = 280; // w-64 (256) + margin
const UNDO_TIMEOUT_MS = 5000;
const MAX_NOTICES = 3;
const LAYER_HEIGHT = 200;

// Layout algorithm
type TreeLayoutNode = {
  id: string;
  children: TreeLayoutNode[];
  width: number;
  x: number;
  y: number;
  raw: APINode;
};

function buildHierarchy(nodes: APINode[], rootId: string): TreeLayoutNode | null {
  const map = new Map<string, TreeLayoutNode>();
  nodes.forEach(n => {
    map.set(n.id, { id: n.id, children: [], width: 0, x: 0, y: 0, raw: n });
  });

  let root: TreeLayoutNode | null = null;
  map.forEach(node => {
    if (node.id === rootId) {
      root = node;
    }
    if (node.raw.parent_id && map.has(node.raw.parent_id)) {
      map.get(node.raw.parent_id)!.children.push(node);
    }
  });
  
  // Sort children by created_at to keep consistent order
  map.forEach(node => {
    node.children.sort((a, b) => 
      new Date(a.raw.created_at).getTime() - new Date(b.raw.created_at).getTime()
    );
  });

  return root;
}

function calculateLayout(root: TreeLayoutNode, startX: number, startY: number): number {
  let xCursor = startX;
  
  function dfs(node: TreeLayoutNode, depth: number) {
    if (node.children.length === 0) {
      node.x = xCursor;
      xCursor += NODE_WIDTH;
    } else {
      node.children.forEach(child => dfs(child, depth + 1));
      node.x = (node.children[0].x + node.children[node.children.length - 1].x) / 2;
    }
    node.y = startY + depth * LAYER_HEIGHT;
  }

  dfs(root, 0);
  return xCursor; // Return next available X
}

const nodeTypes = {
  promptNode: PromptNode,
};

type ArchivedNotice = ArchivedNoticeView & {
  // When the 撤销 offer ends.
  expiresAt: number;
};

function PromptsPageContent() {
  const [nodes, setNodes, onNodesChange] = useNodesState<AppNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [loading, setLoading] = useState(true);
  const [modeFilter, setModeFilter] = useState<PromptMode | 'all'>('all');
  const [showArchived, setShowArchived] = useState(false);
  
  const [selectedNodeId, setSelectedNodeId] = useState<string | undefined>();
  const [allApiNodes, setAllApiNodes] = useState<APINode[]>([]);
  const [selectedNodeResults, setSelectedNodeResults] = useState<Result[]>([]);
  const [allModels, setAllModels] = useState<ModelInfo[]>([]);

  // Generate-with-model modal state
  const [generateModalNodeId, setGenerateModalNodeId] = useState<string | undefined>();
  const generateModalNode = allApiNodes.find((n) => n.id === generateModalNodeId);

  // Inline rename on the canvas node title, plus errors shown next to where the action happened:
  // nodeError on the node card (rename, reroll), actionError under the toolbar (pin, archive, delete).
  const [renamingNodeId, setRenamingNodeId] = useState<string | undefined>();
  const [nodeError, setNodeError] = useState<(Failure & { nodeId: string }) | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const renameInFlightRef = useRef(false);
  // Archiving runs without confirmation; the toolbar then offers 撤销 for a few seconds,
  // one row per node with its own deadline, at most three at a time.
  const [archivedNotices, setArchivedNotices] = useState<ArchivedNotice[]>([]);

  useEffect(() => {
    const timers = archivedNotices
      .filter((notice) => notice.status === 'archived')
      .map((notice) =>
        window.setTimeout(
          () => setArchivedNotices((prev) => prev.filter((n) => n.nodeId !== notice.nodeId)),
          notice.expiresAt - Date.now(),
        ),
      );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [archivedNotices]);

  // Actions
  const handleRename = () => {
    if (!selectedNodeId) return;
    setArchivedNotices([]);
    setActionError(null);
    setNodeError(null);
    setRenamingNodeId(selectedNodeId);
  };

  const handleRenameCancel = useCallback(() => {
    setRenamingNodeId(undefined);
    setNodeError(null);
  }, []);

  // Enter and blur both save; Esc cancels (same as the sidebar's inline rename).
  // Resolves false when nothing was saved, so the input keeps saving on blur after a failed Enter.
  const handleRenameSubmit = useCallback(async (nodeId: string, newTitle: string): Promise<boolean> => {
    const node = allApiNodes.find(n => n.id === nodeId);
    if (!node || !newTitle.trim() || newTitle === node.title) {
      handleRenameCancel();
      return true;
    }
    if (renameInFlightRef.current) return false;
    renameInFlightRef.current = true;
    try {
      await api.updatePrompt(nodeId, { title: newTitle });
      setAllApiNodes(prev => prev.map(n => n.id === nodeId ? { ...n, title: newTitle } : n));
      setRenamingNodeId(undefined);
      setNodeError(null);
      return true;
    } catch (err) {
      console.error(err);
      setNodeError({ nodeId, message: `重命名失败：${errorReason(err)}` });
      return false;
    } finally {
      renameInFlightRef.current = false;
    }
  }, [allApiNodes, handleRenameCancel]);

  const handlePin = async () => {
    if (!selectedNodeId) return;
    const node = allApiNodes.find(n => n.id === selectedNodeId);
    if (!node) return;

    setArchivedNotices([]);
    setActionError(null);
    try {
      await api.updatePrompt(selectedNodeId, { pinned: !node.pinned });
      setAllApiNodes(prev => prev.map(n => n.id === selectedNodeId ? { ...n, pinned: !node.pinned } : n));
    } catch (err) {
      console.error(err);
      setActionError(`${node.pinned ? '取消置顶' : '置顶'}失败：${errorReason(err)}`);
    }
  };

  // Archiving is undoable, so it runs without confirmation and leaves 已归档 · 撤销 under the toolbar.
  const handleArchive = async () => {
    if (!selectedNodeId) return;
    const node = allApiNodes.find(n => n.id === selectedNodeId);
    if (!node) return;

    const isArchived = !!node.archived_at;
    const nodeId = selectedNodeId;
    // Other nodes keep their notices; this node's earlier one gives way.
    setArchivedNotices((prev) => prev.filter((n) => n.nodeId !== nodeId));
    setActionError(null);
    try {
      await api.updatePrompt(selectedNodeId, { archived: !isArchived });
      // Reload logic is simpler than optimistic update for archive time, but let's try strict update
      const now = new Date().toISOString();
      setAllApiNodes(prev => prev.map(n => n.id === selectedNodeId ? { ...n, archived_at: isArchived ? undefined : now } : n));
      if (!isArchived) {
        const notice: ArchivedNotice = { nodeId, title: node.title, status: 'archived', expiresAt: Date.now() + UNDO_TIMEOUT_MS };
        setArchivedNotices((prev) => [...prev.filter((n) => n.nodeId !== nodeId), notice].slice(-MAX_NOTICES));
      }
      if (!isArchived && !showArchived) {
        setSelectedNodeId(undefined); // Deselect if hiding
      }
    } catch (err) {
      console.error(err);
      setActionError(`${isArchived ? '取消归档' : '归档'}失败：${errorReason(err)}`);
    }
  };

  const updateNotice = (nodeId: string, patch: Partial<ArchivedNotice>) =>
    setArchivedNotices((prev) => prev.map((n) => (n.nodeId === nodeId ? { ...n, ...patch } : n)));

  const handleUndoArchive = async (nodeId: string) => {
    const notice = archivedNotices.find((n) => n.nodeId === nodeId);
    if (!notice || notice.status !== 'archived') return;
    updateNotice(nodeId, { status: 'restoring' });
    try {
      await api.updatePrompt(nodeId, { archived: false });
      setAllApiNodes(prev => prev.map(n => n.id === nodeId ? { ...n, archived_at: undefined } : n));
      setArchivedNotices((prev) => prev.filter((n) => n.nodeId !== nodeId));
    } catch (err) {
      console.error(err);
      updateNotice(nodeId, { status: 'error', message: `撤销失败：${errorReason(err)}` });
    }
  };

  // Called after the in-place two-step confirmation in GraphControls.
  const handleDelete = async () => {
    if (!selectedNodeId) return;

    setArchivedNotices([]);
    setActionError(null);
    try {
      await api.deletePrompt(selectedNodeId);
      setAllApiNodes(prev => prev.filter(n => n.id !== selectedNodeId));
      setSelectedNodeId(undefined);
    } catch (err) {
      console.error(err);
      setActionError(`删除失败：${errorReason(err)}`);
    }
  };

  const handleRerollGroup = useCallback(async (nodeId: string, modelId: string, latestParams: Record<string, unknown>) => {
    setArchivedNotices([]);
    setNodeError(null);
    try {
      await api.reroll(nodeId, { model: modelId, params: latestParams });
      // Refresh results for this node if it's selected
      if (nodeId === selectedNodeId) {
        api.getNode(nodeId).then(({ results }) => {
          setSelectedNodeResults(results ?? []);
        }).catch(() => {});
      }
    } catch (err) {
      console.error('Reroll failed', err);
      setNodeError({ nodeId, message: `Reroll 失败：${errorReason(err)}`, detail: upstreamDetail(err) });
    }
  }, [selectedNodeId]);

  const handleGenerateWithModelSubmit = useCallback(async (modelId: string, params: Record<string, unknown>) => {
    if (!generateModalNode) return;
    const referenceImages = generateModalNode.mode === 'img2img'
      ? (await api.getNode(generateModalNode.id)).reference_images ?? []
      : [];
    await api.generate({
      mode: generateModalNode.mode,
      parent_node_id: generateModalNode.id,
      prompt: generateModalNode.prompt,
      fragments: Array.isArray(generateModalNode.fragments) ? undefined : generateModalNode.fragments,
      model: modelId,
      params,
      reference_image_ids: referenceImages.map((img) => img.id),
    });
    // Refresh results if this node is selected
    if (generateModalNode.id === selectedNodeId) {
      api.getNode(generateModalNode.id).then(({ results }) => {
        setSelectedNodeResults(results ?? []);
      }).catch(() => {});
    }
  }, [generateModalNode, selectedNodeId]);

  const fetchGraph = useCallback(async () => {
    setLoading(true);
    try {
      // 1. Fetch recent prompts
      const recent = await api.listPrompts({ 
        limit: 30, 
        include_archived: true, // Always fetch archived to build complete trees, filtering happens at render
        mode: modeFilter === 'all' ? undefined : modeFilter 
      });

      // 2. Fetch trees for unique root IDs (best effort guess: if no parent, it's root, or just fetch tree for each and let dedup handle it)
      // Actually, we can just fetch tree for *every* recent node to ensure we get their context
      // But we should dedup requests.
      // Optimization: if we have node A and B, and A.parent = B, fetching tree(B) includes A.
      // But we don't know the full relationship yet.
      // Let's just fetch all trees for the recent 30 items.
      
      const treePromises = recent.map(n => api.getPromptTree(n.id).catch(() => null));
      const trees = await Promise.all(treePromises);
      
      const allNodesMap = new Map<string, APINode>();
      const rootIds = new Set<string>();

      trees.forEach(tree => {
        if (!tree) return;
        rootIds.add(tree.root_id);
        tree.nodes.forEach(node => {
          allNodesMap.set(node.id, node);
        });
      });

      setAllApiNodes(Array.from(allNodesMap.values()));

    } catch (err) {
      console.error("Failed to load prompts graph", err);
    } finally {
      setLoading(false);
    }
  }, [modeFilter]);

  // Load models for label lookup
  useEffect(() => {
    getModels().catch(() => []).then((ms) => setAllModels(ms));
  }, []);

  // Initial load
  useEffect(() => {
    fetchGraph();
  }, [fetchGraph]);

  // Re-calculate layout and nodes when data or filters change
  useEffect(() => {
    // 1. Filter nodes
    let filteredNodes = allApiNodes;
    if (modeFilter !== 'all') {
      filteredNodes = filteredNodes.filter(n => n.mode === modeFilter);
    }
    if (!showArchived) {
      filteredNodes = filteredNodes.filter(n => !n.archived_at);
    }

    // 2. Group by root (Forest reconstruction)
    // Since filtering might break trees, we need to be careful.
    // Approach: Build full trees first, then hide nodes? 
    // If we hide a parent, the children become floating?
    // Requirement: "关闭时图谱中不渲染 archived 节点".
    // If a middle node is archived, its children become disconnected visually if we just filter.
    // For now, let's just filter them out. If the tree breaks, so be it (or we can show edges to hidden parent?)
    // Let's stick to simple filtering.
    
    // We need to identify roots *within the filtered set*.
    const nodeMap = new Map(filteredNodes.map(n => [n.id, n]));
    const roots: APINode[] = [];
    
    filteredNodes.forEach(n => {
      // If parent is not in the filtered set, treat as root for layout purposes
      if (!n.parent_id || !nodeMap.has(n.parent_id)) {
        roots.push(n);
      }
    });

    // 3. Layout
    const flowNodes: AppNode[] = [];
    const flowEdges: Edge[] = [];
    
    let currentX = 0;
    
    // Sort roots by updated_at (desc)
    roots.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());

    roots.forEach(root => {
      // Re-build hierarchy for this root using ONLY filtered nodes
      // This ensures visual continuity within the subset
      const layoutRoot = buildHierarchy(filteredNodes, root.id);
      if (layoutRoot) {
        const nextX = calculateLayout(layoutRoot, currentX, 0);
        
        // Flatten to React Flow nodes
        const traverse = (n: TreeLayoutNode) => {
          const isSelected = n.id === selectedNodeId;
          flowNodes.push({
            id: n.id,
            type: 'promptNode',
            position: { x: n.x, y: n.y },
            data: {
              node: n.raw,
              isSelected,
              results: isSelected ? selectedNodeResults : undefined,
              models: isSelected ? allModels : undefined,
              onRerollGroup: handleRerollGroup,
              onGenerateWithModel: setGenerateModalNodeId,
              isRenaming: n.id === renamingNodeId,
              onRename: handleRenameSubmit,
              onRenameCancel: handleRenameCancel,
              error: nodeError?.nodeId === n.id ? nodeError : undefined,
            },
          });
          
          if (n.raw.parent_id && nodeMap.has(n.raw.parent_id)) {
            flowEdges.push({
              id: `${n.raw.parent_id}-${n.id}`,
              source: n.raw.parent_id,
              target: n.id,
              type: 'smoothstep',
              markerEnd: { type: MarkerType.ArrowClosed },
            });
          }

          n.children.forEach(traverse);
        };
        traverse(layoutRoot);

        currentX = nextX + 100; // Gap between trees
      }
    });

    // Keep React Flow's measured size: a node object without it is hidden until re-measured,
    // which drops focus from the inline rename input that mounts in the same render.
    setNodes((prev) => flowNodes.map((n) => {
      const measured = prev.find((p) => p.id === n.id)?.measured;
      return measured ? { ...n, measured } : n;
    }));
    setEdges(flowEdges);

  }, [allApiNodes, modeFilter, showArchived, selectedNodeId, selectedNodeResults, allModels, handleRerollGroup, renamingNodeId, handleRenameSubmit, handleRenameCancel, nodeError, setNodes, setEdges]);

  // Selection handler — also fetch results for model-grouped display
  const onNodeClick = useCallback((_: React.MouseEvent, node: Node) => {
    if (node.id !== selectedNodeId) {
      setRenamingNodeId(undefined);
      setActionError(null);
      setNodeError(null);
    }
    setSelectedNodeId(node.id);
    setSelectedNodeResults([]);
    api.getNode(node.id).then(({ results }) => {
      setSelectedNodeResults(results ?? []);
    }).catch(() => {
      // silently degrade — results are optional display
    });
  }, [selectedNodeId]);

  const onPaneClick = useCallback(() => {
    setSelectedNodeId(undefined);
    setSelectedNodeResults([]);
    // Closing the rename input also clears the errors shown on the node.
    setRenamingNodeId(undefined);
    setActionError(null);
    setNodeError(null);
  }, []);

  const selectedNode = allApiNodes.find(n => n.id === selectedNodeId);

  return (
    <div className="h-full w-full relative bg-joy-bg-subtle">
      {generateModalNode && (
        <GenerateWithModelModal
          nodeId={generateModalNode.id}
          nodeMode={generateModalNode.mode}
          nodePrompt={generateModalNode.prompt}
          onSubmit={handleGenerateWithModelSubmit}
          onClose={() => setGenerateModalNodeId(undefined)}
        />
      )}

      <GraphControls
        mode={modeFilter} 
        setMode={setModeFilter}
        showArchived={showArchived}
        setShowArchived={setShowArchived}
        selectedNodeId={selectedNodeId}
        onRename={handleRename}
        onPin={handlePin}
        onArchive={handleArchive}
        onDelete={handleDelete}
        isPinned={selectedNode?.pinned}
        isArchived={!!selectedNode?.archived_at}
        error={actionError}
        archivedNotices={archivedNotices}
        onUndoArchive={handleUndoArchive}
        onDismissArchivedNotice={(nodeId) => setArchivedNotices((prev) => prev.filter((n) => n.nodeId !== nodeId))}
      />
      
      {loading && allApiNodes.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center z-50 bg-joy-bg/50 text-joy-muted">
          Loading...
        </div>
      )}

      {!loading && nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 text-joy-muted">
          <p>暂无节点</p>
          <p className="text-xs">在文生图或图文生图里生成一次，节点会出现在这里</p>
        </div>
      )}

      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        nodeTypes={nodeTypes}
        fitView
        minZoom={0.1}
        maxZoom={2}
        colorMode="system"
        defaultMarkerColor="var(--joy-border-strong)"
      >
        <Background gap={20} />
        <Controls />
      </ReactFlow>
    </div>
  );
}

export function PromptsPage() {
  return (
    <ReactFlowProvider>
      <PromptsPageContent />
    </ReactFlowProvider>
  );
}
