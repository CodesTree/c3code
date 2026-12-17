import type {
  ThreadId,
  WorkshopAgentSessionRecord,
  WorkshopAgentSessionStatus,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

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

export function OpenedSessionsDropdown({
  sessions,
  onInspectThread,
  onOpenNativeThread,
  compact = false,
}: {
  readonly sessions: readonly WorkshopAgentSessionRecord[];
  readonly onInspectThread: (threadId: ThreadId) => void;
  readonly onOpenNativeThread: (threadId: ThreadId) => void;
  readonly compact?: boolean;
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

  if (sessions.length === 0) {
    return (
      <span className="text-xs text-muted-foreground">
        {compact ? gt`0 sessions` : gt`No opened sessions yet`}
      </span>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
        {open ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
        <span>
          {sessions.length === 1
            ? gt`1 opened session`
            : gt`${{ count: sessions.length }} opened sessions`}
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="mt-2 flex flex-col gap-1.5 border-l pl-2.5">
          {sessions.map((session) => (
            <div
              key={session.id}
              className="flex flex-col gap-1 rounded-md border bg-card/50 p-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
                  onClick={() => onInspectThread(session.threadId)}
                >
                  {session.title}
                </button>
                <div className="flex items-center gap-1">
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
                <p className="line-clamp-2 text-2xs text-muted-foreground">{session.summary}</p>
              )}
            </div>
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
