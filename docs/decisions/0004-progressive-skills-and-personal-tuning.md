# ADR-004: Progressive-Disclosure `SKILL.md` Injection and Personal Tuning Sessions

## Status

Partially superseded by [ADR-006](0006-hermes-agent-profile-model-and-unified-direct-chat.md) (progressive-disclosure `SKILL.md` frontmatter indexing remains accepted; personal tuning sessions are unified into 1-on-1 `Chat with agent`)

## Date

2026-12-17

## Context

Hermes-inspired agent profiles can accumulate multiple specialized skills (`SKILL.md` files) plus `SOUL.md` and persistent memory (`USER.md` / `MEMORY.md`). Stuffing every full `SKILL.md` body into every agent prompt wastes context tokens and degrades signal. Additionally, users need a natural way to refine an agent's persona, skills, and memory without editing raw markdown forms alone.

Requirements from `WORKSHOP_SPEC.md`:

- Reuse C3 Code's native `SKILL.md` frontmatter handling (`apps/server/src/provider/Drivers/skillFrontmatter.ts`).
- Agents see a compact skill index (`name` + `description` from YAML frontmatter) and load full `SKILL.md` bodies on demand.
- Every agent owns a dedicated personal tuning C3 Code thread (`tuningThreadId`) where chatting with the agent refines its `SOUL.md`, `SKILL.md`s, and memory.
- Every coding session an agent opens is tracked and shown in a collapsible opened-sessions dropdown.

## Decision

1. **Frontmatter Parsing & Progressive Skill Index:**
   - Parse each `skills/<slug>/SKILL.md` file's YAML frontmatter block (`--- ... ---`) after normalizing colon scalars with `quoteColonPlainScalars` from `apps/server/src/provider/Drivers/skillFrontmatter.ts`.
   - Extract compact `name` and `description` metadata plus the on-disk path.
   - When assembling an agent's turn prompt (`buildAgentContextPreamble`), include:
     - `SOUL.md` content
     - Scoped memory (`USER.md` + current project's `MEMORY.md` only—strictly isolated per project)
     - Compact skill index listing only `- <name>: <description> (read <path> when needed)` — never inlining full skill bodies.
2. **Personal Tuning Sessions:**
   - `WorkshopAgentsService.openTuningSession` creates (or returns existing) a dedicated native C3 Code thread (`tuning_thread_id`) via `ThreadLaunchService` using the agent's validated predefined provider/model, seeded with the exact file paths to that agent's `SOUL.md`, `USER.md`/`MEMORY.md`, and `skills/` directory so the user and agent can collaboratively refine them in native C3 Code chat (`WorkflowThreadPane`).
   - Tuning threads are also recorded in `workshop_agent_sessions` with `kind = 'tuning'`.

## Alternatives Considered

### Inline All `SKILL.md` Bodies on Every Turn

- Pros: Zero extra file reads for the agent.
- Cons: Rapidly bloats context as agents accumulate skills; directly contradicts `WORKSHOP_SPEC.md`.
- Rejected: Progressive disclosure keeps prompts lean and mirrors Hermes + C3 Code skill conventions.

### Custom Chat Widget for Agent Tuning

- Pros: Self-contained inside the Agents tab.
- Cons: Reinvents C3 Code's thread composer, streaming, tool output, and persistence.
- Rejected: Reusing native C3 Code threads + `WorkflowThreadPane` keeps the codebase minimal and consistent.

## Consequences

- Prompt overhead stays small even when an agent has dozens of `SKILL.md` skills.
- Tuning an agent feels identical to everyday C3 Code chat while directly modifying the agent's on-disk profile.
