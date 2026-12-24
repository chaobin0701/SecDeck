import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Bug,
  ChevronDown,
  ChevronRight,
  Compass,
  ExternalLink,
  Flag,
  FlaskConical,
  Layers,
  Lightbulb,
  Maximize2,
  Minimize2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Target,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  FactEdgeType,
  FactNodeKind,
  ProjectFactEdgeItem,
  ProjectFactItem,
  ProjectVulnerabilityItem,
  ToastMessage,
} from '../types/sentinelforge';
import {
  FACT_CATEGORY_META,
  FACT_EDGE_TYPE_META,
  VULN_SEVERITY_META,
  VULN_STATUS_META,
} from '../utils/projectMeta';
import { SideQuestionPanel } from './dialogue/SideQuestionPanel';

interface ProjectGraphCanvasProps {
  projectId: string;
  facts: ProjectFactItem[];
  factEdges: ProjectFactEdgeItem[];
  vulnerabilities: ProjectVulnerabilityItem[];
  focusRequest?: { nodeId: string; nonce: number } | null;
  onOpenFact: (factId: string) => void;
  onOpenVuln: (vulnId: string) => void;
  onToast?: (toast: Omit<ToastMessage, 'id'>) => void;
  embedded?: boolean;
  heightClassName?: string;
  // Optional legacy props kept for backward compatibility
  onAddEdge?: unknown;
  onUpdateEdge?: unknown;
  onDeleteEdge?: unknown;
  onUnlinkVulnFromFact?: unknown;
}

interface GraphNodeModel {
  id: string;
  entityType: 'fact' | 'vulnerability';
  entityId: string;
  factKey?: string;
  label: string;
  body?: string;
  nodeKind: FactNodeKind;
  category?: ProjectFactItem['category'];
  severity?: ProjectVulnerabilityItem['severity'];
  vulnStatus?: ProjectVulnerabilityItem['status'];
  coveredCount?: number;
  rawFact?: ProjectFactItem;
  rawVuln?: ProjectVulnerabilityItem;
}

interface GraphEdgeModel {
  id: string;
  kind: 'fact_edge' | 'vuln_link';
  sourceNodeId: string;
  targetNodeId: string;
  label: string;
  edgeType?: FactEdgeType;
  color: string;
}

const NODE_WIDTH = 216;
const NODE_HEIGHT = 76;
const COL_GAP = 92;
const SUB_COL_GAP = 24;
const ROW_GAP = 22;
const COMP_GAP = 68;
const MAX_ROWS_PER_LAYER_COL = 7;

const KIND_STYLE: Record<
  FactNodeKind,
  { dot: string; tag: string; accent: string }
> = {
  begin: { dot: 'bg-slate-400', tag: '起点', accent: 'border-l-slate-400' },
  goal: { dot: 'bg-indigo-500', tag: '目标', accent: 'border-l-indigo-500' },
  intent: { dot: 'bg-sky-500', tag: '探索', accent: 'border-l-sky-500' },
  fact: { dot: 'bg-emerald-500', tag: '事实', accent: 'border-l-emerald-500' },
  finding: { dot: 'bg-rose-500', tag: '漏洞', accent: 'border-l-rose-500' },
  hint: { dot: 'bg-amber-500', tag: '提示', accent: 'border-l-amber-500' },
  digest: { dot: 'bg-purple-500', tag: '归档', accent: 'border-l-purple-400' },
};

function resolveNodeKind(fact: ProjectFactItem): FactNodeKind {
  if (fact.node_kind) return fact.node_kind;
  if (fact.category === 'finding') return 'finding';
  return 'fact';
}

/**
 * Smart Component-Packed Layered DAG Layout.
 * - Splits disconnected subgraphs into independent components and packs them in a 2D shelf grid.
 * - Wraps high-fanout layers (> MAX_ROWS_PER_LAYER_COL nodes) into compact multi-column sub-grids
 *   so huge datasets never stretch into an unreadable vertical skyscraper.
 * - Groups isolated singleton nodes into a balanced rectangular grid.
 */
