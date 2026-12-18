import {
  CommandId,
  GitRefName,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  UsageDay,
  WorkshopFactoryV2Error,
  type WorkshopAgentProfile,
  type WorkshopAgentSessionRecord,
  type WorkshopAgentSessionStatus,
  type WorkshopFactoryV2Request,
  type WorkshopFactoryV2Result,
  type WorkshopFactoryV2State,
  type WorkshopGroupMessage,
  type WorkshopGroupMessageSenderKind,
  type WorkshopInboxItem,
  type WorkshopInboxItemKind,
  type WorkshopInboxItemStatus,
  type WorkshopPauseGateKind,
  type WorkshopProjectExecutionStatus,
  type WorkshopProjectSettings,
  type WorkshopSpendSummary,
} from "@t3tools/contracts";
import { parseAgentSummons } from "@t3tools/shared/composerTrigger";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as WorkshopAgentsService from "./WorkshopAgentsService.ts";
import * as WorkshopGroupRoomsService from "./WorkshopGroupRoomsService.ts";
import { slugifyAgentName } from "./starterAgents.ts";

interface ProjectSettingsRow {
  readonly project_id: string;
  readonly max_spend_usd: number;
  readonly max_agent_turns: number;
  readonly max_retries: number;
  readonly active_execution_status: WorkshopProjectExecutionStatus;
  readonly agent_turns_used: number;
  readonly retries_used: number;
  readonly updated_at: string;
}

interface GroupMessageRow {
  readonly id: string;
  readonly project_id: string;
  readonly sender_kind: WorkshopGroupMessageSenderKind;
  readonly agent_id: string | null;
  readonly agent_name: string | null;
  readonly content: string;
  readonly related_thread_id: string | null;
  readonly created_at: string;
}

interface InboxRow {
  readonly id: string;
  readonly project_id: string;
  readonly kind: WorkshopInboxItemKind;
  readonly gate_kind: WorkshopPauseGateKind | null;
  readonly status: WorkshopInboxItemStatus;
  readonly title: string;
  readonly body: string;
  readonly agent_id: string | null;
  readonly agent_name: string | null;
  readonly thread_id: string | null;
  readonly created_at: string;
  readonly decided_at: string | null;
}

const isFactoryError = Schema.is(WorkshopFactoryV2Error);
const unavailable = new WorkshopFactoryV2Error({ reason: "unavailable" });
const invalidState = new WorkshopFactoryV2Error({ reason: "invalidState" });
const foremanCannotCode = new WorkshopFactoryV2Error({ reason: "foremanCannotCode" });
const pausedByGate = new WorkshopFactoryV2Error({ reason: "pausedByGate" });
const budgetExceeded = new WorkshopFactoryV2Error({ reason: "budgetExceeded" });
const loopLimitExceeded = new WorkshopFactoryV2Error({ reason: "loopLimitExceeded" });
const gitError = new WorkshopFactoryV2Error({ reason: "gitError" });

const mapAgentsReason = (error: unknown): WorkshopFactoryV2Error => {
  if (isFactoryError(error)) return error;
  if (
    error &&
    typeof error === "object" &&
    "_tag" in error &&
    error._tag === "WorkshopAgentsError" &&
    "reason" in error
  ) {
    if (error.reason === "agentModelUnassigned") {
      return new WorkshopFactoryV2Error({ reason: "agentModelUnassigned" });
    }
    if (error.reason === "providerUnavailable") {
      return new WorkshopFactoryV2Error({ reason: "providerUnavailable" });
    }
    if (error.reason === "denied") {
      return new WorkshopFactoryV2Error({ reason: "denied" });
    }
  }
  return unavailable;
};

const mapToFactoryError = Effect.mapError(mapAgentsReason);

function looksMultiStepGoal(goal: string): boolean {
  const lower = goal.toLowerCase();
  const hasBackend = /\b(backend|api|server|database|sql|migration|rpc|service|endpoint)\b/u.test(
    lower,
  );
  const hasFrontend = /\b(frontend|ui|component|page|tab|react|css|button|form|dashboard)\b/u.test(
    lower,
  );
  const hasMultipleClauses =
    (goal.match(/\n\s*[-*\d.]/gu)?.length ?? 0) >= 2 ||
    /\b(and also|then|end-to-end|full[- ]stack|across)\b/u.test(lower);
  return (hasBackend && hasFrontend) || hasMultipleClauses || goal.trim().length > 180;
}

function selectTargetAgentsForGoal(
  goal: string,
  roster: readonly WorkshopAgentProfile[],
): readonly WorkshopAgentProfile[] {
  const lower = goal.toLowerCase();
  const codingCandidates = roster.filter(
    (agent) =>
      agent.isActive &&
      agent.starterKey !== "foreman" &&
      agent.starterKey !== "task_evaluator" &&
      agent.starterKey !== "code_simplifier",
  );
  const matched: WorkshopAgentProfile[] = [];
  const wantsBackend =
    /\b(backend|api|server|database|sqlite|migration|rpc|service|endpoint|auth|contract)\b/u.test(
      lower,
    );
  const wantsFrontend =
    /\b(frontend|ui|ux|component|page|tab|react|css|layout|dashboard|graph|modal|button)\b/u.test(
      lower,
    );

  for (const agent of codingCandidates) {
    if (agent.starterKey === "backend_builder" && wantsBackend) {
      matched.push(agent);
      continue;
    }
    if (agent.starterKey === "frontend_builder" && wantsFrontend) {
      matched.push(agent);
      continue;
    }
    if (!agent.isStarter) {
      const tokens = `${agent.name} ${agent.roleDescription}`
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter((token) => token.length >= 4);
      if (tokens.some((token) => lower.includes(token))) {
        matched.push(agent);
      }
    }
  }
  return matched;
}

function formatUsageDay(dt: DateTime.Utc): UsageDay {
  return UsageDay.make(DateTime.formatIsoDateUtc(dt));
}

export class WorkshopFactoryService extends Context.Service<
  WorkshopFactoryService,
  {
    readonly handle: (
      request: WorkshopFactoryV2Request,
    ) => Effect.Effect<WorkshopFactoryV2Result, WorkshopFactoryV2Error>;
    readonly reconcileInterruptedOnStartup: Effect.Effect<number, WorkshopFactoryV2Error>;
  }
