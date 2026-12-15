import type { ThreadShell } from "../types";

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
