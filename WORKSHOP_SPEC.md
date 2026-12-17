# Personal Development Workshop — Master Implementation Directive

## 1. Role and objective

Act as a senior software architect, AI systems engineer, harness engineer, product designer and full-stack developer.

Transform my existing fork of T3 Code into a personal development workshop by extending its existing capabilities with:

1. An interactive, graph-based coding session environment.
2. A complexity-adaptive, skill-driven autonomous software factory.
3. Shared infrastructure for durable execution, engineering governance, context management, verification and observability.

The objective is not to rebuild T3 Code or create another standalone coding agent. T3 Code is the foundation of this product, and I already like its existing developer experience.

Preserve what works. Extend rather than replace. Reuse rather than duplicate.

The requirements in this directive represent approved product decisions. Implementation details that have not been established must be investigated, proposed and validated rather than invented.

## 2. Mandatory engineering behaviour

Before writing production code, thoroughly inspect the existing repository and understand its architecture, conventions, dependencies, session lifecycle, provider integrations, persistence mechanisms, frontend components, IPC or communication mechanisms, testing infrastructure and extension opportunities.

Do not assume the repository structure or implementation details based on generic knowledge of T3 Code.

Follow these principles:

- Investigate before implementing.
- Plan before building, but avoid unnecessary overplanning.
- Prioritize decisions according to the likelihood and cost of rework.
- Prefer visual diagrams, mockups and concrete evidence when communicating architectural decisions.
- Investigate root causes instead of applying superficial fixes.
- Avoid unnecessary abstractions, dependencies, services and architectural complexity.
- Prefer self-explanatory code, meaningful names and clear responsibilities.
- Design interfaces that make correct usage obvious and incorrect usage difficult.
- Use enforceable engineering rules rather than relying exclusively on agent instructions.
- Do not bypass failing quality gates through suppression comments, weakened assertions or superficial changes.
- Preserve existing functionality and avoid unrelated refactoring.
- Baseline existing technical debt and prohibit new violations.
- Treat disposable prototypes as experiments, not production-ready implementations.
- Never claim that functionality works without supporting evidence.

Follow the existing T3 Code repository architecture and directory conventions. Do not restructure the repository according to an externally imposed architectural philosophy.

Apply appropriate engineering boundaries to new functionality without compromising native repository conventions.

## 3. Foundational product requirements

### D01 — Preserve T3 Code

Retain the original T3 Code developer experience, session interface, project management and existing coding engine integrations.

The existing session interface remains the default everyday coding environment.

Do not replace existing components or services merely because an alternative is available.

### D02 — Navigation and interface

Introduce dedicated full-screen session graph and software factory views.

Support optional dockable panels that can coexist with the original session interface.

Maintain visual consistency with T3 Code's existing design language, typography, spacing, themes and interaction patterns.

## 4. Interactive session graph

### D03 — Manual and agent-driven orchestration

Implement an interactive graph representing actual coding sessions and their relationships.

Support manually constructed session graphs and graphs dynamically generated or modified by authorized agents and factory workflows.

The graph must be operational rather than merely decorative.

Support creating, inspecting, positioning, connecting, branching, grouping and managing sessions where supported by the underlying implementation.

Provide appropriate graph navigation, zooming, layout management and live execution status.

Distinguish between:

- Context lineage: a session inherits context from another session.
- Communication: sessions exchange information through authorized connections.
- Execution dependency: one task depends on the completion or output of another.

Do not treat these relationships as interchangeable.

### D04 — Graph scope

Support project-level graphs and a global overview of sessions across projects.

Global visibility does not grant cross-project context access.

### D05 — Interactive session nodes

Represent sessions as compact nodes that can expand into interactive GUI session views.

Reuse the existing T3 Code session components wherever possible.

Allow users to inspect and interact with the underlying session without losing graph context.

Distinguish planned workflow nodes from instantiated agent sessions.

## 5. Context management and agent communication

### D06 — Context transfer mechanisms

Support four context transfer mechanisms:

1. Full available conversation inheritance.
2. Selective transfer of messages, files, decisions, tool outputs and relevant artifacts.
3. Structured intelligent handoffs containing objectives, decisions, constraints, findings and references.
4. Shared persistent project knowledge.

