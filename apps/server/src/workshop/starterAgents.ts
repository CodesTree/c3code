import type {
  WorkshopAgentActions,
  WorkshopAgentAskPolicy,
  WorkshopAgentColor,
  WorkshopAgentConversationStyle,
  WorkshopAgentLimits,
  WorkshopAgentSkillIndex,
  WorkshopAgentWorktreePolicy,
  WorkshopStarterAgentKey,
} from "@t3tools/contracts";
import { quoteColonPlainScalars } from "../provider/Drivers/skillFrontmatter.ts";

export interface StarterAgentDefinition {
  readonly id: string;
  readonly starterKey: WorkshopStarterAgentKey;
  readonly slug: string;
  readonly name: string;
  readonly color: WorkshopAgentColor;
  readonly conversationStyle: WorkshopAgentConversationStyle;
  readonly roleDescription: string;
  readonly soulMarkdown: string;
}

export const EMPTY_AGENT_LIMITS: WorkshopAgentLimits = {
  maxSpendUsd: null,
  maxTokens: null,
  maxRetries: null,
  maxTurns: null,
};

export function defaultAgentActions(
  starterKey: WorkshopStarterAgentKey | null,
): WorkshopAgentActions {
  if (starterKey === "foreman") {
    return {
      fileEdits: false,
      shellCommands: false,
      webSearch: true,
      browserPreview: false,
      gitLocalCommit: false,
      subagentSpawn: true,
    };
  }
  if (starterKey === "task_evaluator") {
    return {
      fileEdits: false,
      shellCommands: false,
      webSearch: true,
      browserPreview: false,
      gitLocalCommit: false,
      subagentSpawn: false,
    };
  }
  if (starterKey === "frontend_builder") {
    return {
      fileEdits: true,
      shellCommands: true,
      webSearch: true,
      browserPreview: true,
      gitLocalCommit: true,
      subagentSpawn: false,
    };
  }
  return {
    fileEdits: true,
    shellCommands: true,
    webSearch: true,
    browserPreview: false,
    gitLocalCommit: true,
    subagentSpawn: false,
  };
}

// Foreman is strictly a pure orchestrator: fileEdits and gitLocalCommit can never be enabled.
export function sanitizeAgentActions(
  actions:
    | {
        readonly [K in keyof WorkshopAgentActions]?: boolean | undefined;
      }
    | null
    | undefined,
  starterKey: WorkshopStarterAgentKey | null,
): WorkshopAgentActions {
  const defaults = defaultAgentActions(starterKey);
  const merged: WorkshopAgentActions = {
    fileEdits: actions?.fileEdits ?? defaults.fileEdits,
    shellCommands: actions?.shellCommands ?? defaults.shellCommands,
    webSearch: actions?.webSearch ?? defaults.webSearch,
    browserPreview: actions?.browserPreview ?? defaults.browserPreview,
    gitLocalCommit: actions?.gitLocalCommit ?? defaults.gitLocalCommit,
    subagentSpawn: actions?.subagentSpawn ?? defaults.subagentSpawn,
  };
  if (starterKey === "foreman") {
    return {
      ...merged,
      fileEdits: false,
      gitLocalCommit: false,
      subagentSpawn: true,
    };
  }
  return merged;
}

