import type {
  ProjectId,
  ThreadId,
  WorkshopAgentSessionKind,
  WorkshopAgentSessionStatus,
  WorkshopFactoryV2Action,
  WorkshopFactoryV2State,
  WorkshopPauseGateKind,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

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

export function FactoryDashboardTab({
  projectId,
  state,
  busy,
  onFactoryAction,
  onInspectThread,
  onOpenNativeThread,
}: {
  readonly projectId: ProjectId;
  readonly state: WorkshopFactoryV2State;
  readonly busy: boolean;
  readonly onFactoryAction: (action: WorkshopFactoryV2Action) => Promise<boolean>;
  readonly onInspectThread: (threadId: ThreadId) => void;
  readonly onOpenNativeThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [settingsSyncKey, setSettingsSyncKey] = useState(
    `${projectId}:${state.settings.updatedAt}`,
  );
  const [capDraft, setCapDraft] = useState(String(state.settings.maxSpendUsd));
  const [turnsDraft, setTurnsDraft] = useState(String(state.settings.maxAgentTurns));
  const [commitDrafts, setCommitDrafts] = useState<Record<string, string>>({});
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  const nextSettingsSyncKey = `${projectId}:${state.settings.updatedAt}`;
  if (settingsSyncKey !== nextSettingsSyncKey) {
    setSettingsSyncKey(nextSettingsSyncKey);
    setCapDraft(String(state.settings.maxSpendUsd));
    setTurnsDraft(String(state.settings.maxAgentTurns));
  }

  const sessionKindLabels: Record<WorkshopAgentSessionKind, string> = {
    direct: gt`1-on-1`,
    tuning: gt`1-on-1`,
    coding: gt`Factory`,
    general_subagent: gt`Sub-agent`,
    review: gt`Review`,
  };

  const gateLabels: Record<WorkshopPauseGateKind, string> = {
    external_action: gt`External action`,
    budget_limit: gt`Budget limit`,
    loop_limit: gt`Loop limit`,
    product_decision: gt`Product decision`,
    recovery: gt`Crash recovery`,
    escalation: gt`Permission escalation`,
  };

  const sessionStatusLabels: Record<WorkshopAgentSessionStatus, string> = {
    running: gt`Running`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    paused: gt`Paused`,
    cancelled: gt`Cancelled`,
  };

  const openGates = state.inbox.filter(
    (item) => item.kind === "pause_gate" && item.status === "open",
  );
  const updates = state.inbox.filter(
    (item) => item.kind !== "pause_gate" || item.status !== "open",
  );
  const totalSpendUsd = state.spend.measuredCostUsd + state.spend.estimatedCostUsd;

  async function handleSaveLimits() {
    const parsedSpend = Number.parseFloat(capDraft);
    const parsedTurns = Number.parseInt(turnsDraft, 10);
    await onFactoryAction({
      type: "updateSettings",
      projectId,
      ...(Number.isFinite(parsedSpend) && parsedSpend >= 0 ? { maxSpendUsd: parsedSpend } : {}),
      ...(Number.isFinite(parsedTurns) && parsedTurns >= 1 && parsedTurns <= 100
        ? { maxAgentTurns: parsedTurns }
        : {}),
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="grid gap-3 lg:grid-cols-3">
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">{gt`Spend & tokens (30d)`}</span>
            <Badge
              size="sm"
              variant={
                state.spend.isOverCap
                  ? "error"
                  : state.spend.pricingStatus === "measured"
                    ? "success"
                    : state.spend.pricingStatus === "estimated"
                      ? "warning"
                      : "secondary"
              }
            >
              {state.spend.pricingStatus === "measured"
                ? gt`Measured`
                : state.spend.pricingStatus === "estimated"
                  ? gt`Estimated`
                  : gt`Unavailable`}
            </Badge>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tabular-nums">${totalSpendUsd.toFixed(2)}</span>
            <span className="text-xs text-muted-foreground">
              {gt`cap $${{ cap: state.spend.capUsd.toFixed(2) }}`}
            </span>
          </div>
          <div className="text-2xs text-muted-foreground">
            {gt`Measured: $${{ measured: state.spend.measuredCostUsd.toFixed(2) }} · Estimated: $${{ estimated: state.spend.estimatedCostUsd.toFixed(2) }}`}
          </div>
          <div className="text-2xs tabular-nums text-muted-foreground">
            {gt`Tokens: ${{ input: state.spend.totalInputTokens.toLocaleString() }} in · ${{ output: state.spend.totalOutputTokens.toLocaleString() }} out`}
          </div>
        </div>

        <div className="flex flex-col gap-2 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">{gt`Safety limits`}</span>
            <Badge
              size="sm"
              variant={
                state.settings.activeExecutionStatus === "running"
                  ? "info"
                  : state.settings.activeExecutionStatus === "idle"
                    ? "outline"
                    : "warning"
              }
            >
              {state.settings.activeExecutionStatus}
            </Badge>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="factory-cap-usd" className="text-2xs text-muted-foreground">
                {gt`Spend cap (USD)`}
              </label>
              <Input
                id="factory-cap-usd"
                size="sm"
                type="number"
                min="0"
                step="1"
                value={capDraft}
                onChange={(event) => setCapDraft(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="factory-max-turns" className="text-2xs text-muted-foreground">
                {gt`Max agent turns`}
              </label>
              <Input
                id="factory-max-turns"
                size="sm"
                type="number"
                min="1"
                max="100"
                value={turnsDraft}
                onChange={(event) => setTurnsDraft(event.target.value)}
              />
            </div>
          </div>
          <div className="flex justify-end">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void handleSaveLimits()}
            >
              {gt`Save limits`}
            </Button>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-lg border p-3">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium">{gt`Active work summary`}</span>
            <p className="text-xs text-muted-foreground">
              {gt`${{ sessions: state.sessions.length }} tracked sessions · ${{ gates: openGates.length }} open pause gates`}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void onFactoryAction({ type: "getState", projectId })}
            >
              <RefreshCwIcon />
              {gt`Sync live status`}
            </Button>
          </div>
        </div>
      </div>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {gt`Distilled inbox`}
          </h2>
          {openGates.length > 0 && (
            <Badge size="sm" variant="warning">
              {openGates.length === 1
                ? gt`1 action required`
                : gt`${{ count: openGates.length }} actions required`}
            </Badge>
          )}
        </div>

        {openGates.map((gate) => (
          <div
            key={gate.id}
            className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium">
                <ShieldAlertIcon className="size-4 text-warning-foreground" />
                <span>{gate.title}</span>
              </div>
              {gate.gateKind && (
                <Badge size="sm" variant="warning">
                  {gateLabels[gate.gateKind]}
                </Badge>
              )}
            </div>
            <p className="text-muted-foreground">{gate.body}</p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-48 flex-1">
                <Input
                  size="sm"
                  placeholder={gt`Optional decision note...`}
                  value={decisionNotes[gate.id] ?? ""}
                  onChange={(event) =>
                    setDecisionNotes((prev) => ({ ...prev, [gate.id]: event.target.value }))
                  }
                />
              </div>
              <Button
                size="xs"
                disabled={busy}
                onClick={() =>
                  void onFactoryAction({
                    type: "resolveInboxItem",
                    projectId,
                    itemId: gate.id,
                    decision: "approved",
                    note: decisionNotes[gate.id] ?? "",
                  })
                }
              >
                <CheckIcon />
                {gt`Approve & resume`}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void onFactoryAction({
                    type: "resolveInboxItem",
                    projectId,
                    itemId: gate.id,
                    decision: "rejected",
                    note: decisionNotes[gate.id] ?? "",
                  })
                }
              >
                <XIcon />
                {gt`Reject`}
              </Button>
            </div>
          </div>
        ))}

        {updates.length === 0 && openGates.length === 0 ? (
          <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
            {gt`No distilled updates yet. Start a goal in Group Chat to see Foreman takeaways and sub-agent outputs here.`}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {updates.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-1 rounded-lg border bg-card/50 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{item.title}</span>
                    <Badge
                      size="sm"
                      variant={item.kind === "subagent_output" ? "info" : "secondary"}
                    >
                      {item.kind === "subagent_output"
                        ? gt`Sub-agent`
                        : item.kind === "pause_gate"
                          ? gt`Resolved gate`
                          : gt`Takeaway`}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    {item.threadId && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => onInspectThread(item.threadId!)}
                      >
                        {gt`Inspect`}
                      </Button>
                    )}
                    {item.status === "open" && (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Dismiss`}
                        disabled={busy}
                        onClick={() =>
                          void onFactoryAction({
                            type: "resolveInboxItem",
                            projectId,
                            itemId: item.id,
                            decision: "dismissed",
                          })
                        }
                      >
                        <XIcon />
                      </Button>
                    )}
                  </div>
                </div>
                <p className="text-muted-foreground">{item.body}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {gt`Project sessions`}
        </h2>
        {state.sessions.length === 0 ? (
          <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
            {gt`No Factory sessions opened for this project yet.`}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {state.sessions.map((session) => (
              <div
                key={session.id}
                className="flex flex-col gap-2 rounded-lg border bg-card/40 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className="truncate font-medium hover:underline"
                      onClick={() => onInspectThread(session.threadId)}
                    >
                      {session.title}
                    </button>
                    <Badge size="sm" variant="outline">
                      {session.agentName}
                    </Badge>
                    <Badge size="sm" variant="secondary">
                      {sessionKindLabels[session.kind]}
                    </Badge>
                    <Badge size="sm" variant={sessionStatusVariant(session.status)}>
                      {sessionStatusLabels[session.status]}
                    </Badge>
                  </div>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => onOpenNativeThread(session.threadId)}
                  >
                    {gt`Open thread`}
                    <ExternalLinkIcon />
                  </Button>
                </div>
                {session.branch && (
                  <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                    <GitBranchIcon className="size-3 shrink-0" />
                    <span className="font-mono">{session.branch}</span>
                  </div>
                )}
                {session.summary && <p className="text-muted-foreground">{session.summary}</p>}
                {session.worktreePath && session.branch && (
                  <div className="flex flex-wrap items-center gap-1.5 border-t pt-2">
                    <div className="min-w-48 flex-1">
                      <Input
                        size="sm"
                        placeholder={gt`Local commit message for isolated branch...`}
                        value={commitDrafts[session.id] ?? `feat: ${session.title.slice(0, 60)}`}
                        onChange={(event) =>
                          setCommitDrafts((prev) => ({ ...prev, [session.id]: event.target.value }))
                        }
                      />
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void onFactoryAction({
                          type: "commitWorktree",
                          projectId,
                          sessionId: session.id,
                          commitMessage: (
                            commitDrafts[session.id] ?? `feat: ${session.title.slice(0, 60)}`
                          ).trim(),
                        })
                      }
                    >
                      <GitCommitHorizontalIcon />
                      {gt`Commit locally`}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
