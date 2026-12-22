import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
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
import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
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

function makeTestEnv(options?: {
  readonly onGroupTurn?: (
    input: WorkshopGroupTurnRunner.WorkshopGroupTurnInput,
  ) => Effect.Effect<
    WorkshopGroupTurnRunner.WorkshopGroupTurnOutput,
    WorkshopGroupTurnRunner.WorkshopGroupTurnError
  >;
}) {
  let threadCounter = 0;
  const launchedCalls: ThreadLaunchService.ThreadLaunchInput[] = [];
  const committedCalls: GitRunStackedActionInput[] = [];

  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("dev-replay"),
    driver: ProviderDriverKind.make("devReplay"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: IsoDateTime.make("2026-12-17T00:00:00.000Z"),
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
    models: [
      { slug: "foreman-model", name: "Foreman Model", isCustom: false, capabilities: null },
      { slug: "builder-model", name: "Builder Model", isCustom: false, capabilities: null },
      { slug: "reviewer-model", name: "Reviewer Model", isCustom: false, capabilities: null },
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
              createdAt: "2026-12-17T00:00:00.000Z",
              updatedAt: "2026-12-17T00:00:00.000Z",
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
        const threadId = ThreadId.make(`factory-thread-${threadCounter}`);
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
        latestRunCompletedAt: "2026-12-17T00:05:00.000Z",
        lastError: null,
        worktreePath: "/workspace/worktrees/workshop-1",
        branch: "workshop/builder-1",
        archivedAt: null,
        deletedAt: null,
      }),
    waitForThread: (input: ThreadManagementService.ThreadManagementWaitInput) =>
      Effect.succeed({
        threadId: input.threadId,
        run: { status: "completed" },
        timedOut: false,
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const gitLayer = Layer.succeed(GitWorkflowService.GitWorkflowService, {
    repositoryRoot: () => Effect.succeed("/workspace/demo"),
    currentBranch: () => Effect.succeed("main"),
    runStackedAction: (input: GitRunStackedActionInput) =>
      Effect.sync(() => {
        committedCalls.push(input);
        return {
          action: "commit",
          branch: { status: "skipped_not_requested" },
          commit: {
            status: "created",
            commitSha: "abcdef1234567890",
            subject: input.commitMessage ?? "commit",
          },
          push: { status: "skipped_not_requested" },
          pr: { status: "skipped_not_requested" },
          toast: { title: "Committed", description: "Local commit created" },
        };
      }),
  } as unknown as GitWorkflowService.GitWorkflowService["Service"]);

  const usageLayer = Layer.succeed(UsageService.UsageService, {
    readSummary: () => Effect.die("global readSummary must not be called"),
    refreshRates: Effect.succeed({
      status: "fresh" as const,
      source: "test",
      fetchedAt: "2026-12-17T00:00:00.000Z",
      knownModels: NonNegativeInt.make(1),
    }),
    getRateTable: Effect.succeed(
      createOverrideRateTable({
        "builder-model": { inputCostPerMillionTokens: 1_000, outputCostPerMillionTokens: 1_000 },
        "foreman-model": { inputCostPerMillionTokens: 1_000, outputCostPerMillionTokens: 1_000 },
      }),
    ),
  });

  const configLayer = ServerConfig.ServerConfig.layerTest("/workspace/demo", {
    prefix: "t3-workshop-factory-test-",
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
    usageLayer,
  );

  const groupTurnsSeen: WorkshopGroupTurnRunner.WorkshopGroupTurnInput[] = [];
  const turnRunnerLayer = Layer.succeed(WorkshopGroupTurnRunner.WorkshopGroupTurnRunner, {
    runTurn: (input: WorkshopGroupTurnRunner.WorkshopGroupTurnInput) =>
      Effect.gen(function* () {
        groupTurnsSeen.push(input);
        if (options?.onGroupTurn) {
          return yield* options.onGroupTurn(input);
        }
        return { text: "(pass)", interrupted: false };
      }),
    evictRoom: () => Effect.void,
    evictMember: () => Effect.void,
  });

  const agentsLayer = WorkshopAgentsService.layer.pipe(Layer.provide(baseLayer));
  const roomsLayer = WorkshopGroupRoomsService.layer.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, agentsLayer, turnRunnerLayer)),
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
    committedCalls,
    groupTurnsSeen,
  };
}