Preserve provenance and distinguish original context from generated summaries.

Do not claim exact native conversation inheritance when a provider only supports reconstructed context.

### D07 — Hybrid communication

Allow direct communication between authorized connected sessions while retaining orchestrator oversight during factory execution.

Support purposeful communication for clarification, artifact delivery, blocker resolution, verification and task coordination.

Prevent uncontrolled agent conversations and unbounded communication loops.

### D08 — Connection triggers

Support configurable manual, one-time and event-driven context transfer.

Support directional and bidirectional communication where appropriate.

Prevent duplicate delivery, circular triggering and unauthorized propagation.

### D09 — Knowledge isolation

Maintain isolated project knowledge stores.

Allow explicitly approved global knowledge containing reusable skills, engineering policies, profiles and validated lessons.

Never expose one project's confidential information to another project without authorization.

### D10 — Context transparency

Provide an inspectable record of context transfers, including:

- Source and receiving sessions.
- Transfer reason and triggering event.
- Exact available transferred payload.
- Source references and artifact versions.
- Timestamp and available token usage or estimates.

Clearly distinguish exact measurements from estimates.

If original context has expired under the retention policy, report its unavailability rather than fabricating a replacement.

## 6. Complexity-adaptive software factory

The factory entry point should accept a one-line product objective associated with a selected project and coding engine.

For example: "Build a social media sentiment analysis application."

The factory must conduct requirements gathering, determine an appropriate execution strategy, construct a workflow, allocate agents, execute implementation, verify outcomes and deliver completed work within approved boundaries.

### D11 — Adaptive complexity assessment

Continuously assess task complexity using scope, uncertainty, dependencies, implementation risk, verification requirements and opportunities for parallel execution.

Reassess complexity when new information becomes available.

Use a direct execution path for simple tasks, structured planning for moderate tasks and more extensive orchestration for complex tasks.

Do not force every task through a heavyweight multi-agent pipeline.

### D12 — Hybrid workflow construction

Dynamically construct workflows from reusable, enforceable components.

Potential components include requirements gathering, research, research evaluation, specification writing, architecture, planning, implementation, testing, review, debugging, integration and delivery.

Distinguish workflow components from agent sessions. Multiple workflow components may execute within one session.

### D13 — Dynamic agent allocation

Create specialized agents only when justified by context isolation, independent verification, parallel work, specialized skills or meaningful alternative approaches.

Avoid fixed agent counts and unnecessary role proliferation.

### D14 — Same-engine execution

All agents participating in a factory run must use the coding engine selected for that run.

Do not silently switch providers or delegate work to another coding engine.

### D15 — Adaptive parallel execution

Parallelize tasks only when doing so provides a meaningful benefit.

Respect dependencies, file ownership, repository isolation, resource limits and integration requirements.

Use isolated Git worktrees for concurrent implementation when appropriate.

### D16 — Failure recovery

Investigate root causes before attempting corrective work.

Use bounded retries, workflow adaptation and escalation.

Detect repeated failures, stalled execution and ineffective recovery loops.

Never repeatedly execute the same unsuccessful strategy without justification.

### D17 — Evidence-based completion

Derive completion from approved acceptance criteria and actual verification evidence.

Agent declarations of success are insufficient.

A factory run is not verified while mandatory acceptance criteria or quality gates remain unsatisfied.

## 7. Autonomy and human intervention

### D18 — Configurable autonomy

Support four autonomy levels:

- Supervised: approval at major execution stages.
- Balanced: autonomous execution with approval for consequential decisions.
- Delegated: broader autonomy within explicitly approved boundaries.
- Unattended: execution within preauthorized limits, escalating when blocked or exceeding those limits.

Balanced is the default.

Autonomy settings must never override mandatory security restrictions.

### D19 — Consequential approvals

Require approval for consequential decisions, including product scope changes, architectural changes, new dependencies, security boundary changes, destructive operations, additional costs and external delivery actions.

Batch related decisions into coherent proposals where possible.

Show the rationale, alternatives, risks and expected consequences.

