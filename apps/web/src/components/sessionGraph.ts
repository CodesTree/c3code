import type { WorkshopSessionGraphLinkOrigin } from "@t3tools/contracts";
import type { ThreadShell } from "../types";

export const GRAPH_NODE_WIDTH = 224;
export const GRAPH_NODE_HEIGHT = 96;

export interface GraphTransferEdge {
  readonly linkId?: string | null;
  readonly from: string;
  readonly to: string;
  readonly origin: WorkshopSessionGraphLinkOrigin;
  readonly count: number;
  readonly latestAt: string;
  readonly latestSummary: string | null;
}

export interface NodeConnectionSummary {
  readonly incomingCount: number;
  readonly outgoingCount: number;
  readonly incomingSources: number;
  readonly outgoingTargets: number;
  readonly bidirectionalPeers: number;
}

export interface GraphPoint {
  readonly x: number;
  readonly y: number;
}

export interface WireGeometry {
  readonly path: string;
  readonly arrowPath: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export function nodeInputPort(point: GraphPoint): GraphPoint {
  return { x: point.x, y: point.y + GRAPH_NODE_HEIGHT / 2 };
}

export function nodeOutputPort(point: GraphPoint): GraphPoint {
  return { x: point.x + GRAPH_NODE_WIDTH, y: point.y + GRAPH_NODE_HEIGHT / 2 };
}

export function computePreviewWire(
  start: GraphPoint,
  end: GraphPoint,
): { readonly path: string; readonly arrowPath: string } {
  const dx = Math.max(48, Math.min(180, Math.abs(end.x - start.x) * 0.5));
  const c1x = start.x + dx;
  const c1y = start.y;
  const c2x = end.x - dx;
  const c2y = end.y;
  return {
    path: `M ${start.x} ${start.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${end.x} ${end.y}`,
    arrowPath: `M ${end.x - 8} ${end.y - 4.5} L ${end.x} ${end.y} L ${end.x - 8} ${end.y + 4.5}`,
  };
}

export function computeTransferWireGeometry(
  fromPoint: GraphPoint,
  toPoint: GraphPoint,
  options: {
    readonly laneIndex?: number;
    readonly laneCount?: number;
    readonly isBidirectional?: boolean;
  } = {},
): WireGeometry {
  const laneIndex = options.laneIndex ?? 0;
  const laneCount = Math.max(1, options.laneCount ?? 1);
  const isBidirectional = options.isBidirectional ?? false;
  const laneSpread = (laneIndex - (laneCount - 1) / 2) * 18;

  const startX = fromPoint.x + GRAPH_NODE_WIDTH;
  const startY = fromPoint.y + GRAPH_NODE_HEIGHT / 2 + laneSpread * 0.35;
  const endX = toPoint.x;
  const endY = toPoint.y + GRAPH_NODE_HEIGHT / 2 + laneSpread * 0.35;
  const arrowPath = `M ${endX - 8} ${endY - 4.5} L ${endX} ${endY} L ${endX - 8} ${endY + 4.5}`;

  // Forward horizontal flow: smooth n8n-style cubic Bezier from right output port to left input port.
  if (endX >= startX - 16) {
    const dx = Math.max(52, Math.min(180, Math.abs(endX - startX) * 0.48));
    const bow = (isBidirectional ? -16 : 0) + laneSpread;
    const c1x = startX + dx;
    const c1y = startY + bow;
    const c2x = endX - dx;
    const c2y = endY + bow;
    const labelX = 0.125 * startX + 0.375 * c1x + 0.375 * c2x + 0.125 * endX;
    const labelY = 0.125 * startY + 0.375 * c1y + 0.375 * c2y + 0.125 * endY;
    return {
      path: `M ${startX} ${startY} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${endX} ${endY}`,
      arrowPath,
      labelX,
      labelY,
      maxX: Math.max(startX, endX, c1x, c2x) + 16,
      maxY: Math.max(startY, endY, c1y, c2y, labelY) + 20,
    };
  }

  // Loop-back or vertically stacked flow: exit right port, sweep smoothly through the vertical gap or below both cards, enter left input port.
  const hasGapBelowSource = fromPoint.y + GRAPH_NODE_HEIGHT + 28 <= toPoint.y;
  const hasGapAboveSource = toPoint.y + GRAPH_NODE_HEIGHT + 28 <= fromPoint.y;
  let arcY: number;
  if (hasGapBelowSource) {
    arcY =
      (fromPoint.y + GRAPH_NODE_HEIGHT + toPoint.y) / 2 + (isBidirectional ? -10 : 0) + laneSpread;
  } else if (hasGapAboveSource) {
    arcY =
      (toPoint.y + GRAPH_NODE_HEIGHT + fromPoint.y) / 2 + (isBidirectional ? 10 : 0) + laneSpread;
  } else {
    arcY =
      Math.max(fromPoint.y, toPoint.y) +
      GRAPH_NODE_HEIGHT +
      30 +
      (isBidirectional ? 8 : 0) +
      laneIndex * 22;
  }
  const handleOut = startX + 44;
  const handleIn = Math.max(6, endX - 44);
  const path = `M ${startX} ${startY} C ${handleOut} ${startY}, ${handleOut} ${arcY}, ${startX} ${arcY} L ${endX} ${arcY} C ${handleIn} ${arcY}, ${handleIn} ${endY}, ${endX} ${endY}`;
  return {
    path,
    arrowPath,
    labelX: (startX + endX) / 2,
    labelY: arcY,
    maxX: Math.max(startX, endX, handleOut) + 16,
    maxY: Math.max(startY, endY, arcY) + 24,
  };
}

export function findWireConnectTarget(
  sourceKey: string,
  sourceProjectKey: string,
  cursor: GraphPoint,
  nodes: readonly { readonly key: string; readonly projectKey: string }[],
  points: ReadonlyMap<string, GraphPoint>,
  draggedPort: "output" | "input",
): string | null {
  let bestKey: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const node of nodes) {
    if (node.key === sourceKey || node.projectKey !== sourceProjectKey) continue;
    const other = points.get(node.key);
    if (!other) continue;
    const port = draggedPort === "output" ? nodeInputPort(other) : nodeOutputPort(other);
    const portDistance = Math.hypot(cursor.x - port.x, cursor.y - port.y);
    const insideExpandedCard =
      cursor.x >= other.x - 14 &&
      cursor.x <= other.x + GRAPH_NODE_WIDTH + 14 &&
      cursor.y >= other.y - 12 &&
      cursor.y <= other.y + GRAPH_NODE_HEIGHT + 12;
    if (portDistance > 30 && !insideExpandedCard) continue;
    if (portDistance < bestDistance) {
      bestDistance = portDistance;
      bestKey = node.key;
    }
  }
  return bestKey;
}

