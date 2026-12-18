import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, WorkshopSessionGraphAgentBadge } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GitBranchIcon,
  SearchIcon,
  UnlinkIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "~/env";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { GraphCanvas } from "./GraphCanvas";
import {
  graphKey,
  graphNodes,
  whiteboardCanvasStyle,
  type GraphTransferEdge,
} from "./sessionGraph";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { SidebarInset, SidebarTrigger } from "./ui/sidebar";
import WorkflowThreadPane from "./workflows/WorkflowThreadPane";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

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
  const [selected, setSelected] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [overview, setOverview] = useState<{
    readonly key: string;
    readonly links: GraphTransferEdge[];
    readonly agentBadges: Map<string, WorkshopSessionGraphAgentBadge>;
  } | null>(null);
  const [page, setPage] = useState(0);

  const threads = useVisibleThreadShells();
  const runGraphCommand = useAtomCommand(serverEnvironment.workshopTransfer, {
    reportFailure: false,
  });

  const scopedProject = scope ? projectRefs.get(scope) : undefined;
  const scopedEnvId = scopedProject?.environmentId ?? null;
  const scopedProjectId = scopedProject?.projectId ?? null;

  async function fetchOverviewData(
    targets: readonly {
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId | null;
    }[],
  ) {
    const links = new Map<string, GraphTransferEdge>();
    const agentBadges = new Map<string, WorkshopSessionGraphAgentBadge>();
    await Promise.all(
      targets.map(async ({ environmentId, projectId }) => {
        const result = await runGraphCommand({
          environmentId,
          input: { action: { type: "overview", projectId } },
        });
        if (result._tag !== "Success") return;
        for (const link of result.value.links) {
          const from = graphKey(environmentId, link.source);
          const to = graphKey(environmentId, link.target);
          links.set(JSON.stringify([link.origin, from, to]), {
            linkId: link.id,
            from,
            to,
            origin: link.origin,
            count: link.count,
            latestAt: link.latestAt,
            latestSummary: link.latestSummary,
          });
        }
        for (const badge of result.value.agentBadges) {
          agentBadges.set(graphKey(environmentId, badge.threadId), badge);
        }
      }),
    );
    return { links: [...links.values()], agentBadges };
  }

  const nodes = graphNodes(threads, projects, scope, query);
  const last = Math.max(0, Math.ceil(nodes.length / pageSize) - 1);
  const current = Math.min(page, last);
  const visible = nodes.slice(current * pageSize, (current + 1) * pageSize);
  const active = visible.find((node) => node.key === opened) ?? null;
  const ref = active && scopeThreadRef(active.thread.environmentId, active.thread.id);
  const scopeNodes = query ? graphNodes(threads, projects, scope, "") : nodes;
  const sources = new Map(scopeNodes.map((node, index) => [node.key, { node, index }]));

  const overviewTargets: readonly {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
  }[] =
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
    overviewTargets.length > 0
      ? JSON.stringify([overviewTargets, revision, threadActivityKey])
      : null;

  const loadOverview = useEffectEvent(() => fetchOverviewData(overviewTargets));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load auto-wired Factory and normal session edges from the host server.
  useEffect(() => {
    if (!overviewKey) return;
    let mounted = true;
    void loadOverview().then((next) => {
      if (mounted) setOverview({ ...next, key: overviewKey });
    });
    return () => {
      mounted = false;
    };
  }, [overviewKey]);

  const activeLinks = overview?.key === overviewKey ? overview.links : [];
  const activeBadges = overview?.key === overviewKey ? overview.agentBadges : new Map();
  const activeBadge = active ? activeBadges.get(active.key) : undefined;
  const activeManualLinks = active
    ? activeLinks.filter(
        (edge) =>
          edge.origin === "manual_link" &&
          edge.linkId &&
          (edge.from === active.key || edge.to === active.key),
      )
    : [];

  async function handleOneStepLink(sourceKey: string, targetKey: string) {
    const sourceEntry = sources.get(sourceKey);
    const targetEntry = sources.get(targetKey);
    if (
      !sourceEntry ||
      !targetEntry ||
      sourceEntry.node.projectKey !== targetEntry.node.projectKey
    ) {
      return;
    }
    const result = await runGraphCommand({
      environmentId: sourceEntry.node.thread.environmentId,
      input: {
        action: {
          type: "link",
          projectId: sourceEntry.node.thread.projectId,
          source: sourceEntry.node.thread.id,
          target: targetEntry.node.thread.id,
        },
      },
    });
    if (result._tag === "Success") {
      setRevision((value) => value + 1);
    }
  }

  async function handleUnlink(edge: GraphTransferEdge) {
    if (edge.origin !== "manual_link" || !edge.linkId) return;
    const nodeEntry = sources.get(edge.from) ?? sources.get(edge.to);
    if (!nodeEntry) return;
    const result = await runGraphCommand({
      environmentId: nodeEntry.node.thread.environmentId,
      input: {
        action: {
          type: "unlink",
          projectId: nodeEntry.node.thread.projectId,
          linkId: edge.linkId,
        },
      },
    });
    if (result._tag === "Success") {
      setRevision((value) => value + 1);
    }
  }

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">{gt`Session graph`}</h1>
        <span className="text-xs tabular-nums text-muted-foreground">
          {nodes.length === 1 ? gt`1 session` : gt`${nodes.length} sessions`}
          {activeLinks.length > 0 && (
            <>
              {" · "}
              {activeLinks.length === 1 ? gt`1 connection` : gt`${activeLinks.length} connections`}
            </>
          )}
        </span>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1">
        <div
          className={
            active ? "hidden min-w-0 flex-1 flex-col lg:flex" : "flex min-w-0 flex-1 flex-col"
          }
        >
          <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
            <div className="w-full sm:w-52">
              <Select
                value={scope}
                onValueChange={(value) => {
                  if (value === null) return;
                  setScope(value);
                  setPage(0);
                  setSelected(null);
                  setOpened(null);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Project`}>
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
            </div>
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
                  setSelected(null);
                  setOpened(null);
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
                      setSelected(null);
                      setOpened(null);
                    }}
                  >
                    <XIcon />
                  </Button>
                </InputGroupAddon>
              )}
            </InputGroup>
            {last > 0 && (
              <div
                className="ms-auto flex items-center gap-1"
                role="group"
                aria-label={gt`Pagination`}
              >
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Previous page`}
                  disabled={!current}
                  onClick={() => {
                    setPage(current - 1);
                    setSelected(null);
                    setOpened(null);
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
                    setSelected(null);
                    setOpened(null);
                  }}
                >
                  <ChevronRightIcon />
                </Button>
              </div>
            )}
          </div>

          {visible.length ? (
            <GraphCanvas
              key={scope || "@all"}
              layoutScope={scope || "@all"}
              transfers={activeLinks}
              agentBadges={activeBadges}
              nodes={visible}
              selected={selected}
              canConnect
              onSelect={(key) => setSelected(key)}
              onOpen={(key) => {
                setSelected(key);
                setOpened(key);
              }}
              onConnect={(sourceKey, targetKey) => {
                void handleOneStepLink(sourceKey, targetKey);
              }}
              onSelectEdge={(edge) => {
                const toEntry = sources.get(edge.to);
                if (!toEntry) return;
                setQuery("");
                setPage(Math.floor(toEntry.index / pageSize));
                setSelected(toEntry.node.key);
              }}
              onRemoveEdge={(edge) => {
                void handleUnlink(edge);
              }}
            />
          ) : (
            <div
              className="flex min-h-0 flex-1 items-center justify-center bg-background"
              style={whiteboardCanvasStyle()}
            >
              <p role="status" className="text-sm text-muted-foreground">
                {gt`No threads found`}
              </p>
            </div>
          )}
        </div>

        {active && ref && (
          <section className="flex min-w-0 flex-1 flex-col border-l">
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Close`}
                onClick={() => setOpened(null)}
              >
                <XIcon />
              </Button>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="truncate text-sm font-medium leading-tight">
                    {active.thread.title}
                  </p>
                  {activeBadge && (
                    <Badge size="sm" variant="info">
                      {activeBadge.agentName}
                    </Badge>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                  <span className="truncate">{active.project}</span>
                  {(activeBadge?.branch ?? active.thread.branch) && (
                    <span className="inline-flex items-center gap-1 font-mono">
                      <GitBranchIcon className="size-3" />
                      {activeBadge?.branch ?? active.thread.branch}
                    </span>
                  )}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(ref),
                  })
                }
              >
                {gt`Open thread`}
                <ArrowUpRightIcon />
              </Button>
            </div>

            {activeManualLinks.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-b bg-muted/20 px-3 py-1.5 text-2xs">
                <span className="font-medium text-muted-foreground">{gt`Manual links:`}</span>
                {activeManualLinks.map((edge) => {
                  const incoming = edge.to === active.key;
                  const peerKey = incoming ? edge.from : edge.to;
                  const peerTitle = sources.get(peerKey)?.node.thread.title ?? peerKey;
                  return (
                    <Button
                      key={edge.linkId}
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        void handleUnlink(edge);
                      }}
                    >
                      <UnlinkIcon />
                      {incoming ? `← ${peerTitle}` : `→ ${peerTitle}`}
                    </Button>
                  );
                })}
              </div>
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
