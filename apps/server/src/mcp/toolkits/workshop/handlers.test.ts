import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as UsageService from "../../../usage/UsageService.ts";
import type { RateTable } from "../../../usage/usagePricing.ts";
import * as WorkshopAgentCatalog from "../../../workshop/WorkshopAgentCatalog.ts";
import * as WorkshopAgentsService from "../../../workshop/WorkshopAgentsService.ts";
import * as WorkshopExecutionPolicy from "../../../workshop/WorkshopExecutionPolicy.ts";
import * as WorkshopFactoryService from "../../../workshop/WorkshopFactoryService.ts";
import * as WorkshopGroupRoomsService from "../../../workshop/WorkshopGroupRoomsService.ts";
import * as WorkshopGroupTurnRunner from "../../../workshop/WorkshopGroupTurnRunner.ts";
import * as WorkshopWorkflowService from "../../../workshop/WorkshopWorkflowService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ToolFailures from "../../ToolFailures.ts";
import * as WorkshopHandlers from "./handlers.ts";
import { WorkshopToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("proj-mcp-workshop");
const CALLER_THREAD_ID = ThreadId.make("thread-caller-1");
const FIXED_ISSUED_AT = 1_766_361_600_000;

function makeShell(
  id: ThreadId,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode = "default",
): OrchestrationV2ThreadShell {
  return {
    id,
    projectId: PROJECT_ID,
    title: "Caller",
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    },
    runtimeMode,
    interactionMode,
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    activeRunId: "run-active-1",
    pendingBackgroundTasks: [],
    lineage: { parentThreadId: null, kind: "root" },
    creationSource: "server",
    branch: null,
    worktreePath: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    latestTurn: null,
    session: {
      status: "running",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  } as unknown as OrchestrationV2ThreadShell;
}

function makeTestLayer(options: {
  readonly callerRuntimeMode: RuntimeMode;
  readonly callerInteractionMode?: ProviderInteractionMode;
  readonly launched: Array<{ threadId: ThreadId; runtimeMode: RuntimeMode; text: string }>;
  readonly sent: Array<{ threadId: ThreadId; text: string }>;
}) {
  let seq = 0;
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
    [
      CALLER_THREAD_ID,
      makeShell(
        CALLER_THREAD_ID,
        options.callerRuntimeMode,
        options.callerInteractionMode ?? "default",
      ),
    ],
  ]);

  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: IsoDateTime.make("2026-12-22T00:00:00.000Z"),
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
    models: [
      {
        slug: "gemini-4-neon",
        name: "Gemini Neon",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };

  const base = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-workshop-mcp-" }),
    ServerSettings.layerTest(),
    Layer.succeed(UsageService.UsageService, {
      getRateTable: Effect.succeed(new Map() as RateTable),
    } as unknown as UsageService.UsageService["Service"]),
    Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([provider]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    Layer.succeed(ProjectService.ProjectService, {
      getById: (id: ProjectId) =>
        Effect.succeed(
          id === PROJECT_ID
            ? Option.some({
                id: PROJECT_ID,
                title: "MCP Test",
                workspaceRoot: process.cwd(),
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                archivedAt: null,
                deletedAt: null,
              })
            : Option.none(),
        ),
    } as unknown as ProjectService.ProjectService["Service"]),
    Layer.succeed(GitWorkflowService.GitWorkflowService, {
      repositoryRoot: (cwd: string) => Effect.succeed(cwd),
      currentBranch: () => Effect.succeed("main"),
    } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
    Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
      launch: (input: ThreadLaunchService.ThreadLaunchInput) =>
        Effect.sync(() => {
          seq += 1;
          const threadId = ThreadId.make(`thread-worker-${seq}`);
          const branch =
            input.workspaceStrategy.type === "worktree"
              ? (input.workspaceStrategy.branch ?? `wt-${seq}`)
              : null;
          const worktreePath =
            input.workspaceStrategy.type === "worktree" ? `/tmp/wt-${branch}` : null;
          shells.set(threadId, makeShell(threadId, input.runtimeMode, input.interactionMode));
          options.launched.push({
            threadId,
            runtimeMode: input.runtimeMode,
            text: input.initialMessage?.text ?? "",
          });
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
    } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
    Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
      sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
        Effect.sync(() => {
          options.sent.push({ threadId: input.threadId, text: input.text });
        }),
    } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
  );

  const catalogLayer = WorkshopAgentCatalog.layer;
  const policyLayer = WorkshopExecutionPolicy.layer;
  const agentsLayer = WorkshopAgentsService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(catalogLayer, policyLayer)),
  );
  const roomsLayer = WorkshopGroupRoomsService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        agentsLayer,
        Layer.succeed(
          WorkshopGroupTurnRunner.WorkshopGroupTurnRunner,
          {} as unknown as WorkshopGroupTurnRunner.WorkshopGroupTurnRunner["Service"],
        ),
      ),
    ),
  );
  const workflowsLayer = WorkshopWorkflowService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(agentsLayer, roomsLayer)),
  );
  const factoryLayer = WorkshopFactoryService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(agentsLayer, roomsLayer, workflowsLayer)),
  );

  const workshopServices = factoryLayer.pipe(
    Layer.provideMerge(base),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  const testClient = McpSchema.McpServerClient.of({
    clientId: 1,
    clientCapabilities: {},
    clientInfo: { name: "workshop-mcp-test", version: "1.0.0" },
    protocolVersion: "2025-06-18",
    initializePayload: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "workshop-mcp-test", version: "1.0.0" },
    },
    getClient: Effect.die("Not used in tests"),
  });

  return McpHttpServer.toolkitRegistration(WorkshopToolkit, WorkshopHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(Layer.succeed(McpSchema.McpServerClient, testClient)),
    Layer.provide(ToolFailures.layer),
    Layer.provideMerge(workshopServices),
  );
}

