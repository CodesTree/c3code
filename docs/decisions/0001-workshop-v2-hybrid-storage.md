# ADR-001: Hybrid Storage for Workshop V2 (SQLite Metadata + Filesystem Markdown Profiles)

## Status

Accepted

## Date

2026-12-17

## Context

Workshop V2 introduces Hermes-inspired customizable agent profiles (`SOUL.md`, `USER.md`/`MEMORY.md`, progressive-disclosure `SKILL.md` files) alongside relational runtime state (project rosters, Group Chat messages, Distilled Inbox items, pause/approval gates, agent-to-opened-session links, and Session Graph links).

Constraints from `WORKSHOP_SPEC.md` and `AGENTS.md`:

- Existing SQLite migrations `145_WorkshopTransfers.ts`, `146_WorkshopGlobalKnowledge.ts`, and `147_WorkshopFactory.ts` are shipped and must never be rewritten.
- Project memory and project-scoped agent profiles must stay strictly isolated per project and never leak across projects.
- Agent definitions (`SOUL.md`, `USER.md`, `MEMORY.md`, `SKILL.md`) must be human-editable Markdown files stored cleanly under C3 Code's user-data directory with cross-platform Windows and macOS path safety.
- Factory runtime state must survive server restarts cleanly (ACID SQLite transactions in `statev2.sqlite`).

## Decision

Use a hybrid storage layout:

1. **SQLite (`statev2.sqlite` via new `Migration 148_WorkshopV2.ts`):** Store structured relational metadata in new V2 tables (`workshop_agents`, `workshop_project_roster`, `workshop_agent_sessions`, `workshop_group_messages`, `workshop_inbox_items`, `workshop_project_settings`, `workshop_session_links`). Keep Migrations 145–147 untouched.
2. **Filesystem (`<ServerConfig.stateDir>/workshop/agents/`):**
   - User-wide agents live under `<stateDir>/workshop/agents/user/<agentId>/` containing `SOUL.md`, `USER.md`, `MEMORY.md`, and `skills/<skillSlug>/SKILL.md`.
   - Project-scoped agents live under `<stateDir>/workshop/agents/projects/<projectId>/<agentId>/` with the same layout, plus per-project memory overrides for user-wide agents under `<stateDir>/workshop/agents/projects/<projectId>/memory/<agentId>.md`.
   - All path segments (`agentId`, `projectId`, `skillSlug`) are validated against strict identifier patterns and checked via `Path.resolve` + containment verification so path traversal is impossible on both Windows and macOS.

## Alternatives Considered

### SQLite-Only Markdown Blobs

- Pros: Single storage engine, trivial backup.
- Cons: Agents and users cannot read or edit `SOUL.md`/`SKILL.md` directly on disk; conflicts with `WORKSHOP_SPEC.md`'s filesystem layout and progressive-disclosure `SKILL.md` file references.
- Rejected: Breaks native `SKILL.md` filesystem ergonomics.

### Storing Project Agent Files Inside the User's Git Repository

- Pros: Versioned alongside project code.
- Cons: Dirties the user's Git working tree automatically when agents update memory or tuning sessions run; risks accidentally committing private `USER.md` preferences or memory.
- Rejected: Violates C3 Code's non-intrusive workspace guarantee.

### Rewriting Migrations 145–147

- Pros: Fewer tables in fresh databases.
- Cons: Breaks migration history validation (`checkMigrationHistory`) for every existing database that already recorded 145–147.
- Rejected: Explicitly prohibited by `WORKSHOP_SPEC.md` and `Migrations.ts`.

## Consequences

- Migration history remains strictly additive (`BUILD_MIGRATION_HEAD` advances to `148`).
- Project memory isolation is enforced both by SQLite `project_id` scoping and distinct filesystem directories.
- Agent `SKILL.md` files can be indexed via frontmatter and read on demand by coding engines using real cross-platform paths.
