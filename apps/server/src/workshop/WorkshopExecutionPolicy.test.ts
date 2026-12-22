import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  McpServerName,
  ProjectId,
  ThreadId,
  type ServerSettings as ServerSettingsValue,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as UsageService from "../usage/UsageService.ts";
import { createOverrideRateTable } from "../usage/usagePricing.ts";
import {
  WorkshopExecutionPolicy,
  buildWorkshopToolOverrides,
  layer as executionPolicyLayer,
  resolveWorkshopRuntimeMode,
  turnTokenUsageToPricedRecords,
} from "./WorkshopExecutionPolicy.ts";
import { runWorkshopMigrations } from "./WorkshopSchema.ts";
import { defaultAgentActions } from "./starterAgents.ts";

describe("WorkshopExecutionPolicy", () => {
  it("resolves provider-safe runtime modes across Antigravity, Muse, Foreman, and managed ceilings", () => {
    const builderActions = defaultAgentActions("backend_builder");
    const foremanActions = defaultAgentActions("foreman");

    // Foreman and non-editing agents stay supervised regardless of askBeforeActing.
    assert.strictEqual(
      resolveWorkshopRuntimeMode({
        askBeforeActing: "minimal",
        starterKey: "foreman",
        actions: foremanActions,
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      }),
      "approval-required",
    );

    // Antigravity without native `auto` steps `minimal` down to `auto-accept-edits` (not approval-required).
    assert.strictEqual(
      resolveWorkshopRuntimeMode({
        askBeforeActing: "minimal",
        starterKey: "backend_builder",
        actions: builderActions,
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      }),
      "auto-accept-edits",
    );

    // Antigravity with native `auto` keeps `auto` for `minimal`.
    assert.strictEqual(
      resolveWorkshopRuntimeMode({
        askBeforeActing: "minimal",
        starterKey: "backend_builder",
        actions: builderActions,
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      }),
      "auto",
    );

    // Provider without `auto-accept-edits` (e.g. Muse) steps `smart` down to `approval-required`.
    assert.strictEqual(
      resolveWorkshopRuntimeMode({
        askBeforeActing: "smart",
        starterKey: "backend_builder",
        actions: builderActions,
        supportedRuntimeModes: ["approval-required", "auto", "full-access"],
      }),
      "approval-required",
    );

    // Managed policy ceiling clamps `minimal` -> `auto-accept-edits`.
    assert.strictEqual(
      resolveWorkshopRuntimeMode({
        askBeforeActing: "minimal",
        starterKey: "backend_builder",
        actions: builderActions,
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
        maxRuntimeMode: "auto-accept-edits",
      }),
      "auto-accept-edits",
    );
  });

  it("builds explicit T3 MCP allowlists and browserAccess overrides", () => {
    const settings: ServerSettingsValue = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        [McpServerName.make("github")]: {
          enabled: true,
          transport: { type: "stdio", command: "gh-mcp", args: [], env: [] },
        },
        [McpServerName.make("linear")]: {
          enabled: true,
          transport: { type: "stdio", command: "linear-mcp", args: [], env: [] },
        },
      },
    };
    const overrides = buildWorkshopToolOverrides({
      enabledMcpServers: ["github"],
      browserPreview: false,
      settings,
      projectId: ProjectId.make("proj-1"),
    });
    assert.deepStrictEqual(overrides, {
      mcpServers: { github: true, linear: false },
      browserAccess: false,
    });
  });

  it("subtracts cached input tokens from TurnTokenUsage.inputTokens to prevent double-billing", () => {
    const records = turnTokenUsageToPricedRecords({
      model: "gemini-4-neon",
      usage: {
        inputTokens: 10_000,
        cachedInputTokens: 6_000,
        cacheCreationTokens: 1_000,
        outputTokens: 500,
        otherUsage: { inputTokens: 1_500, outputTokens: 250 },
      },
    });
    assert.strictEqual(records.length, 2);
    assert.strictEqual(records[0]!.totals.uncachedInputTokens, 3_000);
    assert.strictEqual(records[1]!.totals.uncachedInputTokens, 1_500);
    assert.strictEqual(records[1]!.totals.outputTokens, 250);
  });

  it("handles legacy single-record subtraction", () => {
    const records = turnTokenUsageToPricedRecords({
      model: "gemini-4-neon",
      usage: {
        inputTokens: 10_000,
        cachedInputTokens: 7_000,
        cacheCreationTokens: 1_000,
        outputTokens: 500,
      },
    });
    assert.strictEqual(records.length, 1);
    assert.deepStrictEqual(records[0]?.totals, {
      uncachedInputTokens: 2_000,
      cachedInputTokens: 7_000,
      cacheCreationTokens: 1_000,
      outputTokens: 500,
      reasoningTokens: 0,
    });
  });

  it.effect(
    "attributes spend per project and per agent from provider_turns and room turns without cross-project or &agent-summon leakage",
    () => {
      const rateTable = createOverrideRateTable({
        "test-model": {
          inputCostPerMillionTokens: 1_000, // $0.001 per token
          outputCostPerMillionTokens: 2_000, // $0.002 per token
          cacheReadCostPerMillionTokens: 100, // $0.0001 per token
        },
      });
      const usageLayer = Layer.succeed(UsageService.UsageService, {
        readSummary: () => Effect.die("global UsageService.readSummary must not be called"),
        refreshRates: Effect.die("unused"),
        getRateTable: Effect.succeed(rateTable),
      });
      const baseLayer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NodeSqliteClient.layer({ filename: ":memory:" }),
        usageLayer,
      );
      const layer = Layer.mergeAll(baseLayer, executionPolicyLayer.pipe(Layer.provide(baseLayer)));

      return Effect.gen(function* () {
        yield* runMigrations();
        yield* runWorkshopMigrations();
        const sql = yield* SqlClient.SqlClient;
        const policy = yield* WorkshopExecutionPolicy;

        const now = "2026-12-22T00:00:00.000Z";
        yield* sql`
          INSERT INTO workshop_agents(
            id, scope, project_id, slug, name, role_description, is_starter, starter_key,
            is_active, created_at, updated_at
          )
          VALUES
            ('agent-a', 'user', NULL, 'agent-a', 'Agent A', 'Role A', 0, NULL, 1, ${now}, ${now}),
            ('agent-b', 'user', NULL, 'agent-b', 'Agent B', 'Role B', 0, NULL, 1, ${now}, ${now})
        `;
        // Project 1 coding session for Agent A (1000 input + 500 output -> $1.00 + $1.00 = $2.00)
        yield* sql`
          INSERT INTO workshop_agent_sessions(
            id, project_id, agent_id, thread_id, kind, title, summary, status, created_at, updated_at
          )
          VALUES
            ('s1', 'proj-1', 'agent-a', 'thread-1', 'coding', 'Task 1', 'Delegated task', 'completed', ${now}, ${now}),
            ('s2', 'proj-2', 'agent-b', 'thread-2', 'coding', 'Task 2', 'Delegated task', 'completed', ${now}, ${now}),
            ('s3', 'proj-1', 'agent-a', 'thread-user', 'direct', 'User chat', 'Summoned via &agent-a in chat.', 'running', ${now}, ${now})
        `;
        const turnPayload1 = JSON.stringify({
          model: "test-model",
          turnTokenUsage: { inputTokens: 1000, outputTokens: 500 },
        });
        const turnPayload2 = JSON.stringify({
          model: "test-model",
          turnTokenUsage: { inputTokens: 5000, outputTokens: 1000 },
        });
        const turnPayloadUser = JSON.stringify({
          model: "test-model",
          turnTokenUsage: { inputTokens: 9000, outputTokens: 9000 },
        });
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_turns(
            provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id,
            ordinal, status, payload_json
          )
          VALUES
            ('pt-1', 'thread-1', 'pth-1', 'n-1', NULL, 1, 'completed', ${turnPayload1}),
            ('pt-2', 'thread-2', 'pth-2', 'n-2', NULL, 1, 'completed', ${turnPayload2}),
            ('pt-3', 'thread-user', 'pth-3', 'n-3', NULL, 1, 'completed', ${turnPayloadUser})
        `;

        // Also record a room turn for Agent A in proj-1 (500 input -> $0.50).
        yield* sql`
          INSERT INTO workshop_group_rooms(id, project_id, name, created_at, updated_at)
          VALUES('room-1', 'proj-1', 'Room 1', ${now}, ${now})
        `;
        yield* policy.recordRoomTurnUsage({
          projectId: ProjectId.make("proj-1"),
          roomId: "room-1",
          agentId: "agent-a",
          providerInstanceId: "antigravity",
          model: "test-model",
          usage: {
            usageStatus: "complete",
            usageScope: "main_agent",
            hasSubagents: false,
            inputTokens: 500,
            outputTokens: 0,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            reasoningTokens: 0,
          },
        });

        const proj1Spend = yield* policy.computeProjectSpendSummary(ProjectId.make("proj-1"), 2.0);
        assert.strictEqual(proj1Spend.estimatedCostUsd, 2.5);
        assert.isTrue(proj1Spend.isOverCap);
        assert.strictEqual(proj1Spend.totalInputTokens, 1500);
        assert.strictEqual(proj1Spend.totalOutputTokens, 500);

        const proj2Spend = yield* policy.computeProjectSpendSummary(ProjectId.make("proj-2"), 10.0);
        assert.strictEqual(proj2Spend.estimatedCostUsd, 7.0);
        assert.isFalse(proj2Spend.isOverCap);

        // Agent B has $0 spend in proj-1 (must not inherit Agent A's proj-1 spend or proj-2 spend).
        const agentBLimitInProj1 = yield* policy.checkAgentLimits({
          projectId: ProjectId.make("proj-1"),
          agent: {
            id: "agent-b",
            name: "Agent B",
            limits: { maxSpendUsd: 0.5, maxTokens: null, maxRetries: null, maxTurns: null },
          },
        });
        assert.isTrue(agentBLimitInProj1.ok);

        // Agent A exceeds $2.00 cap in proj-1.
        const agentALimitInProj1 = yield* policy.checkAgentLimits({
          projectId: ProjectId.make("proj-1"),
          agent: {
            id: "agent-a",
            name: "Agent A",
            limits: { maxSpendUsd: 2.0, maxTokens: null, maxRetries: null, maxTurns: null },
          },
        });
        assert.isFalse(agentALimitInProj1.ok);

        const unusedThread = ThreadId.make("thread-1");
        assert.isString(unusedThread);
      }).pipe(Effect.provide(layer));
    },
  );
});