>()("t3/workshop/WorkshopFactoryService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectService.ProjectService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
  const groupRooms = yield* WorkshopGroupRoomsService.WorkshopGroupRoomsService;
  const usageServiceOption = yield* Effect.serviceOption(UsageService.UsageService);

  const ensureProjectDefaults = Effect.fn("WorkshopFactoryService.ensureProjectDefaults")(
    function* (projectId: ProjectId) {
      yield* agentsService.ensureStarterAgents;
      const now = DateTime.formatIso(yield* DateTime.now);
      const [existing] = yield* sql<ProjectSettingsRow>`
        SELECT project_id, max_spend_usd, max_agent_turns, max_retries,
          active_execution_status, agent_turns_used, retries_used, updated_at
        FROM workshop_project_settings
        WHERE project_id = ${projectId}
      `;
      if (!existing) {
        yield* sql`
          INSERT OR IGNORE INTO workshop_project_settings(
            project_id, max_spend_usd, max_agent_turns, max_retries,
            active_execution_status, agent_turns_used, retries_used, updated_at
          )
          VALUES(${projectId}, 25.0, 12, 2, 'idle', 0, 0, ${now})
        `;
      }

      const rosterCount = yield* sql<{ readonly cnt: number }>`
        SELECT count(*) AS cnt FROM workshop_project_roster WHERE project_id = ${projectId}
      `;
      if ((rosterCount[0]?.cnt ?? 0) === 0) {
        const allAgents = yield* agentsService.listAgents(projectId);
        const starters = allAgents.filter((agent) => agent.isStarter);
        yield* Effect.forEach(
          starters,
          (starter) =>
            sql`
            INSERT OR IGNORE INTO workshop_project_roster(project_id, agent_id, added_at)
            VALUES(${projectId}, ${starter.id}, ${now})
          `,
        );
      }

      const [settingsRow] = yield* sql<ProjectSettingsRow>`
        SELECT project_id, max_spend_usd, max_agent_turns, max_retries,
          active_execution_status, agent_turns_used, retries_used, updated_at
        FROM workshop_project_settings
        WHERE project_id = ${projectId}
      `;
      if (!settingsRow) return yield* unavailable;
      return {
        projectId: ProjectId.make(settingsRow.project_id),
        maxSpendUsd: settingsRow.max_spend_usd,
        maxAgentTurns: NonNegativeInt.make(Math.max(0, settingsRow.max_agent_turns)),
        maxRetries: NonNegativeInt.make(Math.max(0, settingsRow.max_retries)),
        activeExecutionStatus: settingsRow.active_execution_status,
        agentTurnsUsed: NonNegativeInt.make(Math.max(0, settingsRow.agent_turns_used)),
        retriesUsed: NonNegativeInt.make(Math.max(0, settingsRow.retries_used)),
        updatedAt: settingsRow.updated_at,
      } satisfies WorkshopProjectSettings;
    },
  );

  const insertGroupMessage = Effect.fn("WorkshopFactoryService.insertGroupMessage")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly senderKind: WorkshopGroupMessageSenderKind;
      readonly agentId: string | null;
      readonly content: string;
      readonly relatedThreadId: ThreadId | null;
    }) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const id = `wg-msg-${(yield* random.uuidV4()).slice(0, 12)}`;
      yield* sql`
      INSERT INTO workshop_group_messages(
        id, project_id, sender_kind, agent_id, content, related_thread_id, metadata_json, created_at
      )
      VALUES(
        ${id}, ${input.projectId}, ${input.senderKind}, ${input.agentId},
        ${input.content.slice(0, 8192)}, ${input.relatedThreadId}, '{}', ${now}
      )
    `;
      return id;
    },
  );

  const insertInboxItem = Effect.fn("WorkshopFactoryService.insertInboxItem")(function* (input: {
    readonly projectId: ProjectId;
    readonly kind: WorkshopInboxItemKind;
    readonly gateKind: WorkshopPauseGateKind | null;
    readonly title: string;
    readonly body: string;
    readonly agentId: string | null;
    readonly threadId: ThreadId | null;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = `wi-${(yield* random.uuidV4()).slice(0, 12)}`;
    yield* sql`
      INSERT INTO workshop_inbox_items(
        id, project_id, kind, gate_kind, status, title, body, agent_id, thread_id,
        action_payload_json, created_at, decided_at
      )
      VALUES(
        ${id}, ${input.projectId}, ${input.kind}, ${input.gateKind}, 'open',
        ${input.title.slice(0, 256)}, ${input.body.slice(0, 8192)}, ${input.agentId},
        ${input.threadId}, '{}', ${now}, NULL
      )
    `;
    return id;
  });

  const insertSessionLink = Effect.fn("WorkshopFactoryService.insertSessionLink")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly kind: "factory_spawn" | "factory_collab";
      readonly label: string;
    }) {
      if (input.sourceThreadId === input.targetThreadId) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      const id = `wl-${(yield* random.uuidV4()).slice(0, 12)}`;
      yield* sql`
      INSERT INTO workshop_session_links(
        id, project_id, source_thread_id, target_thread_id, kind, label, created_at
      )
      VALUES(
        ${id}, ${input.projectId}, ${input.sourceThreadId}, ${input.targetThreadId},
        ${input.kind}, ${input.label.slice(0, 256)}, ${now}
      )
    `;
    },
  );

  const computeSpendSummary = Effect.fn("WorkshopFactoryService.computeSpendSummary")(function* (
    capUsd: number,
  ) {
    if (Option.isNone(usageServiceOption)) {
      return {
        measuredCostUsd: 0,
        estimatedCostUsd: 0,
        totalInputTokens: NonNegativeInt.make(0),
        totalOutputTokens: NonNegativeInt.make(0),
        unpricedRecords: NonNegativeInt.make(0),
        pricingStatus: "unavailable",
        capUsd,
        isOverCap: false,
      } satisfies WorkshopSpendSummary;
    }

    const nowUtc = yield* DateTime.now;
    const sinceUtc = DateTime.subtract(nowUtc, { days: 30 });
    const summaryOption = yield* usageServiceOption.value
      .readSummary({
        sinceDay: formatUsageDay(sinceUtc),
        untilDay: formatUsageDay(nowUtc),
        timeZone: "UTC",
        provisional: true,
        maxStaleMs: 60_000,
      })
      .pipe(Effect.option);

    if (Option.isNone(summaryOption)) {
      return {
        measuredCostUsd: 0,
        estimatedCostUsd: 0,
        totalInputTokens: NonNegativeInt.make(0),
        totalOutputTokens: NonNegativeInt.make(0),
        unpricedRecords: NonNegativeInt.make(0),
        pricingStatus: "unavailable",
        capUsd,
        isOverCap: false,
      } satisfies WorkshopSpendSummary;
    }

    let measuredCostUsd = 0;
    let estimatedCostUsd = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let unpricedRecords = 0;
    for (const bucket of summaryOption.value.buckets) {
      if (bucket.costSource === "providerReported") {
        measuredCostUsd += bucket.costUsd;
      } else if (bucket.costSource === "modelPriced") {
        estimatedCostUsd += bucket.costUsd;
      }
      totalInputTokens +=
        bucket.totals.uncachedInputTokens +
        bucket.totals.cachedInputTokens +
        bucket.totals.cacheCreationTokens;
      totalOutputTokens += bucket.totals.outputTokens;
      unpricedRecords += bucket.unpricedRecords;
    }

    const totalCostUsd = measuredCostUsd + estimatedCostUsd;
    const pricingStatus =
      measuredCostUsd > 0 && estimatedCostUsd === 0
        ? "measured"
        : estimatedCostUsd > 0 || measuredCostUsd > 0
          ? "estimated"
          : "unavailable";
    return {
      measuredCostUsd: Math.round(measuredCostUsd * 10_000) / 10_000,
      estimatedCostUsd: Math.round(estimatedCostUsd * 10_000) / 10_000,
      totalInputTokens: NonNegativeInt.make(Math.max(0, Math.round(totalInputTokens))),
      totalOutputTokens: NonNegativeInt.make(Math.max(0, Math.round(totalOutputTokens))),
      unpricedRecords: NonNegativeInt.make(Math.max(0, Math.round(unpricedRecords))),
      pricingStatus,
      capUsd,
      isOverCap: capUsd > 0 && totalCostUsd >= capUsd,
    } satisfies WorkshopSpendSummary;
  });

  const launchIsolatedWorkerSession = Effect.fn(
    "WorkshopFactoryService.launchIsolatedWorkerSession",
  )(function* (input: {
    readonly projectId: ProjectId;
    readonly ownerAgent: WorkshopAgentProfile;
    readonly kind: "coding" | "general_subagent" | "review";
    readonly title: string;
    readonly prompt: string;
    readonly existingWorktreePath?: string | null;
    readonly existingBranch?: string | null;
    readonly groupChatMessageId: string | null;
  }) {
    // Foreman is strictly a pure orchestrator and can never run a direct code-editing worker session.
    if (input.ownerAgent.starterKey === "foreman" && input.kind === "coding") {
      return yield* foremanCannotCode;
    }

    const projectOption = yield* projects.getById(input.projectId);
    if (Option.isNone(projectOption)) return yield* unavailable;
    const project = projectOption.value;

    const modelSelection = yield* agentsService.resolveAgentModelSelection(input.ownerAgent.id);
    const contextPreamble = yield* agentsService.buildTurnContext(
      input.ownerAgent.id,
      input.projectId,
    );

    const repoRoot = yield* gitWorkflow
      .repositoryRoot(project.workspaceRoot)
      .pipe(Effect.orElseSucceed(() => null));
    const baseBranch = repoRoot
      ? yield* gitWorkflow
          .currentBranch(project.workspaceRoot)
          .pipe(Effect.orElseSucceed(() => null))
      : null;

    let workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy = { type: "root" };
    let plannedBranch: string | null = null;
    if (repoRoot !== null) {
      if (input.existingWorktreePath) {
        workspaceStrategy = {
          type: "existing_worktree",
          worktreePath: input.existingWorktreePath,
          ...(input.existingBranch ? { branch: input.existingBranch } : {}),
        };
        plannedBranch = input.existingBranch ?? null;
      } else if (input.ownerAgent.worktreePolicy !== "shared_root") {
        const shortId = (yield* random.uuidV4()).slice(0, 8);
        const branchSlug = slugifyAgentName(input.ownerAgent.slug, "agent");
        plannedBranch = `workshop/${branchSlug}-${shortId}`;
        workspaceStrategy = {
          type: "worktree",
          baseRef: baseBranch ?? "HEAD",
          branch: plannedBranch,
        };
      }
    }

    const commandId = CommandId.make(
      `workshop-work:${input.ownerAgent.id}:${yield* random.uuidV4()}`,
    );
    const messageId = MessageId.make(`workshop-work-msg:${yield* random.uuidV4()}`);
    const launched = yield* threadLaunch.launch({
      commandId,
      projectId: input.projectId,
      title: `[${input.ownerAgent.name}] ${input.title}`.slice(0, 120),
      titleRenamed: true,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      workspaceStrategy,
      initialMessage: {
        messageId,
        text: [
          contextPreamble,
          "",
          "## Task Assignment",
          input.prompt,
          "",
          "Safety boundary: work strictly inside this isolated branch. Commit locally only when verified. Never push, merge to target branches, deploy, or run destructive commands without an explicit user approval gate.",
        ].join("\n"),
        attachments: [],
      },
      createdBy: "system",
      creationSource: "server",
    });

    const worktreePath =
      launched.projection.thread.worktreePath ?? input.existingWorktreePath ?? null;
    const branch = launched.projection.thread.branch ?? plannedBranch;
    const session = yield* agentsService.recordOpenedSession({
      projectId: input.projectId,
      agentId: input.ownerAgent.id,
      threadId: launched.threadId,
      kind: input.kind,
      title: input.title,
      summary:
        input.kind === "general_subagent"
          ? `Ephemeral general sub-agent spawned by Foreman for: ${input.title}`
          : input.kind === "review"
            ? `Readability and simplification review for: ${input.title}`
            : `Delegated task to ${input.ownerAgent.name}: ${input.title}`,
      status: "running",
      worktreePath,
      branch,
      groupChatMessageId: input.groupChatMessageId,
    });
    return session;
  });

  const syncProjectSessions = Effect.fn("WorkshopFactoryService.syncProjectSessions")(function* (
    projectId: ProjectId,
  ) {
    const settings = yield* ensureProjectDefaults(projectId);
    const sessions = yield* agentsService.listProjectSessions(projectId);
    const roster = yield* listProjectRoster(projectId);
    const simplifier = roster.find(
      (agent) => agent.starterKey === "code_simplifier" && agent.isActive,
    );

    let anyRunning = false;
    for (const session of sessions) {
      if (session.status !== "running") continue;
      const shell = yield* threadManagement
        .getThreadShell(session.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (!shell) {
        anyRunning = true;
        continue;
      }
      if (shell.activeRunId !== null) {
        anyRunning = true;
        continue;
      }
      if (
        shell.status === "completed" ||
        (shell.status === "idle" && shell.latestRunCompletedAt != null)
      ) {
        yield* agentsService.updateOpenedSession({
          sessionId: session.id,
          status: "completed",
          summary: `${session.title} completed.`,
          worktreePath: shell.worktreePath ?? session.worktreePath,
          branch: shell.branch ?? session.branch,
        });

        if (session.kind === "general_subagent") {
          yield* insertInboxItem({
            projectId,
            kind: "subagent_output",
            gateKind: null,
            title: `General sub-agent finished: ${session.title}`,
            body: `Ephemeral general sub-agent completed on branch ${shell.branch ?? session.branch ?? "workspace"}. Open its thread to inspect outputs or commit verified local changes.`,
            agentId: session.agentId,
            threadId: session.threadId,
          });
        } else if (session.kind === "coding") {
          yield* insertInboxItem({
            projectId,
            kind: "takeaway",
            gateKind: null,
            title: `${session.agentName} finished: ${session.title}`,
            body: `Work completed on ${shell.branch ?? session.branch ?? "workspace"}.`,
            agentId: session.agentId,
            threadId: session.threadId,
          });

          // Automatically route completed code work through Code Readability & Simplifier when assigned.
          if (simplifier && simplifier.providerInstanceId && simplifier.model) {
            const alreadyReviewed = sessions.some(
              (candidate) =>
                candidate.kind === "review" &&
                candidate.worktreePath !== null &&
                candidate.worktreePath === (shell.worktreePath ?? session.worktreePath),
            );
            if (!alreadyReviewed) {
              const reviewSession = yield* launchIsolatedWorkerSession({
                projectId,
                ownerAgent: simplifier,
                kind: "review",
                title: `Review: ${session.title}`,
                prompt: `Review and simplify the changes produced by ${session.agentName} for "${session.title}". Remove dead code, bloat functions, and unnecessary comments while preserving behavior and keeping tests green.`,
                existingWorktreePath: shell.worktreePath ?? session.worktreePath,
                existingBranch: shell.branch ?? session.branch,
                groupChatMessageId: session.groupChatMessageId,
              }).pipe(Effect.option);
              if (Option.isSome(reviewSession)) {
                anyRunning = true;
                yield* insertSessionLink({
                  projectId,
                  sourceThreadId: session.threadId,
                  targetThreadId: reviewSession.value.threadId,
                  kind: "factory_collab",
                  label: "Code Readability & Simplifier review",
                });
                yield* insertGroupMessage({
                  projectId,
                  senderKind: "agent",
                  agentId: simplifier.id,
                  content: `Reviewing ${session.agentName}'s work ("${session.title}") for readability and simplification.`,
                  relatedThreadId: reviewSession.value.threadId,
                });
              }
            }
          }
        }
      } else if (
        shell.status === "failed" ||
        shell.status === "cancelled" ||
        shell.status === "interrupted"
      ) {
        const nextStatus: WorkshopAgentSessionStatus =
          shell.status === "cancelled" ? "cancelled" : "failed";
        yield* agentsService.updateOpenedSession({
          sessionId: session.id,
          status: nextStatus,
          summary: shell.lastError ?? `Session ended with status ${shell.status}.`,
        });
        yield* insertInboxItem({
          projectId,
          kind: "takeaway",
          gateKind: null,
          title: `${session.agentName} ${nextStatus}: ${session.title}`,
          body: shell.lastError ?? `Session ended with status ${shell.status}.`,
          agentId: session.agentId,
          threadId: session.threadId,
        });
      } else {
        anyRunning = true;
      }
    }

    if (!anyRunning && settings.activeExecutionStatus === "running") {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'idle', updated_at = ${now}
        WHERE project_id = ${projectId} AND active_execution_status = 'running'
      `;
    }
  });

  const listProjectRoster = Effect.fn("WorkshopFactoryService.listProjectRoster")(function* (
    projectId: ProjectId,
  ) {
    const allAgents = yield* agentsService.listAgents(projectId);
    const memberRows = yield* sql<{ readonly agent_id: string }>`
      SELECT agent_id FROM workshop_project_roster WHERE project_id = ${projectId}
    `;
    const memberIds = new Set(memberRows.map((row) => row.agent_id));
    return allAgents.filter((agent) => memberIds.has(agent.id) || agent.starterKey === "foreman");
  });

  const loadState = Effect.fn("WorkshopFactoryService.loadState")(function* (projectId: ProjectId) {
    const projectOption = yield* projects.getById(projectId);
    if (Option.isNone(projectOption)) return yield* unavailable;

    const settings = yield* ensureProjectDefaults(projectId);
    const availableAgents = yield* agentsService.listAgents(projectId);
    const roster = yield* listProjectRoster(projectId);
    const sessions = yield* agentsService.listProjectSessions(projectId);

    const messageRows = yield* sql<GroupMessageRow>`
      SELECT m.id, m.project_id, m.sender_kind, m.agent_id, a.name AS agent_name,
        m.content, m.related_thread_id, m.created_at
      FROM workshop_group_messages m
      LEFT JOIN workshop_agents a ON a.id = m.agent_id
      WHERE m.project_id = ${projectId}
      ORDER BY m.created_at ASC, m.id ASC
      LIMIT 150
    `;
    const messages: WorkshopGroupMessage[] = messageRows.map((row) => ({
      id: row.id,
      projectId: ProjectId.make(row.project_id),
      senderKind: row.sender_kind,
      agentId: row.agent_id,
      agentName:
        row.sender_kind === "user"
          ? "You"
          : row.sender_kind === "system"
            ? "Factory"
            : (row.agent_name ?? "Agent"),
      content: row.content,
      relatedThreadId: row.related_thread_id ? ThreadId.make(row.related_thread_id) : null,
      createdAt: row.created_at,
    }));

    const inboxRows = yield* sql<InboxRow>`
      SELECT i.id, i.project_id, i.kind, i.gate_kind, i.status, i.title, i.body,
        i.agent_id, a.name AS agent_name, i.thread_id, i.created_at, i.decided_at
      FROM workshop_inbox_items i
      LEFT JOIN workshop_agents a ON a.id = i.agent_id
      WHERE i.project_id = ${projectId}
      ORDER BY (i.status = 'open') DESC, i.created_at DESC
      LIMIT 80
    `;
    const inbox: WorkshopInboxItem[] = inboxRows.map((row) => ({
      id: row.id,
      projectId: ProjectId.make(row.project_id),
      kind: row.kind,
      gateKind: row.gate_kind,
      status: row.status,
      title: row.title,
      body: row.body,
      agentId: row.agent_id,
      agentName: row.agent_name,
      threadId: row.thread_id ? ThreadId.make(row.thread_id) : null,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
    }));

    const spend = yield* computeSpendSummary(settings.maxSpendUsd);
    const rooms = yield* groupRooms.listRooms(projectId, availableAgents);
    return {
      projectId,
      settings,
      roster,
      availableAgents,
      messages,
      rooms,
      sessions,
      inbox,
      spend,
    } satisfies WorkshopFactoryV2State;
  });

  /**
   * Conversational Hermes Group Chats are sessionless and read-only, so stale coding-worktree
   * gates (`recovery`, `external_action`, `product_decision`, or `interrupted` status) do not
   * block chatting with agents. Explicit user pauses, spend caps, and turn limits still apply.
   */
  const enforceRoomConversationGates = Effect.fn(
    "WorkshopFactoryService.enforceRoomConversationGates",
  )(function* (projectId: ProjectId, settings: WorkshopProjectSettings) {
    if (settings.activeExecutionStatus === "paused") {
      return yield* pausedByGate;
    }

    const openHardGates = yield* sql<{ readonly id: string }>`
      SELECT id FROM workshop_inbox_items
      WHERE project_id = ${projectId}
        AND kind = 'pause_gate'
        AND status = 'open'
        AND gate_kind IN ('budget_limit', 'loop_limit')
      LIMIT 1
    `;
    if (openHardGates.length > 0) {
      return yield* pausedByGate;
    }

    const now = DateTime.formatIso(yield* DateTime.now);
    const spend = yield* computeSpendSummary(settings.maxSpendUsd);
    if (spend.isOverCap) {
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'paused', updated_at = ${now}
        WHERE project_id = ${projectId}
      `;
      yield* insertInboxItem({
        projectId,
        kind: "pause_gate",
        gateKind: "budget_limit",
        title: `Spend cap reached ($${settings.maxSpendUsd.toFixed(2)})`,
        body: `Measured + estimated spend reached the configured project cap ($${settings.maxSpendUsd.toFixed(2)}). Increase the cap or approve resuming.`,
        agentId: null,
        threadId: null,
      });
      return yield* budgetExceeded;
    }

    if (settings.agentTurnsUsed >= settings.maxAgentTurns) {
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'paused', updated_at = ${now}
        WHERE project_id = ${projectId}
      `;
      yield* insertInboxItem({
        projectId,
        kind: "pause_gate",
        gateKind: "loop_limit",
        title: `Agent turn limit reached (${settings.maxAgentTurns})`,
        body: `Reached the bounded agent-to-agent turn limit (${settings.maxAgentTurns}). Review Group Chat progress and approve resuming to reset the turn counter.`,
        agentId: null,
        threadId: null,
      });
      return yield* loopLimitExceeded;
    }
  });

  const enforceExecutionGates = Effect.fn("WorkshopFactoryService.enforceExecutionGates")(
    function* (projectId: ProjectId, settings: WorkshopProjectSettings) {
      if (
        settings.activeExecutionStatus === "interrupted" ||
        settings.activeExecutionStatus === "paused"
      ) {
        return yield* pausedByGate;
      }

      const openGates = yield* sql<{ readonly id: string }>`
      SELECT id FROM workshop_inbox_items
      WHERE project_id = ${projectId} AND kind = 'pause_gate' AND status = 'open'
      LIMIT 1
    `;
      if (openGates.length > 0) {
        return yield* pausedByGate;
      }

      const now = DateTime.formatIso(yield* DateTime.now);
      const spend = yield* computeSpendSummary(settings.maxSpendUsd);
      if (spend.isOverCap) {
        yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'paused', updated_at = ${now}
        WHERE project_id = ${projectId}
      `;
        yield* insertInboxItem({
          projectId,
          kind: "pause_gate",
          gateKind: "budget_limit",
          title: `Spend cap reached ($${settings.maxSpendUsd.toFixed(2)})`,
          body: `Measured + estimated spend reached the configured project cap ($${settings.maxSpendUsd.toFixed(2)}). Increase the cap or approve resuming.`,
          agentId: null,
          threadId: null,
        });
        return yield* budgetExceeded;
      }

      if (settings.agentTurnsUsed >= settings.maxAgentTurns) {
        yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'paused', updated_at = ${now}
        WHERE project_id = ${projectId}
      `;
        yield* insertInboxItem({
          projectId,
          kind: "pause_gate",
          gateKind: "loop_limit",
          title: `Agent turn limit reached (${settings.maxAgentTurns})`,
          body: `Reached the bounded agent-to-agent turn limit (${settings.maxAgentTurns}). Review Group Chat progress and approve resuming to reset the turn counter.`,
          agentId: null,
          threadId: null,
        });
        return yield* loopLimitExceeded;
      }
    },
  );

  const reconcileInterruptedOnStartup = Effect.fn(
    "WorkshopFactoryService.reconcileInterruptedOnStartup",
  )(function* () {
    yield* groupRooms.reconcileRunningRoomsOnStartup;
    const runningProjects = yield* sql<{ readonly project_id: string }>`
      SELECT project_id FROM workshop_project_settings WHERE active_execution_status = 'running'
    `;
    if (runningProjects.length === 0) return 0;
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const row of runningProjects) {
      const projectId = ProjectId.make(row.project_id);
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'interrupted', updated_at = ${now}
        WHERE project_id = ${projectId} AND active_execution_status = 'running'
      `;
      yield* sql`
        UPDATE workshop_agent_sessions
        SET status = 'paused', updated_at = ${now}
        WHERE project_id = ${projectId} AND status = 'running'
      `;
      const existingGate = yield* sql<{ readonly id: string }>`
        SELECT id FROM workshop_inbox_items
        WHERE project_id = ${projectId} AND gate_kind = 'recovery' AND status = 'open'
        LIMIT 1
      `;
      if (existingGate.length === 0) {
        yield* insertInboxItem({
          projectId,
          kind: "pause_gate",
          gateKind: "recovery",
          title: "Confirm recovery after server restart",
          body: "The server stopped while Factory work was running. Execution stays paused until you inspect isolated worktrees and confirm resuming.",
          agentId: null,
          threadId: null,
        });
      }
    }
    return runningProjects.length;
  }, mapToFactoryError);

  const handle = Effect.fn("WorkshopFactoryService.handle")(function* (
    request: WorkshopFactoryV2Request,
  ) {
    const { action } = request;
    const now = DateTime.formatIso(yield* DateTime.now);

    if (action.type === "getState") {
      yield* syncProjectSessions(action.projectId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "syncSessions") {
      yield* syncProjectSessions(action.projectId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "setProjectRoster") {
      yield* ensureProjectDefaults(action.projectId);
      const agent = yield* agentsService.getAgentProfile(action.agentId, action.projectId);
      if (!action.member && agent.starterKey === "foreman") {
        return yield* invalidState;
      }
      if (action.member) {
        yield* sql`
          INSERT OR IGNORE INTO workshop_project_roster(project_id, agent_id, added_at)
          VALUES(${action.projectId}, ${agent.id}, ${now})
        `;
      } else {
        yield* sql`
          DELETE FROM workshop_project_roster
          WHERE project_id = ${action.projectId} AND agent_id = ${agent.id}
        `;
      }
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "updateSettings") {
      const current = yield* ensureProjectDefaults(action.projectId);
      yield* sql`
        UPDATE workshop_project_settings
        SET max_spend_usd = ${action.maxSpendUsd ?? current.maxSpendUsd},
            max_agent_turns = ${action.maxAgentTurns ?? current.maxAgentTurns},
            max_retries = ${action.maxRetries ?? current.maxRetries},
            updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "pauseExecution") {
      yield* ensureProjectDefaults(action.projectId);
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'paused', updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;
      yield* insertGroupMessage({
        projectId: action.projectId,
        senderKind: "system",
        agentId: null,
        content: "Execution paused by user.",
        relatedThreadId: null,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "resumeExecution") {
      const settings = yield* ensureProjectDefaults(action.projectId);
      if (settings.activeExecutionStatus === "interrupted") {
        return yield* pausedByGate;
      }
      const openGates = yield* sql<{ readonly id: string }>`
        SELECT id FROM workshop_inbox_items
        WHERE project_id = ${action.projectId} AND kind = 'pause_gate' AND status = 'open'
        LIMIT 1
      `;
      if (openGates.length > 0) return yield* pausedByGate;
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'idle', updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "requestExternalAction") {
      yield* ensureProjectDefaults(action.projectId);
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'paused', updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;
      yield* insertInboxItem({
        projectId: action.projectId,
        kind: "pause_gate",
        gateKind: "external_action",
        title: `[${action.actionKind}] ${action.title}`,
        body: action.body,
        agentId: null,
        threadId: action.threadId ?? null,
      });
      yield* insertGroupMessage({
        projectId: action.projectId,
        senderKind: "system",
        agentId: null,
        content: `Paused for approval (${action.actionKind}): ${action.title}`,
        relatedThreadId: action.threadId ?? null,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "requestProductDecision") {
      yield* ensureProjectDefaults(action.projectId);
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'paused', updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;
      yield* insertInboxItem({
        projectId: action.projectId,
        kind: "pause_gate",
        gateKind: "product_decision",
        title: action.title,
        body: action.body,
        agentId: action.agentId ?? null,
        threadId: action.threadId ?? null,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "resolveInboxItem") {
      yield* ensureProjectDefaults(action.projectId);
      const [item] = yield* sql<InboxRow>`
        SELECT id, project_id, kind, gate_kind, status, title, body, agent_id,
          NULL AS agent_name, thread_id, created_at, decided_at
        FROM workshop_inbox_items
        WHERE id = ${action.itemId} AND project_id = ${action.projectId}
      `;
      if (!item || item.status !== "open") return yield* invalidState;
      yield* sql`
        UPDATE workshop_inbox_items
        SET status = ${action.decision}, decided_at = ${now}
        WHERE id = ${item.id}
      `;
      if (item.kind === "pause_gate") {
        if (action.decision === "approved") {
          const resetTurns = item.gate_kind === "loop_limit";
          yield* sql`
            UPDATE workshop_project_settings
            SET active_execution_status = 'idle',
                agent_turns_used = ${resetTurns ? 0 : sql`agent_turns_used`},
                updated_at = ${now}
            WHERE project_id = ${action.projectId}
          `;
        }
        yield* insertGroupMessage({
          projectId: action.projectId,
          senderKind: "system",
          agentId: null,
          content: action.note?.trim()
            ? `Inbox gate "${item.title}" ${action.decision}: ${action.note.trim()}`
            : `Inbox gate "${item.title}" ${action.decision}.`,
          relatedThreadId: item.thread_id ? ThreadId.make(item.thread_id) : null,
        });
      }
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "delegateToAgent") {
      const settings = yield* ensureProjectDefaults(action.projectId);
      yield* enforceExecutionGates(action.projectId, settings);
      const target = yield* agentsService.getAgentProfile(action.agentId, action.projectId);
      if (target.starterKey === "foreman") {
        return yield* foremanCannotCode;
      }
      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'running',
            agent_turns_used = agent_turns_used + 1,
            updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;
      const msgId = yield* insertGroupMessage({
        projectId: action.projectId,
        senderKind: "agent",
        agentId: "starter-foreman",
        content: `Delegating "${action.taskTitle}" to ${target.name}.`,
        relatedThreadId: null,
      });
      const session = yield* launchIsolatedWorkerSession({
        projectId: action.projectId,
        ownerAgent: target,
        kind: "coding",
        title: action.taskTitle,
        prompt: action.taskPrompt,
        groupChatMessageId: msgId,
      });
      yield* insertGroupMessage({
        projectId: action.projectId,
        senderKind: "agent",
        agentId: target.id,
        content: `Started "${action.taskTitle}" in isolated branch ${session.branch ?? "workspace"}.`,
        relatedThreadId: session.threadId,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "sendGroupMessage") {
      const trimmed = action.content.trim();
      if (!trimmed) return yield* invalidState;
      const settings = yield* ensureProjectDefaults(action.projectId);
      yield* enforceExecutionGates(action.projectId, settings);

      const roster = yield* listProjectRoster(action.projectId);
      const availableAgents = yield* agentsService.listAgents(action.projectId);
      const foreman = roster.find((agent) => agent.starterKey === "foreman");
      if (!foreman) return yield* unavailable;
      // Validate Foreman's predefined model strictly before starting orchestration (no silent fallback).
      yield* agentsService.resolveAgentModelSelection(foreman.id);

      const userMessageId = yield* insertGroupMessage({
        projectId: action.projectId,
        senderKind: "user",
        agentId: null,
        content: trimmed,
        relatedThreadId: null,
      });

      const summonedSlugs = parseAgentSummons(trimmed);
      const summonedAgents: WorkshopAgentProfile[] = [];
      for (const slug of summonedSlugs) {
        const found =
          availableAgents.find(
            (candidate) =>
              candidate.isActive &&
              candidate.scope === "project" &&
              candidate.slug.toLowerCase() === slug,
          ) ??
          availableAgents.find(
            (candidate) => candidate.isActive && candidate.slug.toLowerCase() === slug,
          );
        if (!found) continue;
        if (!roster.some((member) => member.id === found.id)) {
          yield* sql`
            INSERT OR IGNORE INTO workshop_project_roster(project_id, agent_id, added_at)
            VALUES(${action.projectId}, ${found.id}, ${now})
          `;
        }
        if (found.starterKey !== "foreman") {
          summonedAgents.push(found);
        }
      }

      const isMultiStep = looksMultiStepGoal(trimmed);
      const evaluator = roster.find(
        (agent) => agent.starterKey === "task_evaluator" && agent.isActive,
      );
      let turnsIncrement = 1;

      // Consult Task Evaluator / Project Manager only when the goal appears multi-step.
      if (isMultiStep && evaluator) {
        turnsIncrement += 1;
        yield* insertGroupMessage({
          projectId: action.projectId,
          senderKind: "agent",
          agentId: evaluator.id,
          content: `Multi-step scope detected for "${trimmed.slice(0, 96)}". Recommending focused worktree delegation to matching project specialists followed by readability review.`,
          relatedThreadId: null,
        });
      }

      let targets: readonly WorkshopAgentProfile[] = [];
      if (action.targetAgentId) {
        const explicit =
          roster.find((agent) => agent.id === action.targetAgentId) ??
          availableAgents.find((agent) => agent.id === action.targetAgentId);
        if (!explicit) return yield* unavailable;
        if (explicit.starterKey === "foreman") return yield* foremanCannotCode;
        targets = [explicit];
      } else if (summonedAgents.length > 0) {
        targets = summonedAgents;
      } else {
        targets = selectTargetAgentsForGoal(trimmed, roster);
      }

      // Enforce per-agent runtime limits (spend & turns) alongside project-wide limits.
      const spendSnapshot = yield* computeSpendSummary(settings.maxSpendUsd);
      const totalSpendUsd = spendSnapshot.measuredCostUsd + spendSnapshot.estimatedCostUsd;
      for (const candidate of targets) {
        if (
          candidate.limits.maxSpendUsd !== null &&
          candidate.limits.maxSpendUsd > 0 &&
          totalSpendUsd >= candidate.limits.maxSpendUsd
        ) {
          yield* sql`
            UPDATE workshop_project_settings
            SET active_execution_status = 'paused', updated_at = ${now}
            WHERE project_id = ${action.projectId}
          `;
          yield* insertInboxItem({
            projectId: action.projectId,
            kind: "pause_gate",
            gateKind: "budget_limit",
            title: `${candidate.name} spend cap reached ($${candidate.limits.maxSpendUsd.toFixed(2)})`,
            body: `Agent "${candidate.name}" reached its configured spend cap ($${candidate.limits.maxSpendUsd.toFixed(2)}). Increase the agent cap or approve resuming.`,
            agentId: candidate.id,
            threadId: null,
          });
          return yield* budgetExceeded;
        }
        if (
          candidate.limits.maxTurns !== null &&
          settings.agentTurnsUsed >= candidate.limits.maxTurns
        ) {
          yield* sql`
            UPDATE workshop_project_settings
            SET active_execution_status = 'paused', updated_at = ${now}
            WHERE project_id = ${action.projectId}
          `;
          yield* insertInboxItem({
            projectId: action.projectId,
            kind: "pause_gate",
            gateKind: "loop_limit",
            title: `${candidate.name} turn limit reached (${candidate.limits.maxTurns})`,
            body: `Agent "${candidate.name}" reached its configured turn limit (${candidate.limits.maxTurns}). Review progress and approve resuming.`,
            agentId: candidate.id,
            threadId: null,
          });
          return yield* loopLimitExceeded;
        }
      }

      const assignedTargets = targets.filter(
        (agent) => agent.providerInstanceId !== null && agent.model !== null,
      );
      const unassignedTargets = targets.filter(
        (agent) => agent.providerInstanceId === null || agent.model === null,
      );
      if (targets.length > 0 && assignedTargets.length === 0 && unassignedTargets.length > 0) {
        yield* insertGroupMessage({
          projectId: action.projectId,
          senderKind: "agent",
          agentId: foreman.id,
          content: `Matched ${unassignedTargets.map((a) => a.name).join(", ")}, but no provider/model is assigned yet. Pick a predefined model in the roster bar or Agents tab to start.`,
          relatedThreadId: null,
        });
        return yield* new WorkshopFactoryV2Error({ reason: "agentModelUnassigned" });
      }

      const spawnedSessions: WorkshopAgentSessionRecord[] = [];
      if (assignedTargets.length > 0) {
        yield* insertGroupMessage({
          projectId: action.projectId,
          senderKind: "agent",
          agentId: foreman.id,
          content: `Delegating to ${assignedTargets.map((agent) => agent.name).join(", ")} in isolated Git worktrees.`,
          relatedThreadId: null,
        });
        for (const agent of assignedTargets) {
          const session = yield* launchIsolatedWorkerSession({
            projectId: action.projectId,
            ownerAgent: agent,
            kind: "coding",
            title: trimmed.slice(0, 80),
            prompt: trimmed,
            groupChatMessageId: userMessageId,
          });
          spawnedSessions.push(session);
          turnsIncrement += 1;
          yield* insertGroupMessage({
            projectId: action.projectId,
            senderKind: "agent",
            agentId: agent.id,
            content: `Opened isolated session on ${session.branch ?? "workspace"} for "${trimmed.slice(0, 72)}".`,
            relatedThreadId: session.threadId,
          });
        }
        // Auto-wire collaboration links between concurrently spawned specialist sessions.
        const firstSession = spawnedSessions[0];
        if (firstSession) {
          for (const sibling of spawnedSessions.slice(1)) {
            yield* insertSessionLink({
              projectId: action.projectId,
              sourceThreadId: firstSession.threadId,
              targetThreadId: sibling.threadId,
              kind: "factory_collab",
              label: `Group Chat: ${firstSession.agentName} + ${sibling.agentName}`,
            });
          }
        }
      } else {
        // No specialist in the project roster matched: Foreman spawns an ephemeral general sub-agent.
        const subagentSession = yield* launchIsolatedWorkerSession({
          projectId: action.projectId,
          ownerAgent: foreman,
          kind: "general_subagent",
          title: trimmed.slice(0, 80),
          prompt: trimmed,
          groupChatMessageId: userMessageId,
        });
        spawnedSessions.push(subagentSession);
        turnsIncrement += 1;
        yield* insertGroupMessage({
          projectId: action.projectId,
          senderKind: "agent",
          agentId: foreman.id,
          content: `No specialist agent matched this goal. Spawned an ephemeral general sub-agent (tracked under Foreman's opened sessions) on ${subagentSession.branch ?? "workspace"}.`,
          relatedThreadId: subagentSession.threadId,
        });
        yield* insertInboxItem({
          projectId: action.projectId,
          kind: "subagent_output",
          gateKind: null,
          title: `Foreman spawned general sub-agent: ${trimmed.slice(0, 72)}`,
          body: `Ephemeral general sub-agent started on ${subagentSession.branch ?? "workspace"}. It is not added to the permanent Agents roster.`,
          agentId: foreman.id,
          threadId: subagentSession.threadId,
        });
      }

      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'running',
            agent_turns_used = agent_turns_used + ${turnsIncrement},
            updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;

      yield* insertInboxItem({
        projectId: action.projectId,
        kind: "takeaway",
        gateKind: null,
        title: `Foreman started: ${trimmed.slice(0, 72)}`,
        body: `Launched ${spawnedSessions.length} isolated session(s): ${spawnedSessions.map((s) => `${s.agentName} (${s.branch ?? "workspace"})`).join(", ")}.`,
        agentId: foreman.id,
        threadId: spawnedSessions[0]?.threadId ?? null,
      });

      yield* syncProjectSessions(action.projectId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "commitWorktree") {
      const projectOption = yield* projects.getById(action.projectId);
      if (Option.isNone(projectOption)) return yield* unavailable;
      const sessions = yield* agentsService.listProjectSessions(action.projectId);
      const session = sessions.find((candidate) => candidate.id === action.sessionId);
      if (!session || !session.worktreePath || !session.branch) {
        return yield* gitError;
      }
      // Never commit directly against the user's root checkout.
      if (session.worktreePath === projectOption.value.workspaceRoot) {
        return yield* gitError;
      }
      const commitResult = yield* gitWorkflow
        .runStackedAction({
          actionId: `workshop-commit-${session.id}-${yield* random.uuidV4()}`,
          cwd: session.worktreePath,
          action: "commit",
          commitMessage: action.commitMessage,
          featureBranch: false,
          expectedBranch: GitRefName.make(session.branch),
          projectId: action.projectId,
        })
        .pipe(Effect.mapError(() => gitError));

      if (commitResult.commit.status !== "created" || !commitResult.commit.commitSha) {
        return yield* gitError;
      }
      const shortSha = commitResult.commit.commitSha.slice(0, 12);
      yield* agentsService.updateOpenedSession({
        sessionId: session.id,
        summary: `Committed locally (${shortSha}) on ${session.branch}: ${action.commitMessage}`,
      });
      yield* insertInboxItem({
        projectId: action.projectId,
        kind: "takeaway",
        gateKind: null,
        title: `Local commit on ${session.branch} (${shortSha})`,
        body: `Committed verified changes locally on isolated branch ${session.branch}. Not pushed or merged into your target branch.`,
        agentId: session.agentId,
        threadId: session.threadId,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "createGroupRoom") {
      yield* ensureProjectDefaults(action.projectId);
      yield* groupRooms.createRoom({
        projectId: action.projectId,
        ...(action.name !== undefined ? { name: action.name } : {}),
        memberAgentIds: action.memberAgentIds,
        ...(action.purpose !== undefined ? { purpose: action.purpose } : {}),
        ...(action.notes !== undefined ? { notes: action.notes } : {}),
        ...(action.routingMode !== undefined ? { routingMode: action.routingMode } : {}),
        ...(action.leadAgentId !== undefined ? { leadAgentId: action.leadAgentId } : {}),
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "updateGroupRoomMembers") {
      yield* ensureProjectDefaults(action.projectId);
      yield* groupRooms.updateMembers({
        projectId: action.projectId,
        roomId: action.roomId,
        memberAgentIds: action.memberAgentIds,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "updateGroupRoomSettings") {
      yield* ensureProjectDefaults(action.projectId);
      yield* groupRooms.updateSettings({
        projectId: action.projectId,
        roomId: action.roomId,
        ...(action.name !== undefined ? { name: action.name } : {}),
        ...(action.purpose !== undefined ? { purpose: action.purpose } : {}),
        ...(action.notes !== undefined ? { notes: action.notes } : {}),
        ...(action.routingMode !== undefined ? { routingMode: action.routingMode } : {}),
        ...(action.leadAgentId !== undefined ? { leadAgentId: action.leadAgentId } : {}),
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "deleteGroupRoom") {
      yield* ensureProjectDefaults(action.projectId);
      yield* groupRooms.deleteRoom(action.projectId, action.roomId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "sendRoomMessage") {
      const settings = yield* ensureProjectDefaults(action.projectId);
      yield* enforceRoomConversationGates(action.projectId, settings);
      yield* groupRooms.sendMessage({
        projectId: action.projectId,
        roomId: action.roomId,
        content: action.content,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "stopRoomDiscussion") {
      yield* ensureProjectDefaults(action.projectId);
      yield* groupRooms.stopDiscussion(action.projectId, action.roomId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "continueRoomDiscussion") {
      const settings = yield* ensureProjectDefaults(action.projectId);
      yield* enforceRoomConversationGates(action.projectId, settings);
      yield* groupRooms.continueDiscussion(action.projectId, action.roomId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    return yield* invalidState;
  }, mapToFactoryError);

  return WorkshopFactoryService.of({
    handle,
    reconcileInterruptedOnStartup: reconcileInterruptedOnStartup(),
  });
});

export const layer = Layer.effect(WorkshopFactoryService, make);
