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
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type GitRunStackedActionInput,
  type ServerProvider,
  type UsageSummary,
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

function makeTestEnv(options?: {
  readonly turnStatus?: "running" | "completed";
  readonly measuredCostUsd?: number;
  readonly onGroupTurn?: (
    input: WorkshopGroupTurnRunner.WorkshopGroupTurnInput,
  ) => Effect.Effect<
    WorkshopGroupTurnRunner.WorkshopGroupTurnOutput,
    WorkshopGroupTurnRunner.WorkshopGroupTurnError
  >;
}) {
  let turnStatus = options?.turnStatus ?? "running";
  let measuredCostUsd = options?.measuredCostUsd ?? 1.25;
  const launchedCalls: ThreadLaunchService.ThreadLaunchInput[] = [];
  const committedCalls: GitRunStackedActionInput[] = [];
  const threadWorktrees = new Map<
    string,
    { readonly worktreePath: string; readonly branch: string }
  >();
  let threadCounter = 0;

  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("dev-replay"),
    driver: ProviderDriverKind.make("devReplay"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: IsoDateTime.make("2026-12-17T00:00:00.000Z"),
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
              id: ProjectId.make("proj-1"),
              title: "Workshop V2 Demo",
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
        const branch =
          input.workspaceStrategy.type === "worktree"
            ? (input.workspaceStrategy.branch ?? `workshop/branch-${threadCounter}`)
            : input.workspaceStrategy.type === "existing_worktree"
              ? (input.workspaceStrategy.branch ?? `workshop/branch-${threadCounter}`)
              : null;
        const worktreePath =
          input.workspaceStrategy.type === "existing_worktree"
            ? input.workspaceStrategy.worktreePath
            : input.workspaceStrategy.type === "worktree"
              ? `/workspace/worktrees/${threadId}`
              : null;
        if (worktreePath && branch) {
          threadWorktrees.set(threadId, { worktreePath, branch });
        }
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
      Effect.sync(() => {
        const wt = threadWorktrees.get(threadId);
        return {
          id: threadId,
          status: turnStatus === "running" ? "running" : "completed",
          activeRunId: turnStatus === "running" ? "run-active" : null,
          latestRunCompletedAt: turnStatus === "completed" ? "2026-12-17T00:05:00.000Z" : null,
          worktreePath: wt?.worktreePath ?? null,
          branch: wt?.branch ?? null,
          archivedAt: null,
          deletedAt: null,
          lastError: null,
        };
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
    readSummary: () =>
      Effect.sync(
        () =>
          ({
            version: USAGE_CONTRACT_VERSION,
            sinceDay: UsageDay.make("2026-11-18"),
            untilDay: UsageDay.make("2026-12-17"),
            timeZone: "UTC",
            resolution: "day",
            sources: [],
            buckets: [
              {
                day: UsageDay.make("2026-12-17"),
                provider: "codex",
                model: "foreman-model",
                totals: {
                  uncachedInputTokens: NonNegativeInt.make(4000),
                  cachedInputTokens: NonNegativeInt.make(1000),
                  cacheCreationTokens: NonNegativeInt.make(0),
                  outputTokens: NonNegativeInt.make(1200),
                  reasoningTokens: NonNegativeInt.make(0),
                },
                costUsd: measuredCostUsd,
                cacheSavingsUsd: 0,
                costSource: "providerReported",
                records: NonNegativeInt.make(2),
                unpricedRecords: NonNegativeInt.make(0),
                sessions: NonNegativeInt.make(1),
              },
            ],
            pricing: {
              status: "fresh",
              source: "test",
              fetchedAt: "2026-12-17T00:00:00.000Z",
              knownModels: NonNegativeInt.make(1),
            },
          }) as unknown as UsageSummary,
      ),
    refreshRates: Effect.succeed({
      status: "fresh" as const,
      source: "test",
      fetchedAt: "2026-12-17T00:00:00.000Z",
      knownModels: NonNegativeInt.make(1),
    }),
    getRateTable: Effect.succeed(
      createOverrideRateTable({
        "builder-model": {
          inputCostPerMillionTokens: 1_000,
          outputCostPerMillionTokens: 1_000,
        },
        "foreman-model": {
          inputCostPerMillionTokens: 1_000,
          outputCostPerMillionTokens: 1_000,
        },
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
  const factoryLayer = WorkshopFactoryService.layer.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, agentsLayer, roomsLayer)),
  );

  return {
    layer: Layer.mergeAll(baseLayer, agentsLayer, roomsLayer, factoryLayer),
    launchedCalls,
    committedCalls,
    groupTurnsSeen,
    setTurnStatus: (next: "running" | "completed") => {
      turnStatus = next;
    },
    setMeasuredCostUsd: (cost: number) => {
      measuredCostUsd = cost;
    },
  };
}

it.effect(
  "enforces Foreman pure-orchestrator boundary, multi-agent worktree delegation, Code Simplifier review, ephemeral sub-agent, and local-only commits",
  () => {
    const env = makeTestEnv({ turnStatus: "running" });
    return Effect.gen(function* () {
      yield* runMigrations();
      yield* runWorkshopMigrations();
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
      const projectId = ProjectId.make("proj-1");

      // Unassigned Foreman cannot start Group Chat execution (zero silent default).
      const unassignedErr = yield* factory
        .handle({
          action: {
            type: "sendGroupMessage",
            projectId,
            content: "Build a backend API endpoint for user profiles",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(unassignedErr.reason, "agentModelUnassigned");

      // Assign distinct predefined models to Foreman, Backend Builder, and Code Simplifier.
      yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-foreman",
          projectId,
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "foreman-model",
        },
      });
      yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-backend-builder",
          projectId,
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "builder-model",
        },
      });
      yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-code-simplifier",
          projectId,
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "reviewer-model",
        },
      });

      // Foreman can never be delegated a direct coding session.
      const foremanCodeErr = yield* factory
        .handle({
          action: {
            type: "delegateToAgent",
            projectId,
            agentId: "starter-foreman",
            taskTitle: "Edit code directly",
            taskPrompt: "Write server code directly",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(foremanCodeErr.reason, "foremanCannotCode");

      // Send a backend goal: Foreman delegates to Backend Builder using builder-model in an isolated worktree.
      const delegated = yield* factory.handle({
        action: {
          type: "sendGroupMessage",
          projectId,
          content: "Build a backend API service and sqlite migration for invoices",
        },
      });
      assert.strictEqual(env.launchedCalls.length, 1);
      assert.strictEqual(env.launchedCalls[0]?.modelSelection.model, "builder-model");
      assert.strictEqual(env.launchedCalls[0]?.workspaceStrategy.type, "worktree");
      assert.strictEqual(delegated.state.sessions.length, 1);
      assert.strictEqual(delegated.state.sessions[0]?.agentId, "starter-backend-builder");
      assert.strictEqual(delegated.state.spend.pricingStatus, "unavailable");

      // Mark coding turn completed and sync -> Code Readability & Simplifier automatically launches in same worktree.
      env.setTurnStatus("completed");
      const synced = yield* factory.handle({
        action: { type: "syncSessions", projectId },
      });
      assert.strictEqual(env.launchedCalls.length, 2);
      assert.strictEqual(env.launchedCalls[1]?.modelSelection.model, "reviewer-model");
      assert.strictEqual(env.launchedCalls[1]?.workspaceStrategy.type, "existing_worktree");
      assert.isTrue(synced.state.sessions.some((s) => s.kind === "review"));

      // Local-only commit strictly on isolated worktree branch (never pushes/merges).
      const codingSession = synced.state.sessions.find((s) => s.kind === "coding");
      assert.isDefined(codingSession);
      yield* factory.handle({
        action: {
          type: "commitWorktree",
          projectId,
          sessionId: codingSession!.id,
          commitMessage: "feat(invoices): add invoice service",
        },
      });
      assert.strictEqual(env.committedCalls.length, 1);
      assert.strictEqual(env.committedCalls[0]?.action, "commit");

      // Goal matching no specialist spawns an ephemeral general sub-agent tracked under Foreman (not added to permanent roster).
      const beforeAgentCount = (yield* agents.listAgents(projectId)).length;
      const ephemeral = yield* factory.handle({
        action: {
          type: "sendGroupMessage",
          projectId,
          content: "Draft release changelog notes for version 2",
        },
      });
      const afterAgentCount = (yield* agents.listAgents(projectId)).length;
      assert.strictEqual(afterAgentCount, beforeAgentCount);
      const subagentSession = ephemeral.state.sessions.find((s) => s.kind === "general_subagent");
      assert.isDefined(subagentSession);
      assert.strictEqual(subagentSession?.agentId, "starter-foreman");
      assert.isTrue(ephemeral.state.inbox.some((item) => item.kind === "subagent_output"));
    }).pipe(Effect.provide(env.layer));
  },
);