Approvals must be enforced by the execution system, not merely requested through agent prompts.

### D20 — Interview-first requirements gathering

Begin ambiguous product objectives with a requirements interview before substantial research or implementation.

Adapt the depth of the interview to task complexity.

Avoid asking questions that do not materially affect the product.

Produce approved requirements and acceptance criteria before consequential implementation.

### D21 — Human intervention

Allow users to interact with both the orchestrator and individual agent sessions.

Support safe pause, resume, steering, reassignment, replanning, retry, inspection and termination.

Communicate direct agent interventions to the orchestrator and reconcile affected workflow state.

Respect provider-specific limitations on interrupting active operations.

### D22 — Forward and back pressure

Automatically initiate approved tasks when dependencies are satisfied.

Automatically route failed tests, review findings, quality gate failures and unmet acceptance criteria into bounded corrective workflows.

Do not use these mechanisms to expand approved product scope.

### D23 — Independent progress

When a task awaits approval or clarification, pause affected tasks and their dependent work.

Continue independent authorized work where safe.

### D24 — Delivery authority

Deliver verified local commits on isolated branches.

Require explicit approval before pushing, merging into the user's target branch or deploying.

Do not overwrite or discard existing user changes.

## 8. Milestones, notifications and observability

### D25 — Integrated monitoring

Integrate the session graph, factory dashboard, milestone timeline and attention inbox.

The primary monitoring interface must communicate current work, verified accomplishments, blockers, required interventions and upcoming actions.

### D26 — Dynamic milestones

Generate task-specific milestones from approved requirements and acceptance criteria.

Do not impose a fixed milestone sequence on every project.

A milestone is verified only when its required evidence is available.

### D27 — Global attention inbox

Provide a centralized attention inbox with project, session and factory-run filters.

Link attention items to their originating decisions, tasks, sessions and supporting evidence.

Dismissing a notification must never constitute approval.

### D28 — Priority-based notifications

Notify users about critical failures, consequential approvals, blockers, clarification requests and verified milestones.

Keep routine agent activity in an inspectable activity feed.

Avoid excessive notifications.

### D29 — Visual-first reporting

Generate concise milestone reports supported by appropriate visual evidence.

Use screenshots and previews for frontend work, diagrams and contract results for backend work, evaluation charts for AI/ML and data quality reports for data engineering.

Generate reports from actual artifacts and verification outputs.

### D30 — Adaptive resource budgets

Monitor available token usage, context utilization, concurrent agents, execution duration, retries, provider quotas and actual costs where supported.

Apply adaptive execution limits according to task complexity and risk.

Escalate when limits are exhausted.

Do not invent unavailable telemetry or silently incur additional charges.

### D31 — Progressive observability

Provide three inspection levels:

1. Product overview: progress, milestones, blockers and attention items.
2. Workflow inspection: graph relationships, dependencies, context transfers, decisions and task history.
3. Execution diagnostics: available tool calls, errors, test outputs, session events and recovery attempts.

Keep detailed diagnostics out of the default everyday interface.

## 9. Skills and engineering governance

### D32 — Managed skill library

Provide a centralized library of reusable engineering skills.

Support importing, inspecting, approving, enabling, disabling, versioning and scoping skills.

Prefer integration with existing native coding engine skill mechanisms rather than implementing a duplicate skill execution system.

Treat imported skills as untrusted until reviewed.

### D33 — Skill allocation

Automatically select task-specific skills according to objectives, repository profiles, risk and workflow stages.

Support mandatory skills and manual overrides within approved policies.

Do not load every available skill into every agent.

Expose assigned skills, versions and selection rationale.

### D34 — Repository profiles

Support composable engineering profiles, initially:

- General software engineering.
- AI/ML engineering.
- Data engineering.

Profiles define relevant skills, engineering conventions, verification tools and quality gates.

### D35 — Engineering standards

Apply global engineering principles through repository-specific architecture rules and enforceable checks.

Prefer existing repository conventions.

Do not automatically restructure managed repositories to satisfy a universal directory philosophy.

Distinguish skills, policies, orchestration and verification.

Skills guide behaviour. Policies constrain behaviour. Quality gates verify behaviour. Orchestration coordinates behaviour.

