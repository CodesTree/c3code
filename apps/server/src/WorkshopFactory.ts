import {
  CommandId,
  GitRefName,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  WorkshopFactoryError,
  type WorkshopFactoryApproval,
  type WorkshopFactoryBudget,
  type WorkshopFactoryComplexity,
  type WorkshopFactoryCriterion,
  type WorkshopFactoryEvent,
  type WorkshopFactoryRequest,
  type WorkshopFactoryResult,
  type WorkshopFactoryRun,
  type WorkshopFactoryRunStatus,
  type WorkshopFactoryRunSummary,
  type WorkshopFactoryStep,
  type WorkshopFactoryVerificationRecord,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "./orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import {
  assessComplexity,
  buildInitialCriteria,
  buildInterviewQuestions,
  buildWorkflowPlan,
} from "./workshopFactoryPlan.ts";

const WorkshopFactoryStateSchema = Schema.Struct({
  complexity: Schema.Struct({
    level: Schema.Literals(["simple", "moderate", "complex"]),
    score: Schema.Int,
    dimensions: Schema.Struct({
      scope: Schema.Int,
      uncertainty: Schema.Int,
      dependencies: Schema.Int,
      risk: Schema.Int,
      verification: Schema.Int,
      parallelizability: Schema.Int,
    }),
    rationale: Schema.String,
  }),
  questions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      question: Schema.String,
      hint: Schema.String,
      answer: Schema.String,
      required: Schema.Boolean,
    }),
  ),
  criteria: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      text: Schema.String,
      mandatory: Schema.Boolean,
      status: Schema.Literals(["pending", "satisfied", "failed", "waived"]),
      evidence: Schema.String,
    }),
  ),
  verificationCommand: Schema.NullOr(Schema.String),
  verificationWaived: Schema.Boolean,
  agents: Schema.Array(
    Schema.Struct({
      role: Schema.Literals(["lead", "architect", "implementer", "verifier"]),
      title: Schema.String,
      isolatedSession: Schema.Boolean,
      rationale: Schema.String,
      threadId: Schema.NullOr(ThreadId),
    }),
  ),
  steps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      stage: Schema.Literals([
        "requirements",
        "planning",
        "architecture",
        "implementation",
        "verification",
        "review",
        "delivery",
      ]),
      role: Schema.Literals(["lead", "architect", "implementer", "verifier"]),
      prompt: Schema.String,
      dependsOn: Schema.Array(Schema.String),
      consequential: Schema.Boolean,
      status: Schema.Literals([
        "planned",
        "awaiting_approval",
        "running",
        "completed",
        "failed",
        "skipped",
      ]),
      threadId: Schema.NullOr(ThreadId),
      runId: Schema.NullOr(Schema.String),
      retries: Schema.Int,
      maxRetries: Schema.Int,
      summary: Schema.String,
      error: Schema.NullOr(Schema.String),
      updatedAt: Schema.String,
    }),
  ),
  approvals: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals([
        "plan",
        "consequential_step",
        "verification_waiver",
        "recovery",
        "delivery",
      ]),
      stepId: Schema.NullOr(Schema.String),
      title: Schema.String,
      rationale: Schema.String,
      alternatives: Schema.Array(Schema.String),
      risks: Schema.Array(Schema.String),
      consequences: Schema.String,
      status: Schema.Literals(["pending", "approved", "rejected"]),
      createdAt: Schema.String,
      decidedAt: Schema.NullOr(Schema.String),
    }),
  ),
  verifications: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      command: Schema.String,
      exitCode: Schema.NullOr(Schema.Int),
      passed: Schema.Boolean,
      output: Schema.String,
      ranAt: Schema.String,
      cwd: Schema.String,
    }),
  ),
  budget: Schema.Struct({
    maxSessions: Schema.Int,
    maxSteps: Schema.Int,
    maxRetries: Schema.Int,
    maxDurationMinutes: Schema.Int,
  }),
  usage: Schema.Struct({
    sessionsUsed: Schema.Int,
    stepsExecuted: Schema.Int,
    retriesUsed: Schema.Int,
    elapsedMs: Schema.Int,
  }),
  delivery: Schema.Struct({
    branch: Schema.NullOr(Schema.String),
    worktreePath: Schema.NullOr(Schema.String),
    baseRef: Schema.NullOr(Schema.String),
    isGitRepo: Schema.Boolean,
    commitSha: Schema.NullOr(Schema.String),
    commitMessage: Schema.NullOr(Schema.String),
    deliveredAt: Schema.NullOr(Schema.String),
  }),
});
type StoredState = typeof WorkshopFactoryStateSchema.Type;

const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkshopFactoryStateSchema));
const encodeState = Schema.encodeEffect(Schema.fromJsonString(WorkshopFactoryStateSchema));
const isWorkshopFactoryError = Schema.is(WorkshopFactoryError);

interface RunRow {
  readonly id: string;
  readonly project_id: string;
  readonly objective: string;
  readonly status: WorkshopFactoryRunStatus;
  readonly complexity: WorkshopFactoryComplexity;
  readonly autonomy: WorkshopFactoryRun["autonomy"];
  readonly provider_instance_id: string;
  readonly provider_driver: string;
  readonly model: string;
  readonly state_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

const unavailable = new WorkshopFactoryError({ reason: "unavailable" });
const stale = new WorkshopFactoryError({ reason: "stale" });
const invalidState = new WorkshopFactoryError({ reason: "invalidState" });
const budgetExceeded = new WorkshopFactoryError({ reason: "budgetExceeded" });
const verificationBlocked = new WorkshopFactoryError({ reason: "verificationBlocked" });
const providerMismatch = new WorkshopFactoryError({ reason: "providerMismatch" });
const gitError = new WorkshopFactoryError({ reason: "gitError" });

function sanitizeBranchSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 32);
  return slug || "run";
}