function computeLayeredDagPositions(
  nodes: GraphNodeModel[],
  edges: GraphEdgeModel[],
): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  if (nodes.length === 0) return positions;

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const undirected = new Map<string, Set<string>>();
  const children = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const n of nodes) {
    undirected.set(n.id, new Set());
    children.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of edges) {
    if (!nodeById.has(e.sourceNodeId) || !nodeById.has(e.targetNodeId)) continue;
    if (e.sourceNodeId === e.targetNodeId) continue;
    undirected.get(e.sourceNodeId)!.add(e.targetNodeId);
    undirected.get(e.targetNodeId)!.add(e.sourceNodeId);
    children.get(e.sourceNodeId)!.push(e.targetNodeId);
    inDegree.set(e.targetNodeId, (inDegree.get(e.targetNodeId) ?? 0) + 1);
  }

  // 1. Partition into connected components
  const visited = new Set<string>();
  const multiComponents: GraphNodeModel[][] = [];
  const singletons: GraphNodeModel[] = [];

  for (const n of nodes) {
    if (visited.has(n.id)) continue;
    const comp: GraphNodeModel[] = [];
    const q = [n.id];
    visited.add(n.id);
    while (q.length > 0) {
      const cur = q.shift()!;
      comp.push(nodeById.get(cur)!);
      for (const nb of undirected.get(cur) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          q.push(nb);
        }
      }
    }
    if (comp.length === 1) {
      singletons.push(comp[0]);
    } else {
      multiComponents.push(comp);
    }
  }

  // Sort larger components first for cleaner shelf packing
  multiComponents.sort((a, b) => b.length - a.length);

  interface LayoutBox {
    width: number;
    height: number;
    localPos: Record<string, { x: number; y: number }>;
  }

  const boxes: LayoutBox[] = [];

  // 2. Layout each multi-node component with high-fanout wrapping
  for (const comp of multiComponents) {
    const compSet = new Set(comp.map((n) => n.id));
    const layerOf = new Map<string, number>();
    const q: string[] = [];

    for (const n of comp) {
      if ((inDegree.get(n.id) ?? 0) === 0 && n.entityType !== 'vulnerability') {
        layerOf.set(n.id, 0);
        q.push(n.id);
      }
    }
    if (q.length === 0) {
      layerOf.set(comp[0].id, 0);
      q.push(comp[0].id);
    }

    let guard = 0;
    while (q.length > 0 && guard < comp.length * 6) {
      guard += 1;
      const curr = q.shift()!;
      const currLayer = layerOf.get(curr) ?? 0;
      for (const next of children.get(curr) ?? []) {
        if (!compSet.has(next)) continue;
        const nextLayer = currLayer + 1;
        if ((layerOf.get(next) ?? -1) < nextLayer && nextLayer <= 10) {
          layerOf.set(next, nextLayer);
          q.push(next);
        }
      }
    }

    let maxFactLayer = 0;
    for (const n of comp) {
      if (n.entityType === 'fact') {
        const l = layerOf.get(n.id) ?? 0;
        layerOf.set(n.id, l);
        if (l > maxFactLayer) maxFactLayer = l;
      }
    }
    const vulnLayer = maxFactLayer + 1;
    for (const n of comp) {
      if (n.entityType === 'vulnerability') {
        const assigned = layerOf.get(n.id);
        layerOf.set(n.id, assigned !== undefined ? Math.max(assigned, vulnLayer) : vulnLayer);
      }
    }

    const columns = new Map<number, GraphNodeModel[]>();
    for (const n of comp) {
      const col = layerOf.get(n.id) ?? 0;
      const list = columns.get(col) ?? [];
      list.push(n);
      columns.set(col, list);
    }

    const sortedCols = Array.from(columns.keys()).sort((a, b) => a - b);

    // Precompute each layer's sub-grid dimensions (width & height)
    const layerMeta = sortedCols.map((col) => {
      const list = columns.get(col)!;
      const rowsPerSubCol = Math.min(list.length, MAX_ROWS_PER_LAYER_COL);
      const subCols = Math.ceil(list.length / MAX_ROWS_PER_LAYER_COL);
      const layerW = subCols * NODE_WIDTH + Math.max(0, subCols - 1) * SUB_COL_GAP;
      const layerH = rowsPerSubCol * NODE_HEIGHT + Math.max(0, rowsPerSubCol - 1) * ROW_GAP;
      return { col, list, rowsPerSubCol, subCols, layerW, layerH };
    });

    const compH = Math.max(...layerMeta.map((m) => m.layerH), NODE_HEIGHT);
    const localPos: Record<string, { x: number; y: number }> = {};
    let cursorX = 0;

    for (const m of layerMeta) {
      const startY = (compH - m.layerH) / 2;
      m.list.forEach((node, idx) => {
        const subCol = Math.floor(idx / MAX_ROWS_PER_LAYER_COL);
        const row = idx % MAX_ROWS_PER_LAYER_COL;
        localPos[node.id] = {
          x: cursorX + subCol * (NODE_WIDTH + SUB_COL_GAP),
          y: startY + row * (NODE_HEIGHT + ROW_GAP),
        };
      });
      cursorX += m.layerW + COL_GAP;
    }

    const compW = Math.max(NODE_WIDTH, cursorX - COL_GAP);
    boxes.push({ width: compW, height: compH, localPos });
  }

  // 3. Pack singleton nodes into a balanced rectangular grid box
  if (singletons.length > 0) {
    const gridCols = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(singletons.length * 1.5))));
    const gridRows = Math.ceil(singletons.length / gridCols);
    const localPos: Record<string, { x: number; y: number }> = {};
    singletons.forEach((node, idx) => {
      const col = idx % gridCols;
      const row = Math.floor(idx / gridCols);
      localPos[node.id] = {
        x: col * (NODE_WIDTH + SUB_COL_GAP + 8),
        y: row * (NODE_HEIGHT + ROW_GAP),
      };
    });
    boxes.push({
      width: gridCols * NODE_WIDTH + Math.max(0, gridCols - 1) * (SUB_COL_GAP + 8),
      height: gridRows * NODE_HEIGHT + Math.max(0, gridRows - 1) * ROW_GAP,
      localPos,
    });
  }

  // 4. 2D shelf packing to balance overall aspect ratio
  const totalArea = boxes.reduce(
    (sum, b) => sum + (b.width + COMP_GAP) * (b.height + COMP_GAP),
    0,
  );
  const maxBoxW = Math.max(...boxes.map((b) => b.width), NODE_WIDTH);
  const targetRowW = Math.max(maxBoxW, Math.min(2800, Math.sqrt(totalArea * 1.75)));

  let shelfX = 64;
  let shelfY = 64;
  let shelfRowH = 0;

  for (const box of boxes) {
    if (shelfX > 64 && shelfX + box.width - 64 > targetRowW) {
      shelfX = 64;
      shelfY += shelfRowH + COMP_GAP;
      shelfRowH = 0;
    }
    for (const [id, p] of Object.entries(box.localPos)) {
      positions[id] = { x: shelfX + p.x, y: shelfY + p.y };
    }
    shelfX += box.width + COMP_GAP;
    if (box.height > shelfRowH) shelfRowH = box.height;
  }

  return positions;
}

