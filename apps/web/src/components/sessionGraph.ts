import type { WorkshopGraphLinkOrigin } from "@t3tools/contracts";
import type { ThreadShell } from "../types";

export const GRAPH_NODE_WIDTH = 224;
export const GRAPH_NODE_HEIGHT = 96;

export interface GraphTransferEdge {
  readonly from: string;
  readonly to: string;
  readonly origin: WorkshopGraphLinkOrigin;
  readonly count: number;
  readonly latestAt: string;
  readonly latestSummary: string | null;
}

export interface NodeConnectionSummary {
  readonly incomingCount: number;
  readonly outgoingCount: number;
  readonly incomingSources: number;
  readonly outgoingTargets: number;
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
    summary.set(key, {
      incomingCount: inc?.count ?? 0,
      outgoingCount: out?.count ?? 0,
      incomingSources: inc?.peers.size ?? 0,
      outgoingTargets: out?.peers.size ?? 0,
    });
  }
  return summary;
}