it.effect(
  "enforces server pause gates for external actions, spend caps, loop limits, and crash-recovery reconciliation",
  () => {
    const env = makeTestEnv({ turnStatus: "running", measuredCostUsd: 1.0 });
    return Effect.gen(function* () {
      yield* runMigrations();
      yield* runWorkshopMigrations();
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
      const projectId = ProjectId.make("proj-1");

      yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-foreman",
          projectId,
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "foreman-model",
        },
      });

      // 1. Start running work, then simulate server restart -> reconciles to interrupted + recovery gate.
      yield* factory.handle({
        action: {
          type: "sendGroupMessage",
          projectId,
          content: "Write project README overview",
        },
      });
      const reconciled = yield* factory.reconcileInterruptedOnStartup;
      assert.strictEqual(reconciled, 1);

      // Blocked until recovery gate is approved.
      const blockedByRecovery = yield* factory
        .handle({
          action: { type: "sendGroupMessage", projectId, content: "Continue work" },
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

      // 2. External/irreversible action (git_push) pauses execution and blocks further work until approved.
      const pushGateState = yield* factory.handle({
        action: {
          type: "requestExternalAction",
          projectId,
          actionKind: "git_push",
          title: "Push workshop branch to origin",
          body: "Requesting approval to push isolated branch.",
        },
      });
      const externalGate = pushGateState.state.inbox.find(
        (item) => item.gateKind === "external_action" && item.status === "open",
      );
      assert.isDefined(externalGate);

      const blockedByExternal = yield* factory
        .handle({
          action: { type: "sendGroupMessage", projectId, content: "Keep going" },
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

      // 3. Spend cap breach (from real per-turn token usage on this project's thread) pauses execution with budget_limit gate.
      const sql = yield* SqlClient.SqlClient;
      const beforeBudgetState = yield* factory.handle({ action: { type: "getState", projectId } });
      const activeThreadId = beforeBudgetState.state.sessions[0]!.threadId;
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_turns(
          provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id,
          ordinal, status, payload_json
        )
        VALUES(
          'pt-budget-1', ${activeThreadId}, 'pth-budget-1', 'n-budget-1', NULL,
          1, 'completed', ${JSON.stringify({ model: "foreman-model", turnTokenUsage: { inputTokens: 600, outputTokens: 400 } })}
        )
      `;
      yield* factory.handle({
        action: { type: "updateSettings", projectId, maxSpendUsd: 0.5 },
      });
      const budgetErr = yield* factory
        .handle({
          action: { type: "sendGroupMessage", projectId, content: "Do more work" },
        })
        .pipe(Effect.flip);
      assert.strictEqual(budgetErr.reason, "budgetExceeded");

      // Raise cap, approve budget gate, then test loop limit.
      const budgetState = yield* factory.handle({ action: { type: "getState", projectId } });
      const budgetGate = budgetState.state.inbox.find(
        (item) => item.gateKind === "budget_limit" && item.status === "open",
      );
      assert.isDefined(budgetGate);
      yield* factory.handle({
        action: { type: "updateSettings", projectId, maxSpendUsd: 50, maxAgentTurns: 1 },
      });
      yield* factory.handle({
        action: {
          type: "resolveInboxItem",
          projectId,
          itemId: budgetGate!.id,
          decision: "approved",
        },
      });

      const loopErr = yield* factory
        .handle({
          action: { type: "sendGroupMessage", projectId, content: "Trigger loop guard" },
        })
        .pipe(Effect.flip);
      assert.strictEqual(loopErr.reason, "loopLimitExceeded");
    }).pipe(Effect.provide(env.layer));
  },
);

it.effect(
  "routes &agent summons in Group Chat, auto-pulls summoned agents into roster, and enforces per-agent spend caps",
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
          agentId: "starter-foreman",
          projectId,
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "foreman-model",
        },
      });

      const custom = yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId,
          name: "DB Architect",
          roleDescription: "Designs SQLite schemas and indexes.",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "builder-model",
        },
      });
      const dbAgent = custom.agent!;

      // Summoning &db-architect pulls it into the project roster automatically and delegates directly to it.
      const summoned = yield* factory.handle({
        action: {
          type: "sendGroupMessage",
          projectId,
          content: "&db-architect review the workshop table indexes",
        },
      });
      assert.isTrue(summoned.state.roster.some((member) => member.id === dbAgent.id));
      assert.isTrue(summoned.state.sessions.some((session) => session.agentId === dbAgent.id));

      // Per-agent spend cap tighter than project cap triggers a budgetExceeded pause gate using this agent's real turns.
      const sql = yield* SqlClient.SqlClient;
      const dbSession = summoned.state.sessions.find((session) => session.agentId === dbAgent.id)!;
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_turns(
          provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id,
          ordinal, status, payload_json
        )
        VALUES(
          'pt-db-1', ${dbSession.threadId}, 'pth-db-1', 'n-db-1', NULL,
          1, 'completed', ${JSON.stringify({ model: "builder-model", turnTokenUsage: { inputTokens: 500, outputTokens: 0 } })}
        )
      `;
      yield* agents.handle({
        action: {
          type: "update",
          agentId: dbAgent.id,
          projectId,
          limits: {
            maxSpendUsd: 0.25,
            maxTokens: null,
            maxRetries: null,
            maxTurns: null,
          },
        },
      });
      const capErr = yield* factory
        .handle({
          action: {
            type: "sendGroupMessage",
            projectId,
            content: "&db-architect run another pass",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(capErr.reason, "budgetExceeded");
    }).pipe(Effect.provide(env.layer));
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
      const projectId = ProjectId.make("proj-1");

      const createdHelper = yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId,
          name: "Helper1",
          roleDescription: "Facilitates collaboration",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "builder-model",
        },
      });
      const createdHermes = yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId,
          name: "Hermes",
          roleDescription: "Architecture and backend partner",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "foreman-model",
        },
      });
      const helperId = createdHelper.agent!.id;
      const hermesId = createdHermes.agent!.id;

      const createdRoom = yield* factory.handle({
        action: {
          type: "createGroupRoom",
          projectId,
          memberAgentIds: [helperId, hermesId],
        },
      });
      const room = createdRoom.state.rooms[0]!;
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

      const roomsService = yield* WorkshopGroupRoomsService.WorkshopGroupRoomsService;
      yield* roomsService.awaitRoomIdle(room.id);
      const latest = yield* factory.handle({ action: { type: "getState", projectId } });
      const settledRoom = latest.state.rooms.find((r) => r.id === room.id)!;

      assert.strictEqual(settledRoom.status, "settled");
      // Sessionless Hermes architecture: ZERO separate sidebar C3 threads launched!
      assert.strictEqual(env.launchedCalls.length, 0);

      // Verify exact conversation flow: user -> helper1 -> handoff(hermes) -> hermes -> handoff(helper1) -> settled.
      const kinds = settledRoom.events.map((ev) => ev.kind);
      assert.deepStrictEqual(kinds, ["user", "member", "handoff", "member", "handoff", "settled"]);
      assert.strictEqual(settledRoom.events[1]?.agentName, "Helper1");
      assert.deepStrictEqual(settledRoom.events[2]?.askedSlugs, ["hermes"]);
      assert.strictEqual(settledRoom.events[3]?.agentName, "Hermes");
      assert.deepStrictEqual(settledRoom.events[4]?.askedSlugs, ["helper1"]);
      assert.include(settledRoom.events[5]?.content ?? "", "Settled");

      // Verify Hermes saw Helper1's greeting in its delta prompt!
      const hermesPrompt = env.groupTurnsSeen.find((t) => t.agentName === "Hermes")?.prompt ?? "";
      assert.include(hermesPrompt, "Hi &hermes - sending a hello your way!");
      assert.include(hermesPrompt, "&helper1 (Helper1)");

      // Manage members (add a third seated agent) + rename + delete room.
      const updatedMembers = yield* factory.handle({
        action: {
          type: "updateGroupRoomMembers",
          projectId,
          roomId: room.id,
          memberAgentIds: [helperId, hermesId, "starter-foreman"],
        },
      });
      assert.strictEqual(updatedMembers.state.rooms[0]?.members.length, 3);

      const renamed = yield* factory.handle({
        action: {
          type: "updateGroupRoomSettings",
          projectId,
          roomId: room.id,
          name: "Core Squad",
          purpose: "Coordinate feature planning",
        },
      });
      assert.strictEqual(renamed.state.rooms[0]?.name, "Core Squad");
      assert.strictEqual(renamed.state.rooms[0]?.purpose, "Coordinate feature planning");

      const afterDelete = yield* factory.handle({
        action: { type: "deleteGroupRoom", projectId, roomId: room.id },
      });
      assert.strictEqual(afterDelete.state.rooms.length, 0);
    }).pipe(Effect.provide(env.layer));
  },
);