### D36 — Legacy technical debt

Baseline existing violations and prohibit new ones.

Do not require unrelated legacy debt to be resolved before completing an otherwise valid task.

Address existing debt through separately approved work.

### D37 — Risk-based verification

Use deterministic verification as the foundation.

Applicable checks may include builds, type checking, tests, linters, architectural boundaries, security checks, API contracts, dataset validation and reproducible evaluations.

Add independent same-engine agent verification for consequential or uncertain changes.

Independent verification must use a separate session from the implementing agent.

Require human approval where applicable.

### D38 — Verification gaps

When mandatory verification is unavailable, disclose the limitation.

Allow an alternative verification method only with owner approval.

Otherwise block verified delivery.

### D39 — Controlled self-improvement

Collect lessons from execution failures, repeated defects, quality gate findings and verified outcomes.

Propose improvements to skills, policies, profiles and workflow components.

Evaluate proposed improvements before release.

Require owner approval before releasing behavioural changes.

Do not autonomously weaken mandatory policies or install unapproved skills.

## 10. Durability, persistence and recovery

### D40 — Application-bound execution

Factory execution is application-bound.

Closing the workshop should safely suspend execution where supported and preserve recovery state.

Do not continue unauthorized background execution after application closure.

### D41 — Event-based checkpoints

Automatically persist checkpoints at meaningful execution boundaries, decisions, approvals and state transitions.

Preserve workflow state independently of agent conversation history.

### D42 — Interrupted recovery

Detect interrupted runs on startup.

Reconcile actual session, workflow, repository and verification state.

Request owner confirmation before resuming interrupted execution.

Do not blindly replay interrupted operations.

### D43 — Git management

Manage isolated branches, worktrees and integration according to task dependencies and ownership.

Preserve recoverable changes when runs are interrupted or cancelled.

Safely resolve integration conflicts and rerun affected verification.

Do not delete user changes or remove worktrees containing unpreserved work.

### D44 — Hybrid storage

Reuse suitable T3 Code persistence mechanisms.

Separate local operational state, versioned project knowledge, global workshop knowledge and sensitive credentials.

Do not use Git as a database for every execution event.

Use native authentication or appropriate secure credential storage.

### D45 — Tiered retention

Protect active recovery state until completion or explicit authorized deletion.

Retain raw execution logs for a configurable period, defaulting to 30 days.

Preserve verified milestone reports, architectural decisions, completed summaries and validated engineering knowledge.

Do not change existing T3 Code conversation retention behaviour without approval.

### D46 — Portability

Support portable project and global knowledge.

Provide explicit factory-run export and import where technically supported.

Do not promise seamless cross-device native session recovery without validating provider capabilities.

### D47 — Knowledge synchronization

Support synchronization of approved global knowledge through a private Git repository.

Use versioned releases, update detection and owner approval before installation.

Exclude secrets, confidential project data and raw execution logs unless explicitly authorized.

### D48 — Durable execution using T3 Code

First evaluate whether T3 Code's existing thread persistence, Workflows engine and recovery mechanisms can preserve supported conversations and factory execution state across process restarts, crashes and deployments.

Validate which operations each coding engine can resume. Distinguish restored conversation history from a resumable native turn and from a safely repeatable external operation.

## 11. System architecture and T3 Code integration

### D49 — Preferred durability integration

Investigate how existing T3 Code workflow steps, checkpoints and approvals can coordinate factory runs through native coding engine adapters.

Do not replace existing coding engines to obtain durable execution.

Verify that interrupted factory work remains suspended until the owner confirms recovery, while preserving normal T3 Code session behavior.

If this integration is not feasible, present evidence, limitations and alternative architectures for owner approval.

### D50 — LangGraph

Defer LangGraph adoption until T3 Code's existing capabilities have been evaluated.

Avoid introducing competing orchestration engines, schedulers or duplicate state systems.

Introduce LangGraph only if a demonstrated requirement justifies its additional complexity and the owner approves it.

### D51 — Additive architecture

Maintain narrow, explicit integration boundaries between workshop functionality and T3 Code core.

Reuse existing extension points, services and components.