export function graphKey(environmentId: string, id: string) {
  return JSON.stringify([environmentId, id]);
}

export function graphNodes(
  threads: readonly ThreadShell[],
  projects: ReadonlyMap<string, string>,
  scope: string,
  query: string,
) {
  const search = query.trim().toLowerCase();
  const nodes = [];
  for (const thread of threads) {
    const projectKey = graphKey(thread.environmentId, thread.projectId);
    if (scope && scope !== projectKey) continue;
    const project = projects.get(projectKey);
    if (!project || thread.archivedAt || !thread.title.toLowerCase().includes(search)) continue;
    const parent =
      thread.forkedFrom?.type === "run"
        ? thread.forkedFrom.threadId
        : thread.lineage.parentThreadId;
    nodes.push({
      thread,
      project,
      projectKey,
      key: graphKey(thread.environmentId, thread.id),
      parentKey: parent ? graphKey(thread.environmentId, parent) : null,
    });
  }
  return nodes;
}

export function whiteboardCanvasStyle(zoom = 100) {
  const spacing = (24 * zoom) / 100;
  const radius = Math.max(0.85, (1.25 * zoom) / 100);
  return {
    backgroundAttachment: "local",
    backgroundImage: `radial-gradient(circle, color-mix(in srgb, var(--foreground) 20%, transparent) ${radius}px, transparent ${radius + 0.35}px)`,
    backgroundSize: `${spacing}px ${spacing}px`,
  } as const;
}

export function graphEdges(nodes: ReturnType<typeof graphNodes>) {
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  return nodes.flatMap((node) => {
    const parent = node.parentKey && byKey.get(node.parentKey);
    return parent && parent !== node && parent.projectKey === node.projectKey
      ? [{ from: parent.key, to: node.key }]
      : [];
  });
}

export function findDropConnectTarget(
  draggedKey: string,
  draggedProjectKey: string,
  point: { readonly x: number; readonly y: number },
  nodes: readonly { readonly key: string; readonly projectKey: string }[],
  points: ReadonlyMap<string, { readonly x: number; readonly y: number }>,
): string | null {
  let bestKey: string | null = null;
  let bestArea = 0;
  for (const node of nodes) {
    if (node.key === draggedKey || node.projectKey !== draggedProjectKey) continue;
    const other = points.get(node.key);
    if (!other) continue;
    const overlapX =
      Math.min(point.x + GRAPH_NODE_WIDTH, other.x + GRAPH_NODE_WIDTH) - Math.max(point.x, other.x);
    const overlapY =
      Math.min(point.y + GRAPH_NODE_HEIGHT, other.y + GRAPH_NODE_HEIGHT) -
      Math.max(point.y, other.y);
    if (overlapX < 24 || overlapY < 16) continue;
    const area = overlapX * overlapY;
    if (area > bestArea) {
      bestArea = area;
      bestKey = node.key;
    }
  }
  return bestKey;
}

