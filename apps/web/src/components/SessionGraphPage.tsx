import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { WorkshopInbox } from "./WorkshopInbox";
import { useClientSettings } from "../hooks/useSettings";
import { isElectron } from "~/env";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { GraphCanvas } from "./GraphCanvas";
import { graphKey, graphNodes, whiteboardCanvasStyle } from "./sessionGraph";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "./ui/select";
import { SidebarInset, SidebarTrigger } from "./ui/sidebar";
import WorkflowThreadPane from "./workflows/WorkflowThreadPane";

const pageSize = 60;

export default function SessionGraphPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const connected = new Set(useConnectedEnvironmentIds());
  const projects = new Map(
    useProjects()
      .filter((project) => connected.has(project.environmentId))
      .map((project) => [
        graphKey(project.environmentId, project.id),
        connected.size > 1 ? `${project.title} · ${project.environmentId}` : project.title,
      ]),
  );
  const [scope, setScope] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<{
    key: string;
    links: { from: string; to: string }[];
  } | null>(null);
  const [page, setPage] = useState(0);
  const threads = useVisibleThreadShells();
  const inbox = useClientSettings((settings) => settings.workshopInboxEnabled);
  const nodes = graphNodes(threads, projects, scope, query);
  const last = Math.max(0, Math.ceil(nodes.length / pageSize) - 1);
  const current = Math.min(page, last);
  const visible = nodes.slice(current * pageSize, (current + 1) * pageSize);
  const active = visible.find((node) => node.key === selected);
  if (transfers && (!inbox || active?.key !== transfers.key)) setTransfers(null);
  if (selected !== null && !active) setSelected(null);
  const ref = active && scopeThreadRef(active.thread.environmentId, active.thread.id);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">{gt`Session graph`}</h1>
        <span className="text-xs text-muted-foreground">{nodes.length}</span>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1">
        <div
          className={
            active ? "hidden min-w-0 flex-1 flex-col lg:flex" : "flex min-w-0 flex-1 flex-col"
          }
        >
          <div className="flex flex-wrap items-center gap-2 border-b p-2">
            <Select
              value={scope}
              onValueChange={(value) => {
                if (value === null) return;
                setScope(value);
                setPage(0);
                setSelected(null);
              }}
            >
              <SelectTrigger size="sm" className="max-w-60" aria-label={gt`Project`}>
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
            <div className="min-w-36 flex-1">
              <Input
                size="sm"
                type="search"
                aria-label={gt`Search threads`}
                placeholder={gt`Search threads`}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                  setSelected(null);
                }}
              />
            </div>
            {last > 0 && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!current}
                  onClick={() => {
                    setPage(current - 1);
                    setSelected(null);
                  }}
                >{gt`Previous`}</Button>
                <span className="text-xs">
                  {current + 1} / {last + 1}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={current === last}
                  onClick={() => {
                    setPage(current + 1);
                    setSelected(null);
                  }}
                >{gt`Next`}</Button>
              </>
            )}
          </div>
          {visible.length ? (
            <GraphCanvas
              transfers={transfers?.links ?? []}
              nodes={visible}
              selected={selected}
              onSelect={setSelected}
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
                size="sm"
                onClick={() => setSelected(null)}
              >{gt`Close`}</Button>
              <span className="flex-1 truncate text-sm">{active.thread.title}</span>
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
                onRecords={(records) => {
                  const links = new Map<string, { from: string; to: string }>();
                  for (const row of records) {
                    if (!row.target || row.status !== "delivered") continue;
                    const from = graphKey(active.thread.environmentId, row.source);
                    const to = graphKey(active.thread.environmentId, row.target);
                    links.set(JSON.stringify([from, to]), { from, to });
                  }
                  setTransfers({ key: active.key, links: [...links.values()] });
                }}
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
