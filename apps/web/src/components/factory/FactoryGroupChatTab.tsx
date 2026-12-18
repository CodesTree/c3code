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
import { detectComposerAgentTrigger, replaceTextRange } from "@t3tools/shared/composerTrigger";
import { useGT } from "gt-react";
import {
  ExternalLinkIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SendIcon,
  UsersIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { AGENT_COLOR_DOT_CLASS } from "./agentColors";
import { AgentCard } from "./AgentCard";
import type { AgentActionOutcome } from "./FactoryAgentsTab";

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
  readonly onAgentAction: (action: WorkshopAgentsAction) => Promise<AgentActionOutcome | null>;
  readonly onInspectThread: (threadId: ThreadId) => void;
  readonly onOpenNativeThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [dismissedRange, setDismissedRange] = useState<number | null>(null);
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

  // Inline `&agent` autocomplete trigger for Group Chat composer.
  const activeTokenTrigger = (() => {
    const clamped = Math.max(0, Math.min(message.length, cursorPos));
    let start = clamped - 1;
    while (start >= 0 && !/\s/u.test(message[start] ?? "")) {
      start -= 1;
    }
    const tokenStart = start + 1;
    const token = message.slice(tokenStart, clamped);
    const detected = detectComposerAgentTrigger(token, tokenStart, clamped);
    if (!detected || dismissedRange === detected.rangeStart) return null;
    return detected;
  })();

  const summonCandidates = activeTokenTrigger
    ? state.availableAgents.filter((agent) => {
        if (!agent.isActive) return false;
        const q = activeTokenTrigger.query.trim().toLowerCase();
        if (!q) return true;
        return (
          agent.slug.toLowerCase().includes(q) ||
          agent.name.toLowerCase().includes(q) ||
          agent.roleDescription.toLowerCase().includes(q)
        );
      })
    : [];

  const safeHighlightedIdx =
    summonCandidates.length > 0 ? Math.min(highlightedIdx, summonCandidates.length - 1) : 0;

  function applySummonCandidate(agent: WorkshopAgentProfile) {
    if (!activeTokenTrigger) return;
    const replacement = `&${agent.slug} `;
    const replaced = replaceTextRange(
      message,
      activeTokenTrigger.rangeStart,
      activeTokenTrigger.rangeEnd,
      replacement,
    );
    setMessage(replaced.text);
    setCursorPos(replaced.cursor);
    setDismissedRange(null);
    setHighlightedIdx(0);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.cursor, replaced.cursor);
      }
    });
  }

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
      setCursorPos(0);
      setDismissedRange(null);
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

  async function handleStartDirectChat(agentId: string) {
    const outcome = await onAgentAction({
      type: "openDirectChat",
      agentId,
      projectId,
      startNew: true,
    });
    const threadId = outcome?.directThreadId ?? outcome?.tuningThreadId ?? null;
    if (threadId) {
      onInspectThread(threadId);
    }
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
            return (
              <AgentCard
                key={agent.id}
                environmentId={environmentId}
                agent={agent}
                sessions={agentSessions}
                busy={busy}
                showInlineModelPrompt
                onModelChange={(next) => void handleInlineModelAssign(agent, next)}
                onStartDirectChat={() => void handleStartDirectChat(agent.id)}
                onInspectThread={onInspectThread}
                onOpenNativeThread={onOpenNativeThread}
              />
            );
          })}
        </div>
      </div>

      <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3">
        {state.messages.length === 0 ? (
          <div className="mx-auto my-auto flex max-w-md flex-col items-center gap-1.5 text-center">
            <p className="text-sm font-medium">{gt`Talk to the Foreman to start`}</p>
            <p className="text-xs text-muted-foreground">
              {gt`Describe what you want built or summon any agent with &agent. The Foreman evaluates scope, delegates to active project agents in isolated Git worktrees, and distills updates into the Dashboard.`}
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

      <div className="relative flex flex-col gap-2 border-t bg-background px-4 py-3">
        {activeTokenTrigger && (
          <div
            role="listbox"
            aria-label={gt`Summon agent`}
            className="absolute right-4 bottom-full left-4 z-20 mb-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg"
          >
            {summonCandidates.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-muted-foreground">{gt`No matching agents.`}</p>
            ) : (
              summonCandidates.map((agent, index) => {
                const inRoster = rosterIds.has(agent.id);
                const active = index === safeHighlightedIdx;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${
                      active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"
                    }`}
                    onMouseEnter={() => setHighlightedIdx(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applySummonCandidate(agent)}
                  >
                    <span
                      aria-hidden="true"
                      className={`size-2.5 shrink-0 rounded-full ${AGENT_COLOR_DOT_CLASS[agent.color]}`}
                    />
                    <span className="font-mono font-medium">{`&${agent.slug}`}</span>
                    <span className="truncate font-medium">{agent.name}</span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {agent.roleDescription}
                    </span>
                    {!inRoster && (
                      <Badge size="sm" variant="outline">
                        {gt`Adds to roster`}
                      </Badge>
                    )}
                  </button>
                );
              })
            )}
          </div>
        )}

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
            {gt`Turns used: ${{ used: state.settings.agentTurnsUsed }} / ${{ max: state.settings.maxAgentTurns }} · Type & to summon any agent`}
          </span>
        </div>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Textarea
              ref={textareaRef}
              rows={2}
              placeholder={gt`Tell the Foreman what to build or type &agent to summon a specialist...`}
              value={message}
              onChange={(event) => {
                setMessage(event.target.value);
                setCursorPos(event.target.selectionStart ?? event.target.value.length);
                setDismissedRange(null);
              }}
              onClick={(event) => {
                setCursorPos(event.currentTarget.selectionStart ?? message.length);
              }}
              onKeyUp={(event) => {
                setCursorPos(event.currentTarget.selectionStart ?? message.length);
              }}
              onKeyDown={(event) => {
                if (activeTokenTrigger && summonCandidates.length > 0) {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setHighlightedIdx((prev) => (prev + 1) % summonCandidates.length);
                    return;
                  }
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setHighlightedIdx(
                      (prev) => (prev - 1 + summonCandidates.length) % summonCandidates.length,
                    );
                    return;
                  }
                  if (
                    event.key === "Tab" ||
                    (event.key === "Enter" && !event.metaKey && !event.ctrlKey)
                  ) {
                    event.preventDefault();
                    const picked = summonCandidates[safeHighlightedIdx];
                    if (picked) applySummonCandidate(picked);
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setDismissedRange(activeTokenTrigger.rangeStart);
                    return;
                  }
                }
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