export function computeEdgeGeometry(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
  shift: number,
  extraRight: number,
) {
  const ax = a.x + GRAPH_NODE_WIDTH / 2;
  const ay = a.y + GRAPH_NODE_HEIGHT / 2;
  const bx = b.x + GRAPH_NODE_WIDTH / 2;
  const by = b.y + GRAPH_NODE_HEIGHT / 2;
  const dx = bx - ax;
  const dy = by - ay;

  const verticalDominant = Math.abs(dy) / GRAPH_NODE_HEIGHT >= Math.abs(dx) / GRAPH_NODE_WIDTH;

  if (verticalDominant) {
    const startX = ax + shift;
    const endX = bx + shift;
    if (dy >= 0) {
      const startY = a.y + GRAPH_NODE_HEIGHT;
      const endY = b.y;
      const gap = Math.abs(endY - startY);
      const midY = (startY + endY) / 2 + (gap > 24 ? shift * 0.5 : 0);
      return {
        d: `M${startX} ${startY} V${midY} H${endX} V${endY} m-5 -6 l5 6 5 -6`,
        labelX: (startX + endX) / 2,
        labelY: midY,
      };
    }
    const startY = a.y;
    const endY = b.y + GRAPH_NODE_HEIGHT;
    const gap = Math.abs(endY - startY);
    const midY = (startY + endY) / 2 + (gap > 24 ? shift * 0.5 : 0);
    return {
      d: `M${startX} ${startY} V${midY} H${endX} V${endY} m-5 6 l5 -6 5 6`,
      labelX: (startX + endX) / 2,
      labelY: midY,
    };
  }

  const startY = ay + shift;
  const endY = by + shift;
  if (dx >= 0) {
    const startX = a.x + GRAPH_NODE_WIDTH;
    const endX = b.x;
    const gap = Math.abs(endX - startX);
    const midX = (startX + endX) / 2 + (gap > 24 ? shift * 0.5 + extraRight : 0);
    return {
      d: `M${startX} ${startY} H${midX} V${endY} H${endX} m-6 -5 l6 5 -6 5`,
      labelX: midX,
      labelY: (startY + endY) / 2,
    };
  }
  const startX = a.x;
  const endX = b.x + GRAPH_NODE_WIDTH;
  const gap = Math.abs(endX - startX);
  const midX = (startX + endX) / 2 + (gap > 24 ? shift * 0.5 - extraRight : 0);
  return {
    d: `M${startX} ${startY} H${midX} V${endY} H${endX} m6 -5 l-6 5 6 5`,
    labelX: midX,
    labelY: (startY + endY) / 2,
  };
}

export function summarizeNodeConnections(
  transfers: readonly GraphTransferEdge[],
): Map<string, NodeConnectionSummary> {
  const incoming = new Map<string, { count: number; peers: Set<string> }>();
  const outgoing = new Map<string, { count: number; peers: Set<string> }>();
  const keys = new Set<string>();
  for (const edge of transfers) {
    keys.add(edge.from);
    keys.add(edge.to);
    const inc = incoming.get(edge.to) ?? { count: 0, peers: new Set<string>() };
    inc.count += edge.count;
    inc.peers.add(edge.from);
    incoming.set(edge.to, inc);

    const out = outgoing.get(edge.from) ?? { count: 0, peers: new Set<string>() };
    out.count += edge.count;
    out.peers.add(edge.to);
    outgoing.set(edge.from, out);
  }
  const summary = new Map<string, NodeConnectionSummary>();
  for (const key of keys) {
    const inc = incoming.get(key);
    const out = outgoing.get(key);
    let bidirectionalPeers = 0;
    if (inc && out) {
      for (const peer of inc.peers) {
        if (out.peers.has(peer)) bidirectionalPeers += 1;
      }
    }
    summary.set(key, {
      incomingCount: inc?.count ?? 0,
      outgoingCount: out?.count ?? 0,
      incomingSources: inc?.peers.size ?? 0,
      outgoingTargets: out?.peers.size ?? 0,
      bidirectionalPeers,
    });
  }
  return summary;
}