it.effect(
  "allows sessionless group chat rooms even when a stale worktree recovery/external gate is open, while still respecting explicit pause",
  () => {
    const env = makeTestEnv({
      onGroupTurn: (input) =>
        Effect.succeed({
          text: input.agentName === "Helper1" ? "Hello from Helper1!" : "(pass)",
          interrupted: false,
        }),
    });

    return Effect.gen(function* () {
      yield* runMigrations();
      yield* runWorkshopMigrations();
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
      const roomsService = yield* WorkshopGroupRoomsService.WorkshopGroupRoomsService;
      const projectId = ProjectId.make("proj-1");

      const h1 = (yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId,
          name: "Helper1",
          roleDescription: "Helper",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "builder-model",
        },
      })).agent!;
      const h2 = (yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId,
          name: "Hermes",
          roleDescription: "Partner",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "foreman-model",
        },
      })).agent!;

      const room = (yield* factory.handle({
        action: {
          type: "createGroupRoom",
          projectId,
          memberAgentIds: [h1.id, h2.id],
        },
      })).state.rooms[0]!;

      // Simulate a stale interrupted coding worktree + open recovery gate from a prior server restart.
      yield* factory.handle({
        action: {
          type: "requestExternalAction",
          projectId,
          actionKind: "git_push",
          title: "Push old worktree",
          body: "Old coding session wanted to push",
        },
      });
      // Simulate crash-recovery interrupted status alongside the open worktree gate.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'interrupted'
        WHERE project_id = ${projectId}
      `;

      // Conversational group chat still works and persists user + agent messages!
      yield* factory.handle({
        action: {
          type: "sendRoomMessage",
          projectId,
          roomId: room.id,
          content: "Say hello",
        },
      });
      yield* roomsService.awaitRoomIdle(room.id);

      const reloaded = yield* factory.handle({ action: { type: "getState", projectId } });
      const persistedRoom = reloaded.state.rooms.find((r) => r.id === room.id)!;
      assert.strictEqual(persistedRoom.status, "settled");
      assert.isTrue(
        persistedRoom.events.some((ev) => ev.kind === "user" && ev.content === "Say hello"),
      );
      assert.isTrue(
        persistedRoom.events.some(
          (ev) => ev.kind === "member" && ev.content === "Hello from Helper1!",
        ),
      );

      // Explicit user pause STILL blocks sending until resumed.
      yield* factory.handle({ action: { type: "pauseExecution", projectId } });
      const pausedErr = yield* factory
        .handle({
          action: {
            type: "sendRoomMessage",
            projectId,
            roomId: room.id,
            content: "Should be blocked while paused",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(pausedErr.reason, "pausedByGate");
    }).pipe(Effect.provide(env.layer));
  },
);
