import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointRef,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type GitRunStackedActionInput,
  type ServerProvider,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageService from "../usage/UsageService.ts";
import { createOverrideRateTable } from "../usage/usagePricing.ts";
import * as WorkshopAgentsService from "./WorkshopAgentsService.ts";
import * as WorkshopFactoryService from "./WorkshopFactoryService.ts";
import * as WorkshopGroupRoomsService from "./WorkshopGroupRoomsService.ts";
import * as WorkshopGroupTurnRunner from "./WorkshopGroupTurnRunner.ts";
import { runWorkshopMigrations } from "./WorkshopSchema.ts";
import * as WorkshopWorkflowService from "./WorkshopWorkflowService.ts";

function makeWorkflowTestEnv(options?: {
  readonly verifyExitCodes?: readonly number[];
  readonly onWaitStatus?: (threadId: ThreadId) => "completed" | "failed";
}) {
  let threadCounter = 0;
  let verifyAttempt = 0;
  const launchedCalls: ThreadLaunchService.ThreadLaunchInput[] = [];
  const sentFollowUps: ThreadManagementService.ThreadManagementSendInput[] = [];
  const capturedCheckpoints: CheckpointRef[] = [];

  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: IsoDateTime.make("2026-12-22T00:00:00.000Z"),
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
    models: [
      { slug: "gemini-4-neon", name: "Gemini Neon", isCustom: false, capabilities: null },
      { slug: "gemini-helium", name: "Gemini Helium", isCustom: false, capabilities: null },
    ],
    slashCommands: [],
    skills: [],
  };

  const projectLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      Effect.succeed(
        id === ProjectId.make("proj-1")
          ? Option.some({
              id,
              title: "Demo Project",
              workspaceRoot: "/workspace/demo",
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-12-22T00:00:00.000Z",
              updatedAt: "2026-12-22T00:00:00.000Z",
              archivedAt: null,
              deletedAt: null,
            })
          : Option.none(),
      ),
  } as unknown as ProjectService.ProjectService["Service"]);

  const providerLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
    getProviders: Effect.succeed([provider]),
  } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

  const launchLayer = Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
    launch: (input: ThreadLaunchService.ThreadLaunchInput) =>
      Effect.sync(() => {
        launchedCalls.push(input);
        threadCounter += 1;
        const threadId = ThreadId.make(`wf-thread-${threadCounter}`);
        const worktreePath =
          input.workspaceStrategy.type === "worktree"
            ? `/workspace/worktrees/${input.workspaceStrategy.branch ?? `wt-${threadCounter}`}`
            : input.workspaceStrategy.type === "existing_worktree"
              ? input.workspaceStrategy.worktreePath
              : null;
        const branch =
          input.workspaceStrategy.type === "worktree" ||
          input.workspaceStrategy.type === "existing_worktree"
            ? (input.workspaceStrategy.branch ?? null)
            : null;
        return {
          threadId,
          resumed: false,
          projection: {
            thread: {
              id: threadId,
              projectId: input.projectId,
              title: input.title,
              worktreePath,
              branch,
            },
            runs: [],
          },
        };
      }),
  } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]);

  const managementLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed({
        id: threadId,
        status: "completed",
        activeRunId: null,
        latestRunCompletedAt: "2026-12-22T00:01:00.000Z",
        lastError: null,
        worktreePath: "/workspace/worktrees/existing",
        branch: "workshop/existing",
        archivedAt: null,
        deletedAt: null,
      }),
    sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
      Effect.sync(() => {
        sentFollowUps.push(input);
        return { delivery: "started" };
      }),
    waitForThread: (input: ThreadManagementService.ThreadManagementWaitInput) =>
      Effect.sync(() => {
        const status = options?.onWaitStatus ? options.onWaitStatus(input.threadId) : "completed";
        return {
          threadId: input.threadId,
          run: { status },
          timedOut: false,
        };
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const gitLayer = Layer.succeed(GitWorkflowService.GitWorkflowService, {
    repositoryRoot: () => Effect.succeed("/workspace/demo"),
    currentBranch: () => Effect.succeed("main"),
    runStackedAction: (input: GitRunStackedActionInput) =>
      Effect.succeed({
        action: "commit",
        branch: { status: "skipped_not_requested" },
        commit: {
          status: "created",
          commitSha: "1234567890abcdef",
          subject: input.commitMessage ?? "commit",
        },
        push: { status: "skipped_not_requested" },
        pr: { status: "skipped_not_requested" },
        toast: { title: "Committed", description: "Committed" },
      }),
  } as unknown as GitWorkflowService.GitWorkflowService["Service"]);

  const checkpointLayer = Layer.succeed(CheckpointStore.CheckpointStore, {
    isGitRepository: () => Effect.succeed(true),
    captureCheckpoint: (input: { readonly checkpointRef: CheckpointRef }) =>
      Effect.sync(() => {
        capturedCheckpoints.push(input.checkpointRef);
        return null;
      }),
  } as unknown as CheckpointStore.CheckpointStore["Service"]);

  const processLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: () =>
      Effect.sync(() => {
        const code = options?.verifyExitCodes?.[verifyAttempt] ?? 0;
        verifyAttempt += 1;
        return {
          stdout: code === 0 ? "All tests passed" : "",
          stderr: code === 0 ? "" : "Type error on line 42",
          code: code as never,
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  } as unknown as ProcessRunner.ProcessRunner["Service"]);

  const usageLayer = Layer.succeed(UsageService.UsageService, {
    readSummary: () => Effect.die("unused"),
    refreshRates: Effect.succeed({
      status: "fresh" as const,
      source: "test",
      fetchedAt: "2026-12-22T00:00:00.000Z",
      knownModels: NonNegativeInt.make(1),
    }),
    getRateTable: Effect.succeed(
      createOverrideRateTable({
        "gemini-4-neon": { inputCostPerMillionTokens: 1_000, outputCostPerMillionTokens: 1_000 },
      }),
    ),
  });

  const turnRunnerLayer = Layer.succeed(WorkshopGroupTurnRunner.WorkshopGroupTurnRunner, {
    runTurn: () => Effect.succeed({ text: "Room discussion conclusion.", interrupted: false }),
    evictRoom: () => Effect.void,
    evictMember: () => Effect.void,
  });

  const configLayer = ServerConfig.ServerConfig.layerTest("/workspace/demo", {
    prefix: "t3-workshop-wf-test-",
  }).pipe(Layer.provide(NodeServices.layer));

  const baseLayer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    NodeSqliteClient.layer({ filename: ":memory:" }),
    configLayer,
    projectLayer,
    providerLayer,
    launchLayer,
    managementLayer,
    gitLayer,
    checkpointLayer,
    processLayer,
    usageLayer,
    turnRunnerLayer,
  );

  const agentsLayer = WorkshopAgentsService.layer.pipe(Layer.provide(baseLayer));
  const roomsLayer = WorkshopGroupRoomsService.layer.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, agentsLayer)),
  );
  const workflowsLayer = WorkshopWorkflowService.layer.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, agentsLayer, roomsLayer)),
  );
  const factoryLayer = WorkshopFactoryService.layer.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, agentsLayer, roomsLayer, workflowsLayer)),
  );

  return {
    layer: Layer.mergeAll(baseLayer, agentsLayer, roomsLayer, workflowsLayer, factoryLayer),
    launchedCalls,
    sentFollowUps,
    capturedCheckpoints,
  };
}

