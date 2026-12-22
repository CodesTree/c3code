import type {
  ProjectId,
  ThreadId,
  WorkshopAgentSessionKind,
  WorkshopAgentSessionStatus,
  WorkshopFactoryV2Action,
  WorkshopFactoryV2State,
  WorkshopPauseGateKind,
  WorkshopWorkflowStatus,
  WorkshopWorkflowStepStatus,
  WorkshopWorkflowTemplateKey,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  CheckIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  LightbulbIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SquareIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

function workflowStatusVariant(
  status: WorkshopWorkflowStatus | WorkshopWorkflowStepStatus,
): "info" | "success" | "error" | "warning" | "secondary" {
  switch (status) {
    case "running":
      return "info";
    case "completed":
      return "success";
    case "failed":
      return "error";
    case "paused":
    case "interrupted":
      return "warning";
    case "cancelled":
    case "pending":
    case "skipped":
      return "secondary";
  }
}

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
  const [verifyCommandDraft, setVerifyCommandDraft] = useState(state.settings.verifyCommand ?? "");
  const [workflowTemplate, setWorkflowTemplate] =
    useState<WorkshopWorkflowTemplateKey>("feature-delivery");
  const [workflowGoal, setWorkflowGoal] = useState("");
  const [workflowSimplifier, setWorkflowSimplifier] = useState(true);
  const [workflowDistill, setWorkflowDistill] = useState(true);
  const [commitDrafts, setCommitDrafts] = useState<Record<string, string>>({});
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  const nextSettingsSyncKey = `${projectId}:${state.settings.updatedAt}`;
  if (settingsSyncKey !== nextSettingsSyncKey) {
    setSettingsSyncKey(nextSettingsSyncKey);
    setCapDraft(String(state.settings.maxSpendUsd));
    setTurnsDraft(String(state.settings.maxAgentTurns));
    setVerifyCommandDraft(state.settings.verifyCommand ?? "");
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
  const openLearningProposals = state.inbox.filter(
    (item) => item.kind === "learning_proposal" && item.status === "open",
  );
  const updates = state.inbox.filter(
    (item) =>
      (item.kind !== "pause_gate" && item.kind !== "learning_proposal") || item.status !== "open",
  );
  const totalSpendUsd = state.spend.measuredCostUsd + state.spend.estimatedCostUsd;

  const workflowTemplateLabels: Record<WorkshopWorkflowTemplateKey, string> = {
    "feature-delivery": gt`Feature delivery`,
    "bugfix-triage": gt`Bugfix triage`,
    "scheduled-audit": gt`Scheduled audit (read-only)`,
  };

  async function handleStartWorkflow() {
    const trimmed = workflowGoal.trim();
    if (!trimmed) return;
    const ok = await onFactoryAction({
      type: "startWorkflow",
      projectId,
      templateKey: workflowTemplate,
      goal: trimmed,
      enableSimplifierReview: workflowSimplifier,
      enableDistill: workflowDistill,
    });
    if (ok) {
      setWorkflowGoal("");
    }
  }

  async function handleSaveLimits() {
    const parsedSpend = Number.parseFloat(capDraft);
    const parsedTurns = Number.parseInt(turnsDraft, 10);
    const trimmedVerify = verifyCommandDraft.trim();
    await onFactoryAction({
      type: "updateSettings",
      projectId,
      ...(Number.isFinite(parsedSpend) && parsedSpend >= 0 ? { maxSpendUsd: parsedSpend } : {}),
      ...(Number.isFinite(parsedTurns) && parsedTurns >= 1 && parsedTurns <= 100
        ? { maxAgentTurns: parsedTurns }
        : {}),
      verifyCommand: trimmedVerify.length > 0 ? trimmedVerify : null,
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
          <div className="flex flex-col gap-1">
            <label htmlFor="factory-verify-cmd" className="text-2xs text-muted-foreground">
              {gt`Project verify command (user-configured)`}
            </label>
            <Input
              id="factory-verify-cmd"
              size="sm"
              placeholder={gt`e.g. vp test run && vp run check`}
              value={verifyCommandDraft}
              onChange={(event) => setVerifyCommandDraft(event.target.value)}
            />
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
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <WorkflowIcon className="size-3.5" />
            <span>{gt`Workflows`}</span>
          </h2>
          <Badge size="sm" variant="secondary">
            {state.workflows.length}
          </Badge>
        </div>

        <div className="flex flex-col gap-2 rounded-lg border bg-card/40 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <Select
                value={workflowTemplate}
                onValueChange={(value) => {
                  if (
                    value === "feature-delivery" ||
                    value === "bugfix-triage" ||
                    value === "scheduled-audit"
                  ) {
                    setWorkflowTemplate(value);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Workflow template`}>
                  <SelectValue>{workflowTemplateLabels[workflowTemplate]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="feature-delivery">
                    {workflowTemplateLabels["feature-delivery"]}
                  </SelectItem>
                  <SelectItem value="bugfix-triage">
                    {workflowTemplateLabels["bugfix-triage"]}
                  </SelectItem>
                  <SelectItem value="scheduled-audit">
                    {workflowTemplateLabels["scheduled-audit"]}
                  </SelectItem>
                </SelectPopup>
              </Select>
            </div>
            <div className="min-w-60 flex-1">
              <Input
                size="sm"
                placeholder={gt`Describe the goal for this workflow pipeline...`}
                value={workflowGoal}
                onChange={(event) => setWorkflowGoal(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void handleStartWorkflow();
                  }
                }}
              />
            </div>
            <Button
              size="xs"
              disabled={busy || !workflowGoal.trim()}
              onClick={() => void handleStartWorkflow()}
            >
              <PlayIcon />
              {gt`Run workflow`}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-2xs text-muted-foreground">
            {workflowTemplate !== "scheduled-audit" && (
              <label className="inline-flex items-center gap-1.5">
                <Switch
                  size="sm"
                  checked={workflowSimplifier}
                  onCheckedChange={setWorkflowSimplifier}
                />
                <span>{gt`Code Simplifier review`}</span>
              </label>
            )}
            <label className="inline-flex items-center gap-1.5">
              <Switch size="sm" checked={workflowDistill} onCheckedChange={setWorkflowDistill} />
              <span>{gt`Stage learning proposal on completion`}</span>
            </label>
          </div>
        </div>

        {state.workflows.length > 0 && (
          <div className="flex flex-col gap-2">
            {state.workflows.map((wf) => (
              <div
                key={wf.id}
                className="flex flex-col gap-2 rounded-lg border bg-card/40 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{wf.title}</span>
                    <Badge size="sm" variant="outline">
                      {workflowTemplateLabels[wf.templateKey]}
                    </Badge>
                    <Badge size="sm" variant={workflowStatusVariant(wf.status)}>
                      {wf.status}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    {wf.status === "running" && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void onFactoryAction({
                            type: "cancelWorkflow",
                            projectId,
                            workflowRunId: wf.id,
                          })
                        }
                      >
                        <SquareIcon />
                        {gt`Cancel`}
                      </Button>
                    )}
                    {(wf.status === "interrupted" || wf.status === "paused") && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void onFactoryAction({
                            type: "resumeWorkflow",
                            projectId,
                            workflowRunId: wf.id,
                          })
                        }
                      >
                        <RotateCcwIcon />
                        {gt`Resume`}
                      </Button>
                    )}
                  </div>
                </div>
                <p className="text-2xs text-muted-foreground">{wf.goal}</p>
                {wf.steps.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {wf.steps.map((step) => (
                      <div
                        key={step.id}
                        className="flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-2xs"
                      >
                        <span className="font-medium">{step.stepKey}</span>
                        <Badge size="sm" variant={workflowStatusVariant(step.status)}>
                          {step.status}
                        </Badge>
                        {step.branch && (
                          <span className="font-mono text-muted-foreground">{step.branch}</span>
                        )}
                        {step.threadId && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => onInspectThread(step.threadId!)}
                          >
                            {gt`Inspect`}
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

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

        {openLearningProposals.map((item) => {
          const proposal = item.learningProposal;
          const findings = proposal?.securityFindings ?? [];
          return (
            <div
              key={item.id}
              className="flex flex-col gap-2 rounded-lg border border-primary/35 bg-primary/5 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 font-medium">
                  <LightbulbIcon className="size-3.5 text-primary" />
                  <span>{item.title}</span>
                  {proposal && (
                    <Badge size="sm" variant="info">
                      {proposal.target === "skill"
                        ? gt`SKILL.md`
                        : proposal.target === "user"
                          ? gt`USER.md`
                          : gt`MEMORY.md`}
                    </Badge>
                  )}
                </div>
                <Badge size="sm" variant="secondary">
                  {gt`Learning proposal`}
                </Badge>
              </div>
              <p className="whitespace-pre-wrap text-muted-foreground">
                {proposal?.content ?? item.body}
              </p>
              {findings.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1 text-2xs">
                  {findings.map((finding) => (
                    <Badge
                      key={`${finding.severity}:${finding.file}:${finding.message}`}
                      size="sm"
                      variant={finding.severity === "high" ? "error" : "warning"}
                    >
                      {`${finding.severity}: ${finding.message}`}
                    </Badge>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {item.threadId && (
                  <Button size="xs" variant="ghost" onClick={() => onInspectThread(item.threadId!)}>
                    {gt`Inspect`}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="outline"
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
                  {gt`Dismiss`}
                </Button>
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() =>
                    void onFactoryAction({
                      type: "resolveInboxItem",
                      projectId,
                      itemId: item.id,
                      decision: "approved",
                    })
                  }
                >
                  <CheckIcon />
                  {gt`Apply`}
                </Button>
              </div>
            </div>
          );
        })}

        {updates.length === 0 && openGates.length === 0 && openLearningProposals.length === 0 ? (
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
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void onFactoryAction({
                          type: "archiveWorktree",
                          projectId,
                          sessionId: session.id,
                        })
                      }
                    >
                      <ArchiveIcon />
                      {gt`Archive`}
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
