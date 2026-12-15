import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { graphEdges, whiteboardCanvasStyle, type graphNodes } from "./sessionGraph";
import { Button } from "./ui/button";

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

export function GraphCanvas({
  layoutScope,
  nodes,
  transfers,
  selected,
  onSelect,
}: {
  layoutScope: string;
  nodes: ReturnType<typeof graphNodes>;
  transfers: readonly { from: string; to: string }[];
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const gt = useGT();
  const [list, setList] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [panning, setPanning] = useState(false);
  const [layout, setLayout] = useState(() => loadSavedLayout(layoutScope));
  const [previous, setPrevious] = useState<typeof layout | null>(null);
  const pan = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(
    null,
  );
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
  const points = new Map(
    nodes.map(({ key }, i) => [
      key,
      layout.get(key) ?? { x: 24 + (i % 3) * 280, y: 32 + Math.floor(i / 3) * 144 },
    ]),
  );
  const edges = [
    ...graphEdges(nodes).map((edge) => ({ ...edge, context: false })),
    ...transfers.map((edge) => ({ ...edge, context: true })),
  ];
  const width = Math.max(...Array.from(points.values(), (p) => p.x)) + 248;
  const height = Math.max(...Array.from(points.values(), (p) => p.y)) + 128;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b bg-background/80 px-2 py-1">
        <Button size="sm" variant="ghost" onClick={() => setList(!list)}>
          {list ? gt`Session graph` : gt`List`}
        </Button>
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
            <div className="ms-auto flex items-center gap-3 text-xs text-muted-foreground">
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
              {edges.map(({ from, to, context }) => {
                const a = points.get(from);
                const b = points.get(to);
                if (!a || !b) return null;
                const reverse =
                  context && transfers.some((other) => other.from === to && other.to === from);
                const shift = reverse ? (from < to ? -10 : 10) : 0;
                const route =
                  a.y + 120 <= b.y
                    ? `M${a.x + 112 + shift} ${a.y + 96} v16 H${b.x + 112 + shift}`
                    : `M${a.x + 224} ${a.y + 48 + shift} h${12 + (reverse ? (from < to ? 0 : 8) : 0)} V${b.y - 16 + shift} H${b.x + 112 + shift}`;
                return (
                  <path
                    key={JSON.stringify([context, from, to])}
                    className={context ? "text-primary" : undefined}
                    strokeDasharray={context ? "5 3" : undefined}
                    d={`${route} V${b.y} m-5 -6 l5 6 5 -6`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                  />
                );
              })}
            </svg>
          )}
          {nodes.map(({ thread, key, project }) => {
            const point = points.get(key);
            const status = resolveThreadListStatus(thread);
            return (
              <button
                type="button"
                key={key}
                aria-pressed={key === selected}
                className={`flex cursor-pointer flex-col justify-center gap-1 select-none rounded-xl border border-border/80 bg-card/95 px-3 text-start shadow-sm transition-[border-color,background-color,box-shadow] hover:border-primary/70 hover:bg-card focus-visible:ring-2 focus-visible:ring-inset aria-pressed:border-primary aria-pressed:bg-accent/50 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary/40 ${list ? "py-2" : "absolute h-24 w-56"}`}
                style={!list && point ? { left: point.x, top: point.y } : undefined}
                onKeyDown={(event) => {
                  if (list || !point || !event.shiftKey || !event.key.startsWith("Arrow")) return;
                  event.preventDefault();
                  setPrevious(layout);
                  move(
                    key,
                    point.x +
                      (event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0),
                    point.y + (event.key === "ArrowUp" ? -16 : event.key === "ArrowDown" ? 16 : 0),
                  );
                }}
                onPointerDown={(event) => {
                  drag.current = null;
                  if (list || !point || event.button !== 0 || event.pointerType === "touch") return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drag.current = {
                    x: event.clientX,
                    y: event.clientY,
                    left: point.x,
                    top: point.y,
                    moved: false,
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
                  move(key, start.left + (dx * 100) / zoom, start.top + (dy * 100) / zoom);
                }}
                onClick={(event) => {
                  if (!event.detail || !drag.current?.moved) onSelect(key);
                  drag.current = null;
                }}
              >
                <span className="w-full truncate text-xs text-muted-foreground">{project}</span>
                <span
                  className={
                    list
                      ? "w-full text-sm font-medium break-words"
                      : "w-full truncate text-sm font-medium"
                  }
                >
                  {thread.title}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={`size-2 rounded-full ${
                      status === "working" || status === "preparing"
                        ? "bg-primary"
                        : status === "approval" ||
                            status === "input" ||
                            status === "action" ||
                            status === "request"
                          ? "bg-warning"
                          : status === "failed" || status === "limited"
                            ? "bg-destructive"
                            : "bg-muted-foreground/50"
                    }`}
                  />
                  {labels[status]}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
