# ADR-0010: Hermes-Style Group Chat Rooms and Sessionless Agent Execution

## Status

Accepted (supersedes the single-log synthetic Foreman routing and per-message worktree-thread spawning in [ADR-002](0002-pure-orchestrator-foreman-and-model-contract.md) for Group Chat conversations)

## Date

2026-12-18

## Context

In the initial Workshop V2 Group Chat implementation (`WorkshopFactoryService.sendGroupMessage`), every user message ran regex keyword matching, emitted hardcoded synthetic Foreman text, and launched a separate C3 Code sidebar thread (`ThreadLaunchService.launch`) plus a Git worktree. This caused two critical failures:

1. **No real agent conversation:** Agents did not actually respond in Group Chat; the server posted canned status strings while spawning isolated threads.
2. **Complete isolation between agents:** Because each spawned session was an independent C3 Code thread with no shared room transcript or roster context, agents could not see each other, coordinate, or reply to one another (e.g., an agent explicitly replied that it could not see the Foreman roster or group chat).

In the reference Hermes architecture (`NousResearch/hermes-agent`: `gateway/hosted_rooms.py`, `gateway/hosted_room_discussion.py`, `apps/desktop/src/plugins/hermes-bots/`), Group Chats are first-class rooms where the user manually picks 2–6 agents, and agents initialize and converse directly inside the room **without creating separate user-visible chat sessions**.

## Decision

1. **First-Class Group Chat Rooms (Additive Migration `150_WorkshopGroupRooms.ts`):**
   - Preserve Migrations `145`–`149` untouched and add three normalized tables:
     - `workshop_group_rooms`: named rooms per project (`id`, `project_id`, `name`, `purpose`, `notes`, `routing_mode`, `lead_agent_id`, `status`, `active_agent_id`, `active_round`, `active_discussion_id`, `created_at`, `updated_at`).
     - `workshop_group_room_members`: seated agents per room (`room_id`, `agent_id`, `position`, `seen_through_seq`, `added_at`), enforcing **2–6 seated agents** when creating or editing a room.
     - `workshop_group_room_events`: append-only, strictly sequenced (`seq` per room) room log holding user messages, member replies, inline inter-agent handoffs (`asked`), settlement notices (`settled`), budget/round bounds (`bounded`), stops (`stopped`), and errors (`error`).
   - Users can create multiple named rooms per project, manage room members (add/remove seated agents while keeping 2–6), rename rooms, edit optional room purpose/notes, and delete/disband rooms.

2. **Sessionless In-Place Agent Initialization (`WorkshopGroupTurnRunner`):**
   - Group Chat agent turns run directly against `ProviderInstanceRegistry` -> `instance.orchestrationAdapter.openSession` -> `ensureThread` -> `startTurn`, managed inside a private in-memory server pool keyed by `(roomId, agentId)`.
   - **Zero C3 Code sidebar threads (`ThreadLaunchService.launch`) and zero Git worktrees** are created when agents converse in Group Chat.
   - Each agent's warm provider session is reused across turns within the room and lazily re-hydrated from the room's durable SQLite transcript after server restart or idle eviction.
   - All provider drivers in C3 Code (Antigravity, Claude, Codex, OpenCode, Cursor, Kiro, Pi, Replay (dev), etc.) are supported uniformly through `ProviderAdapterV2`, strictly enforcing each agent's predefined `providerInstanceId` and `model` with zero silent fallback.
   - Runtime tool/approval requests emitted during conversational Group Chat turns are declined safely by default so headless group turns never hang waiting on an unattached thread approval modal and never silently mutate repository files.
   - Explicit coding delegation (`delegateToAgent` -> isolated Git worktree thread) remains available as a separate, opt-in action rather than firing on every Group Chat message.

## Alternatives Considered

### Spawning Hidden C3 Code Threads via `ThreadLaunchService`

- Pros: Reuses `Orchestrator` and `ProviderTurnStartService` verbatim.
- Cons: Pollutes `orchestration_threads` and the sidebar/session graph with ephemeral per-message threads, creates unnecessary Git worktrees, and requires filtering hidden threads across every client surface (web, desktop, mobile).
- Rejected: Calling `ProviderAdapterV2` directly matches Hermes's sessionless model cleanly without leaking threads into C3 Code's core thread store.

### Using `TextGeneration` Instead of `ProviderAdapterV2`

- Pros: Slightly smaller interface.
- Cons: `TextGeneration` is hardcoded to 6 structured-JSON operations (commit message, PR content, branch name, thread title, review guide, transcription) and explicitly rejects providers like Antigravity when hooks/MCP are configured.
- Rejected: `ProviderAdapterV2` is C3 Code's universal conversational turn interface across every provider driver and supports multi-turn native thread reuse and turn interruption (`interruptTurn`).

## Consequences

- `BUILD_MIGRATION_HEAD` advances from `149` to `150`.
- Agents in a Group Chat initialize directly on their configured provider without creating separate C3 Code threads in the sidebar.
- Multiple named Group Chat rooms per project replace the single implicit Foreman-only message box, while Foreman remains a regular starter agent that users can include in any room.
