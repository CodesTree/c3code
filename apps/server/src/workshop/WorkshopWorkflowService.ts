import {
  CheckpointRef,
  CommandId,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
  WorkshopFactoryV2Error,
  WorkshopLearningProposal,
  type WorkshopAgentProfile,
  type WorkshopLearningProposalTarget,
  type WorkshopWorkflowRun,
  type WorkshopWorkflowStatus,
  type WorkshopWorkflowStepKind,
  type WorkshopWorkflowStepRun,
  type WorkshopWorkflowStepStatus,
  type WorkshopWorkflowTemplateKey,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import {
  providerOptionDescriptors,
  runtimeModeRank,
  withoutAgentModePicks,
} from "../mcp/delegatedTaskModes.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as WorkshopAgentCatalog from "./WorkshopAgentCatalog.ts";
import * as WorkshopAgentsService from "./WorkshopAgentsService.ts";
import * as WorkshopExecutionPolicy from "./WorkshopExecutionPolicy.ts";
import * as WorkshopGroupRoomsService from "./WorkshopGroupRoomsService.ts";
import { scanImportSecurity } from "./agentImportExport.ts";
import { slugifyAgentName } from "./starterAgents.ts";

const STEP_WAIT_TIMEOUT_MS = 20 * 60 * 1_000;
const VERIFY_TIMEOUT_MS = 120_000;
const VERIFY_MAX_OUTPUT_BYTES = 32_768;

interface WorkflowRunRow {
  readonly id: string;
  readonly project_id: string;
  readonly template_key: WorkshopWorkflowTemplateKey;
  readonly source_room_id: string | null;
  readonly title: string;
  readonly goal: string;
  readonly config_json: string;
  readonly status: WorkshopWorkflowStatus;
  readonly current_step_key: string | null;
  readonly hop_count: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface WorkflowStepRow {
  readonly id: string;
  readonly workflow_run_id: string;
  readonly step_key: string;
  readonly step_kind: WorkshopWorkflowStepKind;
  readonly agent_id: string | null;
  readonly thread_id: string | null;
  readonly worktree_path: string | null;
  readonly branch: string | null;
  readonly checkpoint_ref: string | null;
  readonly status: WorkshopWorkflowStepStatus;
  readonly attempt: number;
  readonly output_json: string | null;
  readonly summary: string;
  readonly error: string | null;
  readonly started_at: string | null;
  readonly completed_at: string | null;
}

interface WorkflowConfig {
  readonly skipEvaluator?: boolean | undefined;
  readonly enableSimplifierReview?: boolean | undefined;
  readonly enableDistill?: boolean | undefined;
  readonly maxRetries?: number | undefined;
  readonly targetAgentIds?: readonly string[] | undefined;
  readonly maxRuntimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly stripAgentModeOptions?: boolean | undefined;
}

const WorkflowConfigJson = Schema.fromJsonString(
  Schema.Struct({
    skipEvaluator: Schema.optional(Schema.Boolean),
    enableSimplifierReview: Schema.optional(Schema.Boolean),
    enableDistill: Schema.optional(Schema.Boolean),
    maxRetries: Schema.optional(Schema.Number),
    targetAgentIds: Schema.optional(Schema.Array(Schema.String)),
    maxRuntimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
    stripAgentModeOptions: Schema.optional(Schema.Boolean),
  }),
);
const decodeWorkflowConfig = Schema.decodeUnknownOption(WorkflowConfigJson);
const encodeWorkflowConfig = Schema.encodeEffect(WorkflowConfigJson);
const LearningProposalJson = Schema.fromJsonString(WorkshopLearningProposal);
export const decodeLearningProposal = Schema.decodeUnknownOption(LearningProposalJson);
const encodeLearningProposal = Schema.encodeEffect(LearningProposalJson);

const isFactoryError = Schema.is(WorkshopFactoryV2Error);
const unavailable = new WorkshopFactoryV2Error({ reason: "unavailable" });
const invalidState = new WorkshopFactoryV2Error({ reason: "invalidState" });
const foremanCannotCode = new WorkshopFactoryV2Error({ reason: "foremanCannotCode" });
const agentModelUnassigned = new WorkshopFactoryV2Error({ reason: "agentModelUnassigned" });
const pausedByGate = new WorkshopFactoryV2Error({ reason: "pausedByGate" });
const budgetExceeded = new WorkshopFactoryV2Error({ reason: "budgetExceeded" });
const loopLimitExceeded = new WorkshopFactoryV2Error({ reason: "loopLimitExceeded" });

const mapError = Effect.mapError((error: unknown) => {
  if (isFactoryError(error)) return error;
  if (
    error &&
    typeof error === "object" &&
    "_tag" in error &&
    error._tag === "WorkshopAgentsError" &&
    "reason" in error
  ) {
    if (error.reason === "agentModelUnassigned") return agentModelUnassigned;
    if (error.reason === "providerUnavailable") {
      return new WorkshopFactoryV2Error({ reason: "providerUnavailable" });
    }
    if (error.reason === "denied") return new WorkshopFactoryV2Error({ reason: "denied" });
  }
  return unavailable;
});

function shellCommandForPlatform(
  commandLine: string,
  platform: string,
): {
  readonly command: string;
  readonly args: readonly string[];
} {
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", commandLine],
    };
  }
  return {
    command: "/bin/sh",
    args: ["-lc", commandLine],
  };
}

export interface StartWorkshopWorkflowInput {
  readonly projectId: ProjectId;
  readonly templateKey: WorkshopWorkflowTemplateKey;
  readonly title?: string | undefined;
  readonly goal: string;
  readonly sourceRoomId?: string | null | undefined;
  readonly targetAgentIds?: readonly string[] | undefined;
  readonly skipEvaluator?: boolean | undefined;
  readonly enableSimplifierReview?: boolean | undefined;
  readonly enableDistill?: boolean | undefined;
  readonly maxRetries?: number | undefined;
  readonly maxRuntimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly stripAgentModeOptions?: boolean | undefined;
}

export class WorkshopWorkflowService extends Context.Service<
  WorkshopWorkflowService,
  {
    readonly listWorkflows: (
      projectId: ProjectId,
      availableAgents?: readonly WorkshopAgentProfile[],
    ) => Effect.Effect<readonly WorkshopWorkflowRun[], WorkshopFactoryV2Error>;
    readonly getWorkflow: (
      projectId: ProjectId,
      workflowRunId: string,
    ) => Effect.Effect<WorkshopWorkflowRun, WorkshopFactoryV2Error>;
    readonly startWorkflow: (
      input: StartWorkshopWorkflowInput,
    ) => Effect.Effect<WorkshopWorkflowRun, WorkshopFactoryV2Error>;
    readonly startWorkflowFromRoom: (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly templateKey?: WorkshopWorkflowTemplateKey | undefined;
      readonly goal?: string | undefined;
    }) => Effect.Effect<WorkshopWorkflowRun, WorkshopFactoryV2Error>;
    readonly cancelWorkflow: (
      projectId: ProjectId,
      workflowRunId: string,
    ) => Effect.Effect<WorkshopWorkflowRun, WorkshopFactoryV2Error>;
    readonly resumeWorkflow: (
      projectId: ProjectId,
      workflowRunId: string,
    ) => Effect.Effect<WorkshopWorkflowRun, WorkshopFactoryV2Error>;
    readonly archiveWorktree: (input: {
      readonly projectId: ProjectId;
      readonly cwd: string;
      readonly label: string;
    }) => Effect.Effect<CheckpointRef | null>;
    readonly proposeLearning: (input: {
      readonly projectId: ProjectId;
      readonly agentId: string;
      readonly target: WorkshopLearningProposalTarget;
      readonly slug?: string | undefined;
      readonly mode: "append" | "replace";
      readonly title: string;
      readonly content: string;
      readonly threadId?: ThreadId | null | undefined;
    }) => Effect.Effect<{ readonly inboxItemId: string }, WorkshopFactoryV2Error>;
    readonly applyLearningProposal: (input: {
      readonly projectId: ProjectId;
      readonly payloadJson: string;
    }) => Effect.Effect<void, WorkshopFactoryV2Error>;
    readonly awaitWorkflowIdle: (workflowRunId: string) => Effect.Effect<void>;
    readonly reconcileInterruptedOnStartup: Effect.Effect<number, WorkshopFactoryV2Error>;
  }
