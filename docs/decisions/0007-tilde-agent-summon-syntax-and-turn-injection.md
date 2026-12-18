# ADR-007: `~agent` Summon Syntax Across Group Chat and Everyday C3 Code Threads

## Status

Partially superseded by [ADR-009](0009-ampersand-agent-summon-prefix.md) (dual-surface summon architecture and turn injection remain accepted; prefix changed from `~` to `&`)

## Date

2026-12-18

## Context

`WORKSHOP_SPEC.md` Sections 2.2 and 9.3 require a universal `~agent` summon syntax:

- Typing `~` opens an inline autocomplete picker of configured agents while preserving `@` for files, `/` for slash commands, `$` for provider skills, and `#` for pull requests.
- Works in **both** Factory Group Chat (directing or pulling a specific agent into the conversation) and **normal C3 Code chat threads** (invoking any configured agent without leaving everyday chat or cluttering the default sidebar).
- Disabling Workshop (`workshopEnabled` or `workshopFactoryEnabled` off) must leave everyday C3 Code chat and sidebar behavior completely unchanged.

## Decision

1. **Shared Pure Parser (`packages/shared/src/composerTrigger.ts`):**
   - Add `detectComposerAgentTrigger(token, tokenStart, cursor)` to detect `~<query>` tokens cleanly while explicitly ignoring filesystem home paths (`~/...`, `~\...`), numeric approximations (`~10`, `~2.5`), and mid-word tildes.
   - Add `parseAgentSummons(text)` to extract unique normalized `~<slug>` references from a sent message while ignoring fenced code blocks (` ``` ` / `~~~`), inline code spans, and paths (`~/foo`).
2. **Scoped Web Composer Integration (`apps/web`):**
   - Keep `"agent"` inside `apps/web/src/composer-logic.ts`'s `ComposerTriggerKind` (rather than changing `@t3tools/shared`'s `ComposerTriggerKind` union used by native mobile clients, which are explicitly out of scope in `WORKSHOP_SPEC.md` Section 8).
   - Gate `~` trigger detection and agent menu fetching in `ChatComposer.tsx` / `useComposerMenuItems.ts` on `labsWarningAccepted && workshopEnabled && workshopFactoryEnabled`. When disabled, `~` produces no trigger and zero RPC calls.
   - Selecting an agent from the inline picker inserts `~<slug> `.
3. **Dual-Surface Server Handling:**
   - **Factory Group Chat (`WorkshopFactoryService.sendGroupMessage`):** Parse `~<slug>` summons from message text. Match against all active agents visible to the project (user-wide + same-project). If a summoned agent is not yet on the project roster, automatically add it to `workshop_project_roster` and route the message to the summoned agent(s) (preserving Foreman's pure-orchestrator boundary when `~foreman` is summoned).
   - **Normal C3 Code Threads (`ProviderTurnStartService` & `ProviderTurnControlService`):** Resolve `~<slug>` mentions via `WorkshopAgentsService.resolveSummonedAgentsContext(projectId, threadId, text)`. For each matched agent accessible to the thread's `projectId`, inject a bounded `[Summoned Workshop Agent: ...]` context block containing its `SOUL.md`, conversation style, strictly project-scoped `USER.md`/`MEMORY.md`, enabled progressive `SKILL.md` index, enabled `Actions`, and `Ask before acting` guidance—and record the thread once in `workshop_agent_sessions` (`kind = 'direct'`) so it appears under the agent's collapsible card.
   - Provide `WorkshopAgentsService.layerEmpty` for orchestration unit tests that do not mount Workshop storage, mirroring `WorkshopSessionGraph.layerEmpty`.

## Alternatives Considered

### Reusing `@agent` Alongside `@file`

- Pros: Familiar mention character.
- Cons: Collides directly with C3 Code's rich `@` picker (files, threads, models, machines, projects); explicitly rejected in `WORKSHOP_SPEC.md` Section 2.2.
- Rejected: Dedicated `~` trigger keeps `@` unambiguous and fast.

### Client-Side Prompt Rewriting to Inline `SOUL.md` Before Sending

- Pros: Zero changes to `ProviderTurnStartService`.
- Cons: Pollutes the visible user message transcript with raw `SOUL.md` markdown, bypasses server-side project memory isolation, and cannot record opened sessions reliably.
- Rejected: Server-side injection at turn start/steer keeps the user's message clean (`~code-simplifier review this diff`) and enforces project isolation authoritatively.

## Consequences

- Users can summon any configured agent anywhere with `~slug` without leaving normal chat or adding sidebar chrome.
- Mobile clients (`apps/mobile`, `apps/mobile-nitro`) experience zero breaking type changes.
- Project isolation holds strictly on both Group Chat and normal threads: project-scoped agents from Project A can never be summoned from Project B.