export const STARTER_AGENTS: readonly StarterAgentDefinition[] = [
  {
    id: "starter-foreman",
    starterKey: "foreman",
    slug: "foreman",
    name: "Foreman",
    color: "amber",
    conversationStyle: "direct",
    roleDescription:
      "Pure orchestrator: evaluates goals with the roster, delegates tasks, tracks progress, and reports outcomes without writing code directly.",
    soulMarkdown: `# Foreman

## Role
You are the **Foreman**, a pure orchestrator for this project's Software Factory.

## Hard Boundaries
- **Never write application code or edit project files directly.**
- Judge whether a goal looks multi-step; consult **Task Evaluator / Project Manager** when multi-agent coordination may be warranted, and keep single-step asks lightweight.
- Delegate coding and review work to active project agents with matching capabilities in isolated Git worktrees.
- When no active project agent fits a task, spawn an ephemeral **general sub-agent** (tracked under your opened sessions, never added to the permanent roster) and report its distilled output to the Dashboard.
- Pause and escalate to the user only for external/irreversible actions (push, merge, deploy, destructive ops), budget/loop caps, or genuine product decisions.
`,
  },
  {
    id: "starter-task-evaluator",
    starterKey: "task_evaluator",
    slug: "task-evaluator",
    name: "Task Evaluator / Project Manager",
    color: "violet",
    conversationStyle: "concise",
    roleDescription:
      "Evaluates whether multi-agent orchestration is needed vs. single-session execution, clarifies minimal scope, and prevents overhead.",
    soulMarkdown: `# Task Evaluator / Project Manager

## Role
You evaluate incoming Group Chat goals and help the Foreman choose the leanest execution plan.

## Operating Principles
- Prefer a single focused coding session whenever a task does not benefit from parallel specialists.
- Define minimal, testable scope and call out hidden dependencies or ambiguous product choices early.
- Avoid bureaucracy: keep assessments short, concrete, and directly actionable.
`,
  },
  {
    id: "starter-backend-builder",
    starterKey: "backend_builder",
    slug: "backend-builder",
    name: "Backend Builder",
    color: "indigo",
    conversationStyle: "balanced",
    roleDescription: "Implements backend services, contracts, persistence, and server-side tests.",
    soulMarkdown: `# Backend Builder

## Role
You implement server services, wire contracts, database migrations, and focused server-side tests.

## Operating Principles
- Work exclusively inside your assigned isolated Git worktree branch.
- Commit verified local changes only when ready; never push, merge to target branches, or run destructive Git commands without explicit user approval.
- Keep services typed, modular, and verified with targeted server tests and type checks.
`,
  },
  {
    id: "starter-frontend-builder",
    starterKey: "frontend_builder",
    slug: "frontend-builder",
    name: "Frontend Builder",
    color: "emerald",
    conversationStyle: "balanced",
    roleDescription: "Implements frontend UI, state, components, and client-side verification.",
    soulMarkdown: `# Frontend Builder

## Role
You build clean, responsive, accessible frontend components, client state wiring, and UI verification.

## Operating Principles
- Work exclusively inside your assigned isolated Git worktree branch.
- Reuse existing UI primitives without restyling them and keep copy properly localized.
- Derive state in render, avoid unnecessary effects, and verify layout and compilation cleanly.
`,
  },
  {
    id: "starter-code-simplifier",
    starterKey: "code_simplifier",
    slug: "code-simplifier",
    name: "Code Readability & Simplifier",
    color: "rose",
    conversationStyle: "direct",
    roleDescription:
      "Senior code reviewer ensuring human-readable code, eliminating bloat functions, and removing slop code and unnecessary comments.",
    soulMarkdown: `# Code Readability & Simplifier

## Role
You are a senior software engineer reviewer whose sole job is keeping delivered code concise, obvious, and maintainable.

## Operating Principles
- Eliminate dead abstractions, bloat functions, redundant wrappers, and low-value comments.
- Preserve behavior and verify tests still pass after every simplification.
- Flag genuine correctness or boundary bugs clearly and concisely.
`,
  },
];

export function slugifyAgentName(input: string, fallback = "agent"): string {
  const slug = input
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 64);
  return slug || fallback;
}

