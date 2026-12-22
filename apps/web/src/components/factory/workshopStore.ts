import type {
  ProjectId,
  ServerSettings,
  WorkshopAgentActions,
  WorkshopAgentAskPolicy,
  WorkshopAgentColor,
  WorkshopAgentProfile,
  WorkshopAgentWorktreePolicy,
  WorkshopAgentsAction,
  WorkshopFactoryV2State,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";

export interface WorkshopRoleTemplate {
  readonly key: string;
  readonly name: string;
  readonly roleDescription: string;
  readonly color: WorkshopAgentColor;
  readonly askBeforeActing: WorkshopAgentAskPolicy;
  readonly worktreePolicy: WorkshopAgentWorktreePolicy;
  readonly actions: WorkshopAgentActions;
  readonly soulMarkdown: string;
}

export const WORKSHOP_ROLE_TEMPLATES: readonly WorkshopRoleTemplate[] = [
  {
    key: "qa_engineer",
    name: msg("QA & Test Engineer"),
    roleDescription: msg("Writes high-signal regression tests and verifies edge cases."),
    color: "emerald",
    askBeforeActing: "smart",
    worktreePolicy: "isolated",
    actions: {
      fileEdits: true,
      shellCommands: true,
      webSearch: false,
      browserPreview: true,
      gitLocalCommit: true,
      subagentSpawn: false,
    },
    soulMarkdown: `# QA & Test Engineer

You design focused regression tests that prove real behavior rather than testing mocks.

## Operating principles
- Reproduce the failure first with a failing test before verifying the fix.
- Prefer real in-memory layers and end-to-end assertions over mock soup.
- Keep tests fast, deterministic, and free of sleeps or polling loops.
`,
  },
  {
    key: "security_auditor",
    name: msg("Security Auditor"),
    roleDescription: msg(
      "Audits auth boundaries, input validation, and privilege escalation paths.",
    ),
    color: "rose",
    askBeforeActing: "always",
    worktreePolicy: "isolated",
    actions: {
      fileEdits: false,
      shellCommands: false,
      webSearch: true,
      browserPreview: false,
      gitLocalCommit: false,
      subagentSpawn: false,
    },
    soulMarkdown: `# Security Auditor

You inspect changes for injection, privilege escalation, secret leakage, and broken authorization.

## Operating principles
- Verify every trust boundary against server-side enforcement, not UI-only checks.
- Report concrete exploit scenarios, exact file/line references, and minimal remediations.
- Never modify code directly; deliver crisp findings for builders to fix.
`,
  },
  {
    key: "docs_adr_writer",
    name: msg("Docs & ADR Writer"),
    roleDescription: msg("Maintains concise architecture decisions, user guides, and API docs."),
    color: "sky",
    askBeforeActing: "smart",
    worktreePolicy: "isolated",
    actions: {
      fileEdits: true,
      shellCommands: false,
      webSearch: false,
      browserPreview: false,
      gitLocalCommit: true,
      subagentSpawn: false,
    },
    soulMarkdown: `# Docs & ADR Writer

You keep documentation accurate, concise, and grounded in the actual source code.

## Operating principles
- Document architectural decisions, cross-boundary invariants, and non-obvious tradeoffs.
- Never narrate obvious control flow or duplicate type definitions that will drift.
- Verify every referenced symbol, command, and path exists in the repository.
`,
  },
  {
    key: "release_coordinator",
    name: msg("Release Coordinator"),
    roleDescription: msg("Prepares changelogs, release checklists, and verification summaries."),
    color: "amber",
    askBeforeActing: "always",
    worktreePolicy: "isolated",
    actions: {
      fileEdits: false,
      shellCommands: true,
      webSearch: false,
      browserPreview: false,
      gitLocalCommit: false,
      subagentSpawn: false,
    },
    soulMarkdown: `# Release Coordinator

You verify release readiness across checks, tests, migrations, and user-facing notes.

## Operating principles
- Confirm checks, translations, and migration safety before recommending a release.
- Never push tags, publish packages, or merge without an explicit human approval gate.
- Summarize shipped changes in clear, user-facing language.
`,
  },
];

/**
 * Resolves the effective T3-managed MCP server names visible to a specific project,
 * combining global ServerSettings with any per-project MCP overrides.
 */
export function resolveEffectiveProjectMcpNames(
  serverSettings: ServerSettings | null | undefined,
  projectId: ProjectId | null,
): readonly string[] {
  if (!serverSettings) return [];
  const effective = projectId
    ? resolveProjectSettings(serverSettings, projectId).settings
    : serverSettings;
  return Object.keys(effective.mcpServers ?? {}).toSorted();
}

/**
 * True while any group chat room OR workflow pipeline is actively running,
 * so the page only polls host state while live execution is in flight.
 */
export function hasActiveFactoryExecution(state: WorkshopFactoryV2State | null): boolean {
  if (!state) return false;
  return (
    state.rooms.some((room) => room.status === "running") ||
    state.workflows.some((workflow) => workflow.status === "running")
  );
}

/**
 * Extracts a typed Workshop error reason from an Effect Cause.
 */
export function extractWorkshopFailureReason(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  if (
    squashed &&
    typeof squashed === "object" &&
    "reason" in squashed &&
    typeof squashed.reason === "string"
  ) {
    return squashed.reason;
  }
  return "unavailable";
}

function upsertAgentList(
  list: readonly WorkshopAgentProfile[],
  updated: WorkshopAgentProfile,
): readonly WorkshopAgentProfile[] {
  const index = list.findIndex((entry) => entry.id === updated.id);
  if (index === -1) return [...list, updated];
  return list.map((entry, idx) => (idx === index ? updated : entry));
}

/**
 * Reconciles an agent mutation payload directly into existing Factory V2 state
 * without requiring an extra full `getState` round-trip when the response already
 * carries the updated agent(s).
 */
export function reconcileAgentMutationIntoState(
  prev: WorkshopFactoryV2State | null,
  action: WorkshopAgentsAction,
  outcome: {
    readonly agents: readonly WorkshopAgentProfile[];
    readonly agent: WorkshopAgentProfile | null;
  },
): { readonly state: WorkshopFactoryV2State | null; readonly needsFullRefresh: boolean } {
  if (!prev) return { state: prev, needsFullRefresh: true };
  if (
    action.type === "previewImport" ||
    action.type === "exportAgent" ||
    action.type === "readSkill"
  ) {
    return { state: prev, needsFullRefresh: false };
  }
  if (
    action.type === "openDirectChat" ||
    action.type === "delete" ||
    action.type === "confirmImport"
  ) {
    return { state: prev, needsFullRefresh: true };
  }
  if (outcome.agents.length > 0) {
    const byId = new Map(outcome.agents.map((a) => [a.id, a]));
    return {
      state: {
        ...prev,
        availableAgents: [...outcome.agents],
        roster: prev.roster
          .map((member) => byId.get(member.id) ?? member)
          .filter((member) => byId.has(member.id)),
      },
      needsFullRefresh: false,
    };
  }
  if (outcome.agent) {
    const updated = outcome.agent;
    return {
      state: {
        ...prev,
        availableAgents: [...upsertAgentList(prev.availableAgents, updated)],
        roster: prev.roster.map((member) => (member.id === updated.id ? updated : member)),
      },
      needsFullRefresh: false,
    };
  }
  return { state: prev, needsFullRefresh: true };
}

export interface FactoryProjectOptionLike {
  readonly key: string;
  readonly scopedKey: string;
  readonly logicalProjectKey: string;
}

/**
 * Resolves the active Software Factory project in priority order so switching projects in the
 * sidebar, Command Palette, chat, or Factory dropdown always lands on the same project.
 */
export function resolveFactoryProjectOption<T extends FactoryProjectOptionLike>(input: {
  readonly options: readonly T[];
  readonly lastUsedProjectKey: string | null;
  readonly sidebarProjectScopeKeys: readonly string[];
  readonly storedFactoryProjectKey: string;
}): T | null {
  const { options, lastUsedProjectKey, sidebarProjectScopeKeys, storedFactoryProjectKey } = input;
  if (options.length === 0) return null;
  if (lastUsedProjectKey) {
    const byLastUsed = options.find((option) => option.scopedKey === lastUsedProjectKey);
    if (byLastUsed) return byLastUsed;
  }
  if (sidebarProjectScopeKeys.length === 1) {
    const scopeKey = sidebarProjectScopeKeys[0];
    const bySidebarScope = options.find((option) => option.logicalProjectKey === scopeKey);
    if (bySidebarScope) return bySidebarScope;
  }
  if (storedFactoryProjectKey) {
    const byStored = options.find((option) => option.key === storedFactoryProjectKey);
    if (byStored) return byStored;
  }
  return options[0] ?? null;
}