function makeScope(
  overrides?: Partial<McpInvocationContext.McpInvocationScope>,
): McpInvocationContext.McpInvocationScope {
  return {
    environmentId: EnvironmentId.make("env-test"),
    capabilities: new Set(["orchestration"]),
    issuedAt: FIXED_ISSUED_AT,
    requestNamespace: "req-1",
    thread: {
      threadId: CALLER_THREAD_ID,
      providerSessionId: "sess-1",
      providerInstanceId: ProviderInstanceId.make("antigravity"),
    },
    client: undefined,
    workshopEnabled: true,
    workshopFactoryEnabled: true,
    ...overrides,
  };
}

function parseResult(res: {
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
}) {
  const text = res.content.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

it.effect(
  "enforces workshopEnabled gating, bounded memory_add, and security-scanned skill_propose",
  () => {
    WorkshopHandlers.resetDelegationTrackerForTests();
    const launched: Array<{ threadId: ThreadId; runtimeMode: RuntimeMode; text: string }> = [];
    const sent: Array<{ threadId: ThreadId; text: string }> = [];
    return Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      yield* agents.ensureStarterAgents;

      // 1. Disabled workshopEnabled hides the tool at MCP discovery & invocation.
      const disabledExit = yield* mcp
        .callTool({ name: "workshop_profile", arguments: { action: "agents_list" } })
        .pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            makeScope({ workshopEnabled: false }),
          ),
          Effect.exit,
        );
      expect(Exit.isFailure(disabledExit)).toBe(true);

      // 2. Enabled workshop lists project agents.
      const listRes = yield* mcp
        .callTool({ name: "workshop_profile", arguments: { action: "agents_list" } })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(listRes.isError).not.toBe(true);
      const listed = parseResult(listRes);
      const listedAgents = listed.agents as Array<{ id: string; slug: string }>;
      expect(listedAgents.length).toBeGreaterThanOrEqual(4);
      const builder = listedAgents.find((a) => a.slug === "backend-builder")!;

      // 3. memory_add writes bounded project memory and memory_read reads it back.
      const addRes = yield* mcp
        .callTool({
          name: "workshop_profile",
          arguments: {
            action: "memory_add",
            agentId: builder.slug,
            target: "memory",
            content: "Always run vp run check after modifying Effect services.",
          },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(addRes.isError).not.toBe(true);

      const readRes = yield* mcp
        .callTool({
          name: "workshop_profile",
          arguments: { action: "memory_read", agentId: builder.slug },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      const readData = parseResult(readRes);
      expect(String(readData.memoryMarkdown)).toContain("vp run check");

      // 3b. Cross-project USER.md write is staged for user approval rather than written directly.
      const userAddRes = yield* mcp
        .callTool({
          name: "workshop_profile",
          arguments: {
            action: "memory_add",
            agentId: builder.slug,
            target: "user",
            content: "Prefer concise bullet lists.",
          },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(userAddRes.isError).not.toBe(true);
      expect(parseResult(userAddRes).inboxItemId).toBeTruthy();

      // 4. skill_propose stages a learning_proposal Inbox item instead of writing directly.
      const proposeRes = yield* mcp
        .callTool({
          name: "workshop_profile",
          arguments: {
            action: "skill_propose",
            agentId: builder.slug,
            slug: "safe-checks",
            title: "Run targeted checks",
            content:
              "---\nname: safe-checks\ndescription: Run targeted checks\n---\nUse vp run check.",
          },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      const proposed = parseResult(proposeRes);
      expect(proposed.inboxItemId).toBeTruthy();
    }).pipe(Effect.provide(makeTestLayer({ callerRuntimeMode: "full-access", launched, sent })));
  },
);

it.effect(
  "blocks silent privilege escalation from narrow callers and stages escalation pause gate",
  () => {
    WorkshopHandlers.resetDelegationTrackerForTests();
    const launched: Array<{ threadId: ThreadId; runtimeMode: RuntimeMode; text: string }> = [];
    const sent: Array<{ threadId: ThreadId; text: string }> = [];
    return Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      const sql = yield* SqlClient.SqlClient;
      yield* agents.ensureStarterAgents;

      yield* agents.handle({
        action: {
          type: "assignModelToUnassigned",
          projectId: PROJECT_ID,
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
      });

      // Narrow caller (approval-required) tries to delegate to Builder (auto-accept-edits):
      // MUST NOT launch worker silently; MUST stage an escalation pause gate in Dashboard Inbox.
      const res = yield* mcp
        .callTool({
          name: "workshop_factory",
          arguments: {
            action: "delegate",
            agentId: "backend-builder",
            goal: "Implement the new payment endpoint",
          },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(res.isError).not.toBe(true);
      const parsed = parseResult(res);
      expect(parsed.status).toBe("escalation_required");
      expect(parsed.inboxItemId).toBeTruthy();
      expect(launched).toHaveLength(0);

      const gates = yield* sql<{ readonly gate_kind: string; readonly status: string }>`
        SELECT gate_kind, status FROM workshop_inbox_items WHERE id = ${String(parsed.inboxItemId)}
      `;
      expect(gates[0]).toEqual({ gate_kind: "escalation", status: "open" });

      // Approving the escalation gate via WorkshopFactoryService executes the staged delegation!
      const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
      yield* factory.handle({
        action: {
          type: "resolveInboxItem",
          projectId: PROJECT_ID,
          itemId: String(parsed.inboxItemId),
          decision: "approved",
        },
      });
      expect(launched).toHaveLength(1);
      expect(launched[0]!.text).toContain("Implement the new payment endpoint");
    }).pipe(
      Effect.provide(makeTestLayer({ callerRuntimeMode: "approval-required", launched, sent })),
    );
  },
);

it.effect(
  "allows full-access delegation in isolated worktree, deduplicates repeats, and continues thread",
  () => {
    WorkshopHandlers.resetDelegationTrackerForTests();
    const launched: Array<{ threadId: ThreadId; runtimeMode: RuntimeMode; text: string }> = [];
    const sent: Array<{ threadId: ThreadId; text: string }> = [];
    return Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const agents = yield* WorkshopAgentsService.WorkshopAgentsService;
      yield* agents.ensureStarterAgents;

      yield* agents.handle({
        action: {
          type: "assignModelToUnassigned",
          projectId: PROJECT_ID,
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
      });

      // Foreman cannot code.
      const foremanRes = yield* mcp
        .callTool({
          name: "workshop_factory",
          arguments: { action: "delegate", agentId: "foreman", goal: "Edit files" },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(foremanRes.isError).toBe(true);

      // Valid delegation to Backend Builder with outputSchema.
      const delRes = yield* mcp
        .callTool({
          name: "workshop_factory",
          arguments: {
            action: "delegate",
            agentId: "backend-builder",
            goal: "Add healthcheck route",
            outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
          },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(delRes.isError).not.toBe(true);
      const del = parseResult(delRes);
      expect(del.status).toBe("delegated");
      expect(del.worktreePath).toContain("/tmp/wt-workshop/backend-builder-");
      expect(launched).toHaveLength(1);
      expect(launched[0]!.text).toContain("Required JSON Output Schema");

      // Duplicate identical delegation is blocked by SHA-256 dedup.
      const dupRes = yield* mcp
        .callTool({
          name: "workshop_factory",
          arguments: {
            action: "delegate",
            agentId: "backend-builder",
            goal: "Add healthcheck route",
          },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(dupRes.isError).toBe(true);

      // Continue sends follow-up to the existing worker thread.
      const contRes = yield* mcp
        .callTool({
          name: "workshop_factory",
          arguments: {
            action: "continue",
            threadId: del.threadId,
            goal: "Also add a unit test for /healthz",
          },
        })
        .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
      expect(contRes.isError).not.toBe(true);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.threadId).toBe(del.threadId);
    }).pipe(Effect.provide(makeTestLayer({ callerRuntimeMode: "full-access", launched, sent })));
  },
);