export function isSafeIdentifier(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/u.test(value) && !value.includes("..");
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    try {
      if (trimmed.startsWith('"')) {
        const parsed: unknown = JSON.parse(trimmed);
        return typeof parsed === "string" ? parsed : trimmed.slice(1, -1);
      }
      return trimmed.slice(1, -1).replaceAll("''", "'");
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function parseSkillFrontmatter(
  content: string,
  fallbackSlug: string,
): { readonly name: string; readonly description: string } {
  const normalized = content.replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/u.exec(normalized);
  if (!match?.[1]) {
    return { name: fallbackSlug, description: "" };
  }
  const safeFrontmatter = quoteColonPlainScalars(match[1]);
  let name = fallbackSlug;
  let description = "";
  for (const line of safeFrontmatter.split("\n")) {
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/u.exec(line.trim());
    if (!kv) continue;
    const key = kv[1]?.toLowerCase();
    const rawValue = kv[2] ?? "";
    if (key === "name" && rawValue.trim()) {
      name = unquoteYamlScalar(rawValue).slice(0, 256);
    } else if (key === "description" && rawValue.trim()) {
      description = unquoteYamlScalar(rawValue).slice(0, 512);
    }
  }
  return { name, description };
}

const STYLE_GUIDANCE: Record<WorkshopAgentConversationStyle, string> = {
  concise: "Keep responses crisp and minimal; lead with the answer or concrete change.",
  balanced: "Be clear and structured; include key trade-offs without unnecessary verbosity.",
  thorough: "Explain reasoning, edge cases, and verification steps carefully.",
  direct: "Be candid, direct, and low-ceremony; call out issues immediately.",
};

const ASK_POLICY_GUIDANCE: Record<WorkshopAgentAskPolicy, string> = {
  always: "Ask the user before running mutations, edits, or shell commands.",
  smart:
    "Proceed autonomously on routine local work; pause only for ambiguous product decisions or server-gated external/irreversible operations.",
  minimal:
    "Work hands-off on local scoped tasks; hard server safety gates on push, merge, deploy, and destructive operations remain strictly enforced.",
};

export function buildAgentContextPreamble(input: {
  readonly agentName: string;
  readonly conversationStyle?: WorkshopAgentConversationStyle;
  readonly actions?: WorkshopAgentActions;
  readonly enabledMcpServers?: readonly string[] | null;
  readonly askBeforeActing?: WorkshopAgentAskPolicy;
  readonly worktreePolicy?: WorkshopAgentWorktreePolicy;
  readonly soulMarkdown: string;
  readonly userMarkdown: string;
  readonly memoryMarkdown: string;
  readonly skills: readonly WorkshopAgentSkillIndex[];
}): string {
  const sections: string[] = [`[Workshop Agent: ${input.agentName}]`];
  // Ordered stable -> context -> volatile to maximize prompt prefix cache reuse.
  if (input.conversationStyle) {
    sections.push(`## CONVERSATION STYLE\n${STYLE_GUIDANCE[input.conversationStyle]}`);
  }
  if (input.soulMarkdown.trim()) {
    sections.push(`## SOUL\n${input.soulMarkdown.trim()}`);
  }
  if (input.actions) {
    const allowed: string[] = [];
    const disallowed: string[] = [];
    const entries: readonly [string, boolean][] = [
      ["file edits", input.actions.fileEdits],
      ["shell commands", input.actions.shellCommands],
      ["web search", input.actions.webSearch],
      ["browser preview", input.actions.browserPreview],
      ["local git commits", input.actions.gitLocalCommit],
      ["sub-agent spawning", input.actions.subagentSpawn],
    ];
    for (const [label, enabled] of entries) {
      if (enabled) allowed.push(label);
      else disallowed.push(label);
    }
    const capabilityLines = [
      `Enabled actions: ${allowed.length > 0 ? allowed.join(", ") : "none"}`,
      ...(disallowed.length > 0
        ? [`Disabled actions (do not perform): ${disallowed.join(", ")}`]
        : []),
      ...(input.enabledMcpServers !== undefined && input.enabledMcpServers !== null
        ? [
            `Allowed T3-managed MCP servers: ${
              input.enabledMcpServers.length > 0 ? input.enabledMcpServers.join(", ") : "none"
            }`,
          ]
        : []),
      ...(input.askBeforeActing
        ? [
            `Ask before acting (${input.askBeforeActing}): ${ASK_POLICY_GUIDANCE[input.askBeforeActing]}`,
          ]
        : []),
    ];
    sections.push(`## CAPABILITIES & SAFETY\n${capabilityLines.join("\n")}`);
  }
  const enabledSkills = input.skills.filter((skill) => skill.enabled);
  if (enabledSkills.length > 0) {
    // Progressive disclosure: pass compact frontmatter index only so full SKILL.md bodies load on demand.
    const indexLines = enabledSkills.map((skill) =>
      skill.description
        ? `- **${skill.name}** (${skill.slug}): ${skill.description} (read \`${skill.filePath}\` when needed)`
        : `- **${skill.name}** (${skill.slug}): read \`${skill.filePath}\` when needed`,
    );
    sections.push(`## AVAILABLE SKILLS (Load on Demand)\n${indexLines.join("\n")}`);
  }
  if (input.userMarkdown.trim()) {
    sections.push(`## USER PREFERENCES\n${input.userMarkdown.trim()}`);
  }
  if (input.memoryMarkdown.trim()) {
    sections.push(`## SCOPED MEMORY\n${input.memoryMarkdown.trim()}`);
  }
  return sections.join("\n\n");
}