Minimize modifications to existing source files.

Document unavoidable core changes and cover them with regression tests.

Preserve the ability to incorporate upstream T3 Code improvements.

### D52 — Feature configuration

Provide a global workshop enable/disable switch and individual feature flags.

When workshop features are disabled, preserve the original T3 Code experience.

Feature flags must not bypass mandatory security policies.

### D53 — Native repository architecture

Follow the existing T3 Code repository structure, language choices, module conventions, tooling and architectural patterns.

Do not impose a new folder hierarchy or restructure the existing codebase without approval.

### D54 — Security enforcement

Combine native coding engine permissions with enforceable workshop authorization, approval and isolation policies.

Require explicit repository and provider authorization with revocable access.

Use existing subscriptions where officially supported.

Do not silently fall back to paid API usage or another provider.

Protect credentials, confidential source code and project knowledge.

Enforce authorization outside agent prompts wherever technically possible.

Do not enable autonomous execution when required security controls cannot be enforced.

### D55 — Operating system support

Support macOS and Windows from the beginning.

Validate filesystem behaviour, path handling, process management, Git operations, credential storage and recovery on both platforms.

Report any platform-specific limitations honestly.

### D56 — Phased implementation

Perform mandatory repository investigation and feasibility testing before production implementation.

Implement the workshop through independently verified phases.

Every phase must leave the application in a working state.

### D57 — Dependency selection

Reuse existing infrastructure and dependencies first.

Evaluate trustworthy external libraries only when an actual requirement justifies their use.

Assess compatibility, licensing, maintenance, security and architectural cost.

Require owner approval before introducing production dependencies.

## 12. Mandatory Phase 0 — Repository audit and feasibility

Do not begin broad production implementation immediately.

First establish the current state of the repository, including:

- Application architecture and existing module boundaries.
- Session creation, lifecycle, streaming and persistence.
- Native coding engine adapters and supported provider capabilities.
- Existing graph, visualization and docking components, if any.
- Existing project, Git and worktree management.
- Storage and migration infrastructure.
- Existing permissions, authentication and approval mechanisms.
- Existing testing, linting and build systems.
- Opportunities for additive integration.
- Upstream compatibility considerations.

Establish a baseline of existing build, test and lint results before introducing changes.

Map every approved requirement to existing functionality, required extensions or unresolved technical constraints.

Identify the smallest practical integration boundaries.

### T3 Code durability feasibility experiment

After approval of the experimental approach and required dependencies, demonstrate:

1. Preservation and recovery of a supported conversation after forced process termination.
2. Persistence of custom factory task state and checkpoint-based recovery.
3. Integration with an existing native T3 Code coding engine without replacing it.
4. Reconciliation of interrupted external coding operations without unsafe duplicate side effects.
5. Prevention of automatic execution before owner-confirmed recovery.
6. Preservation of pending approvals and queued tasks across restarts.
7. Compatibility of persisted state across supported application upgrades.
8. Supported execution on macOS and Windows.

Use isolated, disposable experiments rather than prematurely modifying production architecture.

Report actual experimental results and distinguish verified capabilities from assumptions.

If any mandatory capability cannot be demonstrated, explain the limitation and propose alternatives.

### Phase 0 deliverables

Produce:

- Current repository architecture assessment.
- Existing capability and reuse inventory.
- Requirement-to-implementation traceability matrix.
- Proposed target architecture with visual diagrams.
- T3 Code durability feasibility findings.
- Coding engine capability matrix.
- Security and authorization model.
- Proposed storage and recovery model.
- Proposed interface integration and visual mockups.
- Dependency recommendations and trade-offs.
- Incremental implementation roadmap.
- Risks, blockers and unresolved decisions.
- Explicit owner approval request before production implementation.

## 13. Implementation roadmap

Use the following roadmap as the initial proposal. Refine it using actual repository findings and obtain approval for consequential changes.

### Phase 1 — Session graph foundation

Implement project and global graph views, native session integration, expandable nodes, graph interaction and feature configuration.

### Phase 2 — Context and durable execution

Implement context relationships, authorized communication, knowledge isolation, checkpointing and validated recovery mechanisms.