export const ProjectGraphCanvas: React.FC<ProjectGraphCanvasProps> = ({
  projectId,
  facts,
  factEdges,
  vulnerabilities,
  focusRequest,
  onOpenFact,
  onOpenVuln,
  onToast,
  embedded = false,
  heightClassName,
}) => {
  const [vulnOnly, setVulnOnly] = useState(false);
  const [expandedDigests, setExpandedDigests] = useState<Record<string, boolean>>({});
  const [showOrphans, setShowOrphans] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(0.95);
  const [pan, setPan] = useState({ x: 32, y: 24 });
  const [customPositions, setCustomPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chatTarget, setChatTarget] = useState<GraphNodeModel | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    type: 'pan' | 'node';
    nodeId?: string;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
    origNodeX: number;
    origNodeY: number;
    moved: boolean;
  } | null>(null);

  // Identify digest -> covered children mapping (both collapsed and expanded)
  const { collapsedCoveredKeys, expandedCoveredKeys, digestChildCount, digestCoveredFacts } = useMemo(() => {
    const collapsed = new Set<string>();
    const expanded = new Set<string>();
    const counts = new Map<string, number>();
    const coveredByDigest = new Map<string, ProjectFactItem[]>();
    const allFactByKey = new Map(facts.map((f) => [f.fact_key, f]));

    for (const e of factEdges) {
      if (e.edge_type === 'covers') {
        if (expandedDigests[e.source_fact_key]) {
          expanded.add(e.target_fact_key);
        } else {
          collapsed.add(e.target_fact_key);
        }
        counts.set(e.source_fact_key, (counts.get(e.source_fact_key) ?? 0) + 1);
        const childFact = allFactByKey.get(e.target_fact_key);
        if (childFact) {
          const list = coveredByDigest.get(e.source_fact_key) ?? [];
          list.push(childFact);
          coveredByDigest.set(e.source_fact_key, list);
        }
      }
    }
    return {
      collapsedCoveredKeys: collapsed,
      expandedCoveredKeys: expanded,
      digestChildCount: counts,
      digestCoveredFacts: coveredByDigest,
    };
  }, [facts, factEdges, expandedDigests]);

  // Build full visible graph + separate orphan facts
  const { mainNodes, mainEdges, orphanFacts } = useMemo(() => {
    const activeFacts = facts.filter((f) => {
      if (collapsedCoveredKeys.has(f.fact_key)) return false;
      if (expandedCoveredKeys.has(f.fact_key)) return true;
      if (f.status === 'deprecated') return false;
      return true;
    });

    const factByKey = new Map(activeFacts.map((f) => [f.fact_key, f]));
    const vulnById = new Map(vulnerabilities.map((v) => [v.id, v]));

    const allNodes: GraphNodeModel[] = [];
    const allEdges: GraphEdgeModel[] = [];

    for (const f of activeFacts) {
      const nk = resolveNodeKind(f);
      allNodes.push({
        id: `fact:${f.id}`,
        entityType: 'fact',
        entityId: f.id,
        factKey: f.fact_key,
        label: f.summary || f.fact_key,
        body: f.body,
        nodeKind: nk,
        category: f.category,
        coveredCount: nk === 'digest' ? digestChildCount.get(f.fact_key) ?? 0 : 0,
        rawFact: f,
      });
    }

    for (const v of vulnerabilities) {
      allNodes.push({
        id: `vuln:${v.id}`,
        entityType: 'vulnerability',
        entityId: v.id,
        label: v.title,
        body: v.description,
        nodeKind: 'finding',
        severity: v.severity,
        vulnStatus: v.status,
        rawVuln: v,
      });
    }

    for (const e of factEdges) {
      if (e.edge_type === 'covers') {
        // Show dashed purple 'covers' edges only when the digest is expanded
        if (!expandedDigests[e.source_fact_key]) continue;
      }
      const src = factByKey.get(e.source_fact_key);
      const tgt = factByKey.get(e.target_fact_key);
      if (!src || !tgt) continue;
      const meta = FACT_EDGE_TYPE_META[e.edge_type];
      allEdges.push({
        id: e.id,
        kind: 'fact_edge',
        sourceNodeId: `fact:${src.id}`,
        targetNodeId: `fact:${tgt.id}`,
        label: e.edge_type === 'covers' ? '归档' : meta?.shortLabel || e.edge_type,
        edgeType: e.edge_type,
        color: e.edge_type === 'covers' ? '#a855f7' : meta?.strokeColor || '#64748b',
      });
    }

    for (const f of activeFacts) {
      if (f.related_vulnerability_id && vulnById.has(f.related_vulnerability_id)) {
        allEdges.push({
          id: `vlink:${f.id}:${f.related_vulnerability_id}`,
          kind: 'vuln_link',
          sourceNodeId: `fact:${f.id}`,
          targetNodeId: `vuln:${f.related_vulnerability_id}`,
          label: '关联漏洞',
          color: '#e11d48',
        });
      }
    }

    // If vulnOnly is enabled, keep only vulnerabilities and their upstream ancestors
    let workingNodes = allNodes;
    let workingEdges = allEdges;
    if (vulnOnly) {
      const parents = new Map<string, GraphEdgeModel[]>();
      for (const e of allEdges) {
        const list = parents.get(e.targetNodeId) ?? [];
        list.push(e);
        parents.set(e.targetNodeId, list);
      }
      const keptNodeIds = new Set<string>();
      const keptEdgeIds = new Set<string>();
      const q: string[] = [];
      for (const n of allNodes) {
        if (n.entityType === 'vulnerability') {
          keptNodeIds.add(n.id);
          q.push(n.id);
        }
      }
      while (q.length > 0) {
        const cur = q.shift()!;
        for (const e of parents.get(cur) ?? []) {
          keptEdgeIds.add(e.id);
          if (!keptNodeIds.has(e.sourceNodeId)) {
            keptNodeIds.add(e.sourceNodeId);
            q.push(e.sourceNodeId);
          }
        }
      }
      workingNodes = allNodes.filter((n) => keptNodeIds.has(n.id));
      workingEdges = allEdges.filter((e) => keptEdgeIds.has(e.id));
    }

    // Separate completely unconnected facts into bottom tray (unless no edges exist at all)
    const connectedIds = new Set<string>();
    for (const e of workingEdges) {
      connectedIds.add(e.sourceNodeId);
      connectedIds.add(e.targetNodeId);
    }

    if (workingEdges.length === 0) {
      return { mainNodes: workingNodes, mainEdges: workingEdges, orphanFacts: [] as ProjectFactItem[] };
    }

    const connectedNodes: GraphNodeModel[] = [];
    const orphans: ProjectFactItem[] = [];
    for (const n of workingNodes) {
      if (connectedIds.has(n.id) || n.entityType === 'vulnerability' || n.nodeKind === 'goal' || n.nodeKind === 'digest') {
        connectedNodes.push(n);
      } else if (n.rawFact) {
        orphans.push(n.rawFact);
      }
    }

    return { mainNodes: connectedNodes, mainEdges: workingEdges, orphanFacts: orphans };
  }, [
    facts,
    factEdges,
    vulnerabilities,
    collapsedCoveredKeys,
    expandedCoveredKeys,
    expandedDigests,
    digestChildCount,
    vulnOnly,
  ]);

  const basePositions = useMemo(
    () => computeLayeredDagPositions(mainNodes, mainEdges),
    [mainNodes, mainEdges],
  );

  const resolvedPositions = useMemo(() => {
    const merged: Record<string, { x: number; y: number }> = { ...basePositions };
    for (const [k, v] of Object.entries(customPositions)) {
      if (merged[k]) merged[k] = v;
    }
    return merged;
  }, [basePositions, customPositions]);

  // Full upstream + downstream causal path highlighting when a node is selected
  const highlightedLineage = useMemo(() => {
    if (!selectedNodeId) return null;
    const parents = new Map<string, GraphEdgeModel[]>();
    const children = new Map<string, GraphEdgeModel[]>();
    for (const e of mainEdges) {
      const p = parents.get(e.targetNodeId) ?? [];
      p.push(e);
      parents.set(e.targetNodeId, p);
      const c = children.get(e.sourceNodeId) ?? [];
      c.push(e);
      children.set(e.sourceNodeId, c);
    }

    const nodesSet = new Set<string>([selectedNodeId]);
    const edgesSet = new Set<string>();

    // Walk upstream
    const upQ = [selectedNodeId];
    while (upQ.length > 0) {
      const cur = upQ.shift()!;
      for (const e of parents.get(cur) ?? []) {
        edgesSet.add(e.id);
        if (!nodesSet.has(e.sourceNodeId)) {
          nodesSet.add(e.sourceNodeId);
          upQ.push(e.sourceNodeId);
        }
      }
    }

    // Walk downstream
    const downQ = [selectedNodeId];
    const visitedDown = new Set<string>([selectedNodeId]);
    while (downQ.length > 0) {
      const cur = downQ.shift()!;
      for (const e of children.get(cur) ?? []) {
        edgesSet.add(e.id);
        nodesSet.add(e.targetNodeId);
        if (!visitedDown.has(e.targetNodeId)) {
          visitedDown.add(e.targetNodeId);
          downQ.push(e.targetNodeId);
        }
      }
    }

    return {
      nodes: nodesSet,
      edges: edgesSet,
      directParents: (parents.get(selectedNodeId) ?? []).map((e) => e.sourceNodeId),
      directChildren: (children.get(selectedNodeId) ?? []).map((e) => e.targetNodeId),
    };
  }, [selectedNodeId, mainEdges]);

  const selectedNode = useMemo(
    () => mainNodes.find((n) => n.id === selectedNodeId) ?? null,
    [mainNodes, selectedNodeId],
  );

  const handleFitCanvas = useCallback(
    (positionsToUse?: Record<string, { x: number; y: number }>) => {
      const map = positionsToUse ?? resolvedPositions;
      const entries = Object.values(map);
      if (!containerRef.current || entries.length === 0) {
        setZoom(0.95);
        setPan({ x: 32, y: 24 });
        return;
      }
      const rect = containerRef.current.getBoundingClientRect();
      const minX = Math.min(...entries.map((p) => p.x));
      const minY = Math.min(...entries.map((p) => p.y));
      const maxX = Math.max(...entries.map((p) => p.x + NODE_WIDTH));
      const maxY = Math.max(...entries.map((p) => p.y + NODE_HEIGHT));
      const contentW = Math.max(maxX - minX, 240);
      const contentH = Math.max(maxY - minY, 160);
      const pad = 80;
      const nextZoom = Math.min(
        1.08,
        Math.max(0.18, Math.min((rect.width - pad) / contentW, (rect.height - pad) / contentH)),
      );
      const nextPanX = (rect.width - contentW * nextZoom) / 2 - minX * nextZoom;
      const nextPanY = (rect.height - contentH * nextZoom) / 2 - minY * nextZoom;
      setZoom(Number(nextZoom.toFixed(2)));
      setPan({ x: nextPanX, y: nextPanY });
    },
    [resolvedPositions],
  );

  useEffect(() => {
    setCustomPositions({});
    setSelectedNodeId(null);
    if (mainNodes.length > 0) {
      const t = window.setTimeout(() => handleFitCanvas(basePositions), 40);
      return () => window.clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, vulnOnly, embedded, mainNodes.length]);

  useEffect(() => {
    if (!focusRequest) return;
    setSelectedNodeId(focusRequest.nodeId);
  }, [focusRequest]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isFullscreen) setIsFullscreen(false);
        else setSelectedNodeId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  const handlePointerDownCanvas = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-graph-interactive="true"]')) return;
    setSelectedNodeId(null);
    dragRef.current = {
      type: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
      origNodeX: 0,
      origNodeY: 0,
      moved: false,
    };
  };

  const handlePointerDownNode = (e: React.PointerEvent<HTMLDivElement>, nodeId: string) => {
    e.stopPropagation();
    const pos = resolvedPositions[nodeId] || { x: 0, y: 0 };
    dragRef.current = {
      type: 'node',
      nodeId,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
      origNodeX: pos.x,
      origNodeY: pos.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.hypot(dx, dy) > 4) d.moved = true;
    if (d.type === 'pan') {
      setPan({ x: d.origPanX + dx, y: d.origPanY + dy });
    } else if (d.type === 'node' && d.nodeId) {
      setCustomPositions((prev) => ({
        ...prev,
        [d.nodeId!]: { x: d.origNodeX + dx / zoom, y: d.origNodeY + dy / zoom },
      }));
    }
  };

  const handlePointerUp = (node?: GraphNodeModel, e?: React.PointerEvent) => {
    if (e) e.stopPropagation();
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || d.moved || !node) return;
    if (node.nodeKind === 'digest' && node.factKey) {
      setExpandedDigests((prev) => ({ ...prev, [node.factKey!]: !prev[node.factKey!] }));
      setSelectedNodeId(node.id);
      return;
    }
    setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
  };

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const prevZoom = zoomRef.current;
      const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08;
      const nextZoom = Number(Math.min(2.0, Math.max(0.15, prevZoom * factor)).toFixed(3));
      if (nextZoom === prevZoom) return;
      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const ratio = nextZoom / prevZoom;
      const prevPan = panRef.current;
      setZoom(nextZoom);
      setPan({
        x: cursorX - (cursorX - prevPan.x) * ratio,
        y: cursorY - (cursorY - prevPan.y) * ratio,
      });
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  const nodeById = useMemo(() => new Map(mainNodes.map((n) => [n.id, n])), [mainNodes]);

  const minimapData = useMemo(() => {
    if (mainNodes.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of mainNodes) {
      const pos = resolvedPositions[n.id];
      if (!pos) continue;
      if (pos.x < minX) minX = pos.x;
      if (pos.y < minY) minY = pos.y;
      if (pos.x + NODE_WIDTH > maxX) maxX = pos.x + NODE_WIDTH;
      if (pos.y + NODE_HEIGHT > maxY) maxY = pos.y + NODE_HEIGHT;
    }
    if (!Number.isFinite(minX)) return null;
    const pad = 80;
    minX -= pad;
    minY -= pad;
    maxX += pad;
    maxY += pad;
    const worldW = Math.max(maxX - minX, 1);
    const worldH = Math.max(maxY - minY, 1);
    const mapW = 172;
    const mapH = 100;
    const scale = Math.min(mapW / worldW, mapH / worldH);
    const offsetX = (mapW - worldW * scale) / 2;
    const offsetY = (mapH - worldH * scale) / 2;
    return { minX, minY, mapW, mapH, scale, offsetX, offsetY };
  }, [mainNodes, resolvedPositions]);

  const minimapFillForNode = (node: (typeof mainNodes)[number]): string => {
    if (node.entityType === 'vulnerability') return '#f43f5e';
    switch (node.nodeKind) {
      case 'begin':
        return '#64748b';
      case 'goal':
        return '#10b981';
      case 'intent':
        return '#3b82f6';
      case 'finding':
        return '#f43f5e';
      case 'hint':
        return '#8b5cf6';
      case 'digest':
        return '#14b8a6';
      default:
        return '#f59e0b';
    }
  };

  const panToMinimapPoint = (clientX: number, clientY: number, svgEl: SVGSVGElement) => {
    if (!minimapData || !containerRef.current) return;
    const rect = svgEl.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const worldX = (mx - minimapData.offsetX) / minimapData.scale + minimapData.minX;
    const worldY = (my - minimapData.offsetY) / minimapData.scale + minimapData.minY;
    const canvasRect = containerRef.current.getBoundingClientRect();
    setPan({
      x: canvasRect.width / 2 - worldX * zoom,
      y: canvasRect.height / 2 - worldY * zoom,
    });
  };

  const LEGEND_NODES = [
    { key: 'begin', label: '起点', bg: 'bg-slate-600', icon: Flag },
    { key: 'goal', label: '目标', bg: 'bg-emerald-500', icon: Target },
    { key: 'intent', label: '意图', bg: 'bg-blue-500', icon: Compass },
    { key: 'fact', label: '事实', bg: 'bg-amber-500', icon: FlaskConical },
    { key: 'finding', label: '漏洞', bg: 'bg-rose-500', icon: Bug },
    { key: 'hint', label: '提示', bg: 'bg-violet-500', icon: Lightbulb },
    { key: 'digest', label: '压缩', bg: 'bg-teal-500', icon: Layers },
  ] as const;

  const LEGEND_EDGES = [
    { label: '派生', color: 'bg-emerald-500' },
    { label: '意图链', color: 'bg-indigo-500' },
    { label: '产出', color: 'bg-amber-500' },
    { label: '证明', color: 'bg-rose-500' },
  ] as const;

  return (
    <>
      <div
        className={`relative overflow-hidden rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 ${
          isFullscreen
            ? 'fixed inset-2 sm:inset-4 z-50 shadow-2xl flex flex-col'
            : embedded
              ? heightClassName || 'h-[360px]'
              : heightClassName || 'h-[460px] sm:h-[600px]'
        }`}
      >
        {/* Top-left floating Legend Card (hidden in compact embedded mode unless fullscreen) */}
        {(!embedded || isFullscreen) && (
        <div
          data-graph-interactive="true"
          className="absolute left-2.5 sm:left-3.5 top-2.5 sm:top-3.5 z-20 max-w-[calc(100%-20px)] sm:max-w-none rounded-xl sm:rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 px-2.5 sm:px-3.5 py-2 sm:py-2.5 shadow-sm backdrop-blur-xs space-y-1.5 sm:space-y-2 select-none"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {LEGEND_NODES.map((item) => {
              const Icon = item.icon;
              return (
                <span
                  key={item.key}
                  className="inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-200"
                >
                  <span
                    className={`inline-flex h-5 w-5 items-center justify-center rounded-md text-white shadow-2xs ${item.bg}`}
                  >
                    <Icon className="h-3 w-3" />
                  </span>
                  <span>{item.label}</span>
                </span>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-t border-slate-100 dark:border-slate-800 pt-1.5">
            {LEGEND_EDGES.map((edge) => (
              <span
                key={edge.label}
                className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-500 dark:text-slate-400"
              >
                <span className={`inline-block h-[2px] w-3.5 rounded-full ${edge.color}`} />
                <span>{edge.label}</span>
              </span>
            ))}
          </div>
        </div>
        )}

        {/* Bottom-left compact vertical zoom & fit controls */}
        <div
          data-graph-interactive="true"
          className="absolute bottom-3.5 left-3.5 z-20 flex flex-col items-center rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 p-1 shadow-sm backdrop-blur-xs divide-y divide-slate-100 dark:divide-slate-800"
        >
          <button
            type="button"
            onClick={() => setZoom((z) => Number(Math.min(2.0, z + 0.15).toFixed(2)))}
            title="放大"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Number(Math.max(0.3, z - 0.15).toFixed(2)))}
            title="缩小"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setCustomPositions({});
              handleFitCanvas(basePositions);
            }}
            title="自适应居中"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏查看'}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Bottom-right interactive colored Minimap */}
        {minimapData && (!embedded || isFullscreen) && (
          <div
            data-graph-interactive="true"
            className="hidden sm:block absolute bottom-3.5 right-3.5 z-20 rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 p-2 shadow-sm backdrop-blur-xs"
          >
            <svg
              width={minimapData.mapW}
              height={minimapData.mapH}
              className="block rounded-lg bg-slate-50/70 dark:bg-slate-950/70 cursor-crosshair"
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                panToMinimapPoint(e.clientX, e.clientY, e.currentTarget);
              }}
              onPointerMove={(e) => {
                if (e.buttons !== 1) return;
                e.stopPropagation();
                panToMinimapPoint(e.clientX, e.clientY, e.currentTarget);
              }}
            >
              {mainNodes.map((n) => {
                const pos = resolvedPositions[n.id];
                if (!pos) return null;
                const x = minimapData.offsetX + (pos.x - minimapData.minX) * minimapData.scale;
                const y = minimapData.offsetY + (pos.y - minimapData.minY) * minimapData.scale;
                const w = Math.max(4, NODE_WIDTH * minimapData.scale);
                const h = Math.max(2.5, NODE_HEIGHT * minimapData.scale);
                return (
                  <rect
                    key={n.id}
                    x={x}
                    y={y}
                    width={w}
                    height={h}
                    rx={1.5}
                    fill={minimapFillForNode(n)}
                    opacity={0.9}
                  />
                );
              })}
              {containerRef.current && (() => {
                const rect = containerRef.current.getBoundingClientRect();
                const viewWorldX = -pan.x / zoom;
                const viewWorldY = -pan.y / zoom;
                const viewWorldW = rect.width / zoom;
                const viewWorldH = rect.height / zoom;
                const vx = minimapData.offsetX + (viewWorldX - minimapData.minX) * minimapData.scale;
                const vy = minimapData.offsetY + (viewWorldY - minimapData.minY) * minimapData.scale;
                const vw = Math.max(8, viewWorldW * minimapData.scale);
                const vh = Math.max(8, viewWorldH * minimapData.scale);
                return (
                  <rect
                    x={vx}
                    y={vy}
                    width={vw}
                    height={vh}
                    rx={3}
                    fill="rgba(2, 132, 199, 0.08)"
                    stroke="#0284c7"
                    strokeWidth={1.2}
                  />
                );
              })()}
            </svg>
          </div>
        )}

        {/* Compact node inspector card (bottom sheet on mobile, right-side card on desktop) */}
        {selectedNode && (
          <div
            data-graph-interactive="true"
            className="absolute left-2.5 right-2.5 bottom-2.5 top-auto sm:left-auto sm:right-3.5 sm:top-3.5 sm:bottom-auto z-30 flex max-h-[55%] sm:max-h-[calc(100%-76px)] sm:w-[300px] flex-col overflow-hidden rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-slate-800 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      selectedNode.entityType === 'vulnerability'
                        ? 'bg-rose-500'
                        : KIND_STYLE[selectedNode.nodeKind].dot
                    }`}
                  />
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {selectedNode.entityType === 'vulnerability'
                      ? `漏洞 · ${VULN_SEVERITY_META[selectedNode.severity || 'medium'].shortLabel}`
                      : KIND_STYLE[selectedNode.nodeKind].tag}
                  </span>
                  {selectedNode.vulnStatus && (
                    <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                      {VULN_STATUS_META[selectedNode.vulnStatus]?.label || selectedNode.vulnStatus}
                    </span>
                  )}
                </div>
                <div className="mt-1 text-[13.5px] font-semibold leading-snug text-slate-900 dark:text-slate-100">
                  {selectedNode.label}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedNodeId(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 text-[12px]">
              {selectedNode.body ? (
                <p className="whitespace-pre-wrap leading-relaxed text-slate-600 dark:text-slate-300 line-clamp-6">
                  {selectedNode.body}
                </p>
              ) : (
                <p className="text-slate-400">暂无补充描述</p>
              )}

              {selectedNode.nodeKind === 'digest' &&
                selectedNode.factKey &&
                (digestCoveredFacts.get(selectedNode.factKey)?.length ?? 0) > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-purple-600 dark:text-purple-400">
                        包含归档线索 ({digestCoveredFacts.get(selectedNode.factKey)!.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDigests((prev) => ({
                            ...prev,
                            [selectedNode.factKey!]: !prev[selectedNode.factKey!],
                          }))
                        }
                        className="text-[10.5px] font-medium text-brand-text hover:underline cursor-pointer"
                      >
                        {expandedDigests[selectedNode.factKey] ? '在画布收起' : '在画布展开'}
                      </button>
                    </div>
                    <div className="space-y-1">
                      {digestCoveredFacts.get(selectedNode.factKey)!.map((cf) => (
                        <button
                          key={cf.id}
                          type="button"
                          onClick={() => onOpenFact(cf.id)}
                          className="flex w-full items-center justify-between gap-1.5 rounded-lg border border-purple-100 dark:border-purple-900/60 bg-purple-50/50 dark:bg-purple-950/30 px-2.5 py-1.5 text-left text-[11.5px] text-slate-700 dark:text-slate-200 hover:border-purple-300 cursor-pointer"
                        >
                          <span className="truncate">{cf.summary || cf.fact_key}</span>
                          <ExternalLink className="h-3 w-3 shrink-0 text-purple-400" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

              {highlightedLineage && highlightedLineage.directParents.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-slate-400">上游来源</div>
                  <div className="space-y-1">
                    {highlightedLineage.directParents.map((pid) => {
                      const p = nodeById.get(pid);
                      if (!p) return null;
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => setSelectedNodeId(pid)}
                          className="flex w-full items-center gap-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5 text-left text-[11.5px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <ArrowRight className="h-3 w-3 shrink-0 text-slate-400 rotate-180" />
                          <span className="truncate">{p.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {highlightedLineage && highlightedLineage.directChildren.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-slate-400">下游推演</div>
                  <div className="space-y-1">
                    {highlightedLineage.directChildren.map((cid) => {
                      const c = nodeById.get(cid);
                      if (!c) return null;
                      return (
                        <button
                          key={cid}
                          type="button"
                          onClick={() => setSelectedNodeId(cid)}
                          className="flex w-full items-center gap-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5 text-left text-[11.5px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <ArrowRight className="h-3 w-3 shrink-0 text-brand" />
                          <span className="truncate">{c.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900 px-3.5 py-2.5">
              <button
                type="button"
                onClick={() => {
                  if (selectedNode.entityType === 'vulnerability') onOpenVuln(selectedNode.entityId);
                  else onOpenFact(selectedNode.entityId);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-200 hover:border-slate-300 cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                查看详情
              </button>
              <button
                type="button"
                onClick={() => setChatTarget(selectedNode)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-brand px-2.5 py-1.5 text-[12px] font-medium text-white hover:bg-brand-hover cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                AI 追问
              </button>
            </div>
          </div>
        )}

        {/* Main interactive canvas */}
        <div
          ref={containerRef}
          onPointerDown={handlePointerDownCanvas}
          onPointerMove={handlePointerMove}
          onPointerUp={() => handlePointerUp()}
          className="relative h-full w-full overflow-hidden select-none bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] dark:bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:20px_20px] cursor-grab active:cursor-grabbing"
        >
          {mainNodes.length === 0 ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400">
                <Compass className="h-5 w-5" />
              </div>
              <div className="text-[14px] font-semibold text-slate-700 dark:text-slate-200">
                {vulnOnly ? '暂无可追溯的漏洞链路' : '当前项目暂无探索图谱节点'}
              </div>
              <p className="max-w-sm text-[12px] text-slate-400">
                {vulnOnly
                  ? '切换到「全部链路」查看已记录的评估事实，或在渗透过程中由 Agent 自动沉淀漏洞因果路径。'
                  : 'Agent 在渗透探测中会自动构建「目标 → 探索 → 事实 → 漏洞」关系图谱。'}
              </p>
            </div>
          ) : (
            <div
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: '0 0',
              }}
              className="absolute left-0 top-0"
            >
              {/* SVG Edges */}
              <svg
                width={4000}
                height={3000}
                className="pointer-events-none overflow-visible"
              >
                <defs>
                  <marker
                    id="dag-arrow-default"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#94a3b8" />
                  </marker>
                  <marker
                    id="dag-arrow-active"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#0284c7" />
                  </marker>
                  <marker
                    id="dag-arrow-vuln"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#e11d48" />
                  </marker>
                </defs>

                {mainEdges.map((edge) => {
                  const src = resolvedPositions[edge.sourceNodeId];
                  const tgt = resolvedPositions[edge.targetNodeId];
                  if (!src || !tgt) return null;

                  // Smooth horizontal cubic bezier (left-to-right DAG style)
                  const x1 = src.x + NODE_WIDTH;
                  const y1 = src.y + NODE_HEIGHT / 2;
                  const x2 = tgt.x;
                  const y2 = tgt.y + NODE_HEIGHT / 2;
                  const ctrlDx = Math.max(Math.abs(x2 - x1) * 0.45, 42);
                  const pathD = `M ${x1} ${y1} C ${x1 + ctrlDx} ${y1}, ${x2 - ctrlDx} ${y2}, ${x2} ${y2}`;
                  const midX = (x1 + x2) / 2;
                  const midY = (y1 + y2) / 2;

                  const isHighlighted =
                    hoveredEdgeId === edge.id ||
                    (highlightedLineage !== null && highlightedLineage.edges.has(edge.id));
                  const isDimmed =
                    highlightedLineage !== null && !highlightedLineage.edges.has(edge.id);
                  const isCovers = edge.edgeType === 'covers';
                  const strokeColor =
                    edge.kind === 'vuln_link'
                      ? '#e11d48'
                      : isCovers
                        ? '#a855f7'
                        : isHighlighted
                          ? '#0284c7'
                          : edge.color || '#94a3b8';
                  const markerId =
                    edge.kind === 'vuln_link'
                      ? 'dag-arrow-vuln'
                      : isHighlighted
                        ? 'dag-arrow-active'
                        : 'dag-arrow-default';
                  const pillW = Math.max(40, edge.label.length * 11 + 14);

                  return (
                    <g
                      key={edge.id}
                      className="pointer-events-auto"
                      onMouseEnter={() => setHoveredEdgeId(edge.id)}
                      onMouseLeave={() => setHoveredEdgeId((prev) => (prev === edge.id ? null : prev))}
                      style={{ opacity: isDimmed ? 0.16 : 1 }}
                    >
                      <path d={pathD} fill="none" stroke="transparent" strokeWidth={14} />
                      <path
                        d={pathD}
                        fill="none"
                        stroke={strokeColor}
                        strokeOpacity={isHighlighted ? 1 : 0.65}
                        strokeWidth={isHighlighted ? 2.4 : 1.5}
                        strokeDasharray={
                          edge.kind === 'vuln_link' || isCovers ? '5 4' : undefined
                        }
                        markerEnd={`url(#${markerId})`}
                      />
                      {/* Edge label quietly visible by default, solid accent on hover/lineage */}
                      {edge.label && (
                        <g transform={`translate(${midX}, ${midY})`}>
                          <rect
                            x={-pillW / 2}
                            y={-9.5}
                            width={pillW}
                            height={19}
                            rx={6}
                            fill={isHighlighted ? strokeColor : undefined}
                            stroke={isHighlighted ? strokeColor : undefined}
                            strokeWidth={1}
                            className={
                              isHighlighted
                                ? undefined
                                : 'fill-white/95 dark:fill-slate-900/95 stroke-slate-200 dark:stroke-slate-700'
                            }
                          />
                          <text
                            x={0}
                            y={3.5}
                            textAnchor="middle"
                            fontSize={10}
                            fontWeight={isHighlighted ? 600 : 500}
                            fill={isHighlighted ? '#ffffff' : undefined}
                            className={
                              isHighlighted
                                ? undefined
                                : 'fill-slate-500 dark:fill-slate-400'
                            }
                          >
                            {edge.label}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* HTML Nodes */}
              {mainNodes.map((node) => {
                const pos = resolvedPositions[node.id] || { x: 64, y: 64 };
                const isSelected = selectedNodeId === node.id;
                const isDimmed =
                  highlightedLineage !== null && !highlightedLineage.nodes.has(node.id);

                // Digest collapsed pill
                if (node.nodeKind === 'digest') {
                  const expanded = Boolean(node.factKey && expandedDigests[node.factKey]);
                  return (
                    <div
                      key={node.id}
                      data-graph-interactive="true"
                      onPointerDown={(e) => handlePointerDownNode(e, node.id)}
                      onPointerUp={(e) => handlePointerUp(node, e)}
                      style={{
                        left: pos.x,
                        top: pos.y + 14,
                        width: NODE_WIDTH,
                        opacity: isDimmed ? 0.2 : 1,
                      }}
                      className="pointer-events-auto absolute flex items-center justify-between gap-2 rounded-full border border-purple-200 dark:border-purple-800 bg-purple-50/90 dark:bg-purple-950/60 px-3.5 py-2 text-[12px] font-medium text-purple-700 dark:text-purple-300 shadow-xs hover:border-purple-400 cursor-pointer transition-opacity"
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <Archive className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          已归档线索 ({node.coveredCount ?? 0})
                        </span>
                      </span>
                      <span className="text-[10.5px] opacity-80">{expanded ? '收起' : '展开'}</span>
                    </div>
                  );
                }

                // Vulnerability card
                if (node.entityType === 'vulnerability') {
                  const sevMeta = VULN_SEVERITY_META[node.severity || 'medium'];
                  return (
                    <div
                      key={node.id}
                      data-graph-interactive="true"
                      onPointerDown={(e) => handlePointerDownNode(e, node.id)}
                      onPointerUp={(e) => handlePointerUp(node, e)}
                      style={{
                        left: pos.x,
                        top: pos.y,
                        width: NODE_WIDTH,
                        height: NODE_HEIGHT,
                        opacity: isDimmed ? 0.18 : 1,
                      }}
                      className={`pointer-events-auto absolute flex flex-col justify-between rounded-xl border border-l-[3.5px] bg-white dark:bg-slate-900 px-3 py-2.5 shadow-xs transition-all cursor-pointer ${
                        isSelected
                          ? 'border-rose-500 ring-2 ring-rose-500/20 shadow-md'
                          : 'border-slate-200/90 dark:border-slate-800 border-l-rose-500 hover:border-rose-300 hover:shadow-sm'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-rose-600 dark:text-rose-400">
                          <ShieldAlert className="h-3 w-3" />
                          漏洞 · {sevMeta.shortLabel}
                        </span>
                      </div>
                      <div className="line-clamp-2 text-[12px] font-semibold leading-snug text-slate-900 dark:text-slate-100">
                        {node.label}
                      </div>
                    </div>
                  );
                }

                // Standard Fact / Goal / Intent / Hint node
                const ks = KIND_STYLE[node.nodeKind] ?? KIND_STYLE.fact;
                const catShort =
                  node.category && FACT_CATEGORY_META[node.category]
                    ? FACT_CATEGORY_META[node.category].shortTag
                    : ks.tag;

                return (
                  <div
                    key={node.id}
                    data-graph-interactive="true"
                    onPointerDown={(e) => handlePointerDownNode(e, node.id)}
                    onPointerUp={() => handlePointerUp(node)}
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: NODE_WIDTH,
                      height: NODE_HEIGHT,
                      opacity: isDimmed ? 0.18 : 1,
                    }}
                    className={`pointer-events-auto absolute flex flex-col justify-between rounded-xl border border-l-[3px] bg-white dark:bg-slate-900 px-3 py-2.5 shadow-xs transition-all cursor-pointer ${
                      isSelected
                        ? 'border-brand ring-2 ring-brand/20 shadow-md'
                        : `border-slate-200/90 dark:border-slate-800 ${ks.accent} hover:border-slate-300 hover:shadow-sm`
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${ks.dot}`} />
                      <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {ks.tag}
                        {node.nodeKind === 'fact' && catShort !== 'fact' ? ` · ${catShort}` : ''}
                      </span>
                    </div>
                    <div className="line-clamp-2 text-[12px] font-medium leading-snug text-slate-800 dark:text-slate-100">
                      {node.label}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Floating AI Follow-up Card triggered from Graph Inspector */}
      {chatTarget && onToast && (
        <SideQuestionPanel
          open={Boolean(chatTarget)}
          mode="floating"
          sessionKey={
            chatTarget.entityType === 'vulnerability'
              ? `finding:${chatTarget.entityId}`
              : `fact:${chatTarget.entityId}`
          }
          title={chatTarget.entityType === 'vulnerability' ? '漏洞 AI 追问' : '图谱节点 AI 追问'}
          subtitle={
            chatTarget.entityType === 'vulnerability'
              ? '结合当前漏洞详情与项目证据独立解答'
              : '结合当前图谱节点与关联关系独立解答'
          }
          contextHint={{
            badge: chatTarget.entityType === 'vulnerability' ? '漏洞' : '图谱节点',
            title: chatTarget.label,
          }}
          onClose={() => setChatTarget(null)}
          onToast={onToast}
        />
      )}
    </>
  );
};
