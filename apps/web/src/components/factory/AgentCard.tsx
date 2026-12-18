import type {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  WorkshopAgentProfile,
  WorkshopAgentSessionKind,
  WorkshopAgentSessionRecord,
  WorkshopAgentSessionStatus,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { AGENT_COLOR_DOT_CLASS } from "./agentColors";
import { AgentModelPicker } from "./AgentModelPicker";

function sessionStatusVariant(
  status: WorkshopAgentSessionStatus,
): "info" | "success" | "error" | "warning" | "secondary" {
  switch (status) {
    case "running":
      return "info";
    case "completed":
      return "success";
    case "failed":
      return "error";
    case "paused":
      return "warning";
    case "cancelled":
      return "secondary";
  }
}

export function AgentCard({
  environmentId,
  agent,
  sessions,
  selected = false,
  busy = false,
  showInlineModelPrompt = false,
  onSelect,
  onModelChange,
  onStartDirectChat,
  onInspectThread,
  onOpenNativeThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: WorkshopAgentProfile;
  readonly sessions: readonly WorkshopAgentSessionRecord[];
  readonly selected?: boolean;
  readonly busy?: boolean;
  readonly showInlineModelPrompt?: boolean;
  readonly onSelect?: () => void;
  readonly onModelChange?: (next: {
    readonly providerInstanceId: ProviderInstanceId | null;
    readonly model: string | null;
  }) => void;
  readonly onStartDirectChat?: () => void;
  readonly onInspectThread: (threadId: ThreadId) => void;
  readonly onOpenNativeThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);

  const statusLabels: Record<WorkshopAgentSessionStatus, string> = {
    running: gt`Running`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    paused: gt`Paused`,
    cancelled: gt`Cancelled`,
  };

  const kindLabels: Record<WorkshopAgentSessionKind, string> = {
    direct: gt`1-on-1`,
    tuning: gt`1-on-1`,
    coding: gt`Factory`,
    general_subagent: gt`Sub-agent`,
    review: gt`Review`,
  };

  const unassigned = agent.providerInstanceId === null || agent.model === null;
  const initial = (agent.name.trim()[0] ?? "A").toUpperCase();

  return (
    <div
      className={`flex flex-col rounded-lg border transition-colors ${
        selected
          ? "border-primary bg-accent/35"
          : "border-border/70 bg-background hover:bg-accent/20"
      }`}
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-2 px-2.5 py-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            onClick={() => {
              if (onSelect) {
                onSelect();
              } else {
                setOpen((prev) => !prev);
              }
            }}
          >
            <span
              aria-hidden="true"
              className={`flex size-6 shrink-0 items-center justify-center rounded-full text-2xs font-semibold ${AGENT_COLOR_DOT_CLASS[agent.color]}`}
            >
              {initial}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-xs font-medium">{agent.name}</span>
                {!agent.isActive && (
                  <Badge size="sm" variant="secondary">
                    {gt`Off`}
                  </Badge>
                )}
              </span>
              <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span className="truncate font-mono">{`&${agent.slug}`}</span>
                <span>·</span>
                <span>
                  {sessions.length === 1
                    ? gt`1 session`
                    : gt`${{ count: sessions.length }} sessions`}
                </span>
              </span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {agent.model ? (
              <Badge size="sm" variant="outline">
                {agent.model}
              </Badge>
            ) : (
              <Badge size="sm" variant="warning">
                {gt`Pick model`}
              </Badge>
            )}
            <CollapsibleTrigger
              aria-label={
                open
                  ? gt`Collapse sessions for ${{ name: agent.name }}`
                  : gt`Expand sessions for ${{ name: agent.name }}`
              }
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {open ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
            </CollapsibleTrigger>
          </div>
        </div>

        {showInlineModelPrompt && unassigned && onModelChange && (
          <div className="border-t px-2.5 py-2">
            <AgentModelPicker
              environmentId={environmentId}
              providerInstanceId={agent.providerInstanceId}
              model={agent.model}
              disabled={busy}
              onChange={onModelChange}
            />
          </div>
        )}

        <CollapsiblePanel>
          <div className="flex flex-col gap-1.5 border-t px-2.5 py-2">
            {onStartDirectChat && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-2xs font-medium text-muted-foreground">
                  {gt`Opened sessions`}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy || unassigned}
                  onClick={onStartDirectChat}
                >
                  <MessageSquarePlusIcon />
                  {gt`Chat`}
                </Button>
              </div>
            )}

            {sessions.length === 0 ? (
              <p className="py-1 text-2xs text-muted-foreground">
                {gt`No sessions opened by this agent yet.`}
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {sessions.map((session) => (
                  <div
                    key={session.id}
                    className="flex flex-col gap-1 rounded-md border bg-card/50 p-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
                        onClick={() => onInspectThread(session.threadId)}
                      >
                        {session.title}
                      </button>
                      <div className="flex items-center gap-1">
                        <Badge size="sm" variant="outline">
                          {kindLabels[session.kind]}
                        </Badge>
                        <Badge size="sm" variant={sessionStatusVariant(session.status)}>
                          {statusLabels[session.status]}
                        </Badge>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Open thread`}
                          onClick={() => onOpenNativeThread(session.threadId)}
                        >
                          <ExternalLinkIcon />
                        </Button>
                      </div>
                    </div>
                    {session.branch && (
                      <div className="flex items-center gap-1 text-2xs text-muted-foreground">
                        <GitBranchIcon className="size-3 shrink-0" />
                        <span className="truncate font-mono">{session.branch}</span>
                      </div>
                    )}
                    {session.summary && (
                      <p className="line-clamp-2 text-2xs text-muted-foreground">
                        {session.summary}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