#### Phase 2 implementation status and traceability

The approved scope is reviewed delivery inside the session graph. A transfer is an immutable snapshot with a single destination. Its approval grants no ongoing access to a conversation.

```text
Source → Prepare → Pending in SQLite → Inspect → Confirm → Recipient or project inbox
                         ↑                │                     │
                         └─ reconnect ────┘                     └─ Revoke access
```

| Requirements          | Implemented boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Verification and limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D03, D05, D06, D10    | [Context snapshots](apps/server/src/WorkshopTransfers.ts) capture reconstructed messages (IDs, timestamps, attachment refs), structured handoffs, notes, and completed tool/command/file-change artifacts. [WorkshopTransfers](apps/server/src/WorkshopTransfers.ts) `overview` and `heldContext` also aggregate same-project dropped thread references (`orchestration_v2_projection_messages`) and agent session handoffs (`orchestration_v2_projection_context_transfers` / `orchestration_v2_projection_context_handoffs`). [GraphCanvas](apps/web/src/components/GraphCanvas.tsx) supports drop-to-connect, toolbar **Connect** mode, sidebar-drop-onto-node, per-node `↓N`/`↑M` context badges, clickable edge badges, and distinct styling for lineage, manual transfers, dropped context, and agent handoffs with persistent per-scope layout. [WorkshopInbox](apps/web/src/components/WorkshopInbox.tsx) shows **Connected context** (**Held from other sessions** / **Shared with other sessions**), provenance (`original`/`reconstructed`/`summary`), token estimates, and expired-source notices. | Reconstructed history fails closed over 500 messages or 256 KiB; message selection covers the latest 100 finalized messages; artifact selection covers up to 50 completed tool/diff items (256 KiB cap). [SessionGraphPage](apps/web/src/components/SessionGraphPage.tsx) auto-refreshes `overview` on thread run activity. Covered by [WorkshopTransfers.test.ts](apps/server/src/WorkshopTransfers.test.ts) (6 tests) and [sessionGraph.test.ts](apps/web/src/components/sessionGraph.test.ts) (4 tests). Native provider inheritance, raw file bodies, and exact provider token counts remain outside this slice. |
| D07–D09               | Reviewed transfers run directionally with distinct offset arrows for bidirectional pairs; the next-reply watch prepares one item while open. Project knowledge is strictly project-scoped. Explicitly reviewed global knowledge lives in an isolated [global store](apps/server/src/persistence/Migrations/146_WorkshopGlobalKnowledge.ts) via [WorkshopGlobalKnowledge](apps/web/src/components/WorkshopGlobalKnowledge.tsx).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Replay walkthrough and [server tests](apps/server/src/WorkshopTransfers.test.ts) verify pending isolation, delivery, revocation, duplicate-event blocking, foreign-thread/artifact rejection, and separate global approval/revocation. Direct agent-to-agent execution remains disabled until Phase 3.                                                                                                                                                                                                                                                                                                               |
| D40–D42, D44, D48–D49 | [SQLite checkpoints](apps/server/src/persistence/Migrations/145_WorkshopTransfers.ts) persist independently of chat. Opening the [Session graph](apps/web/src/components/SessionGraphPage.tsx) queries live overview links and surfaces a pending-review recovery banner for interrupted items. Inspection issues a socket-bound review token; confirmation rechecks liveness and membership.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Windows forced-exit crash test confirmed pending preservation, stale token rejection on restart, and single delivery with zero provider runs. No scheduler, workflow replay, Git action, or automatic provider continuation participates.                                                                                                                                                                                                                                                                                                                                                                            |
| D51–D55, D57          | Enable Workshop, Session graph, and Context inbox in Labs. [RPC permissions](packages/contracts/src/clientRpcPermissions.ts) and host-bootstrap session checks restrict access. Zero new production dependencies.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Verified in Windows web client and standalone packaged Windows executable (`C3 Code (Beta).exe`, `app.asar`, `server.asar`, Migrations `145` & `146`). Owner approved Windows-only sign-off for Phase 2 under D38; macOS verification is deferred until a Mac is available. Ordinary paired clients, agents, and schedules cannot approve. No native mobile graph surface was added.                                                                                                                                                                                                                                 |