it.effect(
  "enforces Foreman pure-orchestrator boundary, worktree delegation, per-agent limits, and local-only commits",
  () => {
    const env = makeTestEnv();
    return Effect.gen(function* () {
      yield* runMigrations();
      yield* runWorkshopMigrations();
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("proj-1");

      // Assign Backend Builder model.
      yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-backend-builder",
          projectId,
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "builder-model",
        },
      });

      // Foreman can NEVER be delegated a coding session.
      const foremanCodingErr = yield* factory
        .handle({
          action: {
            type: "delegateToAgent",
            projectId,
            agentId: "starter-foreman",
            taskTitle: "Edit backend",
            taskPrompt: "Change code directly",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(foremanCodingErr.reason, "foremanCannotCode");

      // Delegating to Backend Builder opens an isolated worktree with provider-safe runtimeMode.
      const delegated = yield* factory.handle({
        action: {
          type: "delegateToAgent",
          projectId,
          agentId: "starter-backend-builder",
          taskTitle: "Add invoice API",
          taskPrompt: "Implement backend API endpoint",
        },
      });
      assert.strictEqual(env.launchedCalls.length, 1);
      assert.strictEqual(env.launchedCalls[0]?.workspaceStrategy.type, "worktree");
      assert.strictEqual(env.launchedCalls[0]?.runtimeMode, "auto-accept-edits");

      // Local-only commit strictly on isolated worktree branch.
      const codingSession = delegated.state.sessions[0]!;
      yield* factory.handle({
        action: {
          type: "commitWorktree",
          projectId,
          sessionId: codingSession.id,
          commitMessage: "feat(invoices): add invoice service",
        },
      });
      assert.strictEqual(env.committedCalls.length, 1);
      assert.strictEqual(env.committedCalls[0]?.action, "commit");

      // Per-agent spend cap triggers budgetExceeded using real per-turn usage.
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_turns(
          provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id,
          ordinal, status, payload_json
        )
        VALUES(
          'pt-1', ${codingSession.threadId}, 'pth-1', 'n-1', NULL,
          1, 'completed', ${JSON.stringify({ model: "builder-model", turnTokenUsage: { inputTokens: 600, outputTokens: 0 } })}
        )
      `;
      yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-backend-builder",
          projectId,
          limits: { maxSpendUsd: 0.5, maxTokens: null, maxRetries: null, maxTurns: null },
        },
      });
      const budgetErr = yield* factory
        .handle({
          action: {
            type: "delegateToAgent",
            projectId,
            agentId: "starter-backend-builder",
            taskTitle: "Second task",
            taskPrompt: "Should trip agent spend cap",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(budgetErr.reason, "budgetExceeded");
    }).pipe(Effect.scoped, Effect.provide(env.layer));
  },
);

it.effect(
  "enforces server pause gates for external actions, loop limits, and crash-recovery reconciliation",
  () => {
    const env = makeTestEnv();
    return Effect.gen(function* () {
      yield* runMigrations();
      yield* runWorkshopMigrations();
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
      const projectId = ProjectId.make("proj-1");

      yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-backend-builder",
          projectId,
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "builder-model",
        },
      });

      // Start running work, then simulate server restart -> reconciles to interrupted + recovery gate.
      yield* factory.handle({
        action: {
          type: "delegateToAgent",
          projectId,
          agentId: "starter-backend-builder",
          taskTitle: "Build README",
          taskPrompt: "Write README",
        },
      });
      const reconciled = yield* factory.reconcileInterruptedOnStartup;
      assert.isAtLeast(reconciled, 1);

      const blockedByRecovery = yield* factory
        .handle({
          action: {
            type: "delegateToAgent",
            projectId,
            agentId: "starter-backend-builder",
            taskTitle: "Blocked",
            taskPrompt: "Blocked",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(blockedByRecovery.reason, "pausedByGate");

      const afterRecoveryState = yield* factory.handle({
        action: { type: "getState", projectId },
      });
      const recoveryGate = afterRecoveryState.state.inbox.find(
        (item) => item.gateKind === "recovery" && item.status === "open",
      );
      assert.isDefined(recoveryGate);
      yield* factory.handle({
        action: {
          type: "resolveInboxItem",
          projectId,
          itemId: recoveryGate!.id,
          decision: "approved",
        },
      });

      // External action gate blocks further work until approved.
      const pushGateState = yield* factory.handle({
        action: {
          type: "requestExternalAction",
          projectId,
          actionKind: "git_push",
          title: "Push workshop branch",
          body: "Requesting push approval",
        },
      });
      const externalGate = pushGateState.state.inbox.find(
        (item) => item.gateKind === "external_action" && item.status === "open",
      );
      assert.isDefined(externalGate);

      const blockedByExternal = yield* factory
        .handle({
          action: {
            type: "delegateToAgent",
            projectId,
            agentId: "starter-backend-builder",
            taskTitle: "Keep going",
            taskPrompt: "Should be blocked",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(blockedByExternal.reason, "pausedByGate");

      yield* factory.handle({
        action: {
          type: "resolveInboxItem",
          projectId,
          itemId: externalGate!.id,
          decision: "approved",
        },
      });

      // Project turn limit triggers loopLimitExceeded.
      yield* factory.handle({
        action: { type: "updateSettings", projectId, maxAgentTurns: 1 },
      });
      const loopErr = yield* factory
        .handle({
          action: {
            type: "delegateToAgent",
            projectId,
            agentId: "starter-backend-builder",
            taskTitle: "Over turn cap",
            taskPrompt: "Should fail loop cap",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(loopErr.reason, "loopLimitExceeded");
    }).pipe(Effect.scoped, Effect.provide(env.layer));
  },
);

it.effect(
  "runs Hermes-style group chat rooms with inter-agent handoffs, settlement, member edits, and zero separate sidebar sessions",
  () => {
    let helperTurns = 0;
    let hermesTurns = 0;
    const env = makeTestEnv({
      onGroupTurn: (input) =>
        Effect.sync(() => {
          if (input.agentName === "Helper1") {
            helperTurns += 1;
            if (helperTurns === 1) {
              return { text: "Hi &hermes - sending a hello your way!", interrupted: false };
            }
            return { text: "(pass)", interrupted: false };
          }
          if (input.agentName === "Hermes") {
            hermesTurns += 1;
            if (hermesTurns === 1) {
              return {
                text: "Hi &helper1 - hello received! Ready to collaborate.",
                interrupted: false,
              };
            }
            return { text: "(pass)", interrupted: false };
          }
          return { text: "(pass)", interrupted: false };
        }),
    });

    return Effect.gen(function* () {
      yield* runMigrations();
      yield* runWorkshopMigrations();
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
      const rooms = yield* WorkshopGroupRoomsService.WorkshopGroupRoomsService;
      const projectId = ProjectId.make("proj-1");

      const helper1 = (yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId,
          name: "Helper1",
          roleDescription: "Research helper",
          color: "amber",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "foreman-model",
        },
      })).agent!;

      const hermes = (yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId,
          name: "Hermes",
          roleDescription: "Systems engineer",
          color: "indigo",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "builder-model",
        },
      })).agent!;

      const created = yield* factory.handle({
        action: {
          type: "createGroupRoom",
          projectId,
          memberAgentIds: [helper1.id, hermes.id],
          purpose: "Coordinate on tasks",
        },
      });
      const room = created.state.rooms[0]!;
      assert.strictEqual(room.name, "Helper1, Hermes");
      assert.strictEqual(room.members.length, 2);

      yield* factory.handle({
        action: {
          type: "sendRoomMessage",
          projectId,
          roomId: room.id,
          content: "send hi to each other",
        },
      });
      yield* rooms.awaitRoomIdle(room.id);

      const after = yield* factory.handle({ action: { type: "getState", projectId } });
      const updatedRoom = after.state.rooms.find((r) => r.id === room.id)!;
      assert.strictEqual(updatedRoom.status, "settled");
      assert.strictEqual(env.launchedCalls.length, 0);
      assert.strictEqual(after.state.sessions.length, 0);
      assert.isTrue(updatedRoom.events.some((ev) => ev.kind === "handoff"));
      assert.isTrue(updatedRoom.events.some((ev) => ev.kind === "settled"));

      // Group chat rooms remain usable even with a stale worktree recovery gate open.
      yield* factory.handle({
        action: {
          type: "requestExternalAction",
          projectId,
          actionKind: "git_push",
          title: "Stale push gate",
          body: "Old worktree gate",
        },
      });
      yield* factory
        .handle({
          action: { type: "resumeExecution", projectId },
        })
        .pipe(Effect.ignore);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'interrupted'
        WHERE project_id = ${projectId}
      `;
      yield* factory.handle({
        action: {
          type: "sendRoomMessage",
          projectId,
          roomId: room.id,
          content: "Quick status check",
        },
      });
      yield* rooms.awaitRoomIdle(room.id);
    }).pipe(Effect.scoped, Effect.provide(env.layer));
  },
);
