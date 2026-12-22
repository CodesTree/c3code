import {
  CommandId,
  GitRefName,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  WorkshopFactoryV2Error,
  type WorkshopAgentProfile,
  type WorkshopFactoryV2Request,
  type WorkshopFactoryV2Result,
  type WorkshopFactoryV2State,
  type WorkshopInboxItem,
  type WorkshopInboxItemKind,
  type WorkshopInboxItemStatus,
  type WorkshopPauseGateKind,
  type WorkshopProjectExecutionStatus,
  type WorkshopProjectSettings,
} from "@t3tools/contracts";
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
import * as ProjectService from "../project/ProjectService.ts";
import * as WorkshopAgentsService from "./WorkshopAgentsService.ts";
import * as WorkshopExecutionPolicy from "./WorkshopExecutionPolicy.ts";
import * as WorkshopGroupRoomsService from "./WorkshopGroupRoomsService.ts";
import * as WorkshopWorkflowService from "./WorkshopWorkflowService.ts";
import { slugifyAgentName } from "./starterAgents.ts";

interface ProjectSettingsRow {
  readonly project_id: string;
  readonly max_spend_usd: number;
  readonly max_agent_turns: number;
  readonly max_retries: number;
  readonly active_execution_status: WorkshopProjectExecutionStatus;
  readonly agent_turns_used: number;
  readonly retries_used: number;
  readonly verify_command: string | null;
  readonly updated_at: string;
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
  readonly action_payload_json: string;
  readonly created_at: string;
  readonly decided_at: string | null;
}

const EscalationPayloadSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("delegate"),
      agentId: Schema.String,
      title: Schema.String,
      goal: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("workflow_start"),
      templateKey: Schema.Literals(["feature-delivery", "bugfix-triage", "scheduled-audit"]),
      goal: Schema.String,
    }),
  ]),
);
const decodeEscalationPayload = Schema.decodeUnknownOption(EscalationPayloadSchema);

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
  const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
  const executionPolicy = yield* WorkshopExecutionPolicy.WorkshopExecutionPolicy;
  const groupRooms = yield* WorkshopGroupRoomsService.WorkshopGroupRoomsService;
  const workflowsService = yield* WorkshopWorkflowService.WorkshopWorkflowService;

  const ensureProjectDefaults = Effect.fn("WorkshopFactoryService.ensureProjectDefaults")(
    function* (projectId: ProjectId) {
      yield* agentsService.ensureStarterAgents;
      const now = DateTime.formatIso(yield* DateTime.now);
      const [existing] = yield* sql<ProjectSettingsRow>`
        SELECT project_id, max_spend_usd, max_agent_turns, max_retries,
          active_execution_status, agent_turns_used, retries_used, verify_command, updated_at
        FROM workshop_project_settings
        WHERE project_id = ${projectId}
      `;
      if (!existing) {
        yield* sql`
          INSERT OR IGNORE INTO workshop_project_settings(
            project_id, max_spend_usd, max_agent_turns, max_retries,
            active_execution_status, agent_turns_used, retries_used, verify_command, updated_at
          )
          VALUES(${projectId}, 25.0, 12, 2, 'idle', 0, 0, NULL, ${now})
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
          active_execution_status, agent_turns_used, retries_used, verify_command, updated_at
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
        verifyCommand: settingsRow.verify_command ?? null,
        updatedAt: settingsRow.updated_at,
      } satisfies WorkshopProjectSettings;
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

  const launchIsolatedWorkerSession = Effect.fn(
    "WorkshopFactoryService.launchIsolatedWorkerSession",
  )(function* (input: {
    readonly projectId: ProjectId;
    readonly ownerAgent: WorkshopAgentProfile;
    readonly kind: "coding" | "general_subagent" | "review";
    readonly title: string;
    readonly prompt: string;
  }) {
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
    if (repoRoot !== null && input.ownerAgent.worktreePolicy !== "shared_root") {
      const shortId = (yield* random.uuidV4()).slice(0, 8);
      const branchSlug = slugifyAgentName(input.ownerAgent.slug, "agent");
      plannedBranch = `workshop/${branchSlug}-${shortId}`;
      workspaceStrategy = {
        type: "worktree",
        baseRef: baseBranch ?? "HEAD",
        branch: plannedBranch,
      };
    }

    const runtimeMode = yield* executionPolicy.resolveRuntimeModeForAgent({
      providerInstanceId: modelSelection.instanceId,
      askBeforeActing: input.ownerAgent.askBeforeActing,
      starterKey: input.ownerAgent.starterKey,
      actions: input.ownerAgent.actions,
    });
    const toolOverrides = yield* executionPolicy.buildToolOverridesForAgent({
      projectId: input.projectId,
      enabledMcpServers: input.ownerAgent.enabledMcpServers,
      browserPreview: input.ownerAgent.actions.browserPreview,
    });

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
      runtimeMode,
      interactionMode: "default",
      ...(toolOverrides !== undefined ? { toolOverrides } : {}),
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

    const worktreePath = launched.projection.thread.worktreePath ?? null;
    const branch = launched.projection.thread.branch ?? plannedBranch;
    return yield* agentsService.recordOpenedSession({
      projectId: input.projectId,
      agentId: input.ownerAgent.id,
      threadId: launched.threadId,
      kind: input.kind,
      title: input.title,
      summary: `Delegated task to ${input.ownerAgent.name}: ${input.title}`,
      status: "running",
      worktreePath,
      branch,
      groupChatMessageId: null,
    });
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

    const inboxRows = yield* sql<InboxRow>`
      SELECT i.id, i.project_id, i.kind, i.gate_kind, i.status, i.title, i.body,
        i.agent_id, a.name AS agent_name, i.thread_id, i.action_payload_json,
        i.created_at, i.decided_at
      FROM workshop_inbox_items i
      LEFT JOIN workshop_agents a ON a.id = i.agent_id
      WHERE i.project_id = ${projectId}
      ORDER BY (i.status = 'open') DESC, i.created_at DESC
      LIMIT 80
    `;
    const inbox: WorkshopInboxItem[] = inboxRows.map((row) => {
      const learningProposal =
        row.kind === "learning_proposal"
          ? Option.getOrNull(
              WorkshopWorkflowService.decodeLearningProposal(row.action_payload_json),
            )
          : null;
      return {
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
        ...(learningProposal !== null ? { learningProposal } : {}),
        createdAt: row.created_at,
        decidedAt: row.decided_at,
      };
    });

    const spend = yield* executionPolicy.computeProjectSpendSummary(
      projectId,
      settings.maxSpendUsd,
    );
    const rooms = yield* groupRooms.listRooms(projectId, availableAgents);
    const workflows = yield* workflowsService.listWorkflows(projectId, availableAgents);
    return {
      projectId,
      settings,
      roster,
      availableAgents,
      messages: [],
      rooms,
      workflows,
      sessions,
      inbox,
      spend,
    } satisfies WorkshopFactoryV2State;
  });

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
    const spend = yield* executionPolicy.computeProjectSpendSummary(
      projectId,
      settings.maxSpendUsd,
    );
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
        body: `Project spend reached the configured cap ($${settings.maxSpendUsd.toFixed(2)}). Increase the cap or approve resuming.`,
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
        body: `Reached the bounded turn limit (${settings.maxAgentTurns}). Review progress and approve resuming to reset the counter.`,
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
      const spend = yield* executionPolicy.computeProjectSpendSummary(
        projectId,
        settings.maxSpendUsd,
      );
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
          body: `Project spend reached the configured cap ($${settings.maxSpendUsd.toFixed(2)}). Increase the cap or approve resuming.`,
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
          body: `Reached the bounded turn limit (${settings.maxAgentTurns}). Review progress and approve resuming to reset the counter.`,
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
    const interruptedWorkflows = yield* workflowsService.reconcileInterruptedOnStartup;
    const runningProjects = yield* sql<{ readonly project_id: string }>`
      SELECT project_id FROM workshop_project_settings WHERE active_execution_status = 'running'
    `;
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
    return runningProjects.length + interruptedWorkflows;
  }, mapToFactoryError);

  const handle = Effect.fn("WorkshopFactoryService.handle")(function* (
    request: WorkshopFactoryV2Request,
  ) {
    const { action } = request;
    const now = DateTime.formatIso(yield* DateTime.now);

    if (action.type === "getState") {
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
      const nextVerifyCommand =
        action.verifyCommand === undefined
          ? (current.verifyCommand ?? null)
          : action.verifyCommand?.trim() || null;
      yield* sql`
        UPDATE workshop_project_settings
        SET max_spend_usd = ${action.maxSpendUsd ?? current.maxSpendUsd},
            max_agent_turns = ${action.maxAgentTurns ?? current.maxAgentTurns},
            max_retries = ${action.maxRetries ?? current.maxRetries},
            verify_command = ${nextVerifyCommand},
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
          NULL AS agent_name, thread_id, action_payload_json, created_at, decided_at
        FROM workshop_inbox_items
        WHERE id = ${action.itemId} AND project_id = ${action.projectId}
      `;
      if (!item || item.status !== "open") return yield* invalidState;

      if (item.kind === "learning_proposal" && action.decision === "approved") {
        yield* workflowsService.applyLearningProposal({
          projectId: action.projectId,
          payloadJson: item.action_payload_json,
        });
      }

      yield* sql`
        UPDATE workshop_inbox_items
        SET status = ${action.decision}, decided_at = ${now}
        WHERE id = ${item.id}
      `;

      if (item.kind === "pause_gate" && action.decision === "approved") {
        const resetTurns = item.gate_kind === "loop_limit";
        yield* sql`
          UPDATE workshop_project_settings
          SET active_execution_status = 'idle',
              agent_turns_used = ${resetTurns ? 0 : sql`agent_turns_used`},
              updated_at = ${now}
          WHERE project_id = ${action.projectId}
        `;

        // Execute approved escalation payloads staged by narrower-mode MCP callers.
        if (item.gate_kind === "escalation") {
          const decodedPayload = decodeEscalationPayload(item.action_payload_json);
          if (Option.isSome(decodedPayload)) {
            const payload = decodedPayload.value;
            if (payload.kind === "delegate") {
              const target = yield* agentsService.getAgentProfile(
                payload.agentId,
                action.projectId,
              );
              if (target.starterKey !== "foreman") {
                yield* launchIsolatedWorkerSession({
                  projectId: action.projectId,
                  ownerAgent: target,
                  kind: target.actions.fileEdits ? "coding" : "general_subagent",
                  title: payload.title,
                  prompt: payload.goal,
                });
              }
            } else if (payload.kind === "workflow_start") {
              yield* workflowsService.startWorkflow({
                projectId: action.projectId,
                templateKey: payload.templateKey,
                goal: payload.goal,
              });
            }
          }
        }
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
      const limitCheck = yield* executionPolicy.checkAgentLimits({
        projectId: action.projectId,
        agent: target,
      });
      if (!limitCheck.ok) {
        yield* sql`
          UPDATE workshop_project_settings
          SET active_execution_status = 'paused', updated_at = ${now}
          WHERE project_id = ${action.projectId}
        `;
        yield* insertInboxItem({
          projectId: action.projectId,
          kind: "pause_gate",
          gateKind: limitCheck.reason === "budgetExceeded" ? "budget_limit" : "loop_limit",
          title: limitCheck.title,
          body: limitCheck.body,
          agentId: target.id,
          threadId: null,
        });
        return yield* limitCheck.reason === "budgetExceeded" ? budgetExceeded : loopLimitExceeded;
      }

      yield* sql`
        UPDATE workshop_project_settings
        SET active_execution_status = 'running',
            agent_turns_used = agent_turns_used + 1,
            updated_at = ${now}
        WHERE project_id = ${action.projectId}
      `;
      yield* launchIsolatedWorkerSession({
        projectId: action.projectId,
        ownerAgent: target,
        kind: "coding",
        title: action.taskTitle,
        prompt: action.taskPrompt,
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "startWorkflow") {
      const settings = yield* ensureProjectDefaults(action.projectId);
      yield* enforceExecutionGates(action.projectId, settings);
      yield* workflowsService.startWorkflow({
        projectId: action.projectId,
        templateKey: action.templateKey,
        ...(action.title !== undefined ? { title: action.title } : {}),
        goal: action.goal,
        ...(action.sourceRoomId !== undefined ? { sourceRoomId: action.sourceRoomId } : {}),
        ...(action.targetAgentIds !== undefined ? { targetAgentIds: action.targetAgentIds } : {}),
        ...(action.skipEvaluator !== undefined ? { skipEvaluator: action.skipEvaluator } : {}),
        ...(action.enableSimplifierReview !== undefined
          ? { enableSimplifierReview: action.enableSimplifierReview }
          : {}),
        ...(action.enableDistill !== undefined ? { enableDistill: action.enableDistill } : {}),
        ...(action.maxRetries !== undefined ? { maxRetries: action.maxRetries } : {}),
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "startWorkflowFromRoom") {
      const settings = yield* ensureProjectDefaults(action.projectId);
      yield* enforceExecutionGates(action.projectId, settings);
      yield* workflowsService.startWorkflowFromRoom({
        projectId: action.projectId,
        roomId: action.roomId,
        ...(action.templateKey !== undefined ? { templateKey: action.templateKey } : {}),
        ...(action.goal !== undefined ? { goal: action.goal } : {}),
      });
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "cancelWorkflow") {
      yield* ensureProjectDefaults(action.projectId);
      yield* workflowsService.cancelWorkflow(action.projectId, action.workflowRunId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "resumeWorkflow") {
      yield* ensureProjectDefaults(action.projectId);
      yield* workflowsService.resumeWorkflow(action.projectId, action.workflowRunId);
      const state = yield* loadState(action.projectId);
      return { state } satisfies WorkshopFactoryV2Result;
    }

    if (action.type === "archiveWorktree") {
      const sessions = yield* agentsService.listProjectSessions(action.projectId);
      const session = sessions.find((candidate) => candidate.id === action.sessionId);
      if (!session || !session.worktreePath) return yield* gitError;
      const ref = yield* workflowsService.archiveWorktree({
        projectId: action.projectId,
        cwd: session.worktreePath,
        label: session.id,
      });
      if (!ref) return yield* gitError;
      yield* insertInboxItem({
        projectId: action.projectId,
        kind: "takeaway",
        gateKind: null,
        title: `Archived dirty worktree (${session.branch ?? session.title})`,
        body: `Captured CheckpointStore snapshot at ${ref}.`,
        agentId: session.agentId,
        threadId: session.threadId,
      });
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
      const ownerAgent = yield* agentsService.getAgentProfile(session.agentId, action.projectId);
      if (!ownerAgent.actions.gitLocalCommit) {
        return yield* new WorkshopFactoryV2Error({ reason: "denied" });
      }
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

export const layer = Layer.effect(WorkshopFactoryService, make).pipe(
  Layer.provide(WorkshopExecutionPolicy.layer),
);