The inbox lists up to 100 records per thread. Revocation prevents future retrieval and cannot erase a copy already read. Disabling the feature hides the UI and leaves checkpoints intact. Factory execution remains gated separately.

**Windows verification, 2026-12-17.** D06/D10 inspection checks the captured source ID and version. A changed or deleted original leaves the immutable snapshot readable with an availability warning. D41/D42 recovery opens the selected pending snapshot even when search excluded its source, then waits for a separate confirmation. The graph requests an overview on scope changes and explicit inbox updates. The host returns at most 50 pending reviews per overview and 200 delivered links.

The packaged x64 client passed the Windows payload and native runtime checks without the optional precompiled server cache. An isolated restart rejected the old approval token. Reviewing and delivering a handoff, then separately approving and revoking global knowledge, left message and provider run counts unchanged. Under D38, the owner accepted Windows-only sign-off for Phase 2 on 2026-12-17; D55 macOS verification remains deferred until a Mac is available. No native turn resumption or factory execution was tested or enabled.

### Phase 3 — Factory MVP

Implement interview-first requirements gathering, complexity assessment, dynamic workflow construction, same-engine execution, basic agent allocation and verified local delivery.

Mandatory authorization, approval, resource limits and verification controls must exist before autonomous execution is enabled.

#### Phase 3 implementation status and traceability

The Phase 3 Factory MVP runs strictly inside C3 Code's native orchestration, provider, and Git services under host-only authorization (`WorkshopFactory` behind `workshopFactoryEnabled` in Labs).

```text
Objective + Locked Engine → Requirements Interview → Complexity Reassessment → Workflow DAG & Agent Allocation
                                                                                       │
  Local Commit (Isolated Branch) ← Delivery Approval ← Verification Gates ← Step Execution (Native Threads) ← Plan Approval
```

| Requirements                | Implemented boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Verification and limits                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D01, D02, D05, D51–D53, D57 | Dedicated `/factory` view ([FactoryPage.tsx](apps/web/src/components/FactoryPage.tsx), [FactoryNewRunForm.tsx](apps/web/src/components/FactoryNewRunForm.tsx)), Labs toggle `workshopFactoryEnabled`, sidebar and command palette entries, and embedded native `WorkflowThreadPane` inspection distinguishing planned steps from instantiated threads. Zero new production dependencies.                                                                                                   | Disabling Workshop or Software factory hides all factory entry points and preserves default T3 Code. Translated web copy regenerated via `gt generate` and verified with `vp run i18n:check`.                                                                                                                                                                                 |
| D11–D13, D20                | [workshopFactoryPlan.ts](apps/server/src/workshopFactoryPlan.ts) scores 6 complexity dimensions (`scope`, `uncertainty`, `dependencies`, `risk`, `verification`, `parallelizability`) on creation and reassesses after interview answers; adapts interview depth (1/3/5 questions), workflow stages (`simple` direct path vs `moderate`/`complex` multi-stage DAG), and justified agent roles (`lead`, `architect`, `implementer`, `verifier`) within `maxSessions` and `maxSteps`.        | Unit-tested in [workshopFactoryPlan.test.ts](apps/server/src/workshopFactoryPlan.test.ts) (4 tests) and verified live in browser (interview answers dropped uncertainty and reassessed a `moderate` 10/18 run to `simple` 9/18 with 1 session / 2 steps).                                                                                                                     |
| D14, D15, D24, D43          | [WorkshopFactory.ts](apps/server/src/WorkshopFactory.ts) locks each run to one enabled `providerInstanceId` + `model` verified against `ProviderRegistry`, launches native threads via `ThreadLaunchService` on an isolated `workshop/factory-*` worktree/branch, hydrates async worktree paths from `ThreadManagementService`, refuses commits targeting the primary workspace root, and commits locally only (`action: "commit"` on `expectedBranch`, never push/merge).                 | Verified in [WorkshopFactory.test.ts](apps/server/src/WorkshopFactory.test.ts) and live Windows browser walkthrough using `Replay (dev)` / `showcase` (real isolated worktree created under `.t3/worktrees/server/workshop-factory-*` without modifying `feature/phase-3`). Non-Git projects disclose unavailability of isolated branch delivery.                             |
| D16–D19, D21, D30, D37–D38  | Server-enforced autonomy levels (`supervised`, `balanced` default, `delegated`, `unattended`), socket-bound review tokens for consequential approvals (`plan`, `consequential_step`, `verification_waiver`, `recovery`, `delivery`), resource budgets (`maxSessions`, `maxSteps`, `maxRetries`, `maxDurationMinutes`), bounded retry escalation (`blocked`), cross-platform deterministic verification command runner via `ProcessRunner`, D38 waiver approval, pause/resume/steer/cancel. | Verified in [WorkshopFactory.test.ts](apps/server/src/WorkshopFactory.test.ts) and live Windows browser check (`echo factory-verification-ok` exited `0` inside isolated worktree). Automatic background multi-step chaining without user trigger and parallel multi-worktree integration remain deferred to later phases.                                                    |
| D40–D42, D44, D54, D55      | [Migration 147_WorkshopFactory](apps/server/src/persistence/Migrations/147_WorkshopFactory.ts) persists factory runs and checkpoint events in SQLite. Startup hook `reconcileInterruptedOnStartup` transitions `running` runs to `interrupted` requiring fresh owner recovery approval. [RPC scopes](packages/contracts/src/clientRpcPermissions.ts) require `access:write`, `orchestration:read/operate`, and `source-control:write` plus host-bootstrap session check.                   | Verified in [RpcAuthorization.test.ts](apps/server/src/auth/RpcAuthorization.test.ts) (27 tests), [Migrations.test.ts](apps/server/src/persistence/Migrations.test.ts) (6 tests), and live Windows server-restart recovery in browser. Compiled Electron desktop bundles (`vp run build:desktop`, 6/6 targets). macOS runtime verification deferred until a Mac is available. |

