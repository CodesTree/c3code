import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type {
  WorkshopSessionGraphAgentBadge,
  WorkshopSessionGraphLinkOrigin,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  InfoIcon,
  Link2Icon,
  ListIcon,
  MinusIcon,
  NetworkIcon,
  PlusIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { threadContextDropTargetProps, useThreadContextDrop } from "./chat/threadContextDrag";
import { AGENT_COLOR_DOT_CLASS } from "./factory/agentColors";
import {
  computeEdgeGeometry,
  computePreviewWire,
  computeTransferWireGeometry,
  findDropConnectTarget,
  findWireConnectTarget,
  graphEdges,
  graphKey,
  nodeInputPort,
  nodeOutputPort,
  summarizeNodeConnections,
  whiteboardCanvasStyle,
  type GraphPoint,
  type GraphTransferEdge,
  type graphNodes,
  type NodeConnectionSummary,
} from "./sessionGraph";
import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

function trimEdgeSummary(text: string, maxLength = 140): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

function layoutStorageKey(scope: string) {
  return `c3code:session-graph-layout:${scope}`;
}

function loadSavedLayout(scope: string): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();
  try {
    const raw = window.localStorage.getItem(layoutStorageKey(scope));
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return result;
    for (const [key, value] of Object.entries(parsed)) {
      if (result.size >= 500) break;
      if (
        value &&
        typeof value === "object" &&
        typeof (value as { x?: unknown }).x === "number" &&
        typeof (value as { y?: unknown }).y === "number" &&
        Number.isFinite((value as { x: number }).x) &&
        Number.isFinite((value as { y: number }).y)
      ) {
        result.set(key, {
          x: Math.max(0, (value as { x: number }).x),
          y: Math.max(0, (value as { y: number }).y),
        });
      }
    }
  } catch {
    return new Map();
  }
  return result;
}

function persistLayout(scope: string, layout: Map<string, { x: number; y: number }>) {
  try {
    const key = layoutStorageKey(scope);
    if (layout.size === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(layout)));
    }
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

function originVisual(origin: WorkshopSessionGraphLinkOrigin) {
  if (origin === "factory_spawn" || origin === "factory_collab") {
    return {
      colorClass: "text-primary",
      badgeClass: "border-primary/50 bg-background text-primary hover:bg-primary/10",
      dashArray: origin === "factory_spawn" ? undefined : "6 3",
    };
  }
  if (origin === "dropped") {
    return {
      colorClass: "text-success",
      badgeClass: "border-success/50 bg-background text-success hover:bg-success/10",
      dashArray: "2 3",
    };
  }
  if (origin === "handoff") {
    return {
      colorClass: "text-info",
      badgeClass: "border-info/50 bg-background text-info hover:bg-info/10",
      dashArray: "8 3 2 3",
    };
  }
  if (origin === "agent_message") {
    return {
      colorClass: "text-warning",
      badgeClass: "border-warning/50 bg-background text-warning hover:bg-warning/10",
      dashArray: undefined,
    };
  }
  return {
    colorClass: "text-muted-foreground",
    badgeClass: "border-border bg-background text-foreground hover:bg-accent/50",
    dashArray: "4 3",
  };
}

interface GraphNodeItem {
  readonly key: string;
  readonly project: string;
  readonly projectKey: string;
  readonly thread: ReturnType<typeof graphNodes>[number]["thread"];
}

