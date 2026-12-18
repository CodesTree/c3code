# ADR-002: Pure-Orchestrator Foreman and Explicit Per-Agent Provider/Model Contract

## Status

Accepted

## Date

2026-12-17

## Context

Workshop V1 locked an entire Factory run to a single provider/model chosen in an upfront form and relied on regex complexity scoring (`workshopFactoryPlan.ts`). Workshop V2 replaces that with a customizable roster (5 starter agents + user/project agents) collaborating in a per-project Group Chat led by a **Foreman**.

Requirements from `WORKSHOP_SPEC.md`:

- Different agents in the same Group Chat may run on different predefined provider/model pairs.
- Unassigned starter or custom agents must never silently default to a provider/model or silently fall back to another provider or paid API when their configured provider/model is unavailable.
- The **Foreman** is strictly a pure orchestrator: it never writes application code directly, evaluates whether a goal looks multi-step (consulting **Task Evaluator / Project Manager** when orchestration may be warranted), delegates tasks to suitable project agents, routes code changes through **Code Readability & Simplifier**, and spawns an ephemeral **general sub-agent** (tracked under the Foreman's opened-sessions dropdown, never added to the permanent Agents roster) when no project agent fits.

## Decision

1. **Explicit Nullable Model Assignment:** `workshop_agents` stores `provider_instance_id` and `model` as nullable columns (plus optional `model_options_json`). All 5 starter agents seed with `provider_instance_id = null` and `model = null`.
2. **Strict Server Validation (`ProviderRegistry`):** Before launching any agent thread (tuning, coding, review, or general sub-agent), `WorkshopAgentsService.resolveAgentModelSelection` checks `ProviderRegistry.getProviders` to verify the agent's exact `providerInstanceId` is enabled and its exact `model` slug is available (if the provider lists models). Missing assignment fails with `agentModelUnassigned`; unavailable provider/model fails with `providerUnavailable`. No automatic fallback ever occurs.
3. **Server-Enforced Pure-Orchestrator Foreman:**
   - The starter Foreman carries `starterKey: "foreman"`. `WorkshopFactoryService` enforces at the service boundary that Foreman cannot be dispatched as a code-editing worktree worker (`foremanCannotCode`).
   - When the user posts a goal in Group Chat, Foreman evaluates multi-step scope, consults the active **Task Evaluator / Project Manager** (when assigned and warranted by multi-step scope), selects matching active project agents (Backend Builder, Frontend Builder, custom agents) to launch in isolated Git worktrees, or launches an ephemeral `kind: "general_subagent"` thread recorded in `workshop_agent_sessions` under the Foreman's `agent_id` (never inserting into `workshop_agents`).
   - Completed code work is routed to **Code Readability & Simplifier** (when active and assigned) before distilling final takeaways into the Dashboard Inbox.

## Alternatives Considered

### Auto-Assign First Enabled Provider to Starter Agents on First Launch

- Pros: One fewer click on first launch.
- Cons: Risks silently selecting an expensive or unintended paid provider/model. Explicitly ruled out in `WORKSHOP_SPEC.md` Section 9.
- Rejected: Explicit inline prompt on the agent/roster bar gives zero-surprise control.

### Prompt-Only Foreman Boundary

- Pros: Less server code.
- Cons: Models can drift and attempt direct edits or bypass sub-agent tracking.
- Rejected: Server-side enforcement guarantees the Foreman never owns a code-editing worktree thread.

## Consequences

- Users see a compact inline model picker on any unassigned agent in both the Agents tab and Group Chat roster bar before launching work.
- Mixed-model teams (e.g., strong reasoning model for Foreman/Reviewer, fast coding model for Builders) work natively with zero silent fallbacks.
- General sub-agent runs remain visible under the Foreman's opened-sessions dropdown and Dashboard Inbox without polluting the permanent Agents roster.
