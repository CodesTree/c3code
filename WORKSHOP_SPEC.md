# C3 Code Workshop — Software Factory & Session Graph Spec (V2)

> **Status:** Approved (supersedes the legacy 57-directive V1 spec).

## 1. Objective & Philosophy

Extend C3 Code with two clean, low-friction capabilities while leaving C3 Code's everyday coding UI and sidebar untouched:

1. **Software Factory (unified AI Agent Manager)** — Create and tune reusable Hermes-inspired agent profiles, drop them into a live per-project **Group Chat** led by a pure-orchestrator **Foreman**, let work run hands-off in isolated Git worktrees, and monitor session status, spend, and distilled updates from a per-project **Dashboard**.
2. **Session Graph** — A clean, auto-wired live visual map showing how sessions (both Factory agent sessions and normal C3 Code sessions) are working together on a project.

**Design principle — less is more:**

- Minimal word junk, zero upfront form wizards, zero step-by-step babysitting.
- Automate by default; interrupt the user only when an action is external, irreversible, over budget/loop limits, or genuinely requires a product decision.
- Reuse native C3 Code primitives (threads, worktrees, providers, usage tracking, `WorkflowThreadPane`, SQLite, Effect services) rather than building parallel machinery.

---

## 2. Product Model

### 2.1 Software Factory / AI Agent Manager (`/factory`)

Software Factory and AI Agent Manager are **one unified per-project workspace** behind the existing Labs toggles (`workshopEnabled` + `workshopFactoryEnabled`), keeping the default C3 Code sidebar clean and untouched.

The workspace has **three tabs** per project:

| Tab            | Purpose                                                                                                                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**  | Per-project overview: active/recent sessions (owning agent, live status, worktree/branch), spend & token usage, and the **Distilled Inbox** (key Group Chat takeaways, task/sub-agent outputs, and actionable pause items).                                                                  |
| **Group Chat** | Live conversation between the user, the Foreman, and participating project agents. Start the Factory simply by talking to the Foreman. Agents coordinate live; the user can steer or send new commands anytime. Each participating agent exposes an expandable **opened-sessions dropdown**. |
| **Agents**     | Manage **user-wide** (available in any project) and **project-specific** agent profiles: edit `SOUL.md`, `SKILL.md` skills, persistent memory, and predefined provider/model; open each agent's **personal tuning session**; expand each agent's **opened-sessions dropdown**.               |

### 2.2 Hermes-Inspired Agent Profiles

Each agent profile runs natively on top of C3 Code's existing coding engines and consists of:

- **Scope & Identity:** `user` (global across projects) or `project` (bound to one project), display name, short role description, and active/inactive toggle.
- **Predefined Provider & Model:** Chosen explicitly by the user in the profile (`providerInstanceId`, `model`, optional model options). Unassigned starter or custom agents cannot run until the user picks a provider/model (surfaced via a compact inline prompt on the agent/roster bar—zero silent defaults). Different agents in the same Group Chat may use different predefined models. **Never silently fall back** to another provider, model, or paid API.
- **`SOUL.md`:** Persona, operating principles, quality bar, and hard role boundaries.
- **Persistent Memory (`USER.md` / `MEMORY.md`):** Durable preferences and learned facts. Project memory is strictly isolated per project and never leaks across projects.
- **Progressive-Disclosure `SKILL.md`s:** Agents see a compact skill index (name + description via frontmatter) and load full `SKILL.md` bodies on demand rather than stuffing every skill into every turn. Reuse C3 Code's native `SKILL.md` conventions (`apps/server/src/provider/Drivers/skillFrontmatter.ts`).
- **Personal Tuning Session:** Every agent owns a dedicated C3 Code thread where chatting with the agent builds and refines its `SOUL.md`, `SKILL.md`s, memory, and capabilities.
- **Opened-Sessions Dropdown:** Every coding session an agent opens is recorded under that agent and shown in a collapsible dropdown (in both **Agents** and **Group Chat**) with session status and a concise summary of what it did. Clicking an entry opens the native session.

### 2.3 Out-of-the-Box Starter Roster