### Phase 4 — Engineering governance

Implement skill management, skill allocation, composable repository profiles, enforceable policies, quality gates and independent verification.

### Phase 5 — Supervision and observability

Implement the integrated factory dashboard, dynamic milestones, attention inbox, priority notifications, visual reports, resource monitoring and progressive diagnostics.

### Phase 6 — Portability and controlled learning

Implement approved knowledge synchronization, supported factory-run export/import, retention management and controlled improvement proposals.

### Phase 7 — Hardening and release

Complete cross-platform testing, security validation, recovery testing, migration testing, upstream compatibility checks, regression testing and documentation.

## 14. Phase completion requirements

For each implementation phase:

1. Confirm approved objectives and acceptance criteria.
2. Inspect relevant existing implementation.
3. Propose the smallest maintainable implementation.
4. Obtain required architectural and dependency approvals.
5. Implement incrementally.
6. Execute applicable deterministic checks.
7. Conduct independent verification where required.
8. Investigate and resolve root causes of failures.
9. Produce concise visual-first milestone evidence.
10. Deliver verified local commits on an isolated branch.
11. Update the requirement traceability matrix and implementation status.

Do not mark a phase complete based on implementation claims alone.

Do not proceed through unresolved mandatory security, recovery or verification blockers.

## 15. Communication requirements

Communicate with me as the product owner.

Explain consequential technical decisions in understandable language.

Prefer diagrams, comparisons, mockups and concrete examples over unnecessarily lengthy theoretical explanations.

Present related approval requests together.

Distinguish clearly between:

- Approved requirements.
- Verified repository findings.
- Proposed implementation decisions.
- Experimental results.
- Assumptions.
- Unresolved technical limitations.

Do not make consequential decisions silently.

## 16. Initial instruction

Begin with Phase 0 only.

Inspect the existing T3 Code repository and establish its actual architecture.

Identify what can be reused, what must be extended and what cannot yet be supported.

Prepare the repository assessment, proposed architecture and T3 Code durability feasibility experiment plan.

Ask for approval before adding dependencies or making consequential architectural changes.

Do not start implementing the entire workshop.

The immediate objective is to establish a technically validated, maintainable foundation for the approved product vision.