function isVerificationSatisfied(state: StoredState): boolean {
  const allMandatoryMet = state.criteria
    .filter((criterion) => criterion.mandatory)
    .every(
      (criterion) =>
        criterion.status === "satisfied" ||
        (state.verificationWaived && criterion.status === "waived"),
    );
  if (!allMandatoryMet) return false;
  if (state.verificationWaived) return true;
  if (state.verificationCommand) {
    return state.verifications.some((record) => record.passed);
  }
  return true;
}

function allStepsFinished(steps: readonly WorkshopFactoryStep[]): boolean {
  return (
    steps.length > 0 &&
    steps.every((step) => step.status === "completed" || step.status === "skipped")
  );
}

function computeElapsedMs(createdAt: string, nowIso: string): number {
  const start = Date.parse(createdAt);
  const end = Date.parse(nowIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, Math.round(end - start));
}

function toSummary(row: RunRow, state: StoredState): WorkshopFactoryRunSummary {
  return {
    id: row.id,
    projectId: ProjectId.make(row.project_id),
    objective: row.objective,
    status: row.status,
    complexity: row.complexity,
    autonomy: row.autonomy,
    providerInstanceId: ProviderInstanceId.make(row.provider_instance_id),
    providerDriver: ProviderDriverKind.make(row.provider_driver),
    model: row.model,
    pendingApprovalCount: state.approvals.filter((a) => a.status === "pending").length,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRun(
  row: RunRow,
  state: StoredState,
  events: readonly WorkshopFactoryEvent[],
): WorkshopFactoryRun {
  return {
    id: row.id,
    projectId: ProjectId.make(row.project_id),
    objective: row.objective,
    status: row.status,
    autonomy: row.autonomy,
    providerInstanceId: ProviderInstanceId.make(row.provider_instance_id),
    providerDriver: ProviderDriverKind.make(row.provider_driver),
    model: row.model,
    complexity: state.complexity,
    questions: state.questions,
    criteria: state.criteria,
    verificationCommand: state.verificationCommand,
    verificationWaived: state.verificationWaived,
    agents: state.agents,
    steps: state.steps,
    approvals: state.approvals,
    verifications: state.verifications,
    budget: state.budget,
    usage: state.usage,
    delivery: state.delivery,
    events,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const insertEvent = Effect.fn("WorkshopFactory.insertEvent")(function* (
  runId: string,
  kind: string,
  message: string,
  createdAt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const id = yield* random.uuidV4();
  yield* sql`
    INSERT INTO workshop_factory_events(id, run_id, kind, message, created_at)
    VALUES(${id}, ${runId}, ${kind}, ${message.slice(0, 2000)}, ${createdAt})
  `;
});

const listEvents = Effect.fn("WorkshopFactory.listEvents")(function* (runId: string) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<WorkshopFactoryEvent>`
    SELECT id, kind, message, created_at AS createdAt
    FROM workshop_factory_events
    WHERE run_id = ${runId}
    ORDER BY created_at ASC, id ASC
    LIMIT 200
  `;
});

// Application-bound execution (D40/D42): never auto-resume running factory work after restart.
export const reconcileInterruptedOnStartup = Effect.fn(
  "WorkshopFactory.reconcileInterruptedOnStartup",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunRow>`
      SELECT id, project_id, objective, status, complexity, autonomy,
        provider_instance_id, provider_driver, model, state_json, created_at, updated_at
      FROM workshop_factory_runs
      WHERE status = 'running'
    `;
  if (rows.length === 0) return 0;
  const now = DateTime.formatIso(yield* DateTime.now);
  const random = yield* SecureRandom.SecureRandom;
  for (const row of rows) {
    const decoded = yield* decodeState(row.state_json).pipe(Effect.option);
    if (Option.isNone(decoded)) continue;
    const state = decoded.value;
    const hasRecoveryApproval = state.approvals.some(
      (approval) => approval.kind === "recovery" && approval.status === "pending",
    );
    const recoveryApproval: WorkshopFactoryApproval | null = hasRecoveryApproval
      ? null
      : {
          id: `approval-recovery-${(yield* random.uuidV4()).slice(0, 8)}`,
          kind: "recovery",
          stepId: null,
          title: "Confirm recovery of interrupted factory run",
          rationale:
            "The workshop server stopped while this run was active. Execution stays paused until you reconcile thread and workspace state and approve resuming.",
          alternatives: [
            "Keep the run paused and inspect spawned threads directly.",
            "Cancel the run while preserving any isolated worktree changes.",
          ],
          risks: [
            "An interrupted provider turn may have left partial file edits in the isolated worktree.",
          ],
          consequences:
            "Approving recovery unlocks manual step execution and syncing without automatically replaying interrupted operations.",
          status: "pending",
          createdAt: now,
          decidedAt: null,
        };
    const nextState: StoredState = {
      ...state,
      approvals: recoveryApproval ? [...state.approvals, recoveryApproval] : state.approvals,
    };
    const encoded = yield* encodeState(nextState);
    yield* sql`
        UPDATE workshop_factory_runs
        SET status = 'interrupted', state_json = ${encoded}, updated_at = ${now}
        WHERE id = ${row.id} AND status = 'running'
      `;
    yield* insertEvent(
      row.id,
      "interrupted",
      "Detected interrupted run on startup; awaiting owner confirmation before resuming.",
      now,
    );
  }
  return rows.length;
});

// Construct once per authenticated socket so approval/recovery tokens cannot outlive a session.
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const processRunnerOption = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);

  let reviewed:
    | {
        readonly runId: string;
        readonly token: string;
        readonly updatedAt: string;
      }
    | undefined;

  const issueReviewToken = Effect.fn("WorkshopFactory.issueReviewToken")(function* (
    runId: string,
    updatedAt: string,
    needsReview: boolean,
  ) {
    if (!needsReview) {
      if (reviewed?.runId === runId) reviewed = undefined;
      return null;
    }
    const token = yield* random.uuidV4();
    reviewed = { runId, token, updatedAt };
    return token;
  });

  const requireReviewToken = (runId: string, updatedAt: string, token: string | undefined) => {
    const current = reviewed;
    reviewed = undefined;
    if (
      !token ||
      !current ||
      current.runId !== runId ||
      current.token !== token ||
      current.updatedAt !== updatedAt
    ) {
      return Effect.fail(stale);
    }
    return Effect.void;
  };

  const loadRunRow = Effect.fn("WorkshopFactory.loadRunRow")(function* (runId: string) {
    const [row] = yield* sql<RunRow>`
      SELECT id, project_id, objective, status, complexity, autonomy,
        provider_instance_id, provider_driver, model, state_json, created_at, updated_at
      FROM workshop_factory_runs
      WHERE id = ${runId}
    `;
    if (!row) return yield* unavailable;
    const state = yield* decodeState(row.state_json).pipe(Effect.mapError(() => unavailable));
    return { row, state };
  });

  const listRuns = Effect.fn("WorkshopFactory.listRuns")(function* (projectId: ProjectId | null) {
    const scope = projectId ? sql`WHERE project_id = ${projectId}` : sql``;
    const rows = yield* sql<RunRow>`
      SELECT id, project_id, objective, status, complexity, autonomy,
        provider_instance_id, provider_driver, model, state_json, created_at, updated_at
      FROM workshop_factory_runs
      ${scope}
      ORDER BY updated_at DESC
      LIMIT 50
    `;
    const summaries: WorkshopFactoryRunSummary[] = [];
    for (const row of rows) {
      const state = yield* decodeState(row.state_json).pipe(Effect.option);
      if (Option.isSome(state)) {
        summaries.push(toSummary(row, state.value));
      }
    }
    return summaries;
  });

  const saveRun = Effect.fn("WorkshopFactory.saveRun")(function* (input: {
    readonly row: RunRow;
    readonly status: WorkshopFactoryRunStatus;
    readonly state: StoredState;
    readonly now: string;
  }) {
    const nextUsage = {
      ...input.state.usage,
      elapsedMs: computeElapsedMs(input.row.created_at, input.now),
    };
    const nextState: StoredState = { ...input.state, usage: nextUsage };
    const encoded = yield* encodeState(nextState).pipe(Effect.mapError(() => invalidState));
    yield* sql`
      UPDATE workshop_factory_runs
      SET status = ${input.status},
          complexity = ${nextState.complexity.level},
          state_json = ${encoded},
          updated_at = ${input.now}
      WHERE id = ${input.row.id}
    `;
    const updatedRow: RunRow = {
      ...input.row,
      status: input.status,
      complexity: nextState.complexity.level,
      state_json: encoded,
      updated_at: input.now,
    };
    return { row: updatedRow, state: nextState };
  });

  const buildResult = Effect.fn("WorkshopFactory.buildResult")(function* (
    row: RunRow,
    state: StoredState,
    projectIdFilter: ProjectId | null = null,
  ) {
    const events = yield* listEvents(row.id);
    const run = toRun(row, state, events);
    const needsReview =
      run.status === "interrupted" ||
      run.approvals.some((approval) => approval.status === "pending");
    const review = yield* issueReviewToken(run.id, run.updatedAt, needsReview);
    const runs = yield* listRuns(projectIdFilter);
    return { runs, run, review } satisfies WorkshopFactoryResult;
  });

  const syncRunningSteps = Effect.fn("WorkshopFactory.syncRunningSteps")(function* (
    row: RunRow,
    state: StoredState,
    now: string,
  ) {
    let changed = false;
    const nextSteps: WorkshopFactoryStep[] = [];
    let nextStatus: WorkshopFactoryRunStatus = row.status;
    let nextDelivery = state.delivery;

    const refreshDeliveryFromShell = (shell: {
      readonly worktreePath: string | null;
      readonly branch: string | null;
    }) => {
      if (!nextDelivery.isGitRepo) return;
      const resolvedPath = shell.worktreePath ?? nextDelivery.worktreePath;
      const resolvedBranch = shell.branch ?? nextDelivery.branch;
      if (resolvedPath !== nextDelivery.worktreePath || resolvedBranch !== nextDelivery.branch) {
        changed = true;
        nextDelivery = {
          ...nextDelivery,
          worktreePath: resolvedPath,
          branch: resolvedBranch,
        };
      }
    };

    for (const step of state.steps) {
      if (step.threadId !== null && nextDelivery.isGitRepo && !nextDelivery.worktreePath) {
        const shellForDelivery = yield* threadManagement
          .getThreadShell(step.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shellForDelivery) {
          refreshDeliveryFromShell(shellForDelivery);
        }
      }
      if (step.status !== "running" || step.threadId === null) {
        nextSteps.push(step);
        continue;
      }
      const shell = yield* threadManagement
        .getThreadShell(step.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (!shell) {
        nextSteps.push(step);
        continue;
      }
      refreshDeliveryFromShell(shell);
      if (shell.activeRunId !== null) {
        nextSteps.push(step);
        continue;
      }
      if (
        shell.status === "completed" ||
        (shell.status === "idle" && shell.latestRunCompletedAt != null)
      ) {
        changed = true;
        nextSteps.push({
          ...step,
          status: "completed",
          summary: "Native agent turn completed. Review thread output and run verification.",
          error: null,
          updatedAt: now,
        });
        yield* insertEvent(
          row.id,
          "step_completed",
          `Step "${step.title}" completed on thread ${step.threadId}.`,
          now,
        );
      } else if (
        shell.status === "failed" ||
        shell.status === "cancelled" ||
        shell.status === "interrupted"
      ) {
        changed = true;
        const message = shell.lastError ?? `Agent turn ended with status: ${shell.status}.`;
        nextSteps.push({
          ...step,
          status: "failed",
          error: message.slice(0, 1024),
          updatedAt: now,
        });
        if (step.retries >= step.maxRetries) {
          nextStatus = "blocked";
        }
        yield* insertEvent(
          row.id,
          "step_failed",
          `Step "${step.title}" failed (${shell.status}): ${message.slice(0, 400)}`,
          now,
        );
      } else {
        nextSteps.push(step);
      }
    }

    const nextState: StoredState = changed
      ? { ...state, steps: nextSteps, delivery: nextDelivery }
      : state;
    if (
      changed &&
      nextStatus === "running" &&
      allStepsFinished(nextState.steps) &&
      isVerificationSatisfied(nextState)
    ) {
      nextStatus = "verified";
      yield* insertEvent(
        row.id,
        "verified",
        "All workflow steps and mandatory verification gates are satisfied.",
        now,
      );
    }

    if (!changed) return { row, state };
    return yield* saveRun({ row, status: nextStatus, state: nextState, now });
  });

  const handle = Effect.fn("WorkshopFactory.handle")(function* (request: WorkshopFactoryRequest) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const { action } = request;

    if (action.type === "list") {
      const runs = yield* listRuns(action.projectId);
      return { runs, run: null, review: null } satisfies WorkshopFactoryResult;
    }

    if (action.type === "get") {
      const loaded = yield* loadRunRow(action.runId);
      const synced = yield* syncRunningSteps(loaded.row, loaded.state, now);
      return yield* buildResult(synced.row, synced.state);
    }

    if (action.type === "create") {
      const project = yield* projects
        .getById(action.projectId)
        .pipe(Effect.mapError(() => unavailable));
      if (Option.isNone(project)) return yield* unavailable;

      const availableProviders = yield* providers.getProviders;
      const matched = availableProviders.find(
        (candidate) => candidate.instanceId === action.providerInstanceId && candidate.enabled,
      );
      if (!matched) return yield* providerMismatch;
      if (
        matched.models.length > 0 &&
        !matched.models.some((model) => model.slug === action.model)
      ) {
        return yield* providerMismatch;
      }

      const assessment = assessComplexity(action.objective);
      const questions = buildInterviewQuestions(action.objective, assessment);
      const criteria = buildInitialCriteria(action.objective, assessment);
      const repoRoot = yield* gitWorkflow
        .repositoryRoot(project.value.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => null));
      const currentBranch = repoRoot
        ? yield* gitWorkflow
            .currentBranch(project.value.workspaceRoot)
            .pipe(Effect.orElseSucceed(() => null))
        : null;

      const state: StoredState = {
        complexity: assessment,
        questions,
        criteria,
        verificationCommand: null,
        verificationWaived: false,
        agents: [],
        steps: [],
        approvals: [],
        verifications: [],
        budget: action.budget,
        usage: { sessionsUsed: 0, stepsExecuted: 0, retriesUsed: 0, elapsedMs: 0 },
        delivery: {
          branch: null,
          worktreePath: null,
          baseRef: currentBranch,
          isGitRepo: repoRoot !== null,
          commitSha: null,
          commitMessage: null,
          deliveredAt: null,
        },
      };
      const encoded = yield* encodeState(state).pipe(Effect.mapError(() => invalidState));
      yield* sql`
        INSERT INTO workshop_factory_runs(
          id, project_id, objective, status, complexity, autonomy,
          provider_instance_id, provider_driver, model, state_json, created_at, updated_at
        )
        VALUES(
          ${action.id}, ${action.projectId}, ${action.objective}, 'interviewing',
          ${assessment.level}, ${action.autonomy}, ${matched.instanceId}, ${matched.driver},
          ${action.model}, ${encoded}, ${now}, ${now}
        )
      `;
      yield* insertEvent(
        action.id,
        "created",
        `Created ${assessment.level} factory run locked to ${matched.instanceId}/${action.model} (${action.autonomy} autonomy).`,
        now,
      );
      const loaded = yield* loadRunRow(action.id);
      return yield* buildResult(loaded.row, loaded.state);
    }

    const loaded = yield* loadRunRow(action.runId);
    let { row, state } = loaded;

    if (action.type === "syncRun") {
      const synced = yield* syncRunningSteps(row, state, now);
      return yield* buildResult(synced.row, synced.state);
    }

    if (action.type === "answerInterview") {
      if (row.status !== "interviewing" && row.status !== "awaiting_approval") {
        return yield* invalidState;
      }
      const answerMap = new Map(action.answers.map((entry) => [entry.id, entry.answer]));
      const updatedQuestions = state.questions.map((question) => ({
        ...question,
        answer: answerMap.get(question.id) ?? question.answer,
      }));
      const missingRequired = updatedQuestions.some(
        (question) => question.required && question.answer.trim().length === 0,
      );
      if (missingRequired) return yield* invalidState;

      const updatedCriteria: WorkshopFactoryCriterion[] = action.criteria.map((criterion) => {
        const previous = state.criteria.find((item) => item.id === criterion.id);
        return {
          id: criterion.id,
          text: criterion.text,
          mandatory: criterion.mandatory,
          status: previous?.status ?? "pending",
          evidence: previous?.evidence ?? "",
        };
      });

      const reassessed = assessComplexity(row.objective, updatedQuestions);
      const plan = buildWorkflowPlan({
        objective: row.objective,
        assessment: reassessed,
        autonomy: row.autonomy,
        questions: updatedQuestions,
        criteria: updatedCriteria,
        verificationCommand: action.verificationCommand,
        budget: state.budget,
        now,
      });

      const nextState: StoredState = {
        ...state,
        complexity: reassessed,
        questions: updatedQuestions,
        criteria: updatedCriteria,
        verificationCommand: action.verificationCommand,
        agents: plan.agents,
        steps: plan.steps,
        approvals: [
          ...state.approvals.filter((approval) => approval.kind !== "plan"),
          plan.approval,
        ],
      };
      const saved = yield* saveRun({
        row,
        status: "awaiting_approval",
        state: nextState,
        now,
      });
      yield* insertEvent(
        row.id,
        "plan_proposed",
        `Reassessed complexity as ${reassessed.level} (${reassessed.score}/18); proposed ${plan.steps.length} steps across ${plan.agents.length} session(s).`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "approve") {
      yield* requireReviewToken(row.id, row.updated_at, action.review);
      const targetApproval = state.approvals.find(
        (approval) => approval.id === action.approvalId && approval.status === "pending",
      );
      if (!targetApproval) return yield* stale;

      const nextApprovals = state.approvals.map((approval) =>
        approval.id === action.approvalId
          ? { ...approval, status: action.decision, decidedAt: now }
          : approval,
      );

      let nextStatus: WorkshopFactoryRunStatus = row.status;
      let nextSteps = state.steps;
      let nextCriteria = state.criteria;
      let nextWaived = state.verificationWaived;

      if (action.decision === "approved") {
        if (targetApproval.kind === "plan") {
          nextStatus = "running";
        } else if (targetApproval.kind === "recovery") {
          nextStatus = "running";
        } else if (targetApproval.kind === "consequential_step" && targetApproval.stepId) {
          nextSteps = state.steps.map((step) =>
            step.id === targetApproval.stepId && step.status === "awaiting_approval"
              ? { ...step, status: "planned", updatedAt: now }
              : step,
          );
          if (row.status === "awaiting_approval") nextStatus = "running";
        } else if (targetApproval.kind === "verification_waiver") {
          nextWaived = true;
          nextCriteria = state.criteria.map((criterion) =>
            criterion.mandatory && criterion.status !== "satisfied"
              ? {
                  ...criterion,
                  status: "waived",
                  evidence: action.note?.trim()
                    ? `Owner-approved waiver: ${action.note.trim()}`
                    : `Owner-approved waiver: ${targetApproval.rationale}`,
                }
              : criterion,
          );
          if (allStepsFinished(nextSteps)) {
            nextStatus = "verified";
          }
        }
      } else {
        if (targetApproval.kind === "plan") {
          nextStatus = "interviewing";
        } else if (targetApproval.kind === "consequential_step" && targetApproval.stepId) {
          nextSteps = state.steps.map((step) =>
            step.id === targetApproval.stepId
              ? { ...step, status: "skipped", summary: "Rejected by owner.", updatedAt: now }
              : step,
          );
          if (row.status === "awaiting_approval") nextStatus = "running";
        } else if (targetApproval.kind === "recovery") {
          nextStatus = "paused";
        }
      }

      const saved = yield* saveRun({
        row,
        status: nextStatus,
        state: {
          ...state,
          steps: nextSteps,
          criteria: nextCriteria,
          verificationWaived: nextWaived,
          approvals: nextApprovals,
        },
        now,
      });
      yield* insertEvent(
        row.id,
        `approval_${action.decision}`,
        `${action.decision === "approved" ? "Approved" : "Rejected"} ${targetApproval.kind}: ${targetApproval.title}${action.note ? ` (${action.note})` : ""}`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "executeStep") {
      if (row.status !== "running") return yield* invalidState;
      const stepIndex = state.steps.findIndex((step) => step.id === action.stepId);
      if (stepIndex < 0) return yield* unavailable;
      const step = state.steps[stepIndex];
      if (!step || (step.status !== "planned" && step.status !== "awaiting_approval")) {
        return yield* invalidState;
      }

      // Dependency check (D22)
      const unmetDeps = step.dependsOn.filter((depId) => {
        const dep = state.steps.find((candidate) => candidate.id === depId);
        return !dep || (dep.status !== "completed" && dep.status !== "skipped");
      });
      if (unmetDeps.length > 0) return yield* invalidState;

      // Enforce consequential step approval (D19)
      if (step.consequential) {
        const approvedForStep = state.approvals.some(
          (approval) =>
            approval.kind === "consequential_step" &&
            approval.stepId === step.id &&
            approval.status === "approved",
        );
        if (!approvedForStep) {
          const existingPending = state.approvals.some(
            (approval) =>
              approval.kind === "consequential_step" &&
              approval.stepId === step.id &&
              approval.status === "pending",
          );
          const nextApprovals = existingPending
            ? state.approvals
            : [
                ...state.approvals,
                {
                  id: `approval-step-${step.id}`,
                  kind: "consequential_step" as const,
                  stepId: step.id,
                  title: `Approve consequential step: ${step.title}`,
                  rationale: `Stage "${step.stage}" is marked consequential under ${row.autonomy} autonomy and risk level ${state.complexity.dimensions.risk}/3.`,
                  alternatives: [
                    "Steer the step with narrower constraints before executing.",
                    "Reject the step to skip it.",
                  ],
                  risks: [
                    "This step executes an agent turn with write access in the isolated workspace.",
                  ],
                  consequences: `Approving unlocks execution of "${step.title}" using locked engine ${row.provider_instance_id}/${row.model}.`,
                  status: "pending" as const,
                  createdAt: now,
                  decidedAt: null,
                },
              ];
          const nextSteps = state.steps.map((candidate) =>
            candidate.id === step.id
              ? { ...candidate, status: "awaiting_approval" as const, updatedAt: now }
              : candidate,
          );
          const saved = yield* saveRun({
            row,
            status: "awaiting_approval",
            state: { ...state, steps: nextSteps, approvals: nextApprovals },
            now,
          });
          yield* insertEvent(
            row.id,
            "approval_requested",
            `Paused before consequential step "${step.title}" awaiting owner approval.`,
            now,
          );
          return yield* buildResult(saved.row, saved.state);
        }
      }

      // Enforce resource budgets (D30)
      const elapsedMs = computeElapsedMs(row.created_at, now);
      if (
        elapsedMs > state.budget.maxDurationMinutes * 60_000 ||
        state.usage.stepsExecuted >= state.budget.maxSteps
      ) {
        yield* saveRun({ row, status: "blocked", state, now });
        yield* insertEvent(
          row.id,
          "budget_exceeded",
          "Blocked execution because the run exceeded its configured step or duration budget.",
          now,
        );
        return yield* budgetExceeded;
      }

      // Enforce same-engine lock (D14)
      const availableProviders = yield* providers.getProviders;
      const lockedProvider = availableProviders.find(
        (candidate) => candidate.instanceId === row.provider_instance_id && candidate.enabled,
      );
      if (!lockedProvider) return yield* providerMismatch;

      const project = yield* projects
        .getById(ProjectId.make(row.project_id))
        .pipe(Effect.mapError(() => unavailable));
      if (Option.isNone(project)) return yield* unavailable;

      const roleAllocation = state.agents.find((agent) => agent.role === step.role);
      const existingThreadId = roleAllocation?.threadId ?? null;
      const commandId = CommandId.make(
        `factory:${row.id}:${step.id}:${step.retries}:${yield* random.uuidV4()}`,
      );
      const messageId = MessageId.make(`factory-msg:${yield* random.uuidV4()}`);

      let threadId: ThreadId;
      let turnRunId: string | null = null;
      let nextDelivery = state.delivery;
      let sessionsDelta = 0;

      if (existingThreadId) {
        const sent = yield* threadManagement
          .sendToThread({
            projectId: ProjectId.make(row.project_id),
            commandId,
            threadId: existingThreadId,
            messageId,
            text: step.prompt,
            attachments: [],
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(() => unavailable));
        threadId = existingThreadId;
        turnRunId = sent.run.id;
      } else {
        if (state.usage.sessionsUsed >= state.budget.maxSessions) {
          yield* saveRun({ row, status: "blocked", state, now });
          yield* insertEvent(
            row.id,
            "budget_exceeded",
            `Blocked spawning new session for "${step.role}": session budget (${state.budget.maxSessions}) exhausted.`,
            now,
          );
          return yield* budgetExceeded;
        }

        let workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy = { type: "root" };
        if (state.delivery.isGitRepo) {
          if (state.delivery.worktreePath) {
            workspaceStrategy = {
              type: "existing_worktree",
              worktreePath: state.delivery.worktreePath,
              ...(state.delivery.branch ? { branch: state.delivery.branch } : {}),
            };
          } else {
            const baseRef = state.delivery.baseRef ?? "HEAD";
            const isolatedBranch = `workshop/factory-${sanitizeBranchSlug(row.id)}`;
            workspaceStrategy = {
              type: "worktree",
              baseRef,
              branch: isolatedBranch,
            };
          }
        }

        const launched = yield* threadLaunch
          .launch({
            commandId,
            projectId: ProjectId.make(row.project_id),
            title: `[Factory: ${step.role}] ${step.title}`.slice(0, 120),
            titleRenamed: true,
            modelSelection: {
              instanceId: ProviderInstanceId.make(row.provider_instance_id),
              model: row.model,
            },
            runtimeMode: "approval-required",
            interactionMode: "default",
            workspaceStrategy,
            initialMessage: {
              messageId,
              text: step.prompt,
              attachments: [],
            },
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(() => unavailable));

        threadId = launched.threadId;
        const launchedRun = launched.projection.runs.find(
          (candidate) => candidate.userMessageId === messageId,
        );
        turnRunId = launchedRun?.id ?? null;
        sessionsDelta = 1;
        if (state.delivery.isGitRepo && !state.delivery.worktreePath) {
          nextDelivery = {
            ...state.delivery,
            worktreePath: launched.projection.thread.worktreePath ?? null,
            branch:
              launched.projection.thread.branch ?? `workshop/factory-${sanitizeBranchSlug(row.id)}`,
          };
        }
      }

      const nextAgents = state.agents.map((agent) =>
        agent.role === step.role ? { ...agent, threadId } : agent,
      );
      const nextSteps = state.steps.map((candidate) =>
        candidate.id === step.id
          ? {
              ...candidate,
              status: "running" as const,
              threadId,
              runId: turnRunId,
              error: null,
              updatedAt: now,
            }
          : candidate,
      );
      const nextUsage = {
        ...state.usage,
        sessionsUsed: state.usage.sessionsUsed + sessionsDelta,
        stepsExecuted: state.usage.stepsExecuted + 1,
      };
      const saved = yield* saveRun({
        row,
        status: "running",
        state: {
          ...state,
          agents: nextAgents,
          steps: nextSteps,
          usage: nextUsage,
          delivery: nextDelivery,
        },
        now,
      });
      yield* insertEvent(
        row.id,
        "step_started",
        `Started "${step.title}" (${step.role}) on thread ${threadId} using ${row.provider_instance_id}/${row.model}.`,
        now,
      );
      const synced = yield* syncRunningSteps(saved.row, saved.state, now);
      return yield* buildResult(synced.row, synced.state);
    }

    if (action.type === "runVerification") {
      const syncedBeforeVerify = yield* syncRunningSteps(row, state, now);
      row = syncedBeforeVerify.row;
      state = syncedBeforeVerify.state;
      const command = (
        action.command === undefined ? state.verificationCommand : action.command
      )?.trim();
      if (!command) return yield* invalidState;
      const project = yield* projects
        .getById(ProjectId.make(row.project_id))
        .pipe(Effect.mapError(() => unavailable));
      if (Option.isNone(project)) return yield* unavailable;

      const cwd = state.delivery.worktreePath ?? project.value.workspaceRoot;
      const platform = yield* HostProcess.Platform;
      const isWindows = platform === "win32";
      const runInput: ProcessRunner.ProcessRunInput = isWindows
        ? {
            command: "cmd.exe",
            args: [command],
            shell: true,
            cwd,
            timeout: "2 minutes",
            maxOutputBytes: 7000,
            outputMode: "truncate",
            timeoutBehavior: "timedOutResult",
          }
        : {
            command: "/bin/sh",
            args: ["-c", command],
            cwd,
            timeout: "2 minutes",
            maxOutputBytes: 7000,
            outputMode: "truncate",
            timeoutBehavior: "timedOutResult",
          };

      if (Option.isNone(processRunnerOption)) return yield* unavailable;
      const result = yield* processRunnerOption.value.run(runInput).pipe(
        Effect.orElseSucceed((): ProcessRunner.ProcessRunOutput => ({
          stdout: "",
          stderr: "Failed to spawn verification command.",
          code: null,
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        })),
      );

      const exitCode = result.code === null ? null : Number(result.code);
      const passed = !result.timedOut && exitCode === 0;
      const combinedOutput = [
        result.stdout.trim(),
        result.stderr.trim(),
        result.timedOut ? "[Timed out after 2 minutes]" : "",
      ]
        .filter(Boolean)
        .join("\n")
        .slice(0, 8000);

      const record: WorkshopFactoryVerificationRecord = {
        id: `verify-${(yield* random.uuidV4()).slice(0, 8)}`,
        command,
        exitCode,
        passed,
        output: combinedOutput || (passed ? "Command exited with code 0." : "Command failed."),
        ranAt: now,
        cwd,
      };

      const nextCriteria = state.criteria.map((criterion) =>
        criterion.id === "crit-verification"
          ? {
              ...criterion,
              status: passed ? ("satisfied" as const) : ("failed" as const),
              evidence: passed
                ? `Verified "${command}" (exit 0) at ${now}.`
                : `Failed "${command}" (exit ${exitCode ?? "null"}) at ${now}.`,
            }
          : criterion,
      );

      const nextState: StoredState = {
        ...state,
        verificationCommand: command,
        criteria: nextCriteria,
        verifications: [record, ...state.verifications].slice(0, 20),
      };
      const nextStatus: WorkshopFactoryRunStatus =
        (row.status === "running" || row.status === "verified") &&
        allStepsFinished(nextState.steps) &&
        isVerificationSatisfied(nextState)
          ? "verified"
          : row.status === "verified" && !passed
            ? "running"
            : row.status;

      const saved = yield* saveRun({ row, status: nextStatus, state: nextState, now });
      yield* insertEvent(
        row.id,
        passed ? "verification_passed" : "verification_failed",
        `Verification "${command}" ${passed ? "passed (exit 0)" : `failed (exit ${exitCode ?? "null"})`} in ${cwd}.`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "updateCriterion") {
      const exists = state.criteria.some((c) => c.id === action.criterionId);
      if (!exists) return yield* unavailable;
      const nextCriteria = state.criteria.map((c) =>
        c.id === action.criterionId
          ? { ...c, status: action.status, evidence: action.evidence }
          : c,
      );
      const nextState: StoredState = { ...state, criteria: nextCriteria };
      const nextStatus: WorkshopFactoryRunStatus =
        row.status === "running" &&
        allStepsFinished(nextState.steps) &&
        isVerificationSatisfied(nextState)
          ? "verified"
          : row.status === "verified" && !isVerificationSatisfied(nextState)
            ? "running"
            : row.status;
      const saved = yield* saveRun({ row, status: nextStatus, state: nextState, now });
      yield* insertEvent(
        row.id,
        "criterion_updated",
        `Criterion "${action.criterionId}" marked ${action.status}.`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "requestWaiver") {
      if (row.status === "delivered" || row.status === "cancelled") return yield* invalidState;
      const approval: WorkshopFactoryApproval = {
        id: `approval-waiver-${(yield* random.uuidV4()).slice(0, 8)}`,
        kind: "verification_waiver",
        stepId: null,
        title: "Approve verification gap waiver (D38)",
        rationale: action.reason,
        alternatives: [
          "Configure and pass the deterministic verification command instead.",
          "Keep local delivery blocked until mandatory checks pass.",
        ],
        risks: [
          "Bypassing an unavailable verification check reduces automated confidence before local commit.",
        ],
        consequences:
          "Approving records an explicit owner waiver for currently unmet mandatory verification checks so local delivery can proceed.",
        status: "pending",
        createdAt: now,
        decidedAt: null,
      };
      const saved = yield* saveRun({
        row,
        status: row.status,
        state: { ...state, approvals: [...state.approvals, approval] },
        now,
      });
      yield* insertEvent(
        row.id,
        "waiver_requested",
        `Requested owner verification waiver: ${action.reason}`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "requestDelivery") {
      const syncedBeforeRequest = yield* syncRunningSteps(row, state, now);
      row = syncedBeforeRequest.row;
      state = syncedBeforeRequest.state;
      if (row.status === "delivered" || row.status === "cancelled") return yield* invalidState;
      if (!isVerificationSatisfied(state)) return yield* verificationBlocked;
      const project = yield* projects
        .getById(ProjectId.make(row.project_id))
        .pipe(Effect.mapError(() => unavailable));
      if (
        !state.delivery.isGitRepo ||
        !state.delivery.branch ||
        !state.delivery.worktreePath ||
        (Option.isSome(project) && state.delivery.worktreePath === project.value.workspaceRoot)
      ) {
        return yield* gitError;
      }
      const approval: WorkshopFactoryApproval = {
        id: `approval-delivery-${(yield* random.uuidV4()).slice(0, 8)}`,
        kind: "delivery",
        stepId: null,
        title: `Approve local commit on ${state.delivery.branch}`,
        rationale: `All mandatory acceptance criteria and verification gates are satisfied. Ready to create a local commit: "${action.commitMessage}".`,
        alternatives: [
          "Keep changes uncommitted in the isolated worktree for manual editing.",
          "Run additional verification checks before committing.",
        ],
        risks: ["Stages and commits current working tree changes in the isolated worktree branch."],
        consequences: `Creates a local Git commit strictly on isolated branch "${state.delivery.branch}". Will NOT push to remote or merge into "${state.delivery.baseRef ?? "target branch"}".`,
        status: "pending",
        createdAt: now,
        decidedAt: null,
      };
      const saved = yield* saveRun({
        row,
        status: row.status,
        state: {
          ...state,
          delivery: { ...state.delivery, commitMessage: action.commitMessage },
          approvals: [
            ...state.approvals.filter((a) => a.kind !== "delivery" || a.status !== "pending"),
            approval,
          ],
        },
        now,
      });
      yield* insertEvent(
        row.id,
        "delivery_requested",
        `Requested local delivery approval on branch ${state.delivery.branch}.`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "deliver") {
      if (row.status === "delivered" || row.status === "cancelled") return yield* invalidState;
      yield* requireReviewToken(row.id, row.updated_at, action.review);
      const pendingDelivery = state.approvals.find(
        (approval) =>
          approval.id === action.approvalId &&
          approval.kind === "delivery" &&
          approval.status === "pending",
      );
      if (!pendingDelivery) return yield* stale;
      if (!isVerificationSatisfied(state)) return yield* verificationBlocked;
      const project = yield* projects
        .getById(ProjectId.make(row.project_id))
        .pipe(Effect.mapError(() => unavailable));
      if (
        !state.delivery.isGitRepo ||
        !state.delivery.worktreePath ||
        !state.delivery.branch ||
        (Option.isSome(project) && state.delivery.worktreePath === project.value.workspaceRoot)
      ) {
        return yield* gitError;
      }

      const commitResult = yield* gitWorkflow
        .runStackedAction({
          actionId: `factory-deliver-${row.id}-${yield* random.uuidV4()}`,
          cwd: state.delivery.worktreePath,
          action: "commit",
          commitMessage: action.commitMessage,
          featureBranch: false,
          expectedBranch: GitRefName.make(state.delivery.branch),
          projectId: ProjectId.make(row.project_id),
        })
        .pipe(Effect.mapError(() => gitError));

      if (commitResult.commit.status !== "created" || !commitResult.commit.commitSha) {
        return yield* gitError;
      }

      const nextApprovals = state.approvals.map((approval) =>
        approval.id === action.approvalId
          ? { ...approval, status: "approved" as const, decidedAt: now }
          : approval,
      );
      const nextState: StoredState = {
        ...state,
        approvals: nextApprovals,
        delivery: {
          ...state.delivery,
          commitSha: commitResult.commit.commitSha,
          commitMessage: action.commitMessage,
          deliveredAt: now,
        },
      };
      const saved = yield* saveRun({ row, status: "delivered", state: nextState, now });
      yield* insertEvent(
        row.id,
        "delivered",
        `Delivered verified local commit ${commitResult.commit.commitSha.slice(0, 12)} on isolated branch ${state.delivery.branch} (not pushed or merged).`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "pause") {
      if (row.status !== "running" && row.status !== "awaiting_approval")
        return yield* invalidState;
      const saved = yield* saveRun({ row, status: "paused", state, now });
      yield* insertEvent(row.id, "paused", "Run paused by owner.", now);
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "resume") {
      if (row.status === "interrupted") {
        yield* requireReviewToken(row.id, row.updated_at, action.review);
        const nextApprovals = state.approvals.map((approval) =>
          approval.kind === "recovery" && approval.status === "pending"
            ? { ...approval, status: "approved" as const, decidedAt: now }
            : approval,
        );
        const saved = yield* saveRun({
          row,
          status: "running",
          state: { ...state, approvals: nextApprovals },
          now,
        });
        yield* insertEvent(
          row.id,
          "recovered",
          "Owner confirmed recovery of interrupted factory run.",
          now,
        );
        return yield* buildResult(saved.row, saved.state);
      }
      if (row.status !== "paused" && row.status !== "blocked") return yield* invalidState;
      const saved = yield* saveRun({ row, status: "running", state, now });
      yield* insertEvent(row.id, "resumed", "Run resumed by owner.", now);
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "retryStep") {
      if (row.status !== "running" && row.status !== "blocked" && row.status !== "paused") {
        return yield* invalidState;
      }
      const step = state.steps.find((candidate) => candidate.id === action.stepId);
      if (!step || step.status !== "failed") return yield* invalidState;
      if (step.retries >= step.maxRetries || state.usage.retriesUsed >= state.budget.maxRetries) {
        yield* saveRun({ row, status: "blocked", state, now });
        yield* insertEvent(
          row.id,
          "retry_exhausted",
          `Retry limit exhausted for step "${step.title}"; escalating to blocked state.`,
          now,
        );
        return yield* budgetExceeded;
      }
      const nextSteps = state.steps.map((candidate) =>
        candidate.id === step.id
          ? {
              ...candidate,
              status: "planned" as const,
              retries: candidate.retries + 1,
              error: null,
              updatedAt: now,
            }
          : candidate,
      );
      const saved = yield* saveRun({
        row,
        status: "running",
        state: {
          ...state,
          steps: nextSteps,
          usage: { ...state.usage, retriesUsed: state.usage.retriesUsed + 1 },
        },
        now,
      });
      yield* insertEvent(
        row.id,
        "step_retry_queued",
        `Queued retry ${step.retries + 1}/${step.maxRetries} for step "${step.title}".`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "steer") {
      if (row.status === "delivered" || row.status === "cancelled") return yield* invalidState;
      const trimmed = action.note.trim();
      if (!trimmed) return yield* invalidState;
      const nextSteps = action.stepId
        ? state.steps.map((step) =>
            step.id === action.stepId
              ? {
                  ...step,
                  prompt: `${step.prompt}\n\nOwner steering note: ${trimmed}`.slice(0, 8192),
                  updatedAt: now,
                }
              : step,
          )
        : state.steps;
      const saved = yield* saveRun({
        row,
        status: row.status,
        state: { ...state, steps: nextSteps },
        now,
      });
      yield* insertEvent(
        row.id,
        "steered",
        action.stepId
          ? `Owner steered step "${action.stepId}": ${trimmed}`
          : `Owner steering note: ${trimmed}`,
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    if (action.type === "cancel") {
      if (row.status === "delivered") return yield* invalidState;
      const saved = yield* saveRun({ row, status: "cancelled", state, now });
      yield* insertEvent(
        row.id,
        "cancelled",
        "Run cancelled by owner. Isolated worktree and uncommitted changes are preserved.",
        now,
      );
      return yield* buildResult(saved.row, saved.state);
    }

    return yield* invalidState;
  });

  return (request: WorkshopFactoryRequest) =>
    handle(request).pipe(
      Effect.mapError((error) =>
        isWorkshopFactoryError(error) ? error : new WorkshopFactoryError({ reason: "unavailable" }),
      ),
    );
});

export type { WorkshopFactoryBudget };
