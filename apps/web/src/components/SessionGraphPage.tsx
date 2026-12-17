import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId, WorkshopPendingReview } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { WorkshopGlobalKnowledge } from "./WorkshopGlobalKnowledge";
import { WorkshopInbox } from "./WorkshopInbox";
import { useClientSettings } from "../hooks/useSettings";
import { isElectron } from "~/env";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { GraphCanvas } from "./GraphCanvas";
import {
  graphKey,
  graphNodes,
  whiteboardCanvasStyle,
  type GraphTransferEdge,
} from "./sessionGraph";
import { Button } from "./ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "./ui/select";
import { SidebarInset, SidebarTrigger } from "./ui/sidebar";
import WorkflowThreadPane from "./workflows/WorkflowThreadPane";

const pageSize = 60;

export default function SessionGraphPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const connectedIds = useConnectedEnvironmentIds();
  const connected = new Set(connectedIds);
  const projectList = useProjects().filter((project) => connected.has(project.environmentId));
  const projects = new Map(
    projectList.map((project) => [
      graphKey(project.environmentId, project.id),
      connected.size > 1 ? `${project.title} · ${project.environmentId}` : project.title,
    ]),
  );
  const projectRefs = new Map(
    projectList.map((project) => [
      graphKey(project.environmentId, project.id),
      { environmentId: project.environmentId, projectId: project.id },
    ]),
  );
  const [scope, setScope] = useState("");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<{
    key: string;
    review?: { id: string };
    connect?: { targetId: ThreadId; nonce: number };
    focusPeer?: { peerId: ThreadId; nonce: number };
  } | null>(null);
  const selected = selection?.key ?? null;
  const [intentNonce, setIntentNonce] = useState(0);

  const [revision, setRevision] = useState(0);
  const [overview, setOverview] = useState<{
    key: string;
    links: GraphTransferEdge[];
    pending: { environmentId: EnvironmentId; item: WorkshopPendingReview }[];
  } | null>(null);
  const [page, setPage] = useState(0);
  const threads = useVisibleThreadShells();
  const inbox = useClientSettings((settings) => settings.workshopInboxEnabled);
  const loadTransferOverview = useAtomCommand(serverEnvironment.workshopTransfer, {
    reportFailure: false,
  });
  const scopedProject = scope ? projectRefs.get(scope) : undefined;
  const scopedEnvId = scopedProject?.environmentId ?? null;
  const scopedProjectId = scopedProject?.projectId ?? null;
  const knowledgeEnvId = scopedEnvId ?? connectedIds[0] ?? null;
  async function fetchOverviewData(
    targets: readonly { environmentId: EnvironmentId; projectId: ProjectId | null }[],
  ) {
    const links = new Map<string, GraphTransferEdge>();
    const pending: { environmentId: EnvironmentId; item: WorkshopPendingReview }[] = [];
    await Promise.all(
      targets.map(async ({ environmentId, projectId }) => {
        const result = await loadTransferOverview({
          environmentId,
          input: { action: { type: "overview", projectId } },
        });
        if (result._tag !== "Success") return;
        for (const link of result.value.links) {
          const from = graphKey(environmentId, link.source);
          const to = graphKey(environmentId, link.target);
          links.set(JSON.stringify([link.origin, from, to]), {
            from,
            to,
            origin: link.origin,
            count: link.count,
            latestAt: link.latestAt,
            latestSummary: link.latestSummary,
          });
        }
        for (const item of result.value.pending) {
          pending.push({ environmentId, item });
        }
      }),
    );
    return { links: [...links.values()], pending };
  }
  const nodes = graphNodes(threads, projects, scope, query);
  const last = Math.max(0, Math.ceil(nodes.length / pageSize) - 1);
  const current = Math.min(page, last);
  const visible = nodes.slice(current * pageSize, (current + 1) * pageSize);
  const active = visible.find((node) => node.key === selected);
  if (selected !== null && !active) setSelection(null);
  const ref = active && scopeThreadRef(active.thread.environmentId, active.thread.id);
  const scopeNodes = query ? graphNodes(threads, projects, scope, "") : nodes;
  const sources = new Map(scopeNodes.map((node, index) => [node.key, { node, index }]));
  const overviewTargets: readonly { environmentId: EnvironmentId; projectId: ProjectId | null }[] =
    scopedEnvId && scopedProjectId
      ? [{ environmentId: scopedEnvId, projectId: scopedProjectId }]
      : connectedIds.map((environmentId) => ({ environmentId, projectId: null }));
  const threadActivityKey = JSON.stringify(
    scopeNodes.map((node) => [
      node.key,
      node.thread.latestRun?.runId ?? null,
      node.thread.latestRun?.status ?? null,
      node.thread.latestRun?.assistantMessageId ?? null,
    ]),
  );
  const overviewKey =
    inbox && overviewTargets.length
      ? JSON.stringify([overviewTargets, revision, threadActivityKey])
      : null;
  const loadOverview = useEffectEvent(() => fetchOverviewData(overviewTargets));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load persisted graph links and interrupted pending reviews from the host server.
  useEffect(() => {
    if (!overviewKey) return;
    let active = true;
    void loadOverview().then((next) => {
      if (active) setOverview({ ...next, key: overviewKey });
    });
    return () => {
      active = false;
    };
  }, [overviewKey]);
  const reviews = (overview?.key === overviewKey ? overview.pending : []).flatMap(
    ({ environmentId, item }) => {
      const source = sources.get(graphKey(environmentId, item.source));
      return source && source.node.thread.projectId === item.projectId ? [{ ...source, item }] : [];
    },
  );
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">{gt`Session graph`}</h1>
        <span className="text-xs tabular-nums text-muted-foreground">
          {nodes.length === 1 ? gt`1 session` : gt`${nodes.length} sessions`}
        </span>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1">
        <div
          className={
            active ? "hidden min-w-0 flex-1 flex-col lg:flex" : "flex min-w-0 flex-1 flex-col"
          }
        >
          <WorkshopGlobalKnowledge
            key={knowledgeEnvId ?? "none"}
            environmentId={knowledgeEnvId}
            enabled={inbox}
          >
            <Select
              value={scope}
              onValueChange={(value) => {
                if (value === null) return;
                setScope(value);
                setPage(0);
                setSelection(null);
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-52" aria-label={gt`Project`}>
                <SelectValue>
                  {scope ? (projects.get(scope) ?? gt`Unavailable`) : gt`All projects`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">{gt`All projects`}</SelectItem>
                {Array.from(projects, ([key, title]) => (
                  <SelectItem key={key} value={key}>
                    {title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <InputGroup className="w-full sm:w-64">
              <InputGroupAddon align="inline-start">
                <SearchIcon className="text-muted-foreground" />
              </InputGroupAddon>
              <InputGroupInput
                size="sm"
                type="search"
                aria-label={gt`Search threads`}
                placeholder={gt`Search threads`}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                  setSelection(null);
                }}
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Clear search`}
                    onClick={() => {
                      setQuery("");
                      setPage(0);
                      setSelection(null);
                    }}
                  >
                    <XIcon />
                  </Button>
                </InputGroupAddon>
              )}
            </InputGroup>
            {!inbox && (
              <span className="text-xs text-muted-foreground">
                {gt`Enable Context inbox in Labs to connect sessions and inspect shared context.`}
              </span>
            )}
            {last > 0 && (
              <div className="flex items-center gap-1" role="group" aria-label={gt`Pagination`}>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Previous page`}
                  disabled={!current}
                  onClick={() => {
                    setPage(current - 1);
                    setSelection(null);
                  }}
                >
                  <ChevronLeftIcon />
                </Button>
                <span className="px-1 text-xs tabular-nums text-muted-foreground">
                  {current + 1} / {last + 1}
                </span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Next page`}
                  disabled={current === last}
                  onClick={() => {
                    setPage(current + 1);
                    setSelection(null);
                  }}
                >
                  <ChevronRightIcon />
                </Button>
              </div>
            )}
          </WorkshopGlobalKnowledge>
          {inbox && reviews.length > 0 && (
            <div
              role="status"
              className="flex max-h-28 flex-wrap items-center gap-2 overflow-y-auto border-b bg-accent/30 px-3 py-1.5 text-xs"
            >
              <span className="font-medium">
                {gt`Pending context reviews`}: {reviews.length}
              </span>
              {reviews.map(({ node, index, item }) => {
                return (
                  <Button
                    key={graphKey(node.thread.environmentId, item.id)}
                    size="sm"
                    variant="outline"
                    className="max-w-full"
                    onClick={() => {
                      setQuery("");
                      setPage(Math.floor(index / pageSize));
                      setSelection({ key: node.key, review: { id: item.id } });
                    }}
                  >
                    <span className="truncate">
                      {gt`Review`}: {node.thread.title} {"\u00b7"} {item.reason}
                    </span>
                  </Button>
                );
              })}
            </div>
          )}
          {visible.length ? (
            <GraphCanvas
              key={scope || "@all"}
              layoutScope={scope || "@all"}
              transfers={overview?.key === overviewKey ? overview.links : []}
              nodes={visible}
              selected={selected}
              canConnect={inbox}
              onSelect={(key) => setSelection({ key })}
              onConnect={(sourceKey, targetKey) => {
                const sourceEntry = sources.get(sourceKey);
                const targetEntry = sources.get(targetKey);
                if (
                  !sourceEntry ||
                  !targetEntry ||
                  sourceEntry.node.projectKey !== targetEntry.node.projectKey
                ) {
                  return;
                }
                const nextNonce = intentNonce + 1;
                setIntentNonce(nextNonce);
                setQuery("");
                setPage(Math.floor(sourceEntry.index / pageSize));
                setSelection({
                  key: sourceEntry.node.key,
                  connect: { targetId: targetEntry.node.thread.id, nonce: nextNonce },
                });
              }}
              onSelectEdge={(edge) => {
                const toEntry = sources.get(edge.to);
                const fromEntry = sources.get(edge.from);
                if (!toEntry) return;
                const nextNonce = intentNonce + 1;
                setIntentNonce(nextNonce);
                setQuery("");
                setPage(Math.floor(toEntry.index / pageSize));
                setSelection({
                  key: toEntry.node.key,
                  ...(fromEntry
                    ? { focusPeer: { peerId: fromEntry.node.thread.id, nonce: nextNonce } }
                    : {}),
                });
              }}
            />
          ) : (
            <div
              className="flex min-h-0 flex-1 items-center justify-center bg-background"
              style={whiteboardCanvasStyle()}
            >
              <p role="status" className="text-sm text-muted-foreground">{gt`No threads found`}</p>
            </div>
          )}
        </div>
        {active && ref && (
          <section className="flex min-w-0 flex-1 flex-col border-l">
            <div className="flex items-center gap-2 border-b p-2">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Close`}
                onClick={() => setSelection(null)}
              >
                <XIcon />
              </Button>
              <span className="flex-1 truncate text-sm font-medium">{active.thread.title}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(ref),
                  })
                }
              >{gt`Open thread`}</Button>
            </div>
            {inbox && (
              <WorkshopInbox
                key={JSON.stringify([active.key, active.projectKey])}
                thread={active.thread}
                threads={threads}
                review={selection?.review}
                connectTarget={selection?.connect}
                focusPeer={selection?.focusPeer}
                onSelectThread={(threadId) => {
                  const targetEntry = sources.get(graphKey(active.thread.environmentId, threadId));
                  if (!targetEntry) return;
                  setQuery("");
                  setPage(Math.floor(targetEntry.index / pageSize));
                  setSelection({ key: targetEntry.node.key });
                }}
                onConnectPair={(sourceThreadId, targetThreadId) => {
                  const sourceEntry = sources.get(
                    graphKey(active.thread.environmentId, sourceThreadId),
                  );
                  const targetEntry = sources.get(
                    graphKey(active.thread.environmentId, targetThreadId),
                  );
                  if (
                    !sourceEntry ||
                    !targetEntry ||
                    sourceEntry.node.projectKey !== targetEntry.node.projectKey
                  ) {
                    return;
                  }
                  const nextNonce = intentNonce + 1;
                  setIntentNonce(nextNonce);
                  setQuery("");
                  setPage(Math.floor(sourceEntry.index / pageSize));
                  setSelection({
                    key: sourceEntry.node.key,
                    connect: { targetId: targetEntry.node.thread.id, nonce: nextNonce },
                  });
                }}
                onRecords={() => setRevision((value) => value + 1)}
              />
            )}
            <WorkflowThreadPane
              key={active.key}
              viaEnvironmentId={ref.environmentId}
              threadRef={ref}
            />
          </section>
        )}
      </div>
    </SidebarInset>
  );
}
