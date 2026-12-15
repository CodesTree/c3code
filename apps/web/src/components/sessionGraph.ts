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

export function graphEdges(nodes: ReturnType<typeof graphNodes>) {
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  return nodes.flatMap((node) => {
    const parent = node.parentKey && byKey.get(node.parentKey);
    return parent && parent !== node && parent.projectKey === node.projectKey
      ? [{ from: parent.key, to: node.key }]
      : [];
  });
}
