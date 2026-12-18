# ADR-006: Hermes-Inspired Agent Profile Model and Unified 1-on-1 Chat

## Status

Accepted (partially supersedes [ADR-004](0004-progressive-skills-and-personal-tuning.md))

## Date

2026-12-18

## Context

The revised `WORKSHOP_SPEC.md` unifies C3 Code's Software Factory and AI Agent Manager around a Hermes-inspired settings structure while keeping every capability strictly C3-native (no external chat gateways, plugins, voice, consumer connected apps, or website logins).

Specifically, the earlier V2 implementation (`Migration 148_WorkshopV2.ts`, ADR-004) lacked:

- Visual identity (`color`) and `conversationStyle` controls for collapsible Hermes-style agent cards.
- Per-skill enable/disable toggles (`N of M on`) so users can temporarily disable a `SKILL.md` without deleting it from disk.
- Explicit per-agent C3 capability toggles (`Actions`: file edits, shell commands, web search, browser preview, local git commit, sub-agent spawn) and native MCP server selection.
- Autonomous behavior controls (`Ask before acting`: `smart` / `always` / `minimal`, always bounded by hard server safety gates) plus per-agent workspace policy (`isolated` vs `shared_root`) and runtime limits (spend, tokens, retries, turn caps).
- Per-agent usage telemetry (`UsageService`-backed totals/session counts).
- Unified 1-on-1 **`Chat with agent`** sessions (replacing the separate "Personal tuning session" mental model so a user can either refine an agent's `SOUL.md`/skills/memory OR assign it direct 1-on-1 tasks in one consistent thread model).

## Decision

1. **Additive SQLite Migration (`149_WorkshopV2Profiles.ts`):**
   - Preserve Migrations `145`–`148` untouched.
   - Add structured columns to `workshop_agents`: `color`, `conversation_style`, `disabled_skills_json`, `actions_json`, `mcp_servers_json`, `ask_before_acting`, `worktree_policy`, and `limits_json`.
   - Rebuild `workshop_agent_sessions` cleanly in-place inside Migration 149 (preserving all rows and indexes) to include `'direct'` in the `kind` `CHECK` constraint alongside `'coding'`, `'tuning'`, `'general_subagent'`, and `'review'`.
2. **Server-Enforced Capability & Safety Invariants:**
   - The starter Foreman (`starterKey = 'foreman'`) always has `actions.fileEdits = false` enforced by `WorkshopAgentsService` on create/update/import—never weakenable by UI or prompts.
   - `askBeforeActing` (`smart` / `always` / `minimal`) maps to thread runtime approval posture and preamble guidance, while hard server gates in `WorkshopFactoryService` (`external_action`, `budget_limit`, `loop_limit`, `product_decision`, `recovery`) remain unconditionally enforced regardless of agent setting.
   - Per-agent `limits` (spend, tokens, retries, turns) act as tighter bounds on top of project-level limits when set.
3. **Unified 1-on-1 `Chat with agent` (`openDirectChat`):**
   - Replace the "Personal tuning session" UI CTA with **`Chat with agent`**, backed by `openDirectChat` (with `startNew?: boolean`).
   - Direct chats launch a normal C3 Code thread seeded with the agent's `SOUL.md`, scoped `USER.md`/`MEMORY.md`, enabled progressive `SKILL.md` index, on-disk profile paths, and capability boundaries—so the user can refine the profile or assign direct 1-on-1 work in the same conversation.
   - Record direct chats in `workshop_agent_sessions` with `kind = 'direct'`; keep legacy `'tuning'` rows readable and displayed under the same `1-on-1` badge alongside Factory-delegated sessions (`Factory`, `Sub-agent`, `Review`).
4. **Progressive Skill Toggles:**
   - Keep `SKILL.md` files on disk under `skills/<slug>/SKILL.md` and store disabled slugs in `disabled_skills_json`.
   - `buildAgentContextPreamble` includes only enabled skills in the compact frontmatter index.

## Alternatives Considered

### Separate "Tuning Mode" vs. "Task Chat Mode" Threads

- Pros: Explicitly separates meta-editing from task execution.
- Cons: Adds mode confusion and duplicates UI entry points; explicitly superseded in `WORKSHOP_SPEC.md` Section 9.4.
- Rejected: One unified `Chat with agent` flow is simpler and matches Hermes ergonomics.

### Storing All New Profile Settings in a Single Unstructured JSON Blob Column

- Pros: Fewer `ALTER TABLE` statements.
- Cons: Harder to inspect in SQLite, validate constraints (`CHECK (ask_before_acting IN (...))`), or index/query directly.
- Rejected: Explicit typed columns for scalar enums (`color`, `conversation_style`, `ask_before_acting`, `worktree_policy`) and structured JSON columns for maps/lists (`disabled_skills_json`, `actions_json`, `mcp_servers_json`, `limits_json`) balance clarity and schema safety.

## Consequences

- `BUILD_MIGRATION_HEAD` advances cleanly from `148` to `149`.
- Legacy `openTuningSession` RPC callers continue working by delegating to `openDirectChat` while the web UI moves cleanly to **`Chat with agent`**.
- The Agents tab mirrors Hermes's five C3-native sections (**Who it is / How it thinks / What it can use / How it works on its own / Advanced**) with zero non-C3 bloat.