function GraphNodeCard({
  node,
  point,
  list,
  selected,
  isConnectSource,
  isConnectDisabled,
  isDropTarget,
  isWireSource,
  isWireTarget,
  wireEligiblePort,
  canConnect,
  statusLabel,
  statusDotClass,
  agentBadge,
  connectionSummary,
  onDropSidebarThread,
  onPortPointerDown,
  onPortPointerMove,
  onPortPointerUp,
  onPortLostPointerCapture,
  onPortKeyDown,
  onKeyDown,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onLostPointerCapture,
  onClick,
  onDoubleClick,
}: {
  node: GraphNodeItem;
  point: GraphPoint | undefined;
  list: boolean;
  selected: boolean;
  isConnectSource: boolean;
  isConnectDisabled: boolean;
  isDropTarget: boolean;
  isWireSource: "output" | "input" | null;
  isWireTarget: boolean;
  wireEligiblePort: "output" | "input" | null;
  canConnect: boolean;
  statusLabel: string;
  statusDotClass: string;
  agentBadge: WorkshopSessionGraphAgentBadge | undefined;
  connectionSummary: NodeConnectionSummary | undefined;
  onDropSidebarThread: (sourceKey: string, targetKey: string) => void;
  onPortPointerDown: (
    port: "output" | "input",
    event: React.PointerEvent<HTMLButtonElement>,
  ) => void;
  onPortPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onPortPointerUp: () => void;
  onPortLostPointerCapture: () => void;
  onPortKeyDown: (port: "output" | "input", event: React.KeyboardEvent<HTMLButtonElement>) => void;
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement>;
  onPointerDown: React.PointerEventHandler<HTMLButtonElement>;
  onPointerMove: React.PointerEventHandler<HTMLButtonElement>;
  onPointerUp: React.PointerEventHandler<HTMLButtonElement>;
  onLostPointerCapture: React.PointerEventHandler<HTMLButtonElement>;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
  onDoubleClick: React.MouseEventHandler<HTMLButtonElement>;
}) {
  const gt = useGT();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useThreadContextDrop(buttonRef, node.thread.environmentId, node.key, (refs, isActive) => {
    if (!isActive() || !canConnect) return;
    const dropped = refs[0];
    if (!dropped) return;
    const sourceKey = graphKey(dropped.environmentId, dropped.threadId);
    if (sourceKey !== node.key) {
      onDropSidebarThread(sourceKey, node.key);
    }
  });

  const heldCount = connectionSummary?.incomingCount ?? 0;
  const sharedCount = connectionSummary?.outgoingCount ?? 0;
  const bidirectionalCount = connectionSummary?.bidirectionalPeers ?? 0;

  const cardButton = (
    <button
      ref={buttonRef}
      type="button"
      {...(canConnect ? threadContextDropTargetProps() : {})}
      aria-pressed={selected}
      disabled={isConnectDisabled}
      className={`flex cursor-pointer flex-col justify-center gap-1 select-none rounded-xl border bg-card/95 px-3.5 text-start shadow-sm transition-[border-color,background-color,box-shadow,opacity] hover:border-primary/70 hover:bg-card focus-visible:ring-2 focus-visible:ring-inset aria-pressed:border-primary aria-pressed:bg-accent/50 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary/40 data-[thread-context-over=true]:border-primary data-[thread-context-over=true]:bg-primary/10 data-[thread-context-over=true]:ring-2 data-[thread-context-over=true]:ring-primary disabled:cursor-not-allowed disabled:opacity-40 ${
        isDropTarget || isWireTarget
          ? "border-primary bg-primary/10 ring-2 ring-primary"
          : isConnectSource || isWireSource !== null
            ? "border-primary bg-primary/10 ring-2 ring-primary/80"
            : wireEligiblePort !== null
              ? "border-primary/50"
              : "border-border/80"
      } ${list ? "w-full py-2" : "h-full w-full"}`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onLostPointerCapture={onLostPointerCapture}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <span className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{node.project}</span>
        {agentBadge && (
          <span className="inline-flex shrink-0 items-center gap-1 truncate rounded bg-primary/10 px-1 py-0.5 text-2xs font-medium text-primary">
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${AGENT_COLOR_DOT_CLASS[agentBadge.agentColor]}`}
            />
            {agentBadge.agentName}
          </span>
        )}
      </span>
      <span
        className={
          list ? "w-full text-sm font-medium break-words" : "w-full truncate text-sm font-medium"
        }
      >
        {node.thread.title}
      </span>
      <span className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
        <span className={`size-2 shrink-0 rounded-full ${statusDotClass}`} />
        <span className="truncate">
          {isWireTarget ? gt`Release to connect` : isDropTarget ? gt`Drop to connect` : statusLabel}
        </span>
        {(heldCount > 0 || sharedCount > 0) && !isDropTarget && !isWireTarget && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="ms-auto flex shrink-0 items-center gap-1 text-2xs tabular-nums">
                  {bidirectionalCount > 0 && (
                    <span
                      className="rounded bg-info/15 px-1 py-0.5 text-info"
                      aria-label={gt`Bidirectional session connection`}
                    >
                      ⇄
                    </span>
                  )}
                  {heldCount > 0 && (
                    <span
                      className="rounded bg-primary/10 px-1 py-0.5 text-primary"
                      aria-label={gt`Context held from other sessions`}
                    >
                      ↓{heldCount}
                    </span>
                  )}
                  {sharedCount > 0 && (
                    <span
                      className="rounded bg-muted px-1 py-0.5 text-muted-foreground"
                      aria-label={gt`Context shared with other sessions`}
                    >
                      ↑{sharedCount}
                    </span>
                  )}
                </span>
              }
            />
            <TooltipPopup side="top">
              {[
                heldCount > 0
                  ? heldCount === 1
                    ? gt`1 context item received`
                    : gt`${heldCount} context items received`
                  : null,
                sharedCount > 0
                  ? sharedCount === 1
                    ? gt`1 context item shared`
                    : gt`${sharedCount} context items shared`
                  : null,
                bidirectionalCount > 0 ? gt`Bidirectional connection` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </TooltipPopup>
          </Tooltip>
        )}
      </span>
    </button>
  );

  if (list) return cardButton;

  const inputPortActive =
    isWireSource === "input" || (isWireTarget && wireEligiblePort === "input");
  const outputPortActive =
    isWireSource === "output" || (isWireTarget && wireEligiblePort === "output");

  return (
    <div
      className="group absolute h-24 w-56"
      style={point ? { left: point.x, top: point.y } : undefined}
    >
      {cardButton}
      {canConnect && (
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Input port for ${node.thread.title}`}
                  className={`absolute -left-2.5 top-1/2 z-10 flex size-5 -translate-y-1/2 cursor-crosshair items-center justify-center rounded-full border-2 shadow-xs transition-[transform,border-color,background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                    inputPortActive
                      ? "scale-125 border-primary bg-primary text-primary-foreground"
                      : wireEligiblePort === "input"
                        ? "scale-110 border-primary bg-primary/15 text-primary"
                        : heldCount > 0
                          ? "border-primary/70 bg-background text-primary hover:scale-125 hover:border-primary hover:bg-primary/15"
                          : "border-muted-foreground/50 bg-background text-muted-foreground hover:scale-125 hover:border-primary hover:bg-primary/15 hover:text-primary"
                  }`}
                  onPointerDown={(event) => onPortPointerDown("input", event)}
                  onPointerMove={onPortPointerMove}
                  onPointerUp={onPortPointerUp}
                  onLostPointerCapture={onPortLostPointerCapture}
                  onKeyDown={(event) => onPortKeyDown("input", event)}
                >
                  <span className="size-1.5 rounded-full bg-current" />
                </button>
              }
            />
            <TooltipPopup side="left">
              {gt`Input port: drop a wire here or drag to a source session`}
            </TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Output port for ${node.thread.title}`}
                  className={`absolute -right-2.5 top-1/2 z-10 flex size-5 -translate-y-1/2 cursor-crosshair items-center justify-center rounded-full border-2 shadow-xs transition-[transform,border-color,background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                    outputPortActive
                      ? "scale-125 border-primary bg-primary text-primary-foreground"
                      : wireEligiblePort === "output"
                        ? "scale-110 border-primary bg-primary/15 text-primary"
                        : sharedCount > 0
                          ? "border-primary/70 bg-background text-primary hover:scale-125 hover:border-primary hover:bg-primary/15"
                          : "border-muted-foreground/50 bg-background text-muted-foreground hover:scale-125 hover:border-primary hover:bg-primary/15 hover:text-primary"
                  }`}
                  onPointerDown={(event) => onPortPointerDown("output", event)}
                  onPointerMove={onPortPointerMove}
                  onPointerUp={onPortPointerUp}
                  onLostPointerCapture={onPortLostPointerCapture}
                  onKeyDown={(event) => onPortKeyDown("output", event)}
                >
                  <span className="size-1.5 rounded-full bg-current" />
                </button>
              }
            />
            <TooltipPopup side="right">
              {gt`Output port: drag wire to another session to share context`}
            </TooltipPopup>
          </Tooltip>
        </>
      )}
    </div>
  );
}

export function GraphCanvas({
  layoutScope,
  nodes,
  transfers,
  agentBadges,
  selected,
  canConnect,
  onSelect,
  onOpen,
  onConnect,
  onSelectEdge,
  onRemoveEdge,
}: {
  layoutScope: string;
  nodes: ReturnType<typeof graphNodes>;
  transfers: readonly GraphTransferEdge[];
  agentBadges?: ReadonlyMap<string, WorkshopSessionGraphAgentBadge>;
  selected: string | null;
  canConnect: boolean;
  onSelect: (key: string) => void;
  onOpen: (key: string) => void;
  onConnect: (sourceKey: string, targetKey: string) => void;
  onSelectEdge: (edge: GraphTransferEdge) => void;
  onRemoveEdge?: (edge: GraphTransferEdge) => void;
}) {
  const gt = useGT();
  const [list, setList] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [panning, setPanning] = useState(false);
  const [layout, setLayout] = useState(() => loadSavedLayout(layoutScope));
  const [previous, setPrevious] = useState<typeof layout | null>(null);
  const [connectMode, setConnectMode] = useState(false);
  const [connectSourceKey, setConnectSourceKey] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [showLegend, setShowLegend] = useState(false);
  const [wirePreview, setWirePreview] = useState<{
    readonly sourceKey: string;
    readonly sourceProjectKey: string;
    readonly port: "output" | "input";
    readonly anchor: GraphPoint;
    readonly cursor: GraphPoint;
    readonly targetKey: string | null;
  } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pan = useRef<{ x: number; y: number } | null>(null);
  const wireDrag = useRef<{
    readonly sourceKey: string;
    readonly sourceProjectKey: string;
    readonly port: "output" | "input";
    readonly anchor: GraphPoint;
    readonly startClientX: number;
    readonly startClientY: number;
    readonly startScrollLeft: number;
    readonly startScrollTop: number;
    moved: boolean;
    targetKey: string | null;
  } | null>(null);
  const drag = useRef<{
    key: string;
    projectKey: string;
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
    snapshotLayout: Map<string, { x: number; y: number }>;
    snapshotPoints: Map<string, { x: number; y: number }>;
    dropTarget: string | null;
  } | null>(null);

  function updateLayout(next: Map<string, { x: number; y: number }>) {
    setLayout(next);
    persistLayout(layoutScope, next);
  }
  function move(key: string, x: number, y: number) {
    updateLayout(new Map(layout).set(key, { x: Math.max(0, x), y: Math.max(0, y) }));
  }

  const labels = {
    connecting: gt`Connecting`,
    reconnecting: gt`Reconnecting`,
    offline: gt`Offline`,
    approval: gt`Approval required`,
    input: gt`Input required`,
    action: gt`Action required`,
    request: gt`Request`,
    preparing: gt`Preparing`,
    working: gt`Working`,
    waiting: gt`Waiting`,
    failed: gt`Failed`,
    limited: gt`Usage limit`,
    ready: gt`Ready`,
  };
  const originLabels: Record<WorkshopSessionGraphLinkOrigin, string> = {
    factory_spawn: gt`Factory spawn`,
    factory_collab: gt`Factory collaboration`,
    manual_link: gt`Linked session`,
    dropped: gt`Dropped context`,
    handoff: gt`Agent handoff`,
    agent_message: gt`Agent message`,
  };

  const nodeByKey = new Map(nodes.map((node) => [node.key, node]));
  const points = new Map(
    nodes.map(({ key }, i) => [
      key,
      layout.get(key) ?? { x: 56 + (i % 3) * 300, y: 36 + Math.floor(i / 3) * 164 },
    ]),
  );
  const connectionSummaries = summarizeNodeConnections(transfers);
  const lineageEdges = graphEdges(nodes);

  const pairCounts = new Map<string, number>();
  for (const edge of transfers) {
    const pairKey = `${edge.from}\0${edge.to}`;
    pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();
  const transferWires = transfers.flatMap((edge) => {
    const a = points.get(edge.from);
    const b = points.get(edge.to);
    if (!a || !b) return [];
    const pairKey = `${edge.from}\0${edge.to}`;
    const laneIndex = pairSeen.get(pairKey) ?? 0;
    pairSeen.set(pairKey, laneIndex + 1);
    const laneCount = pairCounts.get(pairKey) ?? 1;
    const isBidirectional = pairCounts.has(`${edge.to}\0${edge.from}`);
    const geometry = computeTransferWireGeometry(a, b, {
      laneIndex,
      laneCount,
      isBidirectional,
    });
    return [{ edge, geometry, isBidirectional }];
  });

  const width = Math.max(
    ...Array.from(points.values(), (p) => p.x + 288),
    ...transferWires.map((w) => w.geometry.maxX),
    wirePreview ? wirePreview.cursor.x + 64 : 0,
  );
  const height = Math.max(
    ...Array.from(points.values(), (p) => p.y + 160),
    ...transferWires.map((w) => w.geometry.maxY),
    wirePreview ? wirePreview.cursor.y + 64 : 0,
  );

  const activeConnectSource = connectSourceKey ? nodeByKey.get(connectSourceKey) : undefined;
  const effectiveConnectMode = canConnect && connectMode;

  function startPortWireDrag(
    node: GraphNodeItem,
    point: GraphPoint | undefined,
    port: "output" | "input",
    event: React.PointerEvent<HTMLButtonElement>,
  ) {
    if (list || !point || !canConnect || event.button !== 0 || event.pointerType === "touch") {
      return;
    }
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const anchor = port === "output" ? nodeOutputPort(point) : nodeInputPort(point);
    const scrollArea = scrollContainerRef.current;
    wireDrag.current = {
      sourceKey: node.key,
      sourceProjectKey: node.projectKey,
      port,
      anchor,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startScrollLeft: scrollArea?.scrollLeft ?? 0,
      startScrollTop: scrollArea?.scrollTop ?? 0,
      moved: false,
      targetKey: null,
    };
    setWirePreview({
      sourceKey: node.key,
      sourceProjectKey: node.projectKey,
      port,
      anchor,
      cursor: anchor,
      targetKey: null,
    });
  }

  function movePortWireDrag(event: React.PointerEvent<HTMLButtonElement>) {
    const active = wireDrag.current;
    if (!active || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.stopPropagation();
    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;
    if (!active.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      active.moved = true;
    }
    const scale = zoom / 100;
    const scrollArea = scrollContainerRef.current;
    const scrollDx = (scrollArea?.scrollLeft ?? 0) - active.startScrollLeft;
    const scrollDy = (scrollArea?.scrollTop ?? 0) - active.startScrollTop;
    const cursor = {
      x: Math.max(0, active.anchor.x + (dx + scrollDx) / scale),
      y: Math.max(0, active.anchor.y + (dy + scrollDy) / scale),
    };
    const targetKey = findWireConnectTarget(
      active.sourceKey,
      active.sourceProjectKey,
      cursor,
      nodes,
      points,
      active.port,
    );
    active.targetKey = targetKey;
    setWirePreview({
      sourceKey: active.sourceKey,
      sourceProjectKey: active.sourceProjectKey,
      port: active.port,
      anchor: active.anchor,
      cursor,
      targetKey,
    });
  }

  function finishPortWireDrag() {
    const active = wireDrag.current;
    if (!active) return;
    wireDrag.current = null;
    setWirePreview(null);
    if (active.moved && active.targetKey) {
      if (active.port === "output") {
        onConnect(active.sourceKey, active.targetKey);
      } else {
        onConnect(active.targetKey, active.sourceKey);
      }
      return;
    }
    if (!active.moved && canConnect) {
      setConnectMode(true);
      setConnectSourceKey(active.sourceKey);
    }
  }

  function handlePortKeyDown(
    node: GraphNodeItem,
    _port: "output" | "input",
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) {
    if (event.key === "Escape") {
      wireDrag.current = null;
      setWirePreview(null);
      setConnectMode(false);
      setConnectSourceKey(null);
      return;
    }
    if ((event.key === "Enter" || event.key === " ") && canConnect) {
      event.preventDefault();
      event.stopPropagation();
      setConnectMode(true);
      setConnectSourceKey(node.key);
    }
  }

  function finishDrag() {
    const activeDrag = drag.current;
    if (!activeDrag) return;
    if (activeDrag.moved && activeDrag.dropTarget) {
      updateLayout(activeDrag.snapshotLayout);
      setPrevious(null);
      onConnect(activeDrag.key, activeDrag.dropTarget);
    }
    setDropTargetKey(null);
    drag.current = null;
  }

  function handleNodeClick(node: GraphNodeItem, event: React.MouseEvent<HTMLButtonElement>) {
    if (event.detail && drag.current?.moved) {
      drag.current = null;
      return;
    }
    drag.current = null;
    if (effectiveConnectMode) {
      if (!activeConnectSource) {
        setConnectSourceKey(node.key);
        return;
      }
      if (activeConnectSource.key === node.key) {
        setConnectSourceKey(null);
        return;
      }
      if (activeConnectSource.projectKey === node.projectKey) {
        const sourceKey = activeConnectSource.key;
        setConnectMode(false);
        setConnectSourceKey(null);
        onConnect(sourceKey, node.key);
      }
      return;
    }
    onSelect(node.key);
  }

  function handleSidebarDrop(sourceKey: string, targetKey: string) {
    const sourceNode = nodeByKey.get(sourceKey);
    const targetNode = nodeByKey.get(targetKey);
    if (!sourceNode || !targetNode || sourceNode.projectKey !== targetNode.projectKey) return;
    onConnect(sourceKey, targetKey);
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5 border-b bg-background/80 px-3 py-1.5">
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant={list ? "secondary" : "ghost"}
            aria-pressed={list}
            onClick={() => setList(!list)}
          >
            {list ? <NetworkIcon /> : <ListIcon />}
            {list ? gt`Session graph` : gt`List`}
          </Button>
          {canConnect && (
            <Button
              size="sm"
              variant={effectiveConnectMode ? "default" : "ghost"}
              aria-pressed={effectiveConnectMode}
              onClick={() => {
                if (effectiveConnectMode) {
                  setConnectMode(false);
                  setConnectSourceKey(null);
                } else {
                  setConnectMode(true);
                  setConnectSourceKey(null);
                }
              }}
            >
              {effectiveConnectMode ? <XIcon /> : <Link2Icon />}
              {effectiveConnectMode ? gt`Cancel connect` : gt`Connect`}
            </Button>
          )}
        </div>
        {effectiveConnectMode && (
          <span role="status" className="px-2 text-xs font-medium text-primary">
            {activeConnectSource
              ? gt`Select target session in the same project`
              : gt`Select source session`}
          </span>
        )}
        {!list && (
          <>
            <span className="sr-only">{gt`Move threads with Shift and the arrow keys.`}</span>
            <div aria-hidden="true" className="hidden h-4 w-px bg-border sm:block" />
            <div className="flex items-center gap-0.5" role="group" aria-label={gt`Zoom controls`}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Zoom out`}
                disabled={zoom <= 40}
                onClick={() => setZoom(zoom - 20)}
              >
                <MinusIcon />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={gt`Reset zoom`}
                onClick={() => setZoom(100)}
              >
                <span className="tabular-nums">{zoom}%</span>
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Zoom in`}
                disabled={zoom >= 180}
                onClick={() => setZoom(zoom + 20)}
              >
                <PlusIcon />
              </Button>
            </div>
            <div aria-hidden="true" className="hidden h-4 w-px bg-border sm:block" />
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                disabled={!previous}
                onClick={() => {
                  if (previous) updateLayout(previous);
                  setPrevious(null);
                }}
              >
                <Undo2Icon />
                {gt`Undo`}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!layout.size}
                onClick={() => {
                  setPrevious(layout);
                  updateLayout(new Map());
                }}
              >
                <RotateCcwIcon />
                {gt`Reset layout`}
              </Button>
            </div>
            <div className="ms-auto flex items-center">
              <Button
                size="sm"
                variant={showLegend ? "secondary" : "ghost"}
                aria-pressed={showLegend}
                onClick={() => setShowLegend((prev) => !prev)}
              >
                <InfoIcon />
                {gt`Legend`}
              </Button>
            </div>
          </>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollContainerRef}
          className={`min-h-0 flex-1 overflow-auto overscroll-contain ${list ? "bg-muted/20" : panning ? "bg-background cursor-grabbing" : "bg-background cursor-grab"}`}
          style={list ? undefined : whiteboardCanvasStyle(zoom)}
          onPointerDown={(event) => {
            if (
              list ||
              event.button !== 0 ||
              event.pointerType === "touch" ||
              (event.target instanceof Element && event.target.closest("button"))
            )
              return;
            const area = event.currentTarget;
            pan.current = { x: area.scrollLeft + event.clientX, y: area.scrollTop + event.clientY };
            setPanning(true);
            area.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!pan.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            event.currentTarget.scrollTo(
              pan.current.x - event.clientX,
              pan.current.y - event.clientY,
            );
          }}
          onLostPointerCapture={() => {
            pan.current = null;
            setPanning(false);
          }}
        >
          <div
            className={list ? "flex flex-col gap-1 p-2" : "relative"}
            style={list ? undefined : { width, height, zoom: zoom / 100 }}
          >
            {!list && (
              <svg
                aria-hidden="true"
                width={width}
                height={height}
                className="pointer-events-none absolute text-muted-foreground"
              >
                {lineageEdges.map(({ from, to }) => {
                  const a = points.get(from);
                  const b = points.get(to);
                  if (!a || !b) return null;
                  const { d } = computeEdgeGeometry(a, b, 0, 0);
                  return (
                    <path
                      key={JSON.stringify(["lineage", from, to])}
                      d={d}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                    />
                  );
                })}
                {transferWires.map(({ edge, geometry }) => {
                  const visual = originVisual(edge.origin);
                  const dimmed =
                    selected !== null && edge.from !== selected && edge.to !== selected;
                  return (
                    <g
                      key={JSON.stringify([edge.origin, edge.from, edge.to])}
                      className={`${visual.colorClass} transition-opacity ${dimmed ? "opacity-35" : "opacity-100"}`}
                    >
                      <path
                        strokeDasharray={visual.dashArray}
                        d={geometry.path}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.85}
                        strokeLinecap="round"
                      />
                      <path
                        d={geometry.arrowPath}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.85}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </g>
                  );
                })}
                {wirePreview &&
                  (() => {
                    const targetPoint = wirePreview.targetKey
                      ? points.get(wirePreview.targetKey)
                      : undefined;
                    const snappedEnd = targetPoint
                      ? wirePreview.port === "output"
                        ? nodeInputPort(targetPoint)
                        : nodeOutputPort(targetPoint)
                      : wirePreview.cursor;
                    const preview =
                      wirePreview.port === "output"
                        ? computePreviewWire(wirePreview.anchor, snappedEnd)
                        : computePreviewWire(snappedEnd, wirePreview.anchor);
                    return (
                      <g className="text-primary">
                        <path
                          d={preview.path}
                          fill="none"
                          stroke="currentColor"
                          strokeDasharray={wirePreview.targetKey ? undefined : "6 4"}
                          strokeWidth={2.25}
                          strokeLinecap="round"
                        />
                        <path
                          d={preview.arrowPath}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={2.25}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <circle cx={snappedEnd.x} cy={snappedEnd.y} r={4} fill="currentColor" />
                      </g>
                    );
                  })()}
              </svg>
            )}
            {!list &&
              transferWires.map(({ edge, geometry, isBidirectional }) => {
                const visual = originVisual(edge.origin);
                const fromTitle = nodeByKey.get(edge.from)?.thread.title ?? edge.from;
                const toTitle = nodeByKey.get(edge.to)?.thread.title ?? edge.to;
                const originLabel = originLabels[edge.origin];
                const cleanSummary = edge.latestSummary
                  ? trimEdgeSummary(edge.latestSummary, 140)
                  : null;
                const dimmed = selected !== null && edge.from !== selected && edge.to !== selected;
                const removable = Boolean(
                  canConnect && onRemoveEdge && edge.origin === "manual_link" && edge.linkId,
                );
                return (
                  <Tooltip key={JSON.stringify(["badge", edge.origin, edge.from, edge.to])}>
                    <TooltipTrigger
                      render={
                        <div
                          className={`absolute z-10 inline-flex -translate-x-1/2 -translate-y-1/2 items-center rounded-full border text-3xs leading-none font-medium tabular-nums shadow-xs transition-[opacity,background-color] ${visual.badgeClass} ${dimmed ? "opacity-45 hover:opacity-100" : "opacity-100"}`}
                          style={{ left: geometry.labelX, top: geometry.labelY }}
                        >
                          <button
                            type="button"
                            aria-label={`${originLabel}: ${fromTitle} → ${toTitle}`}
                            className="cursor-pointer rounded-full px-1.5 py-0.5"
                            onClick={() => onSelectEdge(edge)}
                          >
                            {isBidirectional ? `⇄ ${edge.count}` : edge.count}
                          </button>
                          {removable && (
                            <button
                              type="button"
                              aria-label={gt`Remove connection: ${fromTitle} → ${toTitle}`}
                              className="mr-0.5 inline-flex size-3.5 cursor-pointer items-center justify-center rounded-full hover:bg-destructive/15 hover:text-destructive"
                              onClick={(event) => {
                                event.stopPropagation();
                                onRemoveEdge?.(edge);
                              }}
                            >
                              <XIcon className="size-2.5" />
                            </button>
                          )}
                        </div>
                      }
                    />
                    <TooltipPopup side="top">
                      <div className="max-w-xs space-y-0.5">
                        <p className="font-medium">
                          {originLabel}: {fromTitle} → {toTitle}
                        </p>
                        {cleanSummary && (
                          <p className="text-2xs text-muted-foreground">{cleanSummary}</p>
                        )}
                        <p className="text-2xs text-muted-foreground">
                          {removable
                            ? gt`Click count to select target, or × to remove connection`
                            : gt`Click to select target session`}
                        </p>
                      </div>
                    </TooltipPopup>
                  </Tooltip>
                );
              })}
            {nodes.map((node) => {
              const point = points.get(node.key);
              const status = resolveThreadListStatus(node.thread);
              const statusDotClass =
                status === "working" || status === "preparing"
                  ? "bg-primary"
                  : status === "approval" ||
                      status === "input" ||
                      status === "action" ||
                      status === "request"
                    ? "bg-warning"
                    : status === "failed" || status === "limited"
                      ? "bg-destructive"
                      : "bg-muted-foreground/50";
              const isConnectDisabled =
                (effectiveConnectMode &&
                  activeConnectSource !== undefined &&
                  activeConnectSource.key !== node.key &&
                  activeConnectSource.projectKey !== node.projectKey) ||
                (wirePreview !== null &&
                  wirePreview.sourceKey !== node.key &&
                  wirePreview.sourceProjectKey !== node.projectKey);
              const isWireSource =
                wirePreview && wirePreview.sourceKey === node.key ? wirePreview.port : null;
              const isWireTarget = wirePreview?.targetKey === node.key;
              const wireEligiblePort =
                wirePreview &&
                wirePreview.sourceKey !== node.key &&
                wirePreview.sourceProjectKey === node.projectKey
                  ? wirePreview.port === "output"
                    ? "input"
                    : "output"
                  : null;

              return (
                <GraphNodeCard
                  key={node.key}
                  node={node}
                  point={point}
                  list={list}
                  selected={node.key === selected}
                  isConnectSource={effectiveConnectMode && activeConnectSource?.key === node.key}
                  isConnectDisabled={isConnectDisabled}
                  isDropTarget={dropTargetKey === node.key}
                  isWireSource={isWireSource}
                  isWireTarget={isWireTarget}
                  wireEligiblePort={wireEligiblePort}
                  canConnect={canConnect}
                  statusLabel={labels[status]}
                  statusDotClass={statusDotClass}
                  agentBadge={agentBadges?.get(node.key)}
                  connectionSummary={connectionSummaries.get(node.key)}
                  onDropSidebarThread={handleSidebarDrop}
                  onPortPointerDown={(port, event) => startPortWireDrag(node, point, port, event)}
                  onPortPointerMove={(event) => movePortWireDrag(event)}
                  onPortPointerUp={() => finishPortWireDrag()}
                  onPortLostPointerCapture={() => finishPortWireDrag()}
                  onPortKeyDown={(port, event) => handlePortKeyDown(node, port, event)}
                  onKeyDown={(event) => {
                    if (list || !point || !event.shiftKey || !event.key.startsWith("Arrow")) return;
                    event.preventDefault();
                    setPrevious(layout);
                    move(
                      node.key,
                      point.x +
                        (event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0),
                      point.y +
                        (event.key === "ArrowUp" ? -16 : event.key === "ArrowDown" ? 16 : 0),
                    );
                  }}
                  onPointerDown={(event) => {
                    drag.current = null;
                    if (
                      list ||
                      !point ||
                      effectiveConnectMode ||
                      event.button !== 0 ||
                      event.pointerType === "touch"
                    )
                      return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = {
                      key: node.key,
                      projectKey: node.projectKey,
                      x: event.clientX,
                      y: event.clientY,
                      left: point.x,
                      top: point.y,
                      moved: false,
                      snapshotLayout: new Map(layout),
                      snapshotPoints: new Map(points),
                      dropTarget: null,
                    };
                  }}
                  onPointerMove={(event) => {
                    const start = drag.current;
                    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
                    const dx = event.clientX - start.x;
                    const dy = event.clientY - start.y;
                    if (!start.moved) {
                      if (Math.hypot(dx, dy) < 4) return;
                      setPrevious(layout);
                      start.moved = true;
                    }
                    const nextX = Math.max(0, start.left + (dx * 100) / zoom);
                    const nextY = Math.max(0, start.top + (dy * 100) / zoom);
                    move(node.key, nextX, nextY);
                    const target = canConnect
                      ? findDropConnectTarget(
                          start.key,
                          start.projectKey,
                          { x: nextX, y: nextY },
                          nodes,
                          start.snapshotPoints,
                        )
                      : null;
                    start.dropTarget = target;
                    setDropTargetKey(target);
                  }}
                  onPointerUp={() => finishDrag()}
                  onLostPointerCapture={() => finishDrag()}
                  onClick={(event) => handleNodeClick(node, event)}
                  onDoubleClick={() => {
                    if (effectiveConnectMode) return;
                    onOpen(node.key);
                  }}
                />
              );
            })}
          </div>
        </div>
        {!list && showLegend && (
          <div
            role="region"
            aria-label={gt`Connection legend`}
            className="pointer-events-auto absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border bg-background/95 px-3 py-2 text-xs text-muted-foreground shadow-sm backdrop-blur-xs"
          >
            <span className="flex items-center gap-1.5">
              <svg aria-hidden="true" width={20} height={8}>
                <path d="M0 4 H18" fill="none" stroke="currentColor" strokeWidth={1.5} />
              </svg>
              {gt`Lineage`}
            </span>
            <span className="flex items-center gap-1.5 text-primary">
              <svg aria-hidden="true" width={20} height={8}>
                <path
                  d="M0 4 H18"
                  fill="none"
                  stroke="currentColor"
                  strokeDasharray="6 3"
                  strokeWidth={1.5}
                />
              </svg>
              {gt`Factory link`}
            </span>
            <span className="flex items-center gap-1.5 text-success">
              <svg aria-hidden="true" width={20} height={8}>
                <path
                  d="M0 4 H18"
                  fill="none"
                  stroke="currentColor"
                  strokeDasharray="2 3"
                  strokeWidth={1.5}
                />
              </svg>
              {gt`Dropped context`}
            </span>
            <span className="flex items-center gap-1.5 text-info">
              <svg aria-hidden="true" width={20} height={8}>
                <path
                  d="M0 4 H18"
                  fill="none"
                  stroke="currentColor"
                  strokeDasharray="8 3 2 3"
                  strokeWidth={1.5}
                />
              </svg>
              {gt`Agent handoff`}
            </span>
            <span className="flex items-center gap-1.5 text-warning">
              <svg aria-hidden="true" width={20} height={8}>
                <path d="M0 4 H18" fill="none" stroke="currentColor" strokeWidth={1.75} />
              </svg>
              {gt`Agent message`}
            </span>
          </div>
        )}
        {!list && canConnect && nodes.length >= 2 && transfers.length === 0 && !showLegend && (
          <div
            role="status"
            className="pointer-events-none absolute bottom-3 left-3 z-10 rounded-lg border bg-background/90 px-3 py-1.5 text-xs text-muted-foreground shadow-xs backdrop-blur-xs"
          >
            {gt`Drag from a session's port to another session, or click Connect to share context.`}
          </div>
        )}
      </div>
    </>
  );
}
