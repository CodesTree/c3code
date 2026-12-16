import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  WorkshopFactoryAction,
  WorkshopFactoryRun,
  WorkshopFactoryRunStatus,
  WorkshopFactoryRunSummary,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "~/env";
import { useClientSettings } from "../hooks/useSettings";
import { randomUUID } from "../lib/utils";
import { useProjects } from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { FactoryNewRunForm, type FactoryProjectOption } from "./FactoryNewRunForm";
import { graphKey } from "./sessionGraph";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { SidebarInset, SidebarTrigger } from "./ui/sidebar";
import { Textarea } from "./ui/textarea";
import WorkflowThreadPane from "./workflows/WorkflowThreadPane";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

function statusVariant(
  status: WorkshopFactoryRunStatus,
): "default" | "secondary" | "outline" | "info" | "success" | "warning" | "error" {
  switch (status) {
    case "interviewing":
    case "running":
      return "info";
    case "awaiting_approval":
    case "paused":
    case "interrupted":
      return "warning";
    case "blocked":
      return "error";
    case "verified":
    case "delivered":
      return "success";
    case "cancelled":
      return "secondary";
  }
}

export default function FactoryPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const connectedIds = useConnectedEnvironmentIds();
  const connected = new Set(connectedIds);
  const projectList = useProjects().filter((project) => connected.has(project.environmentId));
  const sessionGraphEnabled = useClientSettings(
    (settings) =>
      settings.labsWarningAccepted && settings.workshopEnabled && settings.sessionGraphEnabled,
  );
  const projectOptions: FactoryProjectOption[] = projectList.map((project) => ({
    key: graphKey(project.environmentId, project.id),
    environmentId: project.environmentId,
    projectId: project.id,
    label: connected.size > 1 ? `${project.title} · ${project.environmentId}` : project.title,
  }));
  const projectLabels = new Map(projectOptions.map((option) => [option.key, option.label]));

  const [scope, setScope] = useState("");
  const [creating, setCreating] = useState(false);
  const [runs, setRuns] = useState<
    readonly {
      readonly environmentId: EnvironmentId;
      readonly summary: WorkshopFactoryRunSummary;
    }[]
  >([]);
  const [activeEnvId, setActiveEnvId] = useState<EnvironmentId | null>(null);
  const [activeRun, setActiveRun] = useState<WorkshopFactoryRun | null>(null);
  const [reviewToken, setReviewToken] = useState<string | null>(null);
  const [inspectThreadId, setInspectThreadId] = useState<ThreadId | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Interview & run editing form states keyed to activeRun.id
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [draftCriteria, setDraftCriteria] = useState<
    readonly { readonly id: string; readonly text: string; readonly mandatory: boolean }[]
  >([]);
  const [newCriterionText, setNewCriterionText] = useState("");
  const [verificationCmd, setVerificationCmd] = useState("");
  const [approvalNote, setApprovalNote] = useState("");
  const [steerNote, setSteerNote] = useState("");
  const [steerStepId, setSteerStepId] = useState("");
  const [waiverReason, setWaiverReason] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [evidenceDrafts, setEvidenceDrafts] = useState<Record<string, string>>({});

  const primaryEnvId = activeEnvId ?? connectedIds[0] ?? ("" as EnvironmentId);
  const allowed = useAtomValue(serverEnvironment.workshopFactory.permissionAtom(primaryEnvId));
  const sendFactory = useAtomCommand(serverEnvironment.workshopFactory, { reportFailure: false });

  const statusLabels: Record<WorkshopFactoryRunStatus, string> = {
    interviewing: gt`Interviewing`,
    awaiting_approval: gt`Awaiting approval`,
    running: gt`Running`,
    paused: gt`Paused`,
    blocked: gt`Blocked`,
    interrupted: gt`Interrupted`,
    verified: gt`Verified`,
    delivered: gt`Delivered`,
    cancelled: gt`Cancelled`,
  };

  function hydrateDrafts(run: WorkshopFactoryRun) {
    setAnswers(Object.fromEntries(run.questions.map((q) => [q.id, q.answer])));
    setDraftCriteria(run.criteria.map((c) => ({ id: c.id, text: c.text, mandatory: c.mandatory })));
    setVerificationCmd(run.verificationCommand ?? "");
    setCommitMessage(run.delivery.commitMessage ?? `feat(factory): ${run.objective.slice(0, 72)}`);
    setEvidenceDrafts(Object.fromEntries(run.criteria.map((c) => [c.id, c.evidence])));
  }

  async function fetchRunsData() {
    const scopedProject = scope ? projectOptions.find((p) => p.key === scope) : undefined;
    const targets: readonly {
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId | null;
    }[] = scopedProject
      ? [{ environmentId: scopedProject.environmentId, projectId: scopedProject.projectId }]
      : connectedIds.map((environmentId) => ({ environmentId, projectId: null }));

    const merged: {
      readonly environmentId: EnvironmentId;
      readonly summary: WorkshopFactoryRunSummary;
    }[] = [];
    await Promise.all(
      targets.map(async ({ environmentId, projectId }) => {
        const result = await sendFactory({
          environmentId,
          input: { action: { type: "list", projectId } },
        });
        if (result._tag !== "Success") return;
        for (const summary of result.value.runs) {
          merged.push({ environmentId, summary });
        }
      }),
    );
    merged.sort((a, b) => b.summary.updatedAt.localeCompare(a.summary.updatedAt));
    return merged;
  }

  async function refreshList() {
    const next = await fetchRunsData();
    setRuns(next);
  }

  const loadRunsEffect = useEffectEvent(() => fetchRunsData());
  const listKey = connectedIds.length ? JSON.stringify([connectedIds, scope]) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch persisted factory runs from host server when connected environments or project scope change.
  useEffect(() => {
    if (!listKey) return;
    let active = true;
    void loadRunsEffect().then((next) => {
      if (active) setRuns(next);
    });
    return () => {
      active = false;
    };
  }, [listKey]);

  async function dispatch(
    environmentId: EnvironmentId,
    action: WorkshopFactoryAction,
    options?: { readonly keepDrafts?: boolean },
  ) {
    setBusy(true);
    setErrorBanner(null);
    const result = await sendFactory({ environmentId, input: { action } });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorBanner(
        gt`Action rejected by host server. Verify host authorization, review state, verification gates, and resource limits.`,
      );
      return;
    }
    setActiveEnvId(environmentId);
    if (result.value.run) {
      const nextRun = result.value.run;
      setActiveRun(nextRun);
      setReviewToken(result.value.review);
      setCreating(false);
      if (!options?.keepDrafts) {
        hydrateDrafts(nextRun);
      }
    }
    await refreshList();
  }

  const pendingApprovals = activeRun
    ? activeRun.approvals.filter((a) => a.status === "pending")
    : [];
  const pendingDeliveryApproval = pendingApprovals.find((a) => a.kind === "delivery") ?? null;
  const inspectedRef =
    activeEnvId && inspectThreadId ? scopeThreadRef(activeEnvId, inspectThreadId) : null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">{gt`Software factory`}</h1>
        <span className="text-xs text-muted-foreground">{runs.length}</span>
        <div className="ml-auto flex items-center gap-2">
          {sessionGraphEnabled && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void navigate({ to: "/session-graph" })}
            >
              {gt`Session graph`}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={!allowed || projectOptions.length === 0}
            onClick={() => {
              setCreating(true);
              setInspectThreadId(null);
              setErrorBanner(null);
            }}
          >
            {gt`New run`}
          </Button>
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-72 shrink-0 flex-col border-r">
          <div className="border-b p-2">
            <Select
              value={scope}
              onValueChange={(value) => {
                if (value !== null) setScope(value);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Project filter`}>
                <SelectValue>
                  {scope ? (projectLabels.get(scope) ?? gt`Unavailable`) : gt`All projects`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">{gt`All projects`}</SelectItem>
                {projectOptions.map((project) => (
                  <SelectItem key={project.key} value={project.key}>
                    {project.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
            {runs.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground">
                {gt`No factory runs yet. Start a new run to begin a requirements interview.`}
              </p>
            ) : (
              runs.map(({ environmentId, summary }) => {
                const selected = !creating && activeRun?.id === summary.id;
                return (
                  <button
                    key={`${environmentId}:${summary.id}`}
                    type="button"
                    className={`flex flex-col gap-1 rounded-md border p-2 text-left text-xs transition-colors ${
                      selected ? "border-primary bg-accent/50" : "hover:bg-accent/30"
                    }`}
                    onClick={() => {
                      setInspectThreadId(null);
                      void dispatch(environmentId, { type: "get", runId: summary.id });
                    }}
                  >
                    <span className="line-clamp-2 font-medium">{summary.objective}</span>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant={statusVariant(summary.status)} size="sm">
                        {statusLabels[summary.status]}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {summary.complexity}
                      </Badge>
                      {summary.pendingApprovalCount > 0 && (
                        <Badge variant="warning" size="sm">
                          {gt`Approval`}
                        </Badge>
                      )}
                    </div>
                    <span className="truncate text-2xs text-muted-foreground">
                      {summary.providerInstanceId} / {summary.model}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          {!allowed && (
            <div role="alert" className="border-b bg-destructive/10 px-4 py-2 text-xs">
              {gt`Software factory controls require host authorization on this device.`}
            </div>
          )}

          {errorBanner && (
            <div
              role="alert"
              className="flex items-center justify-between border-b bg-destructive/10 px-4 py-2 text-xs"
            >
              <span>{errorBanner}</span>
              <Button size="sm" variant="ghost" onClick={() => setErrorBanner(null)}>
                {gt`Dismiss`}
              </Button>
            </div>
          )}

          {creating || !activeRun ? (
            <FactoryNewRunForm
              projects={projectOptions}
              busy={busy}
              onCancel={activeRun ? () => setCreating(false) : undefined}
              onCreate={(input) => {
                const id = `fac-${randomUUID().slice(0, 12)}`;
                void dispatch(input.environmentId, {
                  type: "create",
                  id,
                  projectId: input.projectId,
                  objective: input.objective,
                  providerInstanceId: input.providerInstanceId,
                  model: input.model,
                  autonomy: input.autonomy,
                  budget: input.budget,
                });
              }}
            />
          ) : (
            <div className="flex min-w-0 flex-1 flex-col gap-4 p-4">
              {/* Run Header & Resource Budget Summary */}
              <section className="flex flex-col gap-3 rounded-md border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={statusVariant(activeRun.status)}>
                        {statusLabels[activeRun.status]}
                      </Badge>
                      <Badge variant="outline">
                        {gt`Complexity`}: {activeRun.complexity.level} ({activeRun.complexity.score}
                        /18)
                      </Badge>
                      <Badge variant="outline">
                        {gt`Autonomy`}: {activeRun.autonomy}
                      </Badge>
                      <Badge variant="secondary">
                        {activeRun.providerInstanceId} / {activeRun.model}
                      </Badge>
                    </div>
                    <h2 className="text-sm font-medium">{activeRun.objective}</h2>
                    <p className="text-xs text-muted-foreground">
                      {activeRun.complexity.rationale}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !activeEnvId}
                      onClick={() =>
                        activeEnvId &&
                        void dispatch(activeEnvId, { type: "syncRun", runId: activeRun.id })
                      }
                    >
                      {gt`Sync status`}
                    </Button>
                    {(activeRun.status === "running" ||
                      activeRun.status === "awaiting_approval") && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || !activeEnvId}
                        onClick={() =>
                          activeEnvId &&
                          void dispatch(activeEnvId, { type: "pause", runId: activeRun.id })
                        }
                      >
                        {gt`Pause`}
                      </Button>
                    )}
                    {(activeRun.status === "paused" || activeRun.status === "blocked") && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || !activeEnvId}
                        onClick={() =>
                          activeEnvId &&
                          void dispatch(activeEnvId, { type: "resume", runId: activeRun.id })
                        }
                      >
                        {gt`Resume`}
                      </Button>
                    )}
                    {activeRun.status !== "delivered" && activeRun.status !== "cancelled" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || !activeEnvId}
                        onClick={() =>
                          activeEnvId &&
                          void dispatch(activeEnvId, { type: "cancel", runId: activeRun.id })
                        }
                      >
                        {gt`Cancel run`}
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 border-t pt-2 text-xs text-muted-foreground sm:grid-cols-4">
                  <span>
                    {gt`Sessions`}: {activeRun.usage.sessionsUsed}/{activeRun.budget.maxSessions}
                  </span>
                  <span>
                    {gt`Steps`}: {activeRun.usage.stepsExecuted}/{activeRun.budget.maxSteps}
                  </span>
                  <span>
                    {gt`Retries`}: {activeRun.usage.retriesUsed}/{activeRun.budget.maxRetries}
                  </span>
                  <span>
                    {gt`Elapsed`}: {Math.floor(activeRun.usage.elapsedMs / 60_000)}/
                    {activeRun.budget.maxDurationMinutes}m
                  </span>
                </div>

                <div className="flex flex-wrap gap-2 text-2xs text-muted-foreground">
                  <span>
                    {gt`Scope`}: {activeRun.complexity.dimensions.scope}/3
                  </span>
                  <span>
                    {gt`Uncertainty`}: {activeRun.complexity.dimensions.uncertainty}/3
                  </span>
                  <span>
                    {gt`Dependencies`}: {activeRun.complexity.dimensions.dependencies}/3
                  </span>
                  <span>
                    {gt`Risk`}: {activeRun.complexity.dimensions.risk}/3
                  </span>
                  <span>
                    {gt`Verification`}: {activeRun.complexity.dimensions.verification}/3
                  </span>
                  <span>
                    {gt`Parallelizability`}: {activeRun.complexity.dimensions.parallelizability}/3
                  </span>
                </div>
              </section>

              {/* Interrupted Recovery Banner (D42) */}
              {activeRun.status === "interrupted" && (
                <section
                  role="status"
                  className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs"
                >
                  <span className="font-medium">
                    {gt`Interrupted run detected after process restart`}
                  </span>
                  <p className="text-muted-foreground">
                    {gt`Execution remains suspended until you reconcile workspace and thread state and explicitly confirm recovery.`}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      disabled={busy || !activeEnvId || !reviewToken}
                      onClick={() =>
                        activeEnvId &&
                        reviewToken &&
                        void dispatch(activeEnvId, {
                          type: "resume",
                          runId: activeRun.id,
                          review: reviewToken,
                        })
                      }
                    >
                      {gt`Confirm recovery`}
                    </Button>
                  </div>
                </section>
              )}

              {/* Pending Consequential Approvals (D19 / D24 / D38) */}
              {pendingApprovals.filter((a) => a.kind !== "recovery").length > 0 && (
                <section className="flex flex-col gap-2 rounded-md border border-primary/40 bg-accent/20 p-3">
                  <h3 className="text-xs font-medium">{gt`Pending owner approval`}</h3>
                  {pendingApprovals
                    .filter((a) => a.kind !== "recovery")
                    .map((approval) => (
                      <div
                        key={approval.id}
                        className="flex flex-col gap-2 rounded-md border bg-background p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{approval.title}</span>
                          <Badge variant="warning" size="sm">
                            {approval.kind}
                          </Badge>
                        </div>
                        <p>{approval.rationale}</p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div>
                            <span className="font-medium text-muted-foreground">
                              {gt`Alternatives`}
                            </span>
                            <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                              {approval.alternatives.map((alt) => (
                                <li key={`${approval.id}-alt-${alt}`}>{alt}</li>
                              ))}
                            </ul>
                          </div>
                          <div>
                            <span className="font-medium text-muted-foreground">{gt`Risks`}</span>
                            <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                              {approval.risks.map((risk) => (
                                <li key={`${approval.id}-risk-${risk}`}>{risk}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
                        <p className="text-muted-foreground">
                          <span className="font-medium">{gt`Expected consequences`}:</span>{" "}
                          {approval.consequences}
                        </p>
                        {approval.kind !== "delivery" && (
                          <>
                            <Input
                              size="sm"
                              placeholder={gt`Optional approval or rejection note`}
                              value={approvalNote}
                              onChange={(event) => setApprovalNote(event.target.value)}
                            />
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                disabled={busy || !activeEnvId || !reviewToken}
                                onClick={() => {
                                  if (!activeEnvId || !reviewToken) return;
                                  void dispatch(activeEnvId, {
                                    type: "approve",
                                    runId: activeRun.id,
                                    approvalId: approval.id,
                                    review: reviewToken,
                                    decision: "approved",
                                    ...(approvalNote.trim() ? { note: approvalNote.trim() } : {}),
                                  });
                                  setApprovalNote("");
                                }}
                              >
                                {gt`Approve`}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy || !activeEnvId || !reviewToken}
                                onClick={() => {
                                  if (!activeEnvId || !reviewToken) return;
                                  void dispatch(activeEnvId, {
                                    type: "approve",
                                    runId: activeRun.id,
                                    approvalId: approval.id,
                                    review: reviewToken,
                                    decision: "rejected",
                                    ...(approvalNote.trim() ? { note: approvalNote.trim() } : {}),
                                  });
                                  setApprovalNote("");
                                }}
                              >
                                {gt`Reject`}
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    ))}
                </section>
              )}

              {/* Section 1: Interview-First Requirements Gathering (D20) */}
              {(activeRun.status === "interviewing" ||
                activeRun.status === "awaiting_approval") && (
                <section className="flex flex-col gap-3 rounded-md border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-medium">{gt`Requirements interview`}</h3>
                    <span className="text-xs text-muted-foreground">
                      {gt`Answer before execution to refine complexity and generate the workflow plan`}
                    </span>
                  </div>

                  {activeRun.questions.map((question) => (
                    <div key={question.id} className="flex flex-col gap-1">
                      <label htmlFor={`q-${question.id}`} className="text-xs font-medium">
                        {question.question}{" "}
                        {question.required && (
                          <span className="text-destructive" aria-hidden="true">
                            *
                          </span>
                        )}
                      </label>
                      <span className="text-2xs text-muted-foreground">{question.hint}</span>
                      <Textarea
                        id={`q-${question.id}`}
                        rows={2}
                        value={answers[question.id] ?? ""}
                        onChange={(event) =>
                          setAnswers((prev) => ({ ...prev, [question.id]: event.target.value }))
                        }
                      />
                    </div>
                  ))}

                  <div className="flex flex-col gap-2 border-t pt-2">
                    <span className="text-xs font-medium">{gt`Acceptance criteria`}</span>
                    {draftCriteria.map((criterion, index) => (
                      <div key={criterion.id} className="flex items-center gap-2 text-xs">
                        <Checkbox
                          checked={criterion.mandatory}
                          aria-label={gt`Mandatory criterion`}
                          onCheckedChange={(checked) =>
                            setDraftCriteria((prev) =>
                              prev.map((item, idx) =>
                                idx === index ? { ...item, mandatory: checked === true } : item,
                              ),
                            )
                          }
                        />
                        <Input
                          size="sm"
                          value={criterion.text}
                          onChange={(event) =>
                            setDraftCriteria((prev) =>
                              prev.map((item, idx) =>
                                idx === index ? { ...item, text: event.target.value } : item,
                              ),
                            )
                          }
                        />
                        {draftCriteria.length > 1 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setDraftCriteria((prev) => prev.filter((_, idx) => idx !== index))
                            }
                          >
                            {gt`Remove`}
                          </Button>
                        )}
                      </div>
                    ))}
                    <div className="flex items-center gap-2">
                      <Input
                        size="sm"
                        placeholder={gt`Add acceptance criterion`}
                        value={newCriterionText}
                        onChange={(event) => setNewCriterionText(event.target.value)}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!newCriterionText.trim()}
                        onClick={() => {
                          const text = newCriterionText.trim();
                          if (!text) return;
                          setDraftCriteria((prev) => [
                            ...prev,
                            {
                              id: `crit-${randomUUID().slice(0, 8)}`,
                              text,
                              mandatory: true,
                            },
                          ]);
                          setNewCriterionText("");
                        }}
                      >
                        {gt`Add`}
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 border-t pt-2">
                    <label htmlFor="factory-verify-cmd" className="text-xs font-medium">
                      {gt`Deterministic verification command (optional)`}
                    </label>
                    <Input
                      id="factory-verify-cmd"
                      size="sm"
                      placeholder={gt`Example: vp test run or npm test`}
                      value={verificationCmd}
                      onChange={(event) => setVerificationCmd(event.target.value)}
                    />
                  </div>

                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      disabled={
                        busy ||
                        !activeEnvId ||
                        activeRun.questions.some(
                          (q) => q.required && !(answers[q.id] ?? "").trim(),
                        ) ||
                        draftCriteria.filter((c) => c.text.trim().length > 0).length === 0
                      }
                      onClick={() => {
                        if (!activeEnvId) return;
                        void dispatch(activeEnvId, {
                          type: "answerInterview",
                          runId: activeRun.id,
                          answers: activeRun.questions.map((q) => ({
                            id: q.id,
                            answer: (answers[q.id] ?? "").trim(),
                          })),
                          criteria: draftCriteria
                            .filter((c) => c.text.trim().length > 0)
                            .map((c) => ({
                              id: c.id,
                              text: c.text.trim(),
                              mandatory: c.mandatory,
                            })),
                          verificationCommand: verificationCmd.trim() || null,
                        });
                      }}
                    >
                      {gt`Build workflow plan`}
                    </Button>
                  </div>
                </section>
              )}

              {/* Section 2: Dynamic Workflow & Agent Allocation (D12 / D13 / D14 / D21) */}
              {activeRun.steps.length > 0 && (
                <section className="flex flex-col gap-3 rounded-md border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-medium">
                      {gt`Workflow plan and agent allocation`}
                    </h3>
                    <span className="text-xs text-muted-foreground">
                      {gt`Planned nodes become live T3 Code sessions only when executed`}
                    </span>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-3">
                    {activeRun.agents.map((agent) => (
                      <div
                        key={agent.role}
                        className="flex flex-col gap-1 rounded-md border bg-muted/20 p-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-medium">{agent.title}</span>
                          <Badge variant="outline" size="sm">
                            {agent.role}
                          </Badge>
                        </div>
                        <p className="text-2xs text-muted-foreground">{agent.rationale}</p>
                        {agent.threadId ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setInspectThreadId(agent.threadId)}
                          >
                            {gt`Inspect session`}
                          </Button>
                        ) : (
                          <span className="text-2xs text-muted-foreground">
                            {gt`Not yet instantiated`}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-col gap-2">
                    {activeRun.steps.map((step) => {
                      const depsReady = step.dependsOn.every((depId) => {
                        const dep = activeRun.steps.find((s) => s.id === depId);
                        return dep && (dep.status === "completed" || dep.status === "skipped");
                      });
                      const canExecute =
                        activeRun.status === "running" &&
                        depsReady &&
                        (step.status === "planned" || step.status === "awaiting_approval");
                      const canRetry =
                        step.status === "failed" &&
                        step.retries < step.maxRetries &&
                        activeRun.usage.retriesUsed < activeRun.budget.maxRetries;

                      return (
                        <div
                          key={step.id}
                          className="flex flex-col gap-1.5 rounded-md border p-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium">{step.title}</span>
                              <Badge variant="outline" size="sm">
                                {step.stage}
                              </Badge>
                              <Badge variant="secondary" size="sm">
                                {step.role}
                              </Badge>
                              <Badge
                                variant={
                                  step.status === "completed"
                                    ? "success"
                                    : step.status === "failed"
                                      ? "error"
                                      : step.status === "running"
                                        ? "info"
                                        : step.status === "awaiting_approval"
                                          ? "warning"
                                          : "outline"
                                }
                                size="sm"
                              >
                                {step.status}
                              </Badge>
                              {step.consequential && (
                                <Badge variant="warning" size="sm">
                                  {gt`Consequential`}
                                </Badge>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              {canExecute && (
                                <Button
                                  size="sm"
                                  disabled={busy || !activeEnvId}
                                  onClick={() =>
                                    activeEnvId &&
                                    void dispatch(activeEnvId, {
                                      type: "executeStep",
                                      runId: activeRun.id,
                                      stepId: step.id,
                                    })
                                  }
                                >
                                  {gt`Run step`}
                                </Button>
                              )}
                              {canRetry && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy || !activeEnvId}
                                  onClick={() =>
                                    activeEnvId &&
                                    void dispatch(activeEnvId, {
                                      type: "retryStep",
                                      runId: activeRun.id,
                                      stepId: step.id,
                                    })
                                  }
                                >
                                  {gt`Retry`} ({step.retries}/{step.maxRetries})
                                </Button>
                              )}
                              {step.threadId && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    setInspectThreadId(
                                      inspectThreadId === step.threadId ? null : step.threadId,
                                    )
                                  }
                                >
                                  {inspectThreadId === step.threadId
                                    ? gt`Hide thread`
                                    : gt`Inspect thread`}
                                </Button>
                              )}
                            </div>
                          </div>

                          {step.dependsOn.length > 0 && (
                            <span className="text-2xs text-muted-foreground">
                              {gt`Depends on`}: {step.dependsOn.join(", ")}
                            </span>
                          )}
                          {step.summary && <p className="text-muted-foreground">{step.summary}</p>}
                          {step.error && <p className="text-destructive">{step.error}</p>}
                        </div>
                      );
                    })}
                  </div>

                  {/* Embedded Native Session View (D05 / D21) */}
                  {inspectedRef && inspectThreadId && (
                    <div className="flex h-96 flex-col overflow-hidden rounded-md border">
                      <div className="flex items-center justify-between border-b px-3 py-1.5 text-xs">
                        <span className="font-medium">
                          {gt`Native session`}: {inspectThreadId}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void navigate({
                                to: "/$environmentId/$threadId",
                                params: buildThreadRouteParams(inspectedRef),
                              })
                            }
                          >
                            {gt`Open thread`}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setInspectThreadId(null)}
                          >
                            {gt`Close`}
                          </Button>
                        </div>
                      </div>
                      <WorkflowThreadPane
                        key={inspectThreadId}
                        viaEnvironmentId={inspectedRef.environmentId}
                        threadRef={inspectedRef}
                      />
                    </div>
                  )}

                  {/* Human Steering (D21) */}
                  {activeRun.status !== "delivered" && activeRun.status !== "cancelled" && (
                    <div className="flex flex-wrap items-center gap-2 border-t pt-2">
                      <Select
                        value={steerStepId}
                        onValueChange={(value) => {
                          if (value !== null) setSteerStepId(value);
                        }}
                      >
                        <SelectTrigger size="sm" className="w-44" aria-label={gt`Target step`}>
                          <SelectValue>
                            {steerStepId
                              ? (activeRun.steps.find((s) => s.id === steerStepId)?.title ??
                                steerStepId)
                              : gt`Entire run`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="">{gt`Entire run`}</SelectItem>
                          {activeRun.steps.map((step) => (
                            <SelectItem key={step.id} value={step.id}>
                              {step.title}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      <div className="min-w-44 flex-1">
                        <Input
                          size="sm"
                          placeholder={gt`Add a steering instruction for the orchestrator or next step`}
                          value={steerNote}
                          onChange={(event) => setSteerNote(event.target.value)}
                        />
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || !activeEnvId || !steerNote.trim()}
                        onClick={() => {
                          if (!activeEnvId || !steerNote.trim()) return;
                          void dispatch(activeEnvId, {
                            type: "steer",
                            runId: activeRun.id,
                            note: steerNote.trim(),
                            stepId: steerStepId || null,
                          });
                          setSteerNote("");
                        }}
                      >
                        {gt`Steer`}
                      </Button>
                    </div>
                  )}
                </section>
              )}

              {/* Section 3: Deterministic Verification & Acceptance Criteria (D17 / D37 / D38) */}
              {activeRun.steps.length > 0 && (
                <section className="flex flex-col gap-3 rounded-md border p-3">
                  <h3 className="text-xs font-medium">
                    {gt`Verification evidence and acceptance criteria`}
                  </h3>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-48 flex-1">
                      <Input
                        size="sm"
                        aria-label={gt`Verification command`}
                        placeholder={gt`Command to run in isolated workspace (e.g., vp test run)`}
                        value={verificationCmd}
                        onChange={(event) => setVerificationCmd(event.target.value)}
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !activeEnvId || !verificationCmd.trim()}
                      onClick={() =>
                        activeEnvId &&
                        void dispatch(
                          activeEnvId,
                          {
                            type: "runVerification",
                            runId: activeRun.id,
                            command: verificationCmd.trim(),
                          },
                          { keepDrafts: true },
                        )
                      }
                    >
                      {gt`Run check`}
                    </Button>
                  </div>

                  {activeRun.verifications.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {activeRun.verifications.map((record) => (
                        <div key={record.id} className="rounded-md border p-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono">{record.command}</span>
                            <Badge variant={record.passed ? "success" : "error"} size="sm">
                              {record.passed
                                ? gt`Passed (exit ${{ code: record.exitCode ?? "?" }})`
                                : gt`Failed (exit ${{ code: record.exitCode ?? "?" }})`}
                            </Badge>
                          </div>
                          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2 font-mono text-2xs">
                            {record.output}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-col gap-2 border-t pt-2">
                    {activeRun.criteria.map((criterion) => (
                      <div
                        key={criterion.id}
                        className="flex flex-col gap-1.5 rounded-md border p-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">{criterion.text}</span>
                          <div className="flex items-center gap-1.5">
                            {criterion.mandatory && (
                              <Badge variant="outline" size="sm">
                                {gt`Mandatory`}
                              </Badge>
                            )}
                            <Badge
                              variant={
                                criterion.status === "satisfied" || criterion.status === "waived"
                                  ? "success"
                                  : criterion.status === "failed"
                                    ? "error"
                                    : "secondary"
                              }
                              size="sm"
                            >
                              {criterion.status}
                            </Badge>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="min-w-48 flex-1">
                            <Input
                              size="sm"
                              placeholder={gt`Record verification evidence`}
                              value={evidenceDrafts[criterion.id] ?? ""}
                              onChange={(event) =>
                                setEvidenceDrafts((prev) => ({
                                  ...prev,
                                  [criterion.id]: event.target.value,
                                }))
                              }
                            />
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || !activeEnvId}
                            onClick={() =>
                              activeEnvId &&
                              void dispatch(activeEnvId, {
                                type: "updateCriterion",
                                runId: activeRun.id,
                                criterionId: criterion.id,
                                status: "satisfied",
                                evidence:
                                  (evidenceDrafts[criterion.id] ?? "").trim() ||
                                  gt`Verified by owner.`,
                              })
                            }
                          >
                            {gt`Mark satisfied`}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || !activeEnvId}
                            onClick={() =>
                              activeEnvId &&
                              void dispatch(activeEnvId, {
                                type: "updateCriterion",
                                runId: activeRun.id,
                                criterionId: criterion.id,
                                status: "failed",
                                evidence:
                                  (evidenceDrafts[criterion.id] ?? "").trim() ||
                                  gt`Marked failed by owner.`,
                              })
                            }
                          >
                            {gt`Mark failed`}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {!activeRun.verificationWaived &&
                    activeRun.status !== "delivered" &&
                    activeRun.status !== "cancelled" && (
                      <div className="flex flex-wrap items-center gap-2 border-t pt-2">
                        <div className="min-w-48 flex-1">
                          <Input
                            size="sm"
                            placeholder={gt`Reason for verification gap waiver if a mandatory check is unavailable`}
                            value={waiverReason}
                            onChange={(event) => setWaiverReason(event.target.value)}
                          />
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || !activeEnvId || !waiverReason.trim()}
                          onClick={() => {
                            if (!activeEnvId || !waiverReason.trim()) return;
                            void dispatch(activeEnvId, {
                              type: "requestWaiver",
                              runId: activeRun.id,
                              reason: waiverReason.trim(),
                            });
                            setWaiverReason("");
                          }}
                        >
                          {gt`Request waiver`}
                        </Button>
                      </div>
                    )}
                </section>
              )}

              {/* Section 4: Verified Local Delivery (D15 / D24 / D43) */}
              {activeRun.steps.length > 0 && (
                <section className="flex flex-col gap-2 rounded-md border p-3 text-xs">
                  <h3 className="font-medium">{gt`Verified local delivery`}</h3>
                  {activeRun.delivery.isGitRepo ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap gap-3 text-muted-foreground">
                        <span>
                          {gt`Isolated branch`}:{" "}
                          <code>{activeRun.delivery.branch ?? gt`Created on first step`}</code>
                        </span>
                        {activeRun.delivery.baseRef && (
                          <span>
                            {gt`Base branch`}: <code>{activeRun.delivery.baseRef}</code>
                          </span>
                        )}
                      </div>
                      {activeRun.delivery.worktreePath && (
                        <span className="truncate text-muted-foreground">
                          {gt`Worktree`}: <code>{activeRun.delivery.worktreePath}</code>
                        </span>
                      )}

                      {activeRun.delivery.commitSha ? (
                        <div className="rounded-md border border-success/40 bg-success/10 p-2">
                          <span className="font-medium">{gt`Local commit created`}:</span>{" "}
                          <code>{activeRun.delivery.commitSha.slice(0, 12)}</code>{" "}
                          <span className="text-muted-foreground">
                            ({gt`Not pushed or merged into your target branch.`})
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="min-w-48 flex-1">
                            <Input
                              size="sm"
                              aria-label={gt`Commit message`}
                              placeholder={gt`Local commit message`}
                              value={commitMessage}
                              onChange={(event) => setCommitMessage(event.target.value)}
                            />
                          </div>
                          {pendingDeliveryApproval ? (
                            <Button
                              size="sm"
                              disabled={
                                busy || !activeEnvId || !reviewToken || !commitMessage.trim()
                              }
                              onClick={() =>
                                activeEnvId &&
                                reviewToken &&
                                void dispatch(activeEnvId, {
                                  type: "deliver",
                                  runId: activeRun.id,
                                  approvalId: pendingDeliveryApproval.id,
                                  review: reviewToken,
                                  commitMessage: commitMessage.trim(),
                                })
                              }
                            >
                              {gt`Approve & commit locally`}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                busy ||
                                !activeEnvId ||
                                !activeRun.delivery.branch ||
                                !commitMessage.trim()
                              }
                              onClick={() =>
                                activeEnvId &&
                                void dispatch(activeEnvId, {
                                  type: "requestDelivery",
                                  runId: activeRun.id,
                                  commitMessage: commitMessage.trim(),
                                })
                              }
                            >
                              {gt`Request local delivery`}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-muted-foreground">
                      {gt`This project is not a Git repository; isolated branch delivery is unavailable.`}
                    </p>
                  )}
                </section>
              )}

              {/* Section 5: Durable Checkpoint Audit Log (D41) */}
              <section className="flex flex-col gap-1.5 rounded-md border p-3 text-xs">
                <h3 className="font-medium">{gt`Checkpoint log`}</h3>
                <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                  {activeRun.events.map((event) => (
                    <div key={event.id} className="flex items-baseline gap-2 text-2xs">
                      <Badge variant="outline" size="sm">
                        {event.kind}
                      </Badge>
                      <span className="flex-1 text-muted-foreground">{event.message}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </main>
      </div>
    </SidebarInset>
  );
}
