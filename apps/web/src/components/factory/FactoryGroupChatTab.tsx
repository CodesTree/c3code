import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkshopAgentProfile,
  WorkshopAgentsAction,
  WorkshopFactoryV2Action,
  WorkshopFactoryV2State,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ExternalLinkIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SendIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { AgentModelPicker } from "./AgentModelPicker";
import { OpenedSessionsDropdown } from "./OpenedSessionsDropdown";

export function FactoryGroupChatTab({
  environmentId,
  projectId,
  state,
  busy,
  onFactoryAction,
  onAgentAction,
  onInspectThread,
  onOpenNativeThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly state: WorkshopFactoryV2State;
  readonly busy: boolean;
  readonly onFactoryAction: (action: WorkshopFactoryV2Action) => Promise<boolean>;
  readonly onAgentAction: (action: WorkshopAgentsAction) => Promise<unknown>;
  readonly onInspectThread: (threadId: ThreadId) => void;
  readonly onOpenNativeThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [message, setMessage] = useState("");
  const [targetAgentId, setTargetAgentId] = useState<string>("");
  const [manageRoster, setManageRoster] = useState(false);

  const rosterIds = new Set(state.roster.map((agent) => agent.id));
  const foreman = state.roster.find((agent) => agent.starterKey === "foreman") ?? null;
  const foremanReady =
    foreman !== null && foreman.providerInstanceId !== null && foreman.model !== null;
  const isPaused =
    state.settings.activeExecutionStatus === "paused" ||
    state.settings.activeExecutionStatus === "interrupted";

  const delegateTargets = state.roster.filter(
    (agent) => agent.starterKey !== "foreman" && agent.isActive,
  );

  async function handleSend() {
    const trimmed = message.trim();
    if (!trimmed) return;
    const ok = await onFactoryAction({
      type: "sendGroupMessage",
      projectId,
      content: trimmed,
      targetAgentId: targetAgentId || null,
    });
    if (ok) {
      setMessage("");
    }
  }

  async function handleInlineModelAssign(
    agent: WorkshopAgentProfile,
    next: { readonly providerInstanceId: ProviderInstanceId | null; readonly model: string | null },
  ) {
    await onAgentAction({
      type: "update",
      agentId: agent.id,
      projectId,
      providerInstanceId: next.providerInstanceId,
      model: next.model,
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 border-b bg-card/30 px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium">{gt`Project roster`}</span>
            <Badge size="sm" variant="secondary">
              {state.roster.length === 1
                ? gt`1 agent`
                : gt`${{ count: state.roster.length }} agents`}
            </Badge>
            <Badge
              size="sm"
              variant={
                state.settings.activeExecutionStatus === "running"
                  ? "info"
                  : isPaused
                    ? "warning"
                    : "outline"
              }
            >
              {state.settings.activeExecutionStatus === "running"
                ? gt`Running`
                : state.settings.activeExecutionStatus === "interrupted"
                  ? gt`Interrupted`
                  : state.settings.activeExecutionStatus === "paused"
                    ? gt`Paused`
                    : gt`Idle`}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" variant="outline" onClick={() => setManageRoster((value) => !value)}>
              <UsersIcon />
              {manageRoster ? gt`Done` : gt`Manage roster`}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void onFactoryAction({ type: "syncSessions", projectId })}
            >
              <RefreshCwIcon />
              {gt`Sync`}
            </Button>
            {isPaused ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void onFactoryAction({ type: "resumeExecution", projectId })}
              >
                <PlayIcon />
                {gt`Resume`}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void onFactoryAction({ type: "pauseExecution", projectId })}
              >
                <PauseIcon />
                {gt`Pause`}
              </Button>
            )}
          </div>
        </div>

        {manageRoster && (
          <div className="flex flex-wrap gap-1.5 rounded-md border bg-background p-2">
            {state.availableAgents.map((agent) => {
              const inRoster = rosterIds.has(agent.id);
              const locked = agent.starterKey === "foreman";
              return (
                <Button
                  key={agent.id}
                  size="xs"
                  variant={inRoster ? "secondary" : "outline"}
                  disabled={busy || locked}
                  onClick={() =>
                    void onFactoryAction({
                      type: "setProjectRoster",
                      projectId,
                      agentId: agent.id,
                      member: !inRoster,
                    })
                  }
                >
                  {inRoster ? "- " : "+ "}
                  {agent.name}
                </Button>
              );
            })}
          </div>
        )}

        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {state.roster.map((agent) => {
            const agentSessions = state.sessions.filter((session) => session.agentId === agent.id);
            const unassigned = agent.providerInstanceId === null || agent.model === null;
            return (
              <div
                key={agent.id}
                className="flex flex-col gap-1.5 rounded-md border bg-background px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-xs font-medium">{agent.name}</span>
                  {agent.model ? (
                    <Badge size="sm" variant="outline">
                      {agent.model}
                    </Badge>
                  ) : (
                    <Badge size="sm" variant="warning">
                      {gt`Unassigned`}
                    </Badge>
                  )}
                </div>
                {unassigned && (
                  <AgentModelPicker
                    environmentId={environmentId}
                    providerInstanceId={agent.providerInstanceId}
                    model={agent.model}
                    disabled={busy}
                    onChange={(next) => void handleInlineModelAssign(agent, next)}
                  />
                )}
                <OpenedSessionsDropdown
                  compact
                  sessions={agentSessions}
                  onInspectThread={onInspectThread}
                  onOpenNativeThread={onOpenNativeThread}
                />
              </div>
            );
          })}
        </div>
      </div>

      <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3">
        {state.messages.length === 0 ? (
          <div className="mx-auto my-auto flex max-w-md flex-col items-center gap-1.5 text-center">
            <p className="text-sm font-medium">{gt`Talk to the Foreman to start`}</p>
            <p className="text-xs text-muted-foreground">
              {gt`Describe what you want built. The Foreman evaluates scope, delegates to active project agents in isolated Git worktrees, and distills updates into the Dashboard.`}
            </p>
          </div>
        ) : (
          state.messages.map((entry) => (
            <div
              key={entry.id}
              className={`flex max-w-3xl flex-col gap-1 rounded-lg border px-3 py-2 text-xs ${
                entry.senderKind === "user"
                  ? "ml-auto border-primary/30 bg-primary/5"
                  : entry.senderKind === "system"
                    ? "bg-muted/40 text-muted-foreground"
                    : "bg-card"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{entry.agentName}</span>
                {entry.relatedThreadId && (
                  <div className="flex items-center gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => onInspectThread(entry.relatedThreadId!)}
                    >
                      {gt`Inspect session`}
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Open thread`}
                      onClick={() => onOpenNativeThread(entry.relatedThreadId!)}
                    >
                      <ExternalLinkIcon />
                    </Button>
                  </div>
                )}
              </div>
              <p className="whitespace-pre-wrap leading-relaxed">{entry.content}</p>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-col gap-2 border-t bg-background px-4 py-3">
        {!foremanReady && (
          <p className="text-xs text-warning-foreground">
            {gt`Assign a provider and model to the Foreman above before sending your first goal.`}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-48">
            <Select value={targetAgentId} onValueChange={(value) => setTargetAgentId(value ?? "")}>
              <SelectTrigger size="sm" aria-label={gt`Routing`}>
                <SelectValue>
                  {targetAgentId
                    ? (delegateTargets.find((a) => a.id === targetAgentId)?.name ??
                      gt`Foreman (auto)`)
                    : gt`Foreman (auto)`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">{gt`Foreman (auto)`}</SelectItem>
                {delegateTargets.map((agent) => (
                  <SelectItem key={agent.id} value={agent.id}>
                    {agent.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <span className="text-2xs text-muted-foreground">
            {gt`Turns used: ${{ used: state.settings.agentTurnsUsed }} / ${{ max: state.settings.maxAgentTurns }}`}
          </span>
        </div>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Textarea
              rows={2}
              placeholder={gt`Tell the Foreman what to build or steer running agents...`}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void handleSend();
                }
              }}
            />
          </div>
          <Button
            size="sm"
            disabled={busy || !foremanReady || !message.trim()}
            onClick={() => void handleSend()}
          >
            <SendIcon />
            {gt`Send`}
          </Button>
        </div>
      </div>
    </div>
  );
}