>()("t3/workshop/WorkshopWorkflowService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectService.ProjectService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const catalog = yield* WorkshopAgentCatalog.WorkshopAgentCatalog;
  const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
  const executionPolicy = yield* WorkshopExecutionPolicy.WorkshopExecutionPolicy;
  const groupRooms = yield* WorkshopGroupRoomsService.WorkshopGroupRoomsService;
  const checkpointStoreOption = yield* Effect.serviceOption(CheckpointStore.CheckpointStore);
  const processRunnerOption = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
  const providerRegistryOption = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const serviceScope = yield* Scope.Scope;
  const activeFibersRef = yield* Ref.make<Map<string, Fiber.Fiber<void, never>>>(new Map());

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const fibers = yield* Ref.getAndSet(activeFibersRef, new Map());
      yield* Effect.forEach(
        Array.from(fibers.values()),
        (fiber) => Fiber.interrupt(fiber).pipe(Effect.ignore),
        { concurrency: "unbounded" },
      );
    }),
  );

  const insertInboxItem = Effect.fn("WorkshopWorkflowService.insertInboxItem")(function* (input: {
    readonly projectId: ProjectId;
    readonly kind: "takeaway" | "subagent_output" | "pause_gate" | "learning_proposal";
    readonly gateKind:
      | "external_action"
      | "budget_limit"
      | "loop_limit"
      | "product_decision"
      | "recovery"
      | "escalation"
      | null;
    readonly title: string;
    readonly body: string;
    readonly agentId: string | null;
    readonly threadId: ThreadId | null;
    readonly actionPayloadJson?: string;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = `wi-${(yield* random.uuidV4()).slice(0, 12)}`;
    yield* sql`
      INSERT INTO workshop_inbox_items(
        id, project_id, kind, gate_kind, status, title, body, agent_id, thread_id,
        action_payload_json, created_at, decided_at
      )
      VALUES(
        ${id}, ${input.projectId}, ${input.kind}, ${input.gateKind}, 'open',
        ${input.title.slice(0, 256)}, ${input.body.slice(0, 8192)}, ${input.agentId},
        ${input.threadId}, ${input.actionPayloadJson ?? "{}"}, ${now}, NULL
      )
    `;
    return id;
  });

  const insertSessionLink = Effect.fn("WorkshopWorkflowService.insertSessionLink")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly kind: "factory_spawn" | "factory_collab";
      readonly label: string;
    }) {
      if (input.sourceThreadId === input.targetThreadId) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      const id = `wl-${(yield* random.uuidV4()).slice(0, 12)}`;
      yield* sql`
        INSERT INTO workshop_session_links(
          id, project_id, source_thread_id, target_thread_id, kind, label, created_at
        )
        VALUES(
          ${id}, ${input.projectId}, ${input.sourceThreadId}, ${input.targetThreadId},
          ${input.kind}, ${input.label.slice(0, 256)}, ${now}
        )
      `.pipe(Effect.ignore);
    },
  );

  const notifySourceRoom = Effect.fn("WorkshopWorkflowService.notifySourceRoom")(function* (
    sourceRoomId: string | null,
    content: string,
    relatedThreadId?: ThreadId | null,
    reason?: string | null,
  ) {
    if (!sourceRoomId) return;
    yield* groupRooms
      .appendWorkflowUpdate({
        roomId: sourceRoomId,
        content,
        ...(relatedThreadId !== undefined ? { relatedThreadId } : {}),
        ...(reason !== undefined ? { reason } : {}),
      })
      .pipe(Effect.ignore);
  });

  const archiveWorktree = Effect.fn("WorkshopWorkflowService.archiveWorktree")(function* (input: {
    readonly projectId: ProjectId;
    readonly cwd: string;
    readonly label: string;
  }) {
    if (Option.isNone(checkpointStoreOption)) return null;
    const projectOption = yield* projects
      .getById(input.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(projectOption) && projectOption.value.workspaceRoot === input.cwd) {
      // Never archive or mutate refs on shared_root checkouts directly.
      return null;
    }
    const store = checkpointStoreOption.value;
    const isRepo = yield* store.isGitRepository(input.cwd).pipe(Effect.orElseSucceed(() => false));
    if (!isRepo) return null;
    const safeLabel = slugifyAgentName(input.label, "archive").slice(0, 48);
    const shortId = (yield* random.uuidV4()).slice(0, 8);
    const ref = CheckpointRef.make(`refs/t3/checkpoints/workshop-${safeLabel}-${shortId}`);
    const captured = yield* store
      .captureCheckpoint({
        cwd: input.cwd,
        checkpointRef: ref,
      })
      .pipe(
        Effect.as(ref),
        Effect.orElseSucceed(() => null),
      );
    return captured;
  });

  const hydrateWorkflowRun = Effect.fn("WorkshopWorkflowService.hydrateWorkflowRun")(function* (
    row: WorkflowRunRow,
    agentsById: ReadonlyMap<string, WorkshopAgentProfile>,
  ) {
    const stepRows = yield* sql<WorkflowStepRow>`
      SELECT id, workflow_run_id, step_key, step_kind, agent_id, thread_id, worktree_path,
        branch, checkpoint_ref, status, attempt, output_json, summary, error, started_at, completed_at
      FROM workshop_workflow_step_runs
      WHERE workflow_run_id = ${row.id}
      ORDER BY started_at ASC, id ASC
    `;
    const steps: WorkshopWorkflowStepRun[] = stepRows.map((step) => ({
      id: step.id,
      workflowRunId: step.workflow_run_id,
      stepKey: step.step_key,
      stepKind: step.step_kind,
      agentId: step.agent_id,
      agentName: step.agent_id ? (agentsById.get(step.agent_id)?.name ?? null) : null,
      threadId: step.thread_id ? ThreadId.make(step.thread_id) : null,
      worktreePath: step.worktree_path,
      branch: step.branch,
      checkpointRef: step.checkpoint_ref,
      status: step.status,
      attempt: NonNegativeInt.make(Math.max(0, step.attempt)),
      summary: step.summary,
      error: step.error,
      startedAt: step.started_at,
      completedAt: step.completed_at,
    }));
    return {
      id: row.id,
      projectId: ProjectId.make(row.project_id),
      templateKey: row.template_key,
      sourceRoomId: row.source_room_id,
      title: row.title,
      goal: row.goal,
      status: row.status,
      currentStepKey: row.current_step_key,
      hopCount: NonNegativeInt.make(Math.max(0, row.hop_count)),
      steps,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } satisfies WorkshopWorkflowRun;
  });

  const listWorkflows = Effect.fn("WorkshopWorkflowService.listWorkflows")(function* (
    projectId: ProjectId,
    availableAgents?: readonly WorkshopAgentProfile[],
  ) {
    const agents = availableAgents ?? (yield* agentsService.listAgents(projectId));
    const byId = new Map(agents.map((a) => [a.id, a]));
    const rows = yield* sql<WorkflowRunRow>`
      SELECT id, project_id, template_key, source_room_id, title, goal, config_json, status,
        current_step_key, hop_count, created_at, updated_at
      FROM workshop_workflow_runs
      WHERE project_id = ${projectId}
      ORDER BY created_at DESC
      LIMIT 40
    `;
    return yield* Effect.forEach(rows, (row) => hydrateWorkflowRun(row, byId));
  }, mapError);

  const getWorkflow = Effect.fn("WorkshopWorkflowService.getWorkflow")(function* (
    projectId: ProjectId,
    workflowRunId: string,
  ) {
    const [row] = yield* sql<WorkflowRunRow>`
      SELECT id, project_id, template_key, source_room_id, title, goal, config_json, status,
        current_step_key, hop_count, created_at, updated_at
      FROM workshop_workflow_runs
      WHERE id = ${workflowRunId} AND project_id = ${projectId}
    `;
    if (!row) return yield* invalidState;
    const agents = yield* agentsService.listAgents(projectId);
    const byId = new Map(agents.map((a) => [a.id, a]));
    return yield* hydrateWorkflowRun(row, byId);
  }, mapError);

  const createStepRow = Effect.fn("WorkshopWorkflowService.createStepRow")(function* (input: {
    readonly workflowRunId: string;
    readonly stepKey: string;
    readonly stepKind: WorkshopWorkflowStepKind;
    readonly agentId: string | null;
    readonly status: WorkshopWorkflowStepStatus;
    readonly summary: string;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = `wws-${(yield* random.uuidV4()).slice(0, 12)}`;
    yield* sql`
      INSERT INTO workshop_workflow_step_runs(
        id, workflow_run_id, step_key, step_kind, agent_id, thread_id, worktree_path, branch,
        checkpoint_ref, status, attempt, output_json, summary, error, started_at, completed_at
      )
      VALUES(
        ${id}, ${input.workflowRunId}, ${input.stepKey}, ${input.stepKind}, ${input.agentId},
        NULL, NULL, NULL, NULL, ${input.status}, 1, NULL, ${input.summary.slice(0, 2048)}, NULL,
        ${now}, NULL
      )
    `;
    return id;
  });

  const updateStepRow = Effect.fn("WorkshopWorkflowService.updateStepRow")(function* (input: {
    readonly stepId: string;
    readonly threadId?: ThreadId | null;
    readonly worktreePath?: string | null;
    readonly branch?: string | null;
    readonly checkpointRef?: string | null;
    readonly status?: WorkshopWorkflowStepStatus;
    readonly attempt?: number;
    readonly summary?: string;
    readonly error?: string | null;
    readonly completed?: boolean;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const [existing] = yield* sql<WorkflowStepRow>`
      SELECT id, workflow_run_id, step_key, step_kind, agent_id, thread_id, worktree_path,
        branch, checkpoint_ref, status, attempt, output_json, summary, error, started_at, completed_at
      FROM workshop_workflow_step_runs
      WHERE id = ${input.stepId}
    `;
    if (!existing) return;
    yield* sql`
      UPDATE workshop_workflow_step_runs
      SET thread_id = ${input.threadId === undefined ? existing.thread_id : input.threadId},
          worktree_path = ${input.worktreePath === undefined ? existing.worktree_path : input.worktreePath},
          branch = ${input.branch === undefined ? existing.branch : input.branch},
          checkpoint_ref = ${input.checkpointRef === undefined ? existing.checkpoint_ref : input.checkpointRef},
          status = ${input.status ?? existing.status},
          attempt = ${input.attempt ?? existing.attempt},
          summary = ${(input.summary ?? existing.summary).slice(0, 2048)},
          error = ${input.error === undefined ? existing.error : (input.error?.slice(0, 2048) ?? null)},
          completed_at = ${input.completed ? now : existing.completed_at}
      WHERE id = ${input.stepId}
    `;
  });

  const runAgentStep = Effect.fn("WorkshopWorkflowService.runAgentStep")(function* (input: {
    readonly projectId: ProjectId;
    readonly workflowRunId: string;
    readonly stepId: string;
    readonly agent: WorkshopAgentProfile;
    readonly sessionKind: "coding" | "review" | "general_subagent";
    readonly title: string;
    readonly prompt: string;
    readonly existingWorktreePath?: string | null;
    readonly existingBranch?: string | null;
    readonly readOnlyWorkspace?: boolean;
    readonly reuseThreadId?: ThreadId | null;
    readonly maxRuntimeMode?: RuntimeMode | undefined;
    readonly interactionMode?: ProviderInteractionMode | undefined;
    readonly stripAgentModeOptions?: boolean | undefined;
  }) {
    const limitCheck = yield* executionPolicy.checkAgentLimits({
      projectId: input.projectId,
      agent: input.agent,
    });
    if (!limitCheck.ok) {
      yield* insertInboxItem({
        projectId: input.projectId,
        kind: "pause_gate",
        gateKind: limitCheck.reason === "budgetExceeded" ? "budget_limit" : "loop_limit",
        title: limitCheck.title,
        body: limitCheck.body,
        agentId: input.agent.id,
        threadId: null,
      });
      return yield* limitCheck.reason === "budgetExceeded" ? budgetExceeded : loopLimitExceeded;
    }

    // ADR-003 resume reconciliation: inspect an existing step thread before launching a duplicate worker.
    if (input.reuseThreadId) {
      const shell = yield* threadManagement
        .getThreadShell(input.reuseThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell && !shell.deletedAt) {
        if (
          shell.lastError == null &&
          (shell.status === "completed" || (shell.status === "idle" && shell.latestRunCompletedAt))
        ) {
          return {
            threadId: input.reuseThreadId,
            worktreePath: shell.worktreePath ?? input.existingWorktreePath ?? null,
            branch: shell.branch ?? input.existingBranch ?? null,
            status: "completed" as const,
            error: null as string | null,
          };
        }
        if (shell.lastError != null && shell.activeRunId === null) {
          return {
            threadId: input.reuseThreadId,
            worktreePath: shell.worktreePath ?? input.existingWorktreePath ?? null,
            branch: shell.branch ?? input.existingBranch ?? null,
            status: "failed" as const,
            error: shell.lastError,
          };
        }
        if (shell.activeRunId !== null) {
          const waited = yield* threadManagement
            .waitForThread({
              projectId: input.projectId,
              threadId: input.reuseThreadId,
              timeoutMs: STEP_WAIT_TIMEOUT_MS,
            })
            .pipe(
              Effect.orElseSucceed(() => ({
                threadId: input.reuseThreadId!,
                run: null,
                timedOut: true,
              })),
            );
          const finalStatus = waited.timedOut
            ? ("failed" as const)
            : waited.run?.status === "failed" || waited.run?.status === "cancelled"
              ? ("failed" as const)
              : ("completed" as const);
          return {
            threadId: input.reuseThreadId,
            worktreePath: shell.worktreePath ?? input.existingWorktreePath ?? null,
            branch: shell.branch ?? input.existingBranch ?? null,
            status: finalStatus,
            error: waited.timedOut ? "Step timed out waiting for thread completion." : null,
          };
        }
      }
    }

    const projectOption = yield* projects.getById(input.projectId);
    if (Option.isNone(projectOption)) return yield* unavailable;
    const project = projectOption.value;

    const rawModelSelection = yield* agentsService.resolveAgentModelSelection(input.agent.id);
    const providers = Option.isSome(providerRegistryOption)
      ? yield* providerRegistryOption.value.getProviders.pipe(Effect.orElseSucceed(() => []))
      : [];
    const provider = providers.find((entry) => entry.instanceId === rawModelSelection.instanceId);
    const sanitizedOptions = input.stripAgentModeOptions
      ? withoutAgentModePicks(rawModelSelection.options, providerOptionDescriptors(provider))
      : rawModelSelection.options;
    const modelSelection = {
      ...rawModelSelection,
      ...(sanitizedOptions === undefined ? {} : { options: sanitizedOptions }),
    };
    const preamble = yield* agentsService.buildTurnContext(input.agent.id, input.projectId);
    const resolvedMode = input.readOnlyWorkspace
      ? ("approval-required" as const)
      : yield* executionPolicy.resolveRuntimeModeForAgent({
          providerInstanceId: modelSelection.instanceId,
          askBeforeActing: input.agent.askBeforeActing,
          starterKey: input.agent.starterKey,
          actions: input.agent.actions,
        });
    const runtimeMode =
      input.maxRuntimeMode !== undefined &&
      runtimeModeRank(resolvedMode) > runtimeModeRank(input.maxRuntimeMode)
        ? input.maxRuntimeMode
        : resolvedMode;
    const interactionMode = input.interactionMode ?? "default";
    const toolOverrides = yield* executionPolicy.buildToolOverridesForAgent({
      projectId: input.projectId,
      enabledMcpServers: input.agent.enabledMcpServers,
      browserPreview: input.agent.actions.browserPreview,
    });

    let workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy = { type: "root" };
    let plannedBranch: string | null = null;
    if (!input.readOnlyWorkspace) {
      const repoRoot = yield* gitWorkflow
        .repositoryRoot(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => null));
      const baseBranch = repoRoot
        ? yield* gitWorkflow
            .currentBranch(project.workspaceRoot)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
      if (repoRoot !== null) {
        if (input.existingWorktreePath) {
          workspaceStrategy = {
            type: "existing_worktree",
            worktreePath: input.existingWorktreePath,
            ...(input.existingBranch ? { branch: input.existingBranch } : {}),
          };
          plannedBranch = input.existingBranch ?? null;
        } else if (input.agent.worktreePolicy !== "shared_root") {
          const shortId = (yield* random.uuidV4()).slice(0, 8);
          plannedBranch = `workshop/${slugifyAgentName(input.agent.slug, "agent")}-${shortId}`;
          workspaceStrategy = {
            type: "worktree",
            baseRef: baseBranch ?? "HEAD",
            branch: plannedBranch,
          };
        }
      }
    }

    const commandId = CommandId.make(
      `workshop-wf:${input.workflowRunId}:${input.stepId}:${yield* random.uuidV4()}`,
    );
    const messageId = MessageId.make(`workshop-wf-msg:${yield* random.uuidV4()}`);
    const launched = yield* threadLaunch.launch({
      commandId,
      projectId: input.projectId,
      title: `[${input.agent.name}] ${input.title}`.slice(0, 120),
      titleRenamed: true,
      modelSelection,
      runtimeMode,
      interactionMode,
      ...(toolOverrides !== undefined ? { toolOverrides } : {}),
      workspaceStrategy,
      initialMessage: {
        messageId,
        text: [
          preamble,
          "",
          "## Workflow Step Assignment",
          input.prompt,
          "",
          input.readOnlyWorkspace
            ? "Safety boundary: inspection only. Do not modify workspace files or run mutating commands."
            : "Safety boundary: work strictly inside this isolated branch. Never push, merge, deploy, or run destructive commands without an explicit user approval gate.",
        ].join("\n"),
        attachments: [],
      },
      createdBy: "system",
      creationSource: "server",
    });

    const worktreePath =
      launched.projection.thread.worktreePath ?? input.existingWorktreePath ?? null;
    const branch = launched.projection.thread.branch ?? plannedBranch;
    const session = yield* agentsService.recordOpenedSession({
      projectId: input.projectId,
      agentId: input.agent.id,
      threadId: launched.threadId,
      kind: input.sessionKind,
      title: input.title,
      summary: `Workflow ${input.workflowRunId} step (${input.agent.name})`,
      status: "running",
      worktreePath,
      branch,
      groupChatMessageId: null,
    });

    yield* updateStepRow({
      stepId: input.stepId,
      threadId: launched.threadId,
      worktreePath,
      branch,
      status: "running",
    });

    const waited = yield* threadManagement
      .waitForThread({
        projectId: input.projectId,
        threadId: launched.threadId,
        timeoutMs: STEP_WAIT_TIMEOUT_MS,
      })
      .pipe(
        Effect.orElseSucceed(() => ({
          threadId: launched.threadId,
          run: null,
          timedOut: true,
        })),
      );

    const failed =
      waited.timedOut ||
      waited.run?.status === "failed" ||
      waited.run?.status === "cancelled" ||
      waited.run?.status === "interrupted";
    const errorMsg = waited.timedOut
      ? "Workflow step timed out waiting for thread completion."
      : failed
        ? `Worker ended with status ${waited.run?.status ?? "failed"}.`
        : null;

    yield* agentsService
      .updateOpenedSession({
        sessionId: session.id,
        status: failed ? "failed" : "completed",
        summary: errorMsg ?? `${input.title} completed.`,
        worktreePath,
        branch,
      })
      .pipe(Effect.ignore);

    return {
      threadId: launched.threadId,
      worktreePath,
      branch,
      status: failed ? ("failed" as const) : ("completed" as const),
      error: errorMsg,
    };
  });

  const runVerifyCommand = Effect.fn("WorkshopWorkflowService.runVerifyCommand")(function* (input: {
    readonly verifyCommand: string;
    readonly cwd: string;
  }) {
    if (Option.isNone(processRunnerOption)) {
      return { ok: true as const, output: "ProcessRunner unavailable in this environment." };
    }
    const platform = yield* HostProcess.Platform;
    const { command, args } = shellCommandForPlatform(input.verifyCommand, platform);
    const result = yield* processRunnerOption.value
      .run({
        command,
        args,
        shell: false,
        cwd: input.cwd,
        timeout: Duration.millis(VERIFY_TIMEOUT_MS),
        maxOutputBytes: VERIFY_MAX_OUTPUT_BYTES,
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.orElseSucceed(() => ({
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
    const combined = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
    const ok = !result.timedOut && result.code === 0;
    return {
      ok,
      output: result.timedOut
        ? `Verification command timed out after ${VERIFY_TIMEOUT_MS / 1000}s.\n${combined}`
        : combined || (ok ? "Verification passed." : `Exited with code ${String(result.code)}.`),
    };
  });

  const executeWorkflowPipeline = Effect.fn("WorkshopWorkflowService.executeWorkflowPipeline")(
    function* (workflowRunId: string, projectId: ProjectId) {
      const [runRow] = yield* sql<WorkflowRunRow>`
        SELECT id, project_id, template_key, source_room_id, title, goal, config_json, status,
          current_step_key, hop_count, created_at, updated_at
        FROM workshop_workflow_runs
        WHERE id = ${workflowRunId} AND project_id = ${projectId}
      `;
      if (!runRow) return;
      const config: WorkflowConfig = Option.getOrElse(
        decodeWorkflowConfig(runRow.config_json),
        () => ({}),
      );
      const stepModeLimits = {
        ...(config.maxRuntimeMode !== undefined ? { maxRuntimeMode: config.maxRuntimeMode } : {}),
        ...(config.interactionMode !== undefined
          ? { interactionMode: config.interactionMode }
          : {}),
        ...(config.stripAgentModeOptions !== undefined
          ? { stripAgentModeOptions: config.stripAgentModeOptions }
          : {}),
      };

      const [settingsRow] = yield* sql<{
        readonly max_retries: number;
        readonly verify_command: string | null;
      }>`
        SELECT max_retries, verify_command
        FROM workshop_project_settings
        WHERE project_id = ${projectId}
      `;
      const maxRetries = config.maxRetries ?? settingsRow?.max_retries ?? 2;
      const verifyCommand = settingsRow?.verify_command?.trim() || null;

      const availableAgents = yield* agentsService.listAgents(projectId);
      const assignedActive = availableAgents.filter(
        (agent) => agent.isActive && agent.providerInstanceId !== null && agent.model !== null,
      );

      const findAssigned = (starterKey: string) =>
        assignedActive.find((a) => a.starterKey === starterKey) ?? null;

      const setRunStep = Effect.fn("WorkshopWorkflowService.setRunStep")(function* (
        stepKey: string,
      ) {
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE workshop_workflow_runs
          SET current_step_key = ${stepKey}, updated_at = ${now}
          WHERE id = ${workflowRunId}
        `;
      });

      const failRun = Effect.fn("WorkshopWorkflowService.failRun")(function* (reason: string) {
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE workshop_workflow_runs
          SET status = 'failed', updated_at = ${now}
          WHERE id = ${workflowRunId}
        `;
        yield* notifySourceRoom(
          runRow.source_room_id,
          `Workflow failed: ${reason}`,
          null,
          "failed",
        );
        yield* insertInboxItem({
          projectId,
          kind: "takeaway",
          gateKind: null,
          title: `Workflow failed: ${runRow.title}`,
          body: reason,
          agentId: null,
          threadId: null,
        });
      });

      const existingSteps = yield* sql<WorkflowStepRow>`
        SELECT id, workflow_run_id, step_key, step_kind, agent_id, thread_id, worktree_path,
          branch, checkpoint_ref, status, attempt, output_json, summary, error, started_at, completed_at
        FROM workshop_workflow_step_runs
        WHERE workflow_run_id = ${workflowRunId}
        ORDER BY started_at ASC, id ASC
      `;
      const existingByKey = new Map(existingSteps.map((s) => [s.step_key, s]));

      let lastThreadId: ThreadId | null = null;
      const completedDeliverables: Array<{
        readonly agent: WorkshopAgentProfile;
        readonly threadId: ThreadId;
        readonly worktreePath: string | null;
        readonly branch: string | null;
      }> = [];

      // Pipeline 3: scheduled-audit (read-only inspect -> distill)
      if (runRow.template_key === "scheduled-audit") {
        const auditor =
          (config.targetAgentIds?.length
            ? assignedActive.find((a) => config.targetAgentIds?.includes(a.id))
            : null) ??
          findAssigned("code_simplifier") ??
          findAssigned("task_evaluator") ??
          assignedActive[0] ??
          null;
        if (!auditor) {
          yield* failRun(
            "No active agent with an assigned model is available for scheduled-audit.",
          );
          return;
        }
        yield* setRunStep("inspect");
        const prevInspect = existingByKey.get("inspect");
        const inspectStepId =
          prevInspect?.id ??
          (yield* createStepRow({
            workflowRunId,
            stepKey: "inspect",
            stepKind: "inspect",
            agentId: auditor.id,
            status: "running",
            summary: `Read-only audit by ${auditor.name}`,
          }));
        const inspectResult = yield* runAgentStep({
          projectId,
          workflowRunId,
          stepId: inspectStepId,
          agent: auditor,
          sessionKind: "review",
          title: `Audit: ${runRow.title}`,
          prompt: `Perform a read-only audit for the following goal and summarize concrete findings and recommended follow-ups:\n\n${runRow.goal}`,
          readOnlyWorkspace: true,
          reuseThreadId: prevInspect?.thread_id ? ThreadId.make(prevInspect.thread_id) : null,
          ...stepModeLimits,
        });
        yield* updateStepRow({
          stepId: inspectStepId,
          status: inspectResult.status,
          summary:
            inspectResult.status === "completed"
              ? `Completed read-only audit (${auditor.name}).`
              : (inspectResult.error ?? "Audit failed."),
          error: inspectResult.error,
          completed: true,
        });
        if (inspectResult.status !== "completed") {
          yield* failRun(inspectResult.error ?? "Scheduled audit step failed.");
          return;
        }
        yield* insertInboxItem({
          projectId,
          kind: "takeaway",
          gateKind: null,
          title: `Scheduled audit complete: ${runRow.title}`,
          body: `Completed read-only audit via ${auditor.name}. Open the thread to inspect full findings.`,
          agentId: auditor.id,
          threadId: inspectResult.threadId,
        });
        yield* notifySourceRoom(
          runRow.source_room_id,
          `Audit "${runRow.title}" finished via ${auditor.name}.`,
          inspectResult.threadId,
          "completed",
        );
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE workshop_workflow_runs
          SET status = 'completed', current_step_key = 'distill', updated_at = ${now}
          WHERE id = ${workflowRunId}
        `;
        return;
      }

      // Pipeline 1 (feature-delivery) & Pipeline 2 (bugfix-triage)
      // Step 1: Evaluate (feature-delivery) or Diagnose (bugfix-triage)
      if (runRow.template_key === "feature-delivery" && !config.skipEvaluator) {
        const evaluator = findAssigned("task_evaluator");
        if (evaluator) {
          yield* setRunStep("evaluate");
          const prev = existingByKey.get("evaluate");
          const stepId =
            prev?.id ??
            (yield* createStepRow({
              workflowRunId,
              stepKey: "evaluate",
              stepKind: "evaluate",
              agentId: evaluator.id,
              status: "running",
              summary: `Evaluating scope with ${evaluator.name}`,
            }));
          const res = yield* runAgentStep({
            projectId,
            workflowRunId,
            stepId,
            agent: evaluator,
            sessionKind: "review",
            title: `Evaluate: ${runRow.title}`,
            prompt: `Break down minimal testable scope, edge cases, and acceptance criteria for:\n\n${runRow.goal}`,
            readOnlyWorkspace: true,
            reuseThreadId: prev?.thread_id ? ThreadId.make(prev.thread_id) : null,
            ...stepModeLimits,
          });
          yield* updateStepRow({
            stepId,
            status: res.status,
            summary:
              res.status === "completed"
                ? `Scope evaluated by ${evaluator.name}.`
                : (res.error ?? "Evaluation failed."),
            error: res.error,
            completed: true,
          });
          if (res.status !== "completed") {
            yield* failRun(res.error ?? "Evaluation step failed.");
            return;
          }
          lastThreadId = res.threadId;
          yield* notifySourceRoom(
            runRow.source_room_id,
            `Evaluation completed by ${evaluator.name}. Starting build step.`,
            res.threadId,
            "evaluate",
          );
        }
      } else if (runRow.template_key === "bugfix-triage") {
        const diagnoser = findAssigned("task_evaluator") ?? findAssigned("backend_builder");
        if (diagnoser && diagnoser.starterKey !== "foreman") {
          yield* setRunStep("diagnose");
          const prev = existingByKey.get("diagnose");
          const stepId =
            prev?.id ??
            (yield* createStepRow({
              workflowRunId,
              stepKey: "diagnose",
              stepKind: "diagnose",
              agentId: diagnoser.id,
              status: "running",
              summary: `Diagnosing root cause with ${diagnoser.name}`,
            }));
          const res = yield* runAgentStep({
            projectId,
            workflowRunId,
            stepId,
            agent: diagnoser,
            sessionKind: "review",
            title: `Diagnose: ${runRow.title}`,
            prompt: `Diagnose the root cause and minimal fix plan for:\n\n${runRow.goal}`,
            readOnlyWorkspace: true,
            reuseThreadId: prev?.thread_id ? ThreadId.make(prev.thread_id) : null,
            ...stepModeLimits,
          });
          yield* updateStepRow({
            stepId,
            status: res.status,
            summary:
              res.status === "completed"
                ? `Diagnosis complete (${diagnoser.name}).`
                : (res.error ?? "Diagnosis failed."),
            error: res.error,
            completed: true,
          });
          if (res.status !== "completed") {
            yield* failRun(res.error ?? "Diagnosis step failed.");
            return;
          }
          lastThreadId = res.threadId;
        }
      }

      // Step 2: Build (1–N parallel worktree builders; strictly never Foreman!)
      const selectedBuilders: WorkshopAgentProfile[] =
        config.targetAgentIds && config.targetAgentIds.length > 0
          ? config.targetAgentIds
              .map((id) => assignedActive.find((a) => a.id === id))
              .filter(
                (a): a is WorkshopAgentProfile =>
                  a !== undefined && a.starterKey !== "foreman" && a.actions.fileEdits,
              )
          : assignedActive
              .filter(
                (a) =>
                  a.starterKey !== "foreman" &&
                  a.starterKey !== "task_evaluator" &&
                  a.starterKey !== "code_simplifier" &&
                  a.actions.fileEdits,
              )
              .slice(0, 2);

      if (selectedBuilders.length === 0) {
        yield* failRun(
          "No active builder agent with an assigned provider/model and file-edit permission is available.",
        );
        return;
      }

      yield* setRunStep("build");
      const buildResults = yield* Effect.forEach(
        selectedBuilders,
        (builder, index) =>
          Effect.gen(function* () {
            const stepKey = selectedBuilders.length === 1 ? "build" : `build-${builder.slug}`;
            const prev = existingByKey.get(stepKey);
            const stepId =
              prev?.id ??
              (yield* createStepRow({
                workflowRunId,
                stepKey,
                stepKind: "build",
                agentId: builder.id,
                status: "running",
                summary: `Implementing in isolated worktree (${builder.name})`,
              }));

            const buildRes = yield* runAgentStep({
              projectId,
              workflowRunId,
              stepId,
              agent: builder,
              sessionKind: "coding",
              title: runRow.title,
              prompt: runRow.goal,
              reuseThreadId: prev?.thread_id ? ThreadId.make(prev.thread_id) : null,
              ...stepModeLimits,
            });

            if (lastThreadId) {
              yield* insertSessionLink({
                projectId,
                sourceThreadId: lastThreadId,
                targetThreadId: buildRes.threadId,
                kind: "factory_spawn",
                label: `Workflow ${runRow.template_key}: ${builder.name}`,
              });
            }

            if (buildRes.status !== "completed") {
              const checkpointRef = buildRes.worktreePath
                ? yield* archiveWorktree({
                    projectId,
                    cwd: buildRes.worktreePath,
                    label: `${workflowRunId}-${stepKey}`,
                  })
                : null;
              yield* updateStepRow({
                stepId,
                status: "failed",
                checkpointRef,
                summary: buildRes.error ?? `Build failed (${builder.name}).`,
                error: buildRes.error,
                completed: true,
              });
              return { ok: false as const, builder, ...buildRes, checkpointRef };
            }

            // Step 3: Verify (strictly user-configured verify_command; retry via continue on same worker thread!)
            if (verifyCommand && buildRes.worktreePath) {
              yield* setRunStep("verify");
              const verifyStepKey =
                selectedBuilders.length === 1 ? "verify" : `verify-${builder.slug}`;
              const prevVerify = existingByKey.get(verifyStepKey);
              if (prevVerify?.status === "completed") {
                return {
                  ok: true as const,
                  builder,
                  ...buildRes,
                };
              }
              const verifyStepId =
                prevVerify?.id ??
                (yield* createStepRow({
                  workflowRunId,
                  stepKey: verifyStepKey,
                  stepKind: "verify",
                  agentId: builder.id,
                  status: "running",
                  summary: `Running project verify command`,
                }));

              let verifyPassed = false;
              let lastVerifyOutput = "";
              for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
                const check = yield* runVerifyCommand({
                  verifyCommand,
                  cwd: buildRes.worktreePath,
                });
                lastVerifyOutput = check.output;
                if (check.ok) {
                  verifyPassed = true;
                  yield* updateStepRow({
                    stepId: verifyStepId,
                    threadId: buildRes.threadId,
                    worktreePath: buildRes.worktreePath,
                    branch: buildRes.branch,
                    status: "completed",
                    attempt,
                    summary: `Verify passed on attempt ${attempt}.`,
                    completed: true,
                  });
                  break;
                }
                if (attempt <= maxRetries) {
                  const retryLimitCheck = yield* executionPolicy.checkAgentLimits({
                    projectId,
                    agent: builder,
                  });
                  if (!retryLimitCheck.ok) {
                    yield* insertInboxItem({
                      projectId,
                      kind: "pause_gate",
                      gateKind:
                        retryLimitCheck.reason === "budgetExceeded" ? "budget_limit" : "loop_limit",
                      title: retryLimitCheck.title,
                      body: retryLimitCheck.body,
                      agentId: builder.id,
                      threadId: buildRes.threadId,
                    });
                    return yield* retryLimitCheck.reason === "budgetExceeded"
                      ? budgetExceeded
                      : loopLimitExceeded;
                  }
                  yield* updateStepRow({
                    stepId: verifyStepId,
                    attempt: attempt + 1,
                    summary: `Verify failed on attempt ${attempt}; asking ${builder.name} to fix.`,
                  });
                  const retryCmdId = CommandId.make(
                    `workshop-wf-retry:${workflowRunId}:${attempt}:${yield* random.uuidV4()}`,
                  );
                  const retryMsgId = MessageId.make(
                    `workshop-wf-retry-msg:${yield* random.uuidV4()}`,
                  );
                  yield* threadManagement
                    .sendToThread({
                      projectId,
                      commandId: retryCmdId,
                      threadId: buildRes.threadId,
                      messageId: retryMsgId,
                      text: `The project verification command failed (attempt ${attempt}/${maxRetries + 1}). Fix the issue in this worktree and explain the fix:\n\n\`\`\`\n${lastVerifyOutput.slice(0, 4000)}\n\`\`\``,
                      attachments: [],
                      mode: "queue",
                      createdBy: "system",
                      creationSource: "server",
                    })
                    .pipe(Effect.ignore);
                  yield* threadManagement
                    .waitForThread({
                      projectId,
                      threadId: buildRes.threadId,
                      timeoutMs: STEP_WAIT_TIMEOUT_MS,
                    })
                    .pipe(Effect.ignore);
                }
              }

              if (!verifyPassed) {
                const checkpointRef = yield* archiveWorktree({
                  projectId,
                  cwd: buildRes.worktreePath,
                  label: `${workflowRunId}-verify-failed-${index}`,
                });
                yield* updateStepRow({
                  stepId: verifyStepId,
                  threadId: buildRes.threadId,
                  worktreePath: buildRes.worktreePath,
                  branch: buildRes.branch,
                  checkpointRef,
                  status: "failed",
                  summary: `Verification failed after ${maxRetries + 1} attempt(s).`,
                  error: lastVerifyOutput.slice(0, 1500),
                  completed: true,
                });
                yield* updateStepRow({
                  stepId,
                  status: "failed",
                  checkpointRef,
                  error: `Verification failed: ${lastVerifyOutput.slice(0, 500)}`,
                  completed: true,
                });
                return {
                  ok: false as const,
                  builder,
                  ...buildRes,
                  error: `Verification failed after ${maxRetries + 1} attempt(s).`,
                  checkpointRef,
                };
              }
            }

            yield* updateStepRow({
              stepId,
              status: "completed",
              summary: `Built on ${buildRes.branch ?? "workspace"}.`,
              completed: true,
            });
            return { ok: true as const, builder, ...buildRes, checkpointRef: null };
          }),
        { concurrency: "unbounded" },
      );

      // Auto-wire collaboration edges between concurrent builder worktrees.
      const firstBuild = buildResults[0];
      if (firstBuild) {
        for (const sibling of buildResults.slice(1)) {
          yield* insertSessionLink({
            projectId,
            sourceThreadId: firstBuild.threadId,
            targetThreadId: sibling.threadId,
            kind: "factory_collab",
            label: `Workflow ${runRow.title}: ${firstBuild.builder.name} + ${sibling.builder.name}`,
          });
        }
      }

      const failedBuild = buildResults.find((r) => !r.ok);
      if (failedBuild) {
        yield* failRun(failedBuild.error ?? "One or more build/verify steps failed.");
        return;
      }

      for (const built of buildResults) {
        completedDeliverables.push({
          agent: built.builder,
          threadId: built.threadId,
          worktreePath: built.worktreePath,
          branch: built.branch,
        });
      }

      // Step 4: Review (Code Readability & Simplifier on existing_worktree)
      const simplifier =
        config.enableSimplifierReview !== false ? findAssigned("code_simplifier") : null;
      if (simplifier) {
        yield* setRunStep("review");
        for (const deliverable of completedDeliverables) {
          const reviewKey =
            completedDeliverables.length === 1 ? "review" : `review-${deliverable.agent.slug}`;
          const prev = existingByKey.get(reviewKey);
          const reviewStepId =
            prev?.id ??
            (yield* createStepRow({
              workflowRunId,
              stepKey: reviewKey,
              stepKind: "review",
              agentId: simplifier.id,
              status: "running",
              summary: `Reviewing ${deliverable.agent.name}'s branch`,
            }));
          const reviewRes = yield* runAgentStep({
            projectId,
            workflowRunId,
            stepId: reviewStepId,
            agent: simplifier,
            sessionKind: "review",
            title: `Review: ${runRow.title}`,
            prompt: `Review and simplify the changes produced by ${deliverable.agent.name} for "${runRow.title}". Remove dead code, redundant wrappers, and low-value comments while preserving behavior.`,
            existingWorktreePath: deliverable.worktreePath,
            existingBranch: deliverable.branch,
            reuseThreadId: prev?.thread_id ? ThreadId.make(prev.thread_id) : null,
            ...stepModeLimits,
          });
          yield* insertSessionLink({
            projectId,
            sourceThreadId: deliverable.threadId,
            targetThreadId: reviewRes.threadId,
            kind: "factory_collab",
            label: "Code Readability & Simplifier review",
          });
          yield* updateStepRow({
            stepId: reviewStepId,
            status: reviewRes.status,
            summary:
              reviewRes.status === "completed"
                ? `Simplified and reviewed (${simplifier.name}).`
                : (reviewRes.error ?? "Review step failed."),
            error: reviewRes.error,
            completed: true,
          });
        }
      }

      // Step 5: Deliver (Inbox takeaway + room update)
      yield* setRunStep("deliver");
      const summaryLines = completedDeliverables.map(
        (d) => `- ${d.agent.name} on branch ${d.branch ?? "workspace"}`,
      );
      yield* insertInboxItem({
        projectId,
        kind: "takeaway",
        gateKind: null,
        title: `Workflow delivered: ${runRow.title}`,
        body: `Completed ${runRow.template_key} pipeline:\n${summaryLines.join("\n")}\n\nInspect threads to review diffs or commit locally. Pushing/merging requires an explicit approval gate.`,
        agentId: completedDeliverables[0]?.agent.id ?? null,
        threadId: completedDeliverables[0]?.threadId ?? null,
      });
      yield* notifySourceRoom(
        runRow.source_room_id,
        `Workflow "${runRow.title}" delivered (${completedDeliverables.map((d) => d.branch ?? d.agent.name).join(", ")}).`,
        completedDeliverables[0]?.threadId ?? null,
        "completed",
      );

      // Step 6: Optional Distill (stage learning_proposal into Dashboard Inbox)
      if (config.enableDistill && completedDeliverables[0]) {
        yield* setRunStep("distill");
        const leadBuilder = completedDeliverables[0].agent;
        yield* proposeLearning({
          projectId,
          agentId: leadBuilder.id,
          target: "memory",
          mode: "append",
          title: `Memory takeaway from "${runRow.title}"`,
          content: `Completed ${runRow.template_key}: ${runRow.goal.slice(0, 240)}`,
          threadId: completedDeliverables[0].threadId,
        }).pipe(Effect.ignore);
      }

      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE workshop_workflow_runs
        SET status = 'completed', current_step_key = 'deliver', updated_at = ${now}
        WHERE id = ${workflowRunId}
      `;
    },
  );

  const forkWorkflow = Effect.fn("WorkshopWorkflowService.forkWorkflow")(function* (
    workflowRunId: string,
    projectId: ProjectId,
  ) {
    // Do NOT overwrite status to 'cancelled' on fiber interruption: graceful server shutdown
    // interrupts serviceScope fibers and relies on status remaining 'running' so ADR-003
    // reconcileInterruptedOnStartup can mark them 'interrupted' and stage recovery gates.
    // Explicit user cancellation sets status = 'cancelled' inside cancelWorkflow.
    const wrapped = executeWorkflowPipeline(workflowRunId, projectId).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause)) return;
          const squashed = Cause.squash(cause);
          const isPauseReason =
            isFactoryError(squashed) &&
            (squashed.reason === "budgetExceeded" ||
              squashed.reason === "loopLimitExceeded" ||
              squashed.reason === "pausedByGate");
          const now = DateTime.formatIso(yield* DateTime.now);
          if (isPauseReason) {
            yield* sql`
              UPDATE workshop_workflow_runs
              SET status = 'paused', updated_at = ${now}
              WHERE id = ${workflowRunId} AND status = 'running'
            `.pipe(Effect.ignore);
            yield* sql`
              UPDATE workshop_project_settings
              SET active_execution_status = 'paused', updated_at = ${now}
              WHERE project_id = ${projectId}
            `.pipe(Effect.ignore);
            return;
          }
          yield* sql`
            UPDATE workshop_workflow_runs
            SET status = 'failed', updated_at = ${now}
            WHERE id = ${workflowRunId} AND status = 'running'
          `.pipe(Effect.ignore);
          yield* insertInboxItem({
            projectId,
            kind: "takeaway",
            gateKind: null,
            title: `Workflow encountered an error`,
            body: String(cause).slice(0, 1500),
            agentId: null,
            threadId: null,
          }).pipe(Effect.ignore);
        }),
      ),
      Effect.ensuring(
        Ref.update(activeFibersRef, (current) => {
          const next = new Map(current);
          next.delete(workflowRunId);
          return next;
        }),
      ),
    );

    const fiber = yield* Effect.forkIn(wrapped, serviceScope);
    yield* Ref.update(activeFibersRef, (current) => {
      const next = new Map(current);
      next.set(workflowRunId, fiber);
      return next;
    });
  });

  const startWorkflow = Effect.fn("WorkshopWorkflowService.startWorkflow")(function* (
    input: StartWorkshopWorkflowInput,
  ) {
    const trimmedGoal = input.goal.trim();
    if (!trimmedGoal) return yield* invalidState;

    const projectOption = yield* projects.getById(input.projectId);
    if (Option.isNone(projectOption)) return yield* unavailable;

    // Validate target agents (Foreman can never be targeted as a coding builder).
    if (
      input.targetAgentIds &&
      input.targetAgentIds.length > 0 &&
      input.templateKey !== "scheduled-audit"
    ) {
      const agents = yield* agentsService.listAgents(input.projectId);
      for (const id of input.targetAgentIds) {
        const found = agents.find((a) => a.id === id);
        if (!found) return yield* invalidState;
        if (found.starterKey === "foreman") return yield* foremanCannotCode;
        if (!found.providerInstanceId || !found.model) return yield* agentModelUnassigned;
      }
    }

    // Check open pause gates and spend caps before launching.
    const [settingsRow] = yield* sql<{
      readonly active_execution_status: string;
      readonly max_spend_usd: number;
    }>`
      SELECT active_execution_status, max_spend_usd
      FROM workshop_project_settings
      WHERE project_id = ${input.projectId}
    `;
    if (
      settingsRow &&
      (settingsRow.active_execution_status === "paused" ||
        settingsRow.active_execution_status === "interrupted")
    ) {
      return yield* pausedByGate;
    }
    const openGates = yield* sql<{ readonly id: string }>`
      SELECT id FROM workshop_inbox_items
      WHERE project_id = ${input.projectId} AND kind = 'pause_gate' AND status = 'open'
      LIMIT 1
    `;
    if (openGates.length > 0) return yield* pausedByGate;

    if (settingsRow && settingsRow.max_spend_usd > 0) {
      const spend = yield* executionPolicy.computeProjectSpendSummary(
        input.projectId,
        settingsRow.max_spend_usd,
      );
      if (spend.isOverCap) return yield* budgetExceeded;
    }

    const now = DateTime.formatIso(yield* DateTime.now);
    const runId = `wwr-${(yield* random.uuidV4()).slice(0, 12)}`;
    const title = (input.title?.trim() || trimmedGoal.split("\n")[0] || "Workflow").slice(0, 120);
    const configJson = yield* encodeWorkflowConfig({
      ...(input.skipEvaluator !== undefined ? { skipEvaluator: input.skipEvaluator } : {}),
      ...(input.enableSimplifierReview !== undefined
        ? { enableSimplifierReview: input.enableSimplifierReview }
        : {}),
      ...(input.enableDistill !== undefined ? { enableDistill: input.enableDistill } : {}),
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
      ...(input.targetAgentIds !== undefined ? { targetAgentIds: [...input.targetAgentIds] } : {}),
      ...(input.maxRuntimeMode !== undefined ? { maxRuntimeMode: input.maxRuntimeMode } : {}),
      ...(input.interactionMode !== undefined ? { interactionMode: input.interactionMode } : {}),
      ...(input.stripAgentModeOptions !== undefined
        ? { stripAgentModeOptions: input.stripAgentModeOptions }
        : {}),
    }).pipe(Effect.orElseSucceed(() => "{}"));

    yield* sql`
      INSERT INTO workshop_workflow_runs(
        id, project_id, template_key, source_room_id, title, goal, config_json,
        status, current_step_key, hop_count, created_at, updated_at
      )
      VALUES(
        ${runId}, ${input.projectId}, ${input.templateKey}, ${input.sourceRoomId ?? null},
        ${title}, ${trimmedGoal.slice(0, 8192)}, ${configJson}, 'running', 'init', 0, ${now}, ${now}
      )
    `;

    yield* notifySourceRoom(
      input.sourceRoomId ?? null,
      `Started ${input.templateKey} workflow: "${title}"`,
      null,
      "started",
    );

    yield* forkWorkflow(runId, input.projectId);
    return yield* getWorkflow(input.projectId, runId);
  }, mapError);

  const startWorkflowFromRoom = Effect.fn("WorkshopWorkflowService.startWorkflowFromRoom")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly templateKey?: WorkshopWorkflowTemplateKey | undefined;
      readonly goal?: string | undefined;
    }) {
      const room = yield* groupRooms.getRoom(input.projectId, input.roomId);
      const recentConversation = room.events
        .filter((ev) => ev.kind === "user" || ev.kind === "member")
        .slice(-12)
        .map((ev) =>
          ev.kind === "user"
            ? `User: ${ev.content}`
            : `${ev.agentName ?? ev.agentSlug ?? "Agent"}: ${ev.content}`,
        )
        .join("\n");

      const goalText =
        input.goal?.trim() ||
        [
          `Promoted from Group Chat room "${room.name}".`,
          room.purpose ? `Purpose: ${room.purpose}` : "",
          recentConversation ? `\nDiscussion transcript:\n${recentConversation}` : "",
        ]
          .filter(Boolean)
          .join("\n");

      const allAgents = yield* agentsService.listAgents(input.projectId);
      const roomBuilderIds = room.members
        .map((m) => allAgents.find((a) => a.id === m.agentId))
        .filter(
          (a): a is WorkshopAgentProfile =>
            a !== undefined &&
            a.isActive &&
            a.starterKey !== "foreman" &&
            a.starterKey !== "task_evaluator" &&
            a.starterKey !== "code_simplifier" &&
            a.actions.fileEdits &&
            a.providerInstanceId !== null &&
            a.model !== null,
        )
        .map((a) => a.id);

      return yield* startWorkflow({
        projectId: input.projectId,
        templateKey: input.templateKey ?? "feature-delivery",
        title: `From room: ${room.name}`.slice(0, 120),
        goal: goalText,
        sourceRoomId: room.id,
        ...(roomBuilderIds.length > 0 ? { targetAgentIds: roomBuilderIds } : {}),
      });
    },
    mapError,
  );

  const cancelWorkflow = Effect.fn("WorkshopWorkflowService.cancelWorkflow")(function* (
    projectId: ProjectId,
    workflowRunId: string,
  ) {
    const run = yield* getWorkflow(projectId, workflowRunId);
    const activeFiber = (yield* Ref.get(activeFibersRef)).get(workflowRunId);
    if (activeFiber) {
      yield* Fiber.interrupt(activeFiber).pipe(Effect.ignore);
    }

    const now = DateTime.formatIso(yield* DateTime.now);
    // Interrupt running worker threads before snapshotting worktrees so they cannot mutate after archival.
    for (const step of run.steps) {
      if (step.status !== "running") continue;
      if (step.threadId) {
        yield* threadManagement
          .interruptThread({
            projectId,
            commandId: CommandId.make(
              `workshop-wf-cancel:${workflowRunId}:${step.id}:${yield* random.uuidV4()}`,
            ),
            threadId: step.threadId,
            reason: "Workshop workflow cancelled by user.",
          })
          .pipe(Effect.ignore);
        yield* sql`
          UPDATE workshop_agent_sessions
          SET status = 'cancelled', updated_at = ${now}
          WHERE thread_id = ${step.threadId} AND status = 'running'
        `.pipe(Effect.ignore);
      }
      const ref = step.worktreePath
        ? yield* archiveWorktree({
            projectId,
            cwd: step.worktreePath,
            label: `${workflowRunId}-${step.stepKey}-cancelled`,
          })
        : null;
      yield* updateStepRow({
        stepId: step.id,
        status: "cancelled",
        checkpointRef: ref,
        summary: ref ? `Cancelled (dirty worktree archived at ${ref}).` : "Cancelled by user.",
        completed: true,
      });
    }

    yield* sql`
      UPDATE workshop_workflow_runs
      SET status = 'cancelled', updated_at = ${now}
      WHERE id = ${workflowRunId} AND project_id = ${projectId}
    `;
    yield* notifySourceRoom(
      run.sourceRoomId,
      `Workflow "${run.title}" cancelled.`,
      null,
      "cancelled",
    );
    return yield* getWorkflow(projectId, workflowRunId);
  }, mapError);

  const resumeWorkflow = Effect.fn("WorkshopWorkflowService.resumeWorkflow")(function* (
    projectId: ProjectId,
    workflowRunId: string,
  ) {
    const run = yield* getWorkflow(projectId, workflowRunId);
    if (run.status !== "interrupted" && run.status !== "paused") {
      return yield* invalidState;
    }
    const openGates = yield* sql<{ readonly id: string }>`
      SELECT id FROM workshop_inbox_items
      WHERE project_id = ${projectId} AND kind = 'pause_gate' AND status = 'open'
      LIMIT 1
    `;
    if (openGates.length > 0) return yield* pausedByGate;

    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE workshop_workflow_runs
      SET status = 'running', updated_at = ${now}
      WHERE id = ${workflowRunId} AND project_id = ${projectId}
    `;
    yield* forkWorkflow(workflowRunId, projectId);
    return yield* getWorkflow(projectId, workflowRunId);
  }, mapError);

  const proposeLearning = Effect.fn("WorkshopWorkflowService.proposeLearning")(function* (input: {
    readonly projectId: ProjectId;
    readonly agentId: string;
    readonly target: WorkshopLearningProposalTarget;
    readonly slug?: string | undefined;
    readonly mode: "append" | "replace";
    readonly title: string;
    readonly content: string;
    readonly threadId?: ThreadId | null | undefined;
  }) {
    const targetRow = yield* catalog.loadAgentRow(input.agentId);
    if (targetRow.scope === "project" && targetRow.project_id !== input.projectId) {
      return yield* invalidState;
    }
    const securityFindings =
      input.target === "skill"
        ? scanImportSecurity({
            soulMarkdown: "",
            userMarkdown: "",
            skills: [
              {
                slug: input.slug ?? "proposed-skill",
                name: input.slug ?? "proposed-skill",
                description: input.title,
                content: input.content,
              },
            ],
          })
        : scanImportSecurity({
            soulMarkdown: input.content,
            userMarkdown: "",
            skills: [],
          });

    const payloadJson = yield* encodeLearningProposal({
      target: input.target,
      agentId: input.agentId,
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      mode: input.mode,
      content: input.content,
      ...(securityFindings.length > 0 ? { securityFindings: [...securityFindings] } : {}),
    }).pipe(Effect.mapError(() => invalidState));

    const warningNote =
      securityFindings.length > 0
        ? `\n\nSecurity scanner warnings (${securityFindings.length}):\n${securityFindings.map((f) => `- [${f.severity}] ${f.message}`).join("\n")}`
        : "";
    const inboxItemId = yield* insertInboxItem({
      projectId: input.projectId,
      kind: "learning_proposal",
      gateKind: null,
      title: input.title,
      body: `Proposed ${input.mode} to ${input.target === "skill" ? `skills/${input.slug}/SKILL.md` : input.target.toUpperCase() + ".md"}:\n\n${input.content.slice(0, 3000)}${warningNote}`,
      agentId: input.agentId,
      threadId: input.threadId ?? null,
      actionPayloadJson: payloadJson,
    });
    return { inboxItemId };
  }, mapError);

  const applyLearningProposal = Effect.fn("WorkshopWorkflowService.applyLearningProposal")(
    function* (input: { readonly projectId: ProjectId; readonly payloadJson: string }) {
      const decoded = decodeLearningProposal(input.payloadJson);
      if (Option.isNone(decoded)) return yield* invalidState;
      const proposal = decoded.value;
      const targetRow = yield* catalog.loadAgentRow(proposal.agentId);
      if (targetRow.scope === "project" && targetRow.project_id !== input.projectId) {
        return yield* invalidState;
      }

      if (proposal.target === "skill") {
        if (!proposal.slug) return yield* invalidState;
        yield* catalog.writeSkillFile({
          agentId: proposal.agentId,
          slug: proposal.slug,
          content: proposal.content,
        });
        return;
      }

      if (proposal.mode === "append") {
        yield* catalog.appendMemoryEntry({
          agentId: proposal.agentId,
          projectId: input.projectId,
          target: proposal.target,
          entry: proposal.content,
        });
        return;
      }

      const row = yield* catalog.loadAgentRow(proposal.agentId);
      const paths = yield* catalog.resolvePaths(row, input.projectId);
      const targetPath = proposal.target === "user" ? paths.userPath : paths.memoryPath;
      const maxChars =
        proposal.target === "user"
          ? WorkshopAgentCatalog.MAX_USER_MD_CHARS
          : WorkshopAgentCatalog.MAX_MEMORY_MD_CHARS;
      yield* catalog.writeMarkdownFile(targetPath, proposal.content.slice(0, maxChars));
    },
    mapError,
  );

  const awaitWorkflowIdle = Effect.fn("WorkshopWorkflowService.awaitWorkflowIdle")(function* (
    workflowRunId: string,
  ) {
    const activeFiber = (yield* Ref.get(activeFibersRef)).get(workflowRunId);
    if (activeFiber) {
      yield* Fiber.await(activeFiber);
    }
  });

  const reconcileInterruptedOnStartup = Effect.fn(
    "WorkshopWorkflowService.reconcileInterruptedOnStartup",
  )(function* () {
    const rows = yield* sql<{
      readonly id: string;
      readonly project_id: string;
      readonly title: string;
    }>`
      SELECT id, project_id, title
      FROM workshop_workflow_runs
      WHERE status = 'running'
    `;
    if (rows.length === 0) return 0;
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const row of rows) {
      const projectId = ProjectId.make(row.project_id);
      yield* sql`
        UPDATE workshop_workflow_runs
        SET status = 'interrupted', updated_at = ${now}
        WHERE id = ${row.id} AND status = 'running'
      `;
      const existingGate = yield* sql<{ readonly id: string }>`
        SELECT id FROM workshop_inbox_items
        WHERE project_id = ${projectId} AND gate_kind = 'recovery' AND status = 'open'
        LIMIT 1
      `;
      if (existingGate.length === 0) {
        yield* insertInboxItem({
          projectId,
          kind: "pause_gate",
          gateKind: "recovery",
          title: `Confirm recovery after restart: ${row.title}`,
          body: "The server restarted while a Software Factory workflow was running. Inspect isolated worktrees and approve resuming before continuing.",
          agentId: null,
          threadId: null,
        });
      }
    }
    return rows.length;
  }, mapError);

  return WorkshopWorkflowService.of({
    listWorkflows,
    getWorkflow,
    startWorkflow,
    startWorkflowFromRoom,
    cancelWorkflow,
    resumeWorkflow,
    archiveWorktree,
    proposeLearning,
    applyLearningProposal,
    awaitWorkflowIdle,
    reconcileInterruptedOnStartup: reconcileInterruptedOnStartup(),
  });
});

export const layer = Layer.effect(WorkshopWorkflowService, make).pipe(
  Layer.provide(Layer.mergeAll(WorkshopAgentCatalog.layer, WorkshopExecutionPolicy.layer)),
);