describe("WorkshopWorkflowService", () => {
  it.effect(
    "runs feature-delivery end-to-end with verify retry via sendToThread, Simplifier review, Session Graph links, and distill learning proposal apply",
    () => {
      const env = makeWorkflowTestEnv({ verifyExitCodes: [1, 0] });
      return Effect.gen(function* () {
        yield* runMigrations();
        yield* runWorkshopMigrations();
        const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
        const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
        const workflows = yield* WorkshopWorkflowService.WorkshopWorkflowService;
        const sql = yield* SqlClient.SqlClient;
        const projectId = ProjectId.make("proj-1");

        // Assign models to all 5 starters via bulk assign.
        yield* agents.handle({
          action: {
            type: "assignModelToUnassigned",
            projectId,
            providerInstanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-neon",
          },
        });

        // Configure user-only verify_command on project settings.
        yield* factory.handle({
          action: {
            type: "updateSettings",
            projectId,
            verifyCommand: "vp test run",
            maxRetries: 2,
          },
        });

        const started = yield* factory.handle({
          action: {
            type: "startWorkflow",
            projectId,
            templateKey: "feature-delivery",
            title: "Build invoice export",
            goal: "Implement invoice CSV export endpoint",
            targetAgentIds: ["starter-backend-builder"],
            enableDistill: true,
          },
        });
        const runId = started.state.workflows[0]!.id;
        yield* workflows.awaitWorkflowIdle(runId);

        const after = yield* factory.handle({ action: { type: "getState", projectId } });
        const finishedRun = after.state.workflows.find((w) => w.id === runId)!;
        assert.strictEqual(finishedRun.status, "completed");
        // Verify failed once -> sent follow-up to same builder thread -> passed on attempt 2.
        assert.strictEqual(env.sentFollowUps.length, 1);
        assert.isTrue(
          finishedRun.steps.some((s) => s.stepKind === "evaluate" && s.status === "completed"),
        );
        assert.isTrue(
          finishedRun.steps.some((s) => s.stepKind === "build" && s.status === "completed"),
        );
        assert.isTrue(
          finishedRun.steps.some(
            (s) => s.stepKind === "verify" && s.status === "completed" && s.attempt === 2,
          ),
        );
        assert.isTrue(
          finishedRun.steps.some((s) => s.stepKind === "review" && s.status === "completed"),
        );
        // Review ran in existing_worktree of the builder.
        assert.isTrue(
          env.launchedCalls.some((c) => c.workspaceStrategy.type === "existing_worktree"),
        );
        // Session graph links auto-wired.
        const links = yield* sql<{ readonly kind: string }>`
          SELECT kind FROM workshop_session_links WHERE project_id = ${projectId}
        `;
        assert.isAtLeast(links.length, 2);

        // Approve distill learning_proposal -> writes to project-scoped MEMORY.md!
        const learningItem = after.state.inbox.find((i) => i.kind === "learning_proposal");
        assert.isDefined(learningItem);
        yield* factory.handle({
          action: {
            type: "resolveInboxItem",
            projectId,
            itemId: learningItem!.id,
            decision: "approved",
          },
        });
        const builderProfile = yield* agents.getAgentProfile("starter-backend-builder", projectId);
        assert.isTrue(
          builderProfile.memoryMarkdown.includes("Implement invoice CSV export endpoint"),
        );
      }).pipe(Effect.scoped, Effect.provide(env.layer));
    },
  );

  it.effect(
    "promotes a Group Chat room to a workflow with workflow_update events, handles ADR-003 restart recovery, and archives dirty worktrees via CheckpointStore",
    () => {
      const env = makeWorkflowTestEnv({ verifyExitCodes: [1, 1, 1] });
      return Effect.gen(function* () {
        yield* runMigrations();
        yield* runWorkshopMigrations();
        const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
        const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
        const workflows = yield* WorkshopWorkflowService.WorkshopWorkflowService;
        const sql = yield* SqlClient.SqlClient;
        const projectId = ProjectId.make("proj-1");

        yield* agents.handle({
          action: {
            type: "assignModelToUnassigned",
            projectId,
            providerInstanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-neon",
          },
        });
        yield* factory.handle({
          action: { type: "updateSettings", projectId, verifyCommand: "npm test", maxRetries: 0 },
        });

        const roomState = yield* factory.handle({
          action: {
            type: "createGroupRoom",
            projectId,
            name: "Checkout Team",
            memberAgentIds: ["starter-foreman", "starter-backend-builder"],
          },
        });
        const roomId = roomState.state.rooms[0]!.id;

        const promoted = yield* factory.handle({
          action: {
            type: "startWorkflowFromRoom",
            projectId,
            roomId,
            templateKey: "feature-delivery",
            goal: "Add checkout retry",
          },
        });
        const runId = promoted.state.workflows[0]!.id;
        yield* workflows.awaitWorkflowIdle(runId);

        const afterFail = yield* factory.handle({ action: { type: "getState", projectId } });
        const failedRun = afterFail.state.workflows.find((w) => w.id === runId)!;
        assert.strictEqual(failedRun.status, "failed");
        // Failed verify step archived dirty worktree via native CheckpointStore.
        assert.isAtLeast(env.capturedCheckpoints.length, 1);
        // Source room received workflow_update events.
        const updatedRoom = afterFail.state.rooms.find((r) => r.id === roomId)!;
        assert.isTrue(updatedRoom.events.some((ev) => ev.kind === "workflow_update"));

        // ADR-003 startup reconciliation marks running workflows as interrupted + opens recovery gate.
        yield* sql`
          UPDATE workshop_workflow_runs SET status = 'running' WHERE id = ${runId}
        `;
        const reconciledCount = yield* factory.reconcileInterruptedOnStartup;
        assert.isAtLeast(reconciledCount, 1);
        const afterReconcile = yield* factory.handle({ action: { type: "getState", projectId } });
        assert.strictEqual(
          afterReconcile.state.workflows.find((w) => w.id === runId)?.status,
          "interrupted",
        );
        assert.isTrue(
          afterReconcile.state.inbox.some((i) => i.gateKind === "recovery" && i.status === "open"),
        );
      }).pipe(Effect.scoped, Effect.provide(env.layer));
    },
  );
});
