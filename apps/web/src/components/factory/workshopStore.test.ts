import {
  DEFAULT_SERVER_SETTINGS,
  NonNegativeInt,
  ProjectId,
  type ServerSettings,
  type WorkshopAgentProfile,
  type WorkshopFactoryV2State,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  hasActiveFactoryExecution,
  reconcileAgentMutationIntoState,
  resolveEffectiveProjectMcpNames,
  resolveFactoryProjectOption,
  WORKSHOP_ROLE_TEMPLATES,
} from "./workshopStore";

const PROJECT_A = ProjectId.make("proj-a");

function makeAgent(id: string, name: string): WorkshopAgentProfile {
  return {
    id,
    scope: "user",
    projectId: null,
    slug: name.toLowerCase(),
    name,
    roleDescription: "Role",
    color: "indigo",
    conversationStyle: "balanced",
    isStarter: false,
    starterKey: null,
    isActive: true,
    providerInstanceId: null,
    model: null,
    modelOptionsJson: null,
    tuningThreadId: null,
    soulMarkdown: "",
    userMarkdown: "",
    memoryMarkdown: "",
    skills: [],
    actions: {
      fileEdits: true,
      shellCommands: true,
      webSearch: false,
      browserPreview: false,
      gitLocalCommit: true,
      subagentSpawn: false,
    },
    enabledMcpServers: null,
    askBeforeActing: "smart",
    worktreePolicy: "isolated",
    limits: { maxSpendUsd: null, maxTokens: null, maxRetries: null, maxTurns: null },
    openedSessions: [],
    usage: {
      sessionCount: NonNegativeInt.make(0),
      directSessionCount: NonNegativeInt.make(0),
      factorySessionCount: NonNegativeInt.make(0),
      measuredCostUsd: 0,
      estimatedCostUsd: 0,
      totalInputTokens: NonNegativeInt.make(0),
      totalOutputTokens: NonNegativeInt.make(0),
      pricingStatus: "unavailable",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeState(overrides?: Partial<WorkshopFactoryV2State>): WorkshopFactoryV2State {
  const agent = makeAgent("a1", "Builder");
  return {
    projectId: PROJECT_A,
    settings: {
      projectId: PROJECT_A,
      maxSpendUsd: 25,
      maxAgentTurns: NonNegativeInt.make(12),
      maxRetries: NonNegativeInt.make(2),
      activeExecutionStatus: "idle",
      agentTurnsUsed: NonNegativeInt.make(0),
      retriesUsed: NonNegativeInt.make(0),
      verifyCommand: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    roster: [agent],
    availableAgents: [agent],
    messages: [],
    rooms: [],
    workflows: [],
    sessions: [],
    inbox: [],
    spend: {
      measuredCostUsd: 0,
      estimatedCostUsd: 0,
      totalInputTokens: NonNegativeInt.make(0),
      totalOutputTokens: NonNegativeInt.make(0),
      unpricedRecords: NonNegativeInt.make(0),
      pricingStatus: "unavailable",
      capUsd: 25,
      isOverCap: false,
    },
    ...overrides,
  };
}

describe("workshopStore", () => {
  it("merges global and per-project MCP server names using resolveProjectSettings", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        github: {
          enabled: true,
          transport: { type: "stdio", command: "npx", args: ["-y", "mcp-github"], env: [] },
        },
      },
      projectSettingsOverrides: {
        [PROJECT_A]: {
          mcpServers: {
            linear: {
              enabled: true,
              transport: { type: "stdio", command: "npx", args: ["-y", "mcp-linear"], env: [] },
            },
          },
        },
      },
    };
    expect(resolveEffectiveProjectMcpNames(settings, PROJECT_A)).toEqual(["github", "linear"]);
    expect(resolveEffectiveProjectMcpNames(settings, ProjectId.make("other"))).toEqual(["github"]);
  });

  it("detects active execution across both group chat rooms and workflows", () => {
    expect(hasActiveFactoryExecution(makeState())).toBe(false);
    expect(
      hasActiveFactoryExecution(
        makeState({
          workflows: [
            {
              id: "wf-1",
              projectId: PROJECT_A,
              templateKey: "feature-delivery",
              sourceRoomId: null,
              title: "Ship feature",
              goal: "Ship it",
              status: "running",
              currentStepKey: "build",
              hopCount: NonNegativeInt.make(0),
              steps: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("reconciles single-agent and bulk updates in place without redundant full refresh", () => {
    const prev = makeState();
    const updated = { ...makeAgent("a1", "Builder"), roleDescription: "Updated role" };
    const single = reconcileAgentMutationIntoState(
      prev,
      { type: "update", agentId: "a1", projectId: PROJECT_A },
      { agents: [], agent: updated },
    );
    expect(single.needsFullRefresh).toBe(false);
    expect(single.state?.availableAgents[0]?.roleDescription).toBe("Updated role");
    expect(single.state?.roster[0]?.roleDescription).toBe("Updated role");

    const bulk = reconcileAgentMutationIntoState(
      prev,
      {
        type: "assignModelToUnassigned",
        projectId: PROJECT_A,
        providerInstanceId: "antigravity" as never,
        model: "gemini-4-neon",
      },
      { agents: [updated], agent: null },
    );
    expect(bulk.needsFullRefresh).toBe(false);
    expect(bulk.state?.availableAgents[0]?.roleDescription).toBe("Updated role");
  });

  it("ships 4 well-formed one-click role templates", () => {
    expect(WORKSHOP_ROLE_TEMPLATES.map((t) => t.key)).toEqual([
      "qa_engineer",
      "security_auditor",
      "docs_adr_writer",
      "release_coordinator",
    ]);
  });

  it("resolves Factory project from last-used project before stale session storage", () => {
    const c3 = {
      key: '["env-local","project-c3"]',
      scopedKey: "env-local:project-c3",
      logicalProjectKey: "logical:c3",
    };
    const next = {
      key: '["env-local","project-next"]',
      scopedKey: "env-local:project-next",
      logicalProjectKey: "logical:next",
    };

    expect(
      resolveFactoryProjectOption({
        options: [c3, next],
        lastUsedProjectKey: next.scopedKey,
        sidebarProjectScopeKeys: [],
        storedFactoryProjectKey: c3.key,
      }),
    ).toBe(next);

    expect(
      resolveFactoryProjectOption({
        options: [c3, next],
        lastUsedProjectKey: null,
        sidebarProjectScopeKeys: [next.logicalProjectKey],
        storedFactoryProjectKey: c3.key,
      }),
    ).toBe(next);

    expect(
      resolveFactoryProjectOption({
        options: [c3, next],
        lastUsedProjectKey: null,
        sidebarProjectScopeKeys: [],
        storedFactoryProjectKey: next.key,
      }),
    ).toBe(next);
  });
});
