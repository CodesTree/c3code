# ADR-003: Server-Enforced Pause Gates, Spend/Loop Limits, and Crash Recovery

## Status

Accepted

## Date

2026-12-17

## Context

Workshop V2 shifts from V1's step-by-step manual approvals and 4-tier autonomy selector to hands-off autonomous execution by default. To keep autonomous execution safe without prompt-only promises, high-consequence boundaries must be enforced deterministically by server services and RPC authorization.

Requirements from `WORKSHOP_SPEC.md`:

- Automate routine coding, isolated worktree setup, agent coordination, and code review hands-off.
- Pause affected work and emit an actionable **Dashboard Inbox** item only for:
  1. External or irreversible actions (`git push`, merging into target branch, deploying, destructive operations).
  2. Budget or loop limits (configured spend/token caps, max retries, or bounded agent-to-agent turn counts).
  3. Product decisions / blockers explicitly escalated to the user.
  4. Crash / restart recovery (application-bound execution; interrupted runs stay paused after unexpected server exit until confirmed).
- Local delivery commits strictly on isolated worktree branches and never overwrites user root changes.

## Decision

1. **Unified Pause Gate Model (`workshop_inbox_items`):** Represent pause gates as structured rows (`kind = 'pause_gate'`, `gate_kind IN ('external_action', 'budget_limit', 'loop_limit', 'product_decision', 'recovery')`, `status IN ('open', 'approved', 'rejected', 'dismissed')`) alongside distilled `takeaway` and `subagent_output` items.
2. **Server-Side Gate Enforcement in `WorkshopFactoryService`:**
   - **External/Irreversible Guard:** Any request to execute an external/irreversible action (push, merge to target branch, deploy, destructive operation) creates an `external_action` pause gate and pauses project execution instead of running immediately. Local delivery (`commitWorktree`) uses `GitWorkflowService.runStackedAction` strictly with `action: "commit"` on an isolated worktree branch (asserting `worktreePath !== project.workspaceRoot`), never pushing or merging.
   - **Spend & Loop Guards:** Before each Foreman delegation or agent-to-agent turn, `WorkshopFactoryService` checks project limits (`maxSpendUsd`, `maxAgentTurns`, `maxRetries`)—consulting `UsageService.readSummary` when available—and pauses execution with a `budget_limit` or `loop_limit` inbox gate if exceeded.
   - **Product Decisions:** Agents or orchestration blockers call `requestProductDecision`, pausing affected execution and surfacing an actionable inbox gate whose resolution feeds the user's answer back into Group Chat.
   - **Startup Crash Recovery:** `WorkshopFactoryService.reconcileInterruptedOnStartup` runs during server boot (`ws.ts`), transitioning any project with `active_execution_status = 'running'` to `'interrupted'` and creating a `recovery` pause gate so interrupted runs are never blindly replayed.
3. **RPC Authorization:** Keep `CLIENT_GUARDED_RPC_SCOPES` + host-bootstrap subject verification (`workshopAuth.ts`) enforcing server authority on all Workshop RPCs.

## Alternatives Considered

### Keep V1's 4-Tier Autonomy Selector & Per-Step Consequential Waivers

- Pros: Already existed in V1.
- Cons: Creates upfront configuration friction and manual babysitting; explicitly removed in `WORKSHOP_SPEC.md` Section 8.
- Rejected: Hands-off default with hard server pause gates is simpler and safer.

### Auto-Resume Interrupted Runs on Startup

- Pros: Uninterrupted background operation across restarts.
- Cons: Risk of replaying partial file edits or duplicate turns after a crash; explicitly forbidden by `WORKSHOP_SPEC.md`.
- Rejected: Application-bound execution requires explicit owner confirmation after unexpected exit.

## Consequences

- Users never click through routine step approvals, yet dangerous external operations, runaway loops, budget overruns, and crash recoveries remain impossible to bypass from prompts or UI state.
- All pause gates surface in one place—the per-project **Dashboard Distilled Inbox**—with clear Approve / Reject / Resume actions.
