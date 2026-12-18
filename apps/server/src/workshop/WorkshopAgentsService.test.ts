import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as WorkshopAgentsService from "./WorkshopAgentsService.ts";

function makeTestEnv() {
  const launchedCalls: ThreadLaunchService.ThreadLaunchInput[] = [];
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
      {
        slug: "showcase",
        name: "Showcase",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "fast-coder",
        name: "Fast Coder",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };

  const projectsMap = new Map<
    string,
    { readonly id: ProjectId; readonly title: string; readonly workspaceRoot: string }
  >([
    [
      "proj-a",
      { id: ProjectId.make("proj-a"), title: "Project A", workspaceRoot: "/workspace/proj-a" },
    ],
    [
      "proj-b",
      { id: ProjectId.make("proj-b"), title: "Project B", workspaceRoot: "/workspace/proj-b" },
    ],
  ]);

  const projectLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) => {
      const hit = projectsMap.get(id);
      return Effect.succeed(
        hit
          ? Option.some({
              ...hit,
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-12-17T00:00:00.000Z",
              updatedAt: "2026-12-17T00:00:00.000Z",
              archivedAt: null,
              deletedAt: null,
            })
          : Option.none(),
      );
    },
  } as unknown as ProjectService.ProjectService["Service"]);

  const providerLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
    getProviders: Effect.succeed([provider]),
  } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

  const launchLayer = Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
    launch: (input: ThreadLaunchService.ThreadLaunchInput) =>
      Effect.sync(() => {
        launchedCalls.push(input);
        threadCounter += 1;
        const threadId = ThreadId.make(`tune-thread-${threadCounter}`);
        return {
          threadId,
          resumed: false,
          projection: {
            thread: {
              id: threadId,
              projectId: input.projectId,
              title: input.title,
              worktreePath: null,
              branch: null,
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
        status: "idle",
        archivedAt: null,
        deletedAt: null,
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
  const configLayer = ServerConfig.ServerConfig.layerTest("/workspace/proj-a", {
    prefix: "t3-workshop-agents-test-",
  }).pipe(Layer.provide(NodeServices.layer));

  const baseLayer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    sqliteLayer,
    configLayer,
    projectLayer,
    providerLayer,
    launchLayer,
    managementLayer,
  );

  const serviceLayer = WorkshopAgentsService.layer.pipe(Layer.provide(baseLayer));

  return {
    layer: Layer.merge(baseLayer, serviceLayer),
    launchedCalls,
  };
}

it.effect(
  "seeds 5 starter agents unassigned, enforces strict model validation, and isolates project memory & progressive skills",
  () => {
    const env = makeTestEnv();
    return Effect.gen(function* () {
      yield* runMigrations();
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;

      // 1. Starter agents seed idempotently with null provider/model (zero silent defaults).
      const initial = yield* agents.handle({
        action: { type: "list", projectId: ProjectId.make("proj-a") },
      });
      assert.strictEqual(initial.agents.length, 5);
      const starterKeys = initial.agents.map((a) => a.starterKey).toSorted();
      assert.deepStrictEqual(starterKeys, [
        "backend_builder",
        "code_simplifier",
        "foreman",
        "frontend_builder",
        "task_evaluator",
      ]);
      for (const starter of initial.agents) {
        assert.strictEqual(starter.providerInstanceId, null);
        assert.strictEqual(starter.model, null);
      }

      // 2. Unassigned agent fails clearly (no silent fallback).
      const unassignedExit = yield* agents
        .resolveAgentModelSelection("starter-foreman")
        .pipe(Effect.flip);
      assert.strictEqual(unassignedExit.reason, "agentModelUnassigned");

      // 3. Invalid provider/model rejected strictly.
      const badProviderExit = yield* agents
        .handle({
          action: {
            type: "update",
            agentId: "starter-foreman",
            projectId: ProjectId.make("proj-a"),
            providerInstanceId: ProviderInstanceId.make("dev-replay"),
            model: "nonexistent-model",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(badProviderExit.reason, "providerUnavailable");

      // 4. Assign valid model + write project-scoped memory for proj-a; verify proj-b stays isolated.
      const updatedA = yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-foreman",
          projectId: ProjectId.make("proj-a"),
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "showcase",
          memoryMarkdown: "Secret fact only for Project A",
        },
      });
      assert.strictEqual(updatedA.agent?.model, "showcase");
      assert.strictEqual(updatedA.agent?.memoryMarkdown, "Secret fact only for Project A");

      const projBView = yield* agents.getAgentProfile("starter-foreman", ProjectId.make("proj-b"));
      assert.strictEqual(projBView.memoryMarkdown, "");

      // 5. Progressive-disclosure SKILL.md parses YAML frontmatter (including colon scalars) without inlining body.
      const savedSkill = yield* agents.handle({
        action: {
          type: "saveSkill",
          agentId: "starter-foreman",
          slug: "release-check",
          content: [
            "---",
            "name: Release Check: Pre-flight",
            "description: Verify checks: lint, types, and tests before delivery",
            "---",
            "",
            "# Full Body Secret Details",
            "LONG_INTERNAL_SKILL_BODY_MARKER",
          ].join("\n"),
        },
      });
      assert.strictEqual(savedSkill.skill?.name, "Release Check: Pre-flight");
      assert.strictEqual(
        savedSkill.skill?.description,
        "Verify checks: lint, types, and tests before delivery",
      );

      const preamble = yield* agents.buildTurnContext("starter-foreman", ProjectId.make("proj-a"));
      assert.isTrue(preamble.includes("Release Check: Pre-flight"));
      assert.isTrue(preamble.includes("Secret fact only for Project A"));
      assert.isFalse(preamble.includes("LONG_INTERNAL_SKILL_BODY_MARKER"));

      // 6. Personal tuning session launches native thread & tracks opened session.
      const tuned = yield* agents.handle({
        action: {
          type: "openTuningSession",
          agentId: "starter-foreman",
          projectId: ProjectId.make("proj-a"),
        },
      });
      assert.strictEqual(tuned.tuningThreadId, ThreadId.make("tune-thread-1"));
      assert.strictEqual(env.launchedCalls.length, 1);
      assert.strictEqual(tuned.agent?.openedSessions.length, 1);
      assert.strictEqual(tuned.agent?.openedSessions[0]?.kind, "tuning");

      // Re-opening reuses the live tuning thread instead of spawning duplicates.
      const tunedAgain = yield* agents.handle({
        action: {
          type: "openTuningSession",
          agentId: "starter-foreman",
          projectId: ProjectId.make("proj-a"),
        },
      });
      assert.strictEqual(tunedAgain.tuningThreadId, ThreadId.make("tune-thread-1"));
      assert.strictEqual(env.launchedCalls.length, 1);

      // 7. Project-scoped custom agent stays invisible in other projects; starters cannot be deleted.
      const createdProjAgent = yield* agents.handle({
        action: {
          type: "create",
          scope: "project",
          projectId: ProjectId.make("proj-a"),
          name: "SQL Optimizer",
          roleDescription: "Optimizes SQLite queries for Project A.",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "fast-coder",
        },
      });
      assert.isNotNull(createdProjAgent.agent);
      const projBList = yield* agents.listAgents(ProjectId.make("proj-b"));
      assert.isFalse(projBList.some((a) => a.name === "SQL Optimizer"));

      const deleteStarterErr = yield* agents
        .handle({ action: { type: "delete", agentId: "starter-foreman" } })
        .pipe(Effect.flip);
      assert.strictEqual(deleteStarterErr.reason, "cannotDeleteStarter");

      // 8. Structured profile fields, Foreman fileEdits lock, skill toggles, and unified openDirectChat.
      const foremanTryEdit = yield* agents.handle({
        action: {
          type: "update",
          agentId: "starter-foreman",
          projectId: ProjectId.make("proj-a"),
          color: "teal",
          conversationStyle: "concise",
          askBeforeActing: "always",
          worktreePolicy: "shared_root",
          enabledMcpServers: ["github", "postgres"],
          actions: {
            fileEdits: true,
            shellCommands: true,
            webSearch: true,
            browserPreview: false,
            gitLocalCommit: true,
            subagentSpawn: false,
          },
          limits: {
            maxSpendUsd: 10,
            maxTokens: 50_000 as never,
            maxRetries: 3 as never,
            maxTurns: 8 as never,
          },
        },
      });
      assert.strictEqual(foremanTryEdit.agent?.color, "teal");
      assert.strictEqual(foremanTryEdit.agent?.conversationStyle, "concise");
      assert.strictEqual(foremanTryEdit.agent?.askBeforeActing, "always");
      assert.strictEqual(foremanTryEdit.agent?.worktreePolicy, "shared_root");
      assert.deepStrictEqual(foremanTryEdit.agent?.enabledMcpServers, ["github", "postgres"]);
      assert.strictEqual(foremanTryEdit.agent?.actions.fileEdits, false);
      assert.strictEqual(foremanTryEdit.agent?.actions.gitLocalCommit, false);
      assert.strictEqual(foremanTryEdit.agent?.actions.subagentSpawn, true);
      assert.strictEqual(foremanTryEdit.agent?.limits.maxSpendUsd, 10);

      // Disabling a skill excludes it from buildTurnContext without deleting the file.
      const disabledSkill = yield* agents.handle({
        action: {
          type: "toggleSkill",
          agentId: "starter-foreman",
          projectId: ProjectId.make("proj-a"),
          slug: "release-check",
          enabled: false,
        },
      });
      assert.strictEqual(disabledSkill.agent?.skills[0]?.enabled, false);
      const preambleAfterToggle = yield* agents.buildTurnContext(
        "starter-foreman",
        ProjectId.make("proj-a"),
      );
      assert.isFalse(preambleAfterToggle.includes("Release Check: Pre-flight"));

      // Unified openDirectChat with startNew: true creates a fresh 'direct' session tracked under openedSessions.
      const directChat = yield* agents.handle({
        action: {
          type: "openDirectChat",
          agentId: "starter-foreman",
          projectId: ProjectId.make("proj-a"),
          startNew: true,
        },
      });
      assert.strictEqual(directChat.directThreadId, ThreadId.make("tune-thread-2"));
      assert.strictEqual(directChat.agent?.openedSessions[0]?.kind, "direct");
      assert.strictEqual(directChat.agent?.usage.directSessionCount, 2);
    }).pipe(Effect.provide(env.layer));
  },
);