Five starter agents ship ready to customize (each editable or clonable like any user-created agent; models are assigned by the user from their configured C3 Code providers before first run):

| Agent                                | Scope     | Role & Rules                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Foreman**                          | User-wide | **Pure orchestrator.** Evaluates goals with the roster, delegates tasks to suitable project agents, tracks progress, and reports outcomes. **Never writes code or performs implementation work itself.** If no agent in the project fits a task, it spawns an ephemeral **general sub-agent** (tracked under the Foreman's opened-sessions dropdown—not added to the permanent Agents roster) and reports the output to the Dashboard. |
| **Task Evaluator / Project Manager** | User-wide | Evaluates whether multi-agent orchestration is even needed vs. simple single-session execution, clarifies minimal scope, and prevents unnecessary multi-agent overhead.                                                                                                                                                                                                                                                                |
| **Backend Builder**                  | User-wide | Implements backend services, contracts, persistence, and server-side tests.                                                                                                                                                                                                                                                                                                                                                            |
| **Frontend Builder**                 | User-wide | Implements frontend UI, state, components, and client-side verification.                                                                                                                                                                                                                                                                                                                                                               |
| **Code Readability & Simplifier**    | User-wide | Senior software engineer code reviewer whose sole job is ensuring human-readable code, eliminating bloat functions, and destroying "slop" code and unnecessary comments before work is delivered.                                                                                                                                                                                                                                      |

### 2.4 Autonomous Execution & Pause Gates

Once the user gives the Foreman a goal in a project Group Chat:

1. **Hands-off by default:** The Foreman judges whether a Group Chat goal looks multi-step and consults **Task Evaluator / Project Manager** when orchestration may be warranted (avoiding unnecessary evaluator roundtrips on clearly single-step asks). The Foreman then delegates work to suitable project agents (or spawns an ephemeral general sub-agent when none fits), launches concurrent coding sessions in isolated Git worktrees, lets agents coordinate in Group Chat, runs Code Readability & Simplifier review and deterministic checks, and distills key updates and outputs into the Dashboard Inbox.
2. **Hard server-enforced pause gates** (enforced by server services and RPC authorization—never prompt-only). Affected work pauses and creates an actionable Dashboard Inbox item **only** for:
   - **External or irreversible actions:** `git push`, merging into the user's target branch, deploying, or destructive operations.
   - **Budget or loop limits:** Exceeding configured spend/token caps, max retries, or bounded agent-to-agent turn limits (prevents runaway loops).
   - **Product decisions / blockers:** An agent explicitly asking the user for a decision it cannot infer.
   - **Crash / restart recovery:** Execution is application-bound. On startup after an unexpected exit, interrupted runs remain paused until the user confirms resuming—never blindly replayed.
3. **Safe local delivery:** Agents commit verified changes locally on isolated worktree branches and never overwrite or discard existing user changes.

### 2.5 Clean, Auto-Wired Live Session Graph (`/session-graph`)

The Session Graph gives a fast, high-level live overview of how sessions are working together on a project—covering **both** Software Factory agent sessions and normal everyday C3 Code sessions:

- **Auto-wired by default:** Automatically displays active and recent sessions as clean live nodes (status, owning agent badge if Factory-owned, branch/worktree) and live edges showing:
  - Spawn / parent-child lineage (e.g., Foreman → delegated agent session or general sub-agent).
  - Active collaboration / Group Chat task links.
  - Lightweight manual links between normal C3 Code sessions.
- **Project-scoped with optional global overview:** View one project or an overview across projects without ever sharing context across projects.
- **Lightweight direct actions only:**
  - Click a node to expand/open and steer its native C3 Code session (`WorkflowThreadPane` or jump to the thread).
  - Simple one-step link or branch between two normal sessions.
  - **No heavy node editor** and **no multi-step "Prepare → Pending Review Token → Confirm" manual transfer ceremony.**

---

## 3. Architecture & C3 Code Integration

Follow `AGENTS.md` and native C3 Code conventions across all layers:

```text
apps/web (FactoryPage [Dashboard | Group Chat | Agents], SessionGraphPage)
   │  createEnvironmentRpcCommand + CLIENT_GUARDED_RPC_SCOPES
   ▼
packages/contracts/src/workshop.ts (+ clientRpcPermissions.ts)
   │  Effect/Schema wire contracts
   ▼
apps/server (Effect services using Effect.fn)
   ├── WorkshopAgentsService      (user/project profiles, SOUL/MEMORY/SKILL.md, personal sessions, opened-session index)
   ├── WorkshopFactoryService     (project Group Chat, Foreman orchestration loop, inbox distillation, server pause gates)
   ├── WorkshopSessionGraph       (auto-wired live topology over native threads + Factory links)
   └── Reused Native C3 Services:
         • ThreadLaunchService / ThreadManagementService (sessions & isolated worktrees)
         • ProviderRegistry (predefined model validation, zero silent fallback)
         • GitWorkflowService (isolated branch local commits, push/merge guard)
         • UsageService / usagePricing (actual spend & token telemetry)
         • OrchestratorMcpService / WorkflowAgents (sub-agent & thread execution)
         • SqlClient + Migrations (crash-safe SQLite state)
```

### Reuse vs. Replace (Legacy V1 / Phase 2–3 Cleanup)

| Existing Asset                                                                       | Disposition                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/src/components/FactoryNewRunForm.tsx`                                      | **Remove** — replaced by talking directly to the Foreman in Group Chat.                                                                                                                                                                                 |
| `apps/server/src/workshopFactoryPlan.ts`                                             | **Remove** — regex complexity scorer and hardcoded interview questions replaced by real Task Evaluator & Foreman agents.                                                                                                                                |
| `apps/web/src/components/FactoryPage.tsx` (1,291-line form/waiver/autonomy UI)       | **Replace** — clean 3-tab workspace (**Dashboard**, **Group Chat**, **Agents**).                                                                                                                                                                        |
| `apps/web/src/components/WorkshopInbox.tsx` & `WorkshopGlobalKnowledge.tsx`          | **Replace / Remove** — manual snapshot-review token ceremony and global knowledge approval UI replaced by Dashboard Distilled Inbox and user-wide Agent profiles.                                                                                       |
| `apps/server/src/WorkshopTransfers.ts`                                               | **Simplify / Replace** — keep live graph link aggregation (`overview`) and lightweight session links; drop manual prepare/inspect/token/confirm transfer bureaucracy.                                                                                   |
| `apps/server/src/WorkshopFactory.ts`                                                 | **Refactor / Replace** — keep isolated worktree safety, startup interrupted-run reconciliation, local-commit-only guardrails, and host-bootstrap RPC authorization; replace rigid step/interview state machine with Group Chat + Foreman orchestration. |
| `apps/web/src/components/SessionGraphPage.tsx`, `GraphCanvas.tsx`, `sessionGraph.ts` | **Simplify & Reuse** — keep canvas navigation, node expansion (`WorkflowThreadPane`), and live status; wire automatically to Factory + normal sessions and drop manual snapshot review UI.                                                              |
| Migrations `145`–`147`                                                               | **Preserve migration history** — never rewrite shipped migrations; add clean new migrations for V2 agent profiles, Group Chat, inbox items, and opened-session tracking.                                                                                |

### Storage Layout

- **SQLite (`statev2.sqlite` via migrations):** Agent metadata, project roster memberships, Group Chat messages, distilled Dashboard Inbox items, agent-to-opened-session links, pause/approval gates, and recovery checkpoints.
- **Filesystem (`SOUL.md`, `USER.md`, `MEMORY.md`, `SKILL.md`):** Stored cleanly as editable Markdown files under C3 Code's user-data directory (user-wide scope) and project-scoped directory (project scope), using cross-platform paths validated on both Windows and macOS.

---

## 4. Commands, Code Style & Testing

### Commands

```powershell
# Format, lint, typecheck, and Effect rules on changed paths
vp run check <paths>

# Targeted unit/integration tests
vp test run <files>
vp test run <files> -t "<test name>"

# Translation check after UI copy changes
vp run i18n:generate
vp run i18n:check

# Pre-push verification
vp run check:changed
```

### Code Style Conventions

- **Server:** Effect services using `Effect.fn("Service.operation")` with thin transport handlers (`docs/internals/02_effect-services.md`). No `any`; prefer inferred types.
- **Contracts:** Wire schemas in `packages/contracts`; protected mutations declared in `CLIENT_GUARDED_RPC_SCOPES` and called via `createEnvironmentRpcCommand`.
- **Web UI:** Reuse `apps/web/src/components/ui/*` without restyling primitives (`shadcn/no-restyle`). Derive state in render; avoid unnecessary `useEffect` syncs and continuously repainting animations. Keep all user-facing copy translated via `gt-react` (`docs/internals/14_i18n.md`).
- **Comments:** Default to no comments; add a 1–4 line comment only for an invariant or external quirk code cannot show (`t3code/no-low-value-comments`).

### Testing Strategy

- **Server unit & integration tests (`vp test run`):** Agent profile CRUD & scope isolation, predefined model validation (no silent fallback), Foreman pure-orchestrator guard & ephemeral general sub-agent tracking, loop/spend limit stops, server-side push/merge/destructive approval enforcement, crash-recovery reconciliation, and auto-wired graph link generation.
- **Live browser walkthrough (`test-t3-app`):** End-to-end pass in the real web client using `Replay (dev)` verifying Dashboard, Group Chat, Agents (profile edit, personal tuning session, opened-sessions dropdown), and Session Graph layout, hierarchy, and ergonomics.
- **Cross-platform:** Validate filesystem paths, Git worktrees, and recovery on Windows and macOS (web and desktop bundles).

---

## 5. Boundaries

- **Always:**
  - Keep native C3 Code UI and sidebar clean and untouched as the default everyday workflow.
  - Validate every agent's predefined provider/model against `ProviderRegistry` and fail clearly if unavailable.
  - Enforce push/merge/destructive approval gates, loop/spend limits, and project isolation on the server.
  - Run concurrent editing sessions in isolated Git worktrees and commit locally only unless explicitly approved.
  - Keep `vp run check <paths>`, targeted tests, and `vp run i18n:check` green on every slice.
- **Ask first:**
  - Adding any new production dependency.
  - Modifying core non-Workshop C3 Code services or everyday chat/sidebar UX.
  - Pushing, merging to the user's target branch, or running destructive Git/filesystem operations.
- **Never:**
  - Let the Foreman write application code directly (it is strictly an orchestrator).
  - Silently switch providers/models or fall back to paid API usage.
  - Leak project memory, sessions, or artifacts across projects.
  - Re-introduce upfront interview forms, regex complexity scoring, 4-tier autonomy selectors, or token-gated manual snapshot transfer ceremonies.
  - Write to the developer's live `~/.t3/userdata` database or commit scratch files/plans.

---

## 6. Lean Implementation Roadmap

Every phase leaves C3 Code working, verified, and free of legacy bloat:

### Phase 1 — Agent Profiles, Starter Roster & Personal Tuning Sessions

- SQLite migration + filesystem store for user-wide and project-specific agent profiles (`SOUL.md`, `USER.md`/`MEMORY.md`, progressive `SKILL.md`s, predefined provider/model).
- Seed the 5 customizable starter agents (**Foreman**, **Task Evaluator / Project Manager**, **Backend Builder**, **Frontend Builder**, **Code Readability & Simplifier**).
- Build the clean **Agents** tab inside `/factory`: create/edit profiles, launch each agent's personal tuning session, and track/render each agent's **opened-sessions dropdown**.

### Phase 2 — Live Group Chat, Pure-Orchestrator Foreman & Hands-Off Execution

- Per-project **Group Chat** tab where users add/remove agents and talk directly to the Foreman to kick off work.
- Foreman orchestration runtime: judges whether a goal requires multi-step coordination, consults Task Evaluator when warranted, delegates to suitable project agents (or spawns an ephemeral general sub-agent when none fits), runs coding sessions in isolated Git worktrees, routes changes through **Code Readability & Simplifier**, and tracks every opened session under its owning agent's dropdown.
- Server-enforced pause gates (push/merge/destructive ops, spend/loop limits, product decisions, crash-recovery confirmation) with zero silent provider fallback.

### Phase 3 — Per-Project Dashboard, Spend Tracking & Distilled Inbox

- Clean **Dashboard** tab per project:
  - Live session status list (agent, status, worktree/branch, click to open).
  - Spend & token usage summary wired to C3 Code's `UsageService` / `usagePricing` (clearly marking measured vs. estimated).
  - **Distilled Inbox** surfacing concise Group Chat takeaways, Foreman general sub-agent outputs, and actionable pause/approval items.

### Phase 4 — Clean Auto-Wired Session Graph & Legacy Cleanup

- Update `/session-graph` to auto-wire live nodes and edges across both Factory agent sessions and normal C3 Code sessions, with lightweight click-to-open/steer (`WorkflowThreadPane`) and one-step session link/branch.
- Remove replaced V1 artifacts (`FactoryNewRunForm.tsx`, `workshopFactoryPlan.ts`, `WorkshopGlobalKnowledge.tsx`, manual snapshot-review token ceremony in `WorkshopTransfers.ts` / `WorkshopInbox.tsx`, and unused V1 contract/UI code).
- Run cross-platform verification (Windows + macOS web/desktop), `vp run i18n:check`, and `vp run check:changed`.

---

## 7. Success Criteria

1. **Zero-friction start:** Opening `/factory` for a project lets you talk directly to the Foreman in Group Chat with no upfront wizard, form fields, or complexity scorer.
2. **Customizable Hermes-style agents:** You can create/edit user-wide and project agents (`SOUL.md`, memory, progressive `SKILL.md`s, predefined provider/model), tune any agent in its personal session, and expand its dropdown to see every session it opened and what it did.
3. **Pure-orchestrator Foreman + starter roster:** All 5 starter agents exist out of the box; the Foreman never edits project code directly, delegates to suitable project agents, and spawns an ephemeral general sub-agent (reporting output to the Dashboard) when no project agent fits.
4. **Hands-off execution with hard safety gates:** Multi-agent work runs end-to-end in isolated Git worktrees (including Code Readability & Simplifier review) without manual per-step clicks, pausing only for external/irreversible actions, spend/loop limits, product decisions, or crash recovery.
5. **High-signal visibility:** The per-project Dashboard accurately shows session status, `UsageService`-backed spend, and distilled Group Chat/sub-agent updates; the Session Graph automatically maps collaborating Factory and normal sessions with click-to-open/steer and zero snapshot-token ceremony.
6. **Untouched everyday C3 Code:** Disabling Workshop or using normal chat leaves the default C3 Code sidebar and coding experience unchanged.

---

## 8. Out of Scope (Deferred)

Explicitly excluded from V2 so scope stays sharp:

- Upfront interview forms, regex complexity scoring, and 4-tier autonomy selectors (replaced by Task Evaluator + Foreman in Group Chat).
- Manual "Prepare → Review Token → Confirm" context-transfer snapshot ceremony (replaced by auto-wired Session Graph + lightweight one-step links).
- Hermes external messaging gateways (Telegram, Discord, WhatsApp, Slack) and RL/training pipelines.
- Composable AI/ML and Data engineering repository profiles (covered cleanly by customizable user/project agents and skills instead).
- Private Git synchronization for global knowledge repos.
- Factory run export/import bundles.
- LangGraph evaluation or external workflow engines.
- Native mobile UI (`apps/mobile`, `apps/mobile-nitro`) for Factory and Session Graph.

---

## 9. Resolved Decisions

1. **Starter agent models on first launch:** Every starter and custom agent requires the user to explicitly pick its provider/model before it can run (inline prompt on the agent/roster bar; zero silent defaults).
2. **Task Evaluator invocation:** The Foreman judges whether a new Group Chat goal appears multi-step and consults **Task Evaluator / Project Manager** when orchestration may be warranted, keeping simple tasks fast.
