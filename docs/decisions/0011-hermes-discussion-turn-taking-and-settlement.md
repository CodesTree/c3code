# ADR-0011: Hermes-Style Multi-Agent Discussion Loop, Watermarks, Handoffs, and Settlement

## Status

Accepted

## Date

2026-12-18

## Context

Even once agents execute in-place without separate C3 Code threads ([ADR-0010](0010-hermes-group-chat-rooms-and-sessionless-agents.md)), multi-agent group conversations fail without a deterministic turn-taking protocol:

- Agents talk over each other or fall into infinite ping-pong loops.
- Agents either see nothing from peers (isolated sessions) or re-read the entire history redundantly on every turn.
- Users cannot tell why agent B answered after agent A, or when the room has finished discussing.

Hermes solves this in `gateway/hosted_room_discussion.py` and `apps/desktop/src/plugins/hermes-bots/group-round-prompt.ts` using a pure deterministic planner over an append-only room log with per-member watermarks, explicit `(pass)` replies, peer-mention handoffs, and bounded rounds.

## Decision

Implement a pure, zero-I/O discussion planner (`apps/server/src/workshop/groupDiscussion.ts`) driven asynchronously by `WorkshopFactoryService`:

1. **Per-Member Watermarks & Bounded Delta Context:**
   - Every room event carries a strictly monotonic `seq`.
   - Each seated member stores `seen_through_seq`. When that member takes a turn, it receives ONLY the bounded transcript delta since its last watermark (`You (user): ...`, `&agent-slug: ...`, `&self-slug (you): ...`), up to 24 recent lines / 64 KiB, plus room purpose, shared notes, and full seated peer roster (`&slug (Name — role)`).
   - Peer messages are passed through control-frame relabeling (`[member-quoted ...]`) before entering another agent's prompt so one agent cannot spoof harness directives to peers.

2. **Mention Syntax (`&agent` + `&everyone`):**
   - Per [ADR-009](0009-ampersand-agent-summon-prefix.md), users address room members with `&<slug>` (or `&everyone` / `&all`), avoiding any collision with C3 Code's `@`, `/`, `$`, `#` triggers.
   - Inside agent-authored group replies, both `&<slug>` and `@<slug>` are recognized when resolving peer handoffs so LLMs that occasionally default to `@handle` still hand off reliably.

3. **Deterministic Round-Robin, Peer Handoffs & Explicit `(pass)`:**
   - **Round 0:** If the user explicitly mentions specific seated members (`&slug`), only those members take a turn with `replyRequired = true` (a direct address cannot be passed; if the model answers `(pass)`, the engine nudges it once to answer or state why it cannot). If no member is singled out (or `&everyone`/`&all` is used), all seated members take turns in room order (or the room lead routes first when `routingMode === "lead"`).
   - **Handoff Events:** Whenever a member reply mentions one or more peers in the room, the server records a compact `handoff` event (`↳ <from> asked <to>`) immediately after the message.
   - **Rounds 1..N (Opt-in Peer Follow-ups):** Only peers explicitly mentioned by another agent _after_ that peer's last turn are scheduled in the next round. Unmentioned agents keep their watermark intact without wasting turns.
   - **Passing & Settlement:** Any non-directly-addressed agent with nothing new to add replies with exact `(pass)` (not published as a visible message, watermark still advances). When a round produces zero new visible messages (or no unaddressed peer mentions remain), the engine emits a `settled` event rendered as `✓ Settled — nobody had more to say`.

4. **Bounds, Stop & Continue Controls:**
   - Discussions are bounded per user turn by `MAX_ROUNDS = 3` and `MAX_MESSAGES = 10` (plus project `maxAgentTurns`, per-agent turn caps, and spend caps).
   - Hitting a round/message bound emits a `bounded` event; the user can click **Continue** (`continueRoomDiscussion`) to grant one additional budget window without restarting the room.
   - Discussions run in a tracked background Effect Fiber per room so `sendRoomMessage` returns immediately; clicking **Stop** (`stopRoomDiscussion`) interrupts the fiber and active provider turn cleanly and records a `stopped` notice.

## Alternatives Considered

### Synchronous `sendGroupMessage` Waiting for All Rounds to Finish

- Pros: Single RPC call returns the complete conversation.
- Cons: Multi-agent exchanges (3–6 LLM turns) easily exceed 60–120s, causing WebSocket/HTTP timeouts and freezing the UI with zero incremental visibility.
- Rejected: Background server fiber + incremental persisted room events lets replies appear as each agent finishes and makes **Stop** instantaneous.

### Free-Form Parallel Fan-Out Where All Agents Reply Simultaneously

- Pros: Lower latency on Round 0.
- Cons: Agents cannot see what the previous speaker just said in Round 0, leading to duplicate answers and broken back-and-forth exchanges (e.g., Agent B cannot reply to Agent A's greeting).
- Rejected: Sequential turns within each round (matching Hermes `plan_next_task`) let each speaker see prior speakers' messages immediately in their delta.

## Consequences

- Agents in a Group Chat can hold natural multi-turn conversations, cite and hand off to each other (`↳ helper1 asked hermes`), stay quiet when nothing new is needed (`(pass)`), and automatically settle (`✓ Settled — nobody had more to say`).
- Pure planning logic in `groupDiscussion.ts` is 100% unit-testable without live LLM calls.
