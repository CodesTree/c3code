import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { WorkshopGraphLinkOrigin } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { threadContextDropTargetProps, useThreadContextDrop } from "./chat/threadContextDrag";
import {
  findDropConnectTarget,
  GRAPH_NODE_HEIGHT,
  GRAPH_NODE_WIDTH,
  graphEdges,
  graphKey,
  summarizeNodeConnections,
  whiteboardCanvasStyle,
  type GraphTransferEdge,
  type graphNodes,
  type NodeConnectionSummary,
} from "./sessionGraph";
import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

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

function originVisual(origin: WorkshopGraphLinkOrigin) {
  if (origin === "dropped") {
    return {
      colorClass: "text-success",
      badgeClass: "border-success/50 bg-background text-success hover:bg-success/10",
      dashArray: "2 3",
      offset: -12,
    };
  }
  if (origin === "handoff") {
    return {
      colorClass: "text-info",
      badgeClass: "border-info/50 bg-background text-info hover:bg-info/10",
      dashArray: "8 3 2 3",
      offset: 12,
    };
  }
  return {
    colorClass: "text-primary",
    badgeClass: "border-primary/50 bg-background text-primary hover:bg-primary/10",
    dashArray: "5 3",
    offset: 0,
  };
}

function computeEdgeGeometry(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
  shift: number,
  extraRight: number,
) {
  if (a.y + 120 <= b.y) {
    const startX = a.x + GRAPH_NODE_WIDTH / 2 + shift;
    const startY = a.y + GRAPH_NODE_HEIGHT;
    const midY = startY + 16;
    const endX = b.x + GRAPH_NODE_WIDTH / 2 + shift;
    return {
      d: `M${startX} ${startY} v16 H${endX} V${b.y} m-5 -6 l5 6 5 -6`,
      labelX: (startX + endX) / 2,
      labelY: midY,
    };
  }
  const startX = a.x + GRAPH_NODE_WIDTH;
  const startY = a.y + GRAPH_NODE_HEIGHT / 2 + shift;
  const bendX = startX + 12 + extraRight;
  const midY = b.y - 16 + shift;
  const endX = b.x + GRAPH_NODE_WIDTH / 2 + shift;
  return {
    d: `M${startX} ${startY} h${12 + extraRight} V${midY} H${endX} V${b.y} m-5 -6 l5 6 5 -6`,
    labelX: (bendX + endX) / 2,
    labelY: midY,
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
  canConnect,
  statusLabel,
  statusDotClass,
  connectionSummary,
  onDropSidebarThread,
  onKeyDown,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onLostPointerCapture,
  onClick,
}: {
  node: GraphNodeItem;
  point: { readonly x: number; readonly y: number } | undefined;
  list: boolean;
  selected: boolean;
  isConnectSource: boolean;
  isConnectDisabled: boolean;
  isDropTarget: boolean;
  canConnect: boolean;
  statusLabel: string;
  statusDotClass: string;
  connectionSummary: NodeConnectionSummary | undefined;
  onDropSidebarThread: (sourceKey: string, targetKey: string) => void;
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement>;
  onPointerDown: React.PointerEventHandler<HTMLButtonElement>;
  onPointerMove: React.PointerEventHandler<HTMLButtonElement>;
  onPointerUp: React.PointerEventHandler<HTMLButtonElement>;
  onLostPointerCapture: React.PointerEventHandler<HTMLButtonElement>;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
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

  return (
    <button
      ref={buttonRef}
      type="button"
      {...(canConnect ? threadContextDropTargetProps() : {})}
      aria-pressed={selected}
      disabled={isConnectDisabled}
      className={`flex cursor-pointer flex-col justify-center gap-1 select-none rounded-xl border bg-card/95 px-3 text-start shadow-sm transition-[border-color,background-color,box-shadow,opacity] hover:border-primary/70 hover:bg-card focus-visible:ring-2 focus-visible:ring-inset aria-pressed:border-primary aria-pressed:bg-accent/50 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary/40 data-[thread-context-over=true]:border-primary data-[thread-context-over=true]:bg-primary/10 data-[thread-context-over=true]:ring-2 data-[thread-context-over=true]:ring-primary disabled:cursor-not-allowed disabled:opacity-40 ${
        isDropTarget
          ? "border-primary bg-primary/10 ring-2 ring-primary"
          : isConnectSource
            ? "border-primary bg-primary/10 ring-2 ring-primary/80"
            : "border-border/80"
      } ${list ? "py-2" : "absolute h-24 w-56"}`}
      style={!list && point ? { left: point.x, top: point.y } : undefined}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onLostPointerCapture={onLostPointerCapture}
      onClick={onClick}
    >
      <span className="w-full truncate text-xs text-muted-foreground">{node.project}</span>
      <span
        className={
          list ? "w-full text-sm font-medium break-words" : "w-full truncate text-sm font-medium"
        }
      >
        {node.thread.title}
      </span>
      <span className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
        <span className={`size-2 shrink-0 rounded-full ${statusDotClass}`} />
        <span className="truncate">{isDropTarget ? gt`Drop to connect` : statusLabel}</span>
        {(heldCount > 0 || sharedCount > 0) && !isDropTarget && (
          <span className="ms-auto flex shrink-0 items-center gap-1.5 text-2xs tabular-nums">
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
        )}
      </span>
    </button>
  );
}

export function GraphCanvas({
  layoutScope,
  nodes,
  transfers,
  selected,
  canConnect,
  onSelect,
  onConnect,
  onSelectEdge,
}: {
  layoutScope: string;
  nodes: ReturnType<typeof graphNodes>;
  transfers: readonly GraphTransferEdge[];
  selected: string | null;
  canConnect: boolean;
  onSelect: (key: string) => void;
  onConnect: (sourceKey: string, targetKey: string) => void;
  onSelectEdge: (edge: GraphTransferEdge) => void;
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
  const pan = useRef<{ x: number; y: number } | null>(null);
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
  const originLabels: Record<WorkshopGraphLinkOrigin, string> = {
    transfer: gt`Context transfer`,
    dropped: gt`Dropped context`,
    handoff: gt`Agent handoff`,
  };

  const nodeByKey = new Map(nodes.map((node) => [node.key, node]));
  const points = new Map(
    nodes.map(({ key }, i) => [
      key,
      layout.get(key) ?? { x: 24 + (i % 3) * 280, y: 32 + Math.floor(i / 3) * 144 },
    ]),
  );
  const connectionSummaries = summarizeNodeConnections(transfers);
  const lineageEdges = graphEdges(nodes);
  const width = Math.max(...Array.from(points.values(), (p) => p.x)) + 248;
  const height = Math.max(...Array.from(points.values(), (p) => p.y)) + 128;

  const activeConnectSource = connectSourceKey ? nodeByKey.get(connectSourceKey) : undefined;
  const effectiveConnectMode = canConnect && connectMode;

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
      <div className="flex flex-wrap items-center gap-1 border-b bg-background/80 px-2 py-1">
        <Button size="sm" variant="ghost" onClick={() => setList(!list)}>
          {list ? gt`Session graph` : gt`List`}
        </Button>
        {canConnect && (
          <Button
            size="sm"
            variant={effectiveConnectMode ? "default" : "ghost"}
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
            {effectiveConnectMode ? gt`Cancel connect` : gt`Connect`}
          </Button>
        )}
        {effectiveConnectMode && (
          <span role="status" className="px-2 text-xs text-primary">
            {activeConnectSource
              ? gt`Select target session in the same project`
              : gt`Select source session`}
          </span>
        )}
        {!list && (
          <>
            <span className="sr-only">{gt`Move threads with Shift and the arrow keys.`}</span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={gt`Zoom out`}
              disabled={zoom <= 40}
              onClick={() => setZoom(zoom - 20)}
            >
              −
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setZoom(100)}>
              <span className="tabular-nums">{zoom}%</span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={gt`Zoom in`}
              disabled={zoom >= 180}
              onClick={() => setZoom(zoom + 20)}
            >
              +
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!previous}
              onClick={() => {
                if (previous) updateLayout(previous);
                setPrevious(null);
              }}
            >{gt`Undo`}</Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!layout.size}
              onClick={() => {
                setPrevious(layout);
                updateLayout(new Map());
              }}
            >{gt`Reset layout`}</Button>
            <div className="ms-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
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
                    strokeDasharray="5 3"
                    strokeWidth={1.5}
                  />
                </svg>
                {gt`Context transfer`}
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
            </div>
          </>
        )}
      </div>
      <div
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
              {transfers.map((edge) => {
                const a = points.get(edge.from);
                const b = points.get(edge.to);
                if (!a || !b) return null;
                const visual = originVisual(edge.origin);
                const reverse = transfers.some(
                  (other) => other.from === edge.to && other.to === edge.from,
                );
                const reverseShift = reverse ? (edge.from < edge.to ? -8 : 8) : 0;
                const shift = visual.offset + reverseShift;
                const extraRight = reverse ? (edge.from < edge.to ? 0 : 8) : 0;
                const { d } = computeEdgeGeometry(a, b, shift, extraRight);
                return (
                  <path
                    key={JSON.stringify([edge.origin, edge.from, edge.to])}
                    className={visual.colorClass}
                    strokeDasharray={visual.dashArray}
                    d={d}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.75}
                  />
                );
              })}
            </svg>
          )}
          {!list &&
            transfers.map((edge) => {
              const a = points.get(edge.from);
              const b = points.get(edge.to);
              if (!a || !b) return null;
              const visual = originVisual(edge.origin);
              const reverse = transfers.some(
                (other) => other.from === edge.to && other.to === edge.from,
              );
              const reverseShift = reverse ? (edge.from < edge.to ? -8 : 8) : 0;
              const shift = visual.offset + reverseShift;
              const extraRight = reverse ? (edge.from < edge.to ? 0 : 8) : 0;
              const { labelX, labelY } = computeEdgeGeometry(a, b, shift, extraRight);
              const fromTitle = nodeByKey.get(edge.from)?.thread.title ?? edge.from;
              const toTitle = nodeByKey.get(edge.to)?.thread.title ?? edge.to;
              const originLabel = originLabels[edge.origin];
              return (
                <Tooltip key={JSON.stringify(["badge", edge.origin, edge.from, edge.to])}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={`${originLabel}: ${fromTitle} → ${toTitle}`}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border px-1.5 py-0.5 text-3xs leading-none font-medium tabular-nums shadow-xs transition-colors ${visual.badgeClass}`}
                        style={{ left: labelX, top: labelY }}
                        onClick={() => onSelectEdge(edge)}
                      >
                        {edge.count}
                      </button>
                    }
                  />
                  <TooltipPopup side="top">
                    {edge.latestSummary
                      ? `${originLabel}: ${fromTitle} → ${toTitle} (${edge.latestSummary})`
                      : `${originLabel}: ${fromTitle} → ${toTitle}`}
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
              effectiveConnectMode &&
              activeConnectSource !== undefined &&
              activeConnectSource.key !== node.key &&
              activeConnectSource.projectKey !== node.projectKey;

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
                canConnect={canConnect}
                statusLabel={labels[status]}
                statusDotClass={statusDotClass}
                connectionSummary={connectionSummaries.get(node.key)}
                onDropSidebarThread={handleSidebarDrop}
                onKeyDown={(event) => {
                  if (list || !point || !event.shiftKey || !event.key.startsWith("Arrow")) return;
                  event.preventDefault();
                  setPrevious(layout);
                  move(
                    node.key,
                    point.x +
                      (event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0),
                    point.y + (event.key === "ArrowUp" ? -16 : event.key === "ArrowDown" ? 16 : 0),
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
              />
            );
          })}
        </div>
      </div>
    </>
  );
}
