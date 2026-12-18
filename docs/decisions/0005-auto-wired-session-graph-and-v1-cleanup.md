# ADR-005: Auto-Wired Live Session Graph and Removal of Legacy V1 Ceremony

## Status

Accepted

## Date

2026-12-17

## Context

Workshop V1 paired `/session-graph` with `WorkshopTransfers.ts`, `WorkshopInbox.tsx`, `WorkshopContextDetail.tsx`, and `WorkshopGlobalKnowledge.tsx`, requiring a multi-step "Prepare -> Inspect -> Single-use Review Token -> Confirm" ceremony to transfer context between sessions and approve global knowledge, plus a separate `workshopInboxEnabled` gate.

`WORKSHOP_SPEC.md` V2 defines `/session-graph` as a clean, auto-wired live visual map across both Factory agent sessions and normal C3 Code sessions, with click-to-open/steer (`WorkflowThreadPane`) and lightweight one-step links—explicitly removing manual snapshot-review token bureaucracy, upfront Factory interview forms, regex complexity scoring, and global knowledge approval UI.

## Decision

1. **Replace `WorkshopTransfers.ts` with `WorkshopSessionGraph` Service (`apps/server/src/workshop/WorkshopSessionGraph.ts`):**
   - Keep the existing `WS_METHODS.workshopTransfer` (`workshop.transfer`) RPC wire method and permission scopes so existing authorization boundaries remain intact while simplifying its V2 schema to:
     - `overview` (optional `projectId`): aggregates live edges automatically from:
       - `factory_spawn` and `factory_collab` (`workshop_session_links`)
       - `manual_link` (`workshop_session_links`)
       - `dropped` (user-dropped thread context records in `orchestration_v2_projection_messages`)
       - `handoff` (`orchestration_v2_projection_context_transfers`)
       - `agent_message` (`senderThreadId` messages in `orchestration_v2_projection_messages`)
       - Plus `agentSessions` metadata mapping Factory-owned `threadId`s to their owning agent name/role/worktree branch so nodes show Factory agent badges automatically.
     - `link`: creates a lightweight one-step `manual_link` between two live sessions in the same project (rejecting cross-project or self links).
     - `unlink`: removes a lightweight `manual_link`.
2. **Simplify `/session-graph` UI:**
   - Keep `GraphCanvas.tsx` pan/zoom/port-wiring and `WorkflowThreadPane` side panel, remove `WorkshopInbox.tsx`, `WorkshopContextDetail.tsx`, `WorkshopGlobalKnowledge.tsx`, `workshopInboxFormat.ts`, and `workshopInboxEnabled` gating on graph connections.
   - Dragging a wire between two normal sessions in the same project immediately creates a lightweight one-step link (zero token ceremony).
   - Nodes display live status, branch/worktree, and Factory agent badge when Factory-owned.
3. **Remove Legacy V1 Artifacts:**
   - Delete `apps/web/src/components/FactoryNewRunForm.tsx`, `apps/server/src/workshopFactoryPlan.ts` (+ test), `apps/server/src/WorkshopFactory.ts` (+ test), `apps/server/src/WorkshopTransfers.ts` (+ test), `apps/web/src/components/WorkshopInbox.tsx`, `apps/web/src/components/WorkshopContextDetail.tsx`, `apps/web/src/components/WorkshopGlobalKnowledge.tsx`, and `apps/web/src/components/workshopInboxFormat.ts` (+ test).
   - Keep `workshopInboxEnabled` in `packages/contracts/src/settings.ts` schema with decoding default `false` for backward compatibility with persisted user `settings.json` files, while removing its dead toggle from `LabsSettingsPanel.tsx`.

## Alternatives Considered

### Keep V1 Snapshot Transfer Token Ceremony Alongside Auto-Wired Graph

- Pros: Zero breaking changes to V1 transfer tests.
- Cons: Directly contradicts `WORKSHOP_SPEC.md` Section 2.5, Section 3, and Section 8; bloats Session Graph UI and server code.
- Rejected: Clean replacement honors "less is more" and YAGNI.

### Drop `workshopInboxEnabled` From `ClientSettings` Schema

- Pros: One fewer settings field.
- Cons: Existing `settings.json` files with that key could trigger unnecessary schema noise or client drift if strict parsing is ever enabled.
- Rejected: Keeping the optional defaulted field in `settings.ts` preserves smooth upgrades while removing the UI toggle.

## Consequences

- Session Graph works immediately when `sessionGraphEnabled` is on, showing both Factory and normal C3 Code sessions auto-wired together.
- Legacy V1 bloat (~2,500+ lines across server and web) is eliminated while keeping SQLite migration history intact.
