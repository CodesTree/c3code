import {
  CommandId,
  MessageId,
  OrchestratorMcpFailure,
  ProjectId,
  type ThreadId,
  type WorkshopAgentProfile,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../../../orchestration-v2/DispatchModeLimit.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as WorkshopAgentCatalog from "../../../workshop/WorkshopAgentCatalog.ts";
import * as WorkshopAgentsService from "../../../workshop/WorkshopAgentsService.ts";
import * as WorkshopExecutionPolicy from "../../../workshop/WorkshopExecutionPolicy.ts";
import * as WorkshopFactoryService from "../../../workshop/WorkshopFactoryService.ts";
import * as WorkshopWorkflowService from "../../../workshop/WorkshopWorkflowService.ts";
import { scanImportSecurity } from "../../../workshop/agentImportExport.ts";
import { MAX_PEER_HOPS, normalizeAskBodyHash } from "../../../workshop/groupDiscussion.ts";
import { slugifyAgentName } from "../../../workshop/starterAgents.ts";
import {
  interactionModeRank,
  providerOptionDescriptors,
  runtimeModeRank,
  withoutAgentModePicks,
} from "../../delegatedTaskModes.ts";
import { assertSameLink } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertSendableThread,
  assertTargetWithinLimits,
  loadCaller,
  unavailable,
} from "../../threadAccess.ts";
import {
  WORKSHOP_FACTORY_READ_ACTIONS,
  WORKSHOP_PROFILE_READ_ACTIONS,
  WorkshopToolkit,
} from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const isProfileRead = (action: string): action is (typeof WORKSHOP_PROFILE_READ_ACTIONS)[number] =>
  (WORKSHOP_PROFILE_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const isFactoryRead = (action: string): action is (typeof WORKSHOP_FACTORY_READ_ACTIONS)[number] =>
  (WORKSHOP_FACTORY_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Json));

const requireWorkshopEnabled = Effect.fn("WorkshopMcp.requireWorkshopEnabled")(function* (options: {
  readonly requireFactory?: boolean;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.workshopEnabled !== true) {
    return yield* denied("Workshop is disabled in Server Settings (Labs -> Workshop).");
  }
  if (options.requireFactory === true && scope.workshopFactoryEnabled !== true) {
    return yield* denied(
      "Workshop Factory is disabled in Server Settings (Labs -> Workshop Factory).",
    );
  }
  return scope;
});

const resolveProjectId = Effect.fn("WorkshopMcp.resolveProjectId")(function* (
  explicitProjectId: ProjectId | undefined,
) {
  if (explicitProjectId !== undefined) return explicitProjectId;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) {
    return yield* invalid("`projectId` is required when calling outside a T3 project thread.");
  }
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(Effect.mapError(unavailable));
  if (shell === null || shell.deletedAt !== null) {
    return yield* invalid("Calling thread could not be resolved; pass `projectId` explicitly.");
  }
  return shell.projectId;
});

const resolveCallingAgentId = Effect.fn("WorkshopMcp.resolveCallingAgentId")(function* (
  threadId: ThreadId | undefined,
) {
  if (threadId === undefined) return null;
  const sql = yield* SqlClient.SqlClient;
  const [sessionRow] = yield* sql<{ readonly agent_id: string }>`
    SELECT agent_id FROM workshop_agent_sessions
    WHERE thread_id = ${threadId}
    ORDER BY updated_at DESC
    LIMIT 1
  `.pipe(Effect.orElseSucceed(() => [] as readonly { readonly agent_id: string }[]));
  if (sessionRow) return sessionRow.agent_id;
  const [directRow] = yield* sql<{ readonly agent_id: string }>`
    SELECT agent_id FROM workshop_direct_chats
    WHERE thread_id = ${threadId}
    LIMIT 1
  `.pipe(Effect.orElseSucceed(() => [] as readonly { readonly agent_id: string }[]));
  return directRow?.agent_id ?? null;
});

const findProjectAgent = (
  agents: readonly WorkshopAgentProfile[],
  ref: string,
): WorkshopAgentProfile | null => {
  const normalized = ref.trim().toLowerCase();
  return (
    agents.find(
      (agent) =>
        agent.id === ref ||
        agent.slug.toLowerCase() === normalized ||
        agent.name.toLowerCase() === normalized,
    ) ?? null
  );
};

const stageEscalationGate = Effect.fn("WorkshopMcp.stageEscalationGate")(function* (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly body: string;
  readonly agentId: string | null;
  readonly threadId: ThreadId | null;
  readonly payloadJson: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const id = `winbox_${yield* random.uuidV4()}`;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO workshop_inbox_items(
      id, project_id, kind, gate_kind, status, title, body,
      agent_id, thread_id, action_payload_json, created_at, decided_at
    )
    VALUES(
      ${id}, ${input.projectId}, 'pause_gate', 'escalation', 'open',
      ${input.title}, ${input.body}, ${input.agentId},
      ${input.threadId}, ${input.payloadJson}, ${now}, NULL
    )
  `.pipe(Effect.mapError(unavailable));
  return id;
});

// Track per-calling-thread delegation hops and SHA-256 request hashes in memory
// so runaway loops cannot bypass server-owned hop limits via MCP delegation.
const delegationTracker = new Map<string, { hops: number; seenHashes: Set<string> }>();
const TRACKER_MAX_KEYS = 512;

function checkDelegationHop(
  callerKey: string,
  targetAgentId: string,
  goal: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const hash = `${targetAgentId}:${normalizeAskBodyHash(goal)}`;
  const entry = delegationTracker.get(callerKey);
  if (!entry) return { ok: true };
  if (entry.seenHashes.has(hash)) {
    return {
      ok: false,
      reason: "Duplicate delegation to the same agent with the same goal was blocked.",
    };
  }
  if (entry.hops >= MAX_PEER_HOPS) {
    return {
      ok: false,
      reason: `Delegation hop limit (${MAX_PEER_HOPS}) reached for this thread.`,
    };
  }
  return { ok: true };
}

function recordDelegationHop(callerKey: string, targetAgentId: string, goal: string): void {
  const hash = `${targetAgentId}:${normalizeAskBodyHash(goal)}`;
  let entry = delegationTracker.get(callerKey);
  if (!entry) {
    if (delegationTracker.size >= TRACKER_MAX_KEYS) {
      const oldest = delegationTracker.keys().next().value;
      if (oldest !== undefined) delegationTracker.delete(oldest);
    }
    entry = { hops: 0, seenHashes: new Set() };
    delegationTracker.set(callerKey, entry);
  }
  entry.hops += 1;
  entry.seenHashes.add(hash);
}

export const resetDelegationTrackerForTests = () => {
  delegationTracker.clear();
};

const handleProfileRead = Effect.fn("WorkshopMcp.handleProfileRead")(function* (
  input: (typeof WorkshopToolkit.tools.workshop_profile.parametersSchema)["Type"],
) {
  const scope = yield* requireWorkshopEnabled({ requireFactory: false });
  const projectId = yield* resolveProjectId(input.projectId);
  const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
  const catalog = yield* WorkshopAgentCatalog.WorkshopAgentCatalog;

  const agents = yield* agentsService
    .listAgents(projectId)
    .pipe(Effect.mapError(() => invalid("Failed to load Workshop agents.")));

  if (input.action === "agents_list") {
    return {
      agents: agents
        .filter((agent) => agent.isActive)
        .map((agent) => ({
          id: agent.id,
          slug: agent.slug,
          name: agent.name,
          roleDescription: agent.roleDescription,
          starterKey: agent.starterKey,
          modelAssigned: agent.providerInstanceId !== null && agent.model !== null,
          canEditFiles: agent.actions.fileEdits && agent.starterKey !== "foreman",
        })),
    };
  }

  const inferredId = input.agentId ?? (yield* resolveCallingAgentId(scope.thread?.threadId));
  if (!inferredId) {
    return yield* invalid("`agentId` is required for `memory_read`.");
  }
  const agent = findProjectAgent(agents, inferredId);
  if (!agent) {
    return yield* invalid(`Workshop agent '${inferredId}' was not found in this project.`);
  }
  const row = yield* catalog
    .loadAgentRow(agent.id)
    .pipe(Effect.mapError(() => invalid(`Workshop agent '${agent.id}' could not be loaded.`)));
  const files = yield* catalog
    .loadProfileFiles(row, projectId)
    .pipe(Effect.mapError(() => invalid("Failed to read agent profile files.")));

  return {
    agentId: agent.id,
    memoryMarkdown: files.memoryMarkdown,
    userMarkdown: files.userMarkdown,
  };
});

const handleProfileWrite = Effect.fn("WorkshopMcp.handleProfileWrite")(function* (
  input: (typeof WorkshopToolkit.tools.workshop_profile.parametersSchema)["Type"],
) {
  const scope = yield* requireWorkshopEnabled({ requireFactory: false });
  const projectId = yield* resolveProjectId(input.projectId);
  const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
  const catalog = yield* WorkshopAgentCatalog.WorkshopAgentCatalog;
  const workflows = yield* WorkshopWorkflowService.WorkshopWorkflowService;

  const agents = yield* agentsService
    .listAgents(projectId)
    .pipe(Effect.mapError(() => invalid("Failed to load Workshop agents.")));

  const inferredId = input.agentId ?? (yield* resolveCallingAgentId(scope.thread?.threadId));
  if (!inferredId) {
    return yield* invalid(`\`agentId\` is required for \`${input.action}\`.`);
  }
  const agent = findProjectAgent(agents, inferredId);
  if (!agent) {
    return yield* invalid(`Workshop agent '${inferredId}' was not found in this project.`);
  }
  const content = input.content?.trim();
  if (!content) {
    return yield* invalid(`\`content\` is required for \`${input.action}\`.`);
  }

  if (input.action === "memory_add") {
    const target = input.target === "user" ? "user" : "memory";
    const caller = yield* loadCaller();
    const callingAgentId = yield* resolveCallingAgentId(scope.thread?.threadId);
    const findings = scanImportSecurity({
      soulMarkdown: content,
      userMarkdown: "",
      skills: [],
    });
    // Cross-project USER.md writes, plan-mode callers, cross-agent writes, or flagged content
    // MUST go through explicit user review in Dashboard Inbox to prevent persistent prompt injection.
    const mustStageForApproval =
      target === "user" ||
      findings.length > 0 ||
      caller.limits.interactionMode === "plan" ||
      (callingAgentId !== null && callingAgentId !== agent.id);
    if (mustStageForApproval) {
      const proposed = yield* workflows
        .proposeLearning({
          projectId,
          agentId: agent.id,
          target,
          mode: "append",
          title:
            input.title ??
            `Memory update for ${agent.name} (${target === "user" ? "USER.md" : "MEMORY.md"})`,
          content,
          threadId: scope.thread?.threadId ?? null,
        })
        .pipe(Effect.mapError(() => invalid("Failed to stage memory proposal.")));
      return {
        agentId: agent.id,
        inboxItemId: proposed.inboxItemId,
        message:
          "Staged in Dashboard Inbox for explicit user review (user-wide memory, plan-mode caller, cross-agent write, or security finding requires approval).",
      };
    }
    const result = yield* catalog
      .appendMemoryEntry({
        agentId: agent.id,
        projectId,
        target: "memory",
        entry: content,
      })
      .pipe(Effect.mapError(() => invalid("Failed to append bounded memory entry.")));
    return {
      agentId: agent.id,
      truncated: result.truncated,
      message: result.truncated
        ? "Appended to project MEMORY.md (oldest entries trimmed to stay within character cap)."
        : "Appended to project MEMORY.md.",
    };
  }

  const target =
    input.action === "skill_propose" ? "skill" : input.target === "user" ? "user" : "memory";
  const proposed = yield* workflows
    .proposeLearning({
      projectId,
      agentId: agent.id,
      target,
      slug: input.slug,
      mode: input.mode ?? (target === "skill" ? "replace" : "append"),
      title:
        input.title ??
        (target === "skill"
          ? `Skill proposal: ${input.slug ?? "new-skill"}`
          : `Memory update for ${agent.name}`),
      content,
      threadId: scope.thread?.threadId ?? null,
    })
    .pipe(Effect.mapError(() => invalid("Failed to stage learning proposal.")));

  return {
    agentId: agent.id,
    inboxItemId: proposed.inboxItemId,
    message:
      "Staged security-scanned learning proposal in Dashboard Inbox for explicit user review.",
  };
});

const handleFactoryRead = Effect.fn("WorkshopMcp.handleFactoryRead")(function* (
  input: (typeof WorkshopToolkit.tools.workshop_factory.parametersSchema)["Type"],
) {
  yield* requireWorkshopEnabled({ requireFactory: true });
  const projectId = yield* resolveProjectId(input.projectId);
  const workflows = yield* WorkshopWorkflowService.WorkshopWorkflowService;

  if (input.workflowRunId) {
    const run = yield* workflows
      .getWorkflow(projectId, input.workflowRunId)
      .pipe(Effect.mapError(() => invalid(`Workflow run '${input.workflowRunId}' not found.`)));
    return {
      status: run.status,
      workflowRunId: run.id,
      workflows: [run],
    };
  }

  const runs = yield* workflows
    .listWorkflows(projectId)
    .pipe(Effect.mapError(() => invalid("Failed to list workflows.")));
  return {
    status: "ok",
    workflows: runs.slice(0, 10),
  };
});

const handleFactoryWrite = Effect.fn("WorkshopMcp.handleFactoryWrite")(function* (
  input: (typeof WorkshopToolkit.tools.workshop_factory.parametersSchema)["Type"],
) {
  const scope = yield* requireWorkshopEnabled({ requireFactory: true });
  const projectId = yield* resolveProjectId(input.projectId);
  const caller = yield* loadCaller();

  if (input.action === "escalate") {
    const title = input.title?.trim() || "Agent escalation";
    const body = input.goal?.trim();
    if (!body) {
      return yield* invalid("`goal` (escalation summary) is required for `escalate`.");
    }
    const factory = yield* WorkshopFactoryService.WorkshopFactoryService;
    if (input.gateKind === "external_action") {
      const result = yield* factory
        .handle({
          action: {
            type: "requestExternalAction",
            projectId,
            actionKind: "deploy",
            title,
            body,
            threadId: scope.thread?.threadId ?? null,
          },
        })
        .pipe(Effect.mapError(() => invalid("Failed to open external action pause gate.")));
      return {
        status: "paused_for_approval",
        inboxItemId: result.state.inbox[0]?.id,
        message: "Opened external_action pause gate in Dashboard Inbox.",
      };
    }
    const callerAgentId = yield* resolveCallingAgentId(scope.thread?.threadId);
    const result = yield* factory
      .handle({
        action: {
          type: "requestProductDecision",
          projectId,
          title,
          body,
          agentId: callerAgentId,
          threadId: scope.thread?.threadId ?? null,
        },
      })
      .pipe(Effect.mapError(() => invalid("Failed to open product decision pause gate.")));
    return {
      status: "paused_for_approval",
      inboxItemId: result.state.inbox[0]?.id,
      message: "Opened product_decision pause gate in Dashboard Inbox.",
    };
  }

  if (input.action === "continue") {
    const threadId = input.threadId;
    const goal = input.goal?.trim();
    if (!threadId) return yield* invalid("`threadId` is required for `continue`.");
    if (!goal) return yield* invalid("`goal` is required for `continue`.");

    const threads = yield* ThreadManagementService.ThreadManagementService;
    const targetShell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (!targetShell || targetShell.deletedAt !== null) {
      return yield* invalid(`Target thread '${threadId}' was not found.`);
    }
    if (targetShell.projectId !== projectId) {
      return yield* denied("Cannot continue a thread belonging to a different project.");
    }
    yield* assertSendableThread(targetShell, caller.caller?.id);
    yield* assertTargetWithinLimits(caller.limits, targetShell, caller.scope.client);
    yield* assertSameLink(caller, targetShell);

    const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
    const random = yield* SecureRandom.SecureRandom;
    yield* threads
      .sendToThread({
        commandId: CommandId.make(`wmcp_cont_${yield* random.uuidV4()}`),
        projectId,
        threadId,
        messageId: MessageId.make(`msg_${yield* random.uuidV4()}`),
        text: goal,
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.provideService(DispatchModeLimit, { ...caller.limits, refused }),
        Effect.catch(() =>
          Effect.flatMap(Ref.get(refused), (refusal) =>
            Effect.fail(
              refusal === undefined
                ? unavailable()
                : new OrchestratorMcpFailure({
                    code:
                      refusal.mode === "runtime"
                        ? "runtime_mode_escalation_denied"
                        : "interaction_mode_escalation_denied",
                    message: `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this caller's limit.`,
                  }),
            ),
          ),
        ),
      );

    return {
      status: "continued",
      threadId,
      worktreePath: targetShell.worktreePath,
      branch: targetShell.branch,
      message: "Sent follow-up turn to existing worker thread in its worktree.",
    };
  }

  if (input.action === "workflow_start") {
    const templateKey = input.templateKey ?? "feature-delivery";
    const goal = input.goal?.trim();
    if (!goal) return yield* invalid("`goal` is required for `workflow_start`.");

    const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
    const executionPolicy = yield* WorkshopExecutionPolicy.WorkshopExecutionPolicy;
    const projectAgents = yield* agentsService
      .listAgents(projectId)
      .pipe(Effect.mapError(() => invalid("Failed to load project agents.")));
    const assignedActive = projectAgents.filter(
      (a) => a.isActive && a.providerInstanceId !== null && a.model !== null,
    );

    // Compute the broadest runtimeMode any step in this pipeline would request so a caller
    // in approval-required, plan, or auto-accept-edits cannot silently escalate into auto/default.
    let maxRequiredRank = runtimeModeRank("approval-required");
    if (templateKey !== "scheduled-audit") {
      for (const agent of assignedActive) {
        if (agent.starterKey === "foreman") continue;
        const mode = yield* executionPolicy.resolveRuntimeModeForAgent({
          providerInstanceId: agent.providerInstanceId,
          askBeforeActing: agent.askBeforeActing,
          starterKey: agent.starterKey,
          actions: agent.actions,
        });
        maxRequiredRank = Math.max(maxRequiredRank, runtimeModeRank(mode));
      }
    }

    const interactionEscalates =
      interactionModeRank("default") > interactionModeRank(caller.limits.interactionMode);
    const runtimeEscalates = maxRequiredRank > runtimeModeRank(caller.limits.runtimeMode);

    if (interactionEscalates || runtimeEscalates) {
      const inboxItemId = yield* stageEscalationGate({
        projectId,
        title: `Approve ${templateKey} workflow escalation`,
        body: `Caller runs in ${caller.limits.runtimeMode}/${caller.limits.interactionMode}, which is narrower than the workers required by ${templateKey}.\n\nGoal: ${goal}`,
        agentId: yield* resolveCallingAgentId(scope.thread?.threadId),
        threadId: scope.thread?.threadId ?? null,
        payloadJson: encodeJsonText({ kind: "workflow_start", templateKey, goal }),
      });
      return {
        status: "escalation_required",
        inboxItemId,
        message:
          "Staged an escalation approval gate in Dashboard Inbox because this caller's mode is narrower than the workflow's steps.",
      };
    }

    const workflows = yield* WorkshopWorkflowService.WorkshopWorkflowService;
    const run = yield* workflows
      .startWorkflow({
        projectId,
        templateKey,
        title: input.title,
        goal,
        maxRuntimeMode: caller.limits.runtimeMode,
        interactionMode: caller.limits.interactionMode,
        stripAgentModeOptions: caller.limits.runtimeMode !== "full-access",
      })
      .pipe(
        Effect.mapError((error) =>
          invalid(`Could not start workflow (${error.reason}). Check project agents and limits.`),
        ),
      );
    return {
      status: run.status,
      workflowRunId: run.id,
      workflows: [run],
      message: `Started ${templateKey} workflow '${run.title}'.`,
    };
  }

  // action === "delegate"
  const agentRef = input.agentId;
  const goal = input.goal?.trim();
  if (!agentRef) return yield* invalid("`agentId` is required for `delegate`.");
  if (!goal) return yield* invalid("`goal` is required for `delegate`.");

  const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
  const executionPolicy = yield* WorkshopExecutionPolicy.WorkshopExecutionPolicy;
  const projects = yield* ProjectService.ProjectService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const projectAgents = yield* agentsService
    .listAgents(projectId)
    .pipe(Effect.mapError(() => invalid("Failed to load project agents.")));

  // Enforce calling agent's subagentSpawn action permission if caller is a Workshop agent.
  const callerAgentId = yield* resolveCallingAgentId(scope.thread?.threadId);
  if (callerAgentId) {
    const callerAgent = projectAgents.find((a) => a.id === callerAgentId);
    if (callerAgent && !callerAgent.actions.subagentSpawn) {
      return yield* denied(
        `Agent '${callerAgent.name}' does not have subagentSpawn permission enabled.`,
      );
    }
  }

  const targetAgent = findProjectAgent(projectAgents, agentRef);
  if (!targetAgent || !targetAgent.isActive) {
    return yield* invalid(`Active Workshop agent '${agentRef}' was not found in this project.`);
  }
  if (targetAgent.starterKey === "foreman") {
    return yield* denied(
      "Foreman is a pure orchestrator and cannot be delegated coding/worktree tasks.",
    );
  }
  if (!targetAgent.providerInstanceId || !targetAgent.model) {
    return yield* invalid(
      `Agent '${targetAgent.name}' has no model assigned. Assign a model in /factory -> Agents first.`,
    );
  }

  const callerKey = scope.thread?.threadId ?? scope.requestNamespace;
  const hopCheck = checkDelegationHop(callerKey, targetAgent.id, goal);
  if (!hopCheck.ok) {
    return yield* denied(hopCheck.reason);
  }

  // Check project budget & per-agent limits.
  const [settingsRow] = yield* sql<{
    readonly max_spend_usd: number;
    readonly max_agent_turns: number;
    readonly agent_turns_used: number;
    readonly active_execution_status: string;
  }>`
    SELECT max_spend_usd, max_agent_turns, agent_turns_used, active_execution_status
    FROM workshop_project_settings
    WHERE project_id = ${projectId}
  `.pipe(Effect.mapError(unavailable));
  if (settingsRow) {
    if (settingsRow.active_execution_status === "paused") {
      return yield* denied("Project Factory execution is currently paused by a Dashboard gate.");
    }
    if (settingsRow.agent_turns_used >= settingsRow.max_agent_turns) {
      return yield* denied("Project max_agent_turns limit has been reached.");
    }
    const spend = yield* executionPolicy
      .computeProjectSpendSummary(projectId, settingsRow.max_spend_usd)
      .pipe(Effect.mapError(unavailable));
    if (spend.isOverCap) {
      return yield* denied("Project max_spend_usd cap has been exceeded.");
    }
  }

  const agentLimitCheck = yield* executionPolicy
    .checkAgentLimits({ projectId, agent: targetAgent })
    .pipe(Effect.mapError(unavailable));
  if (!agentLimitCheck.ok) {
    return yield* denied(
      `Agent '${targetAgent.name}' exceeded its configured limit (${agentLimitCheck.reason}): ${agentLimitCheck.body}`,
    );
  }

  const rawModelSelection = yield* agentsService
    .resolveAgentModelSelection(targetAgent.id)
    .pipe(Effect.mapError(() => invalid(`Could not resolve model for '${targetAgent.name}'.`)));

  const providers = yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
  const provider = providers.find((entry) => entry.instanceId === rawModelSelection.instanceId);
  const targetRuntimeMode = yield* executionPolicy.resolveRuntimeModeForAgent({
    providerInstanceId: targetAgent.providerInstanceId,
    askBeforeActing: targetAgent.askBeforeActing,
    starterKey: targetAgent.starterKey,
    actions: targetAgent.actions,
  });

  // Anti-escalation check: never allow a narrower caller (e.g. approval-required Foreman or
  // plan-mode thread) to silently spawn a broader-mode worker without user approval.
  const runtimeEscalates =
    runtimeModeRank(targetRuntimeMode) > runtimeModeRank(caller.limits.runtimeMode);
  const interactionEscalates =
    targetAgent.actions.fileEdits &&
    interactionModeRank("default") > interactionModeRank(caller.limits.interactionMode);

  if (runtimeEscalates || interactionEscalates) {
    const inboxItemId = yield* stageEscalationGate({
      projectId,
      title: `Approve delegation to ${targetAgent.name}`,
      body: `Caller (${caller.limits.runtimeMode}/${caller.limits.interactionMode}) requested delegating to ${targetAgent.name} (${targetRuntimeMode}/default).\n\nTask: ${goal}`,
      agentId: targetAgent.id,
      threadId: scope.thread?.threadId ?? null,
      payloadJson: encodeJsonText({
        kind: "delegate",
        agentId: targetAgent.id,
        title: input.title ?? goal.slice(0, 80),
        goal,
      }),
    });
    return {
      status: "escalation_required",
      inboxItemId,
      message: `Staged escalation approval gate in Dashboard Inbox because ${targetAgent.name} requires ${targetRuntimeMode}/default while caller is ${caller.limits.runtimeMode}/${caller.limits.interactionMode}.`,
    };
  }

  // Strip agent-mode option picks when caller is not full-access.
  const sanitizedOptions =
    caller.limits.runtimeMode === "full-access"
      ? rawModelSelection.options
      : withoutAgentModePicks(rawModelSelection.options, providerOptionDescriptors(provider));
  const modelSelection = {
    ...rawModelSelection,
    ...(sanitizedOptions === undefined ? {} : { options: sanitizedOptions }),
  };

  const projectOption = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(projectOption)) {
    return yield* invalid(`Project '${projectId}' was not found.`);
  }
  const project = projectOption.value;

  const taskTitle = input.title?.trim() || `${targetAgent.name}: ${goal.slice(0, 72)}`;
  let workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy = { type: "root" };
  let plannedBranch: string | null = null;
  if (targetAgent.worktreePolicy !== "shared_root") {
    const repoRoot = yield* gitWorkflow
      .repositoryRoot(project.workspaceRoot)
      .pipe(Effect.orElseSucceed(() => null));
    if (repoRoot !== null) {
      const baseBranch = yield* gitWorkflow
        .currentBranch(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => null));
      plannedBranch = `workshop/${slugifyAgentName(targetAgent.slug, "agent")}-${(yield* random.uuidV4()).slice(0, 8)}`;
      workspaceStrategy = {
        type: "worktree",
        baseRef: baseBranch ?? "HEAD",
        branch: plannedBranch,
      };
    }
  }

  const preamble = yield* agentsService
    .buildTurnContext(targetAgent.id, projectId)
    .pipe(Effect.orElseSucceed(() => ""));
  const toolOverrides = yield* executionPolicy.buildToolOverridesForAgent({
    projectId,
    enabledMcpServers: targetAgent.enabledMcpServers,
    browserPreview: targetAgent.actions.browserPreview,
  });
  const schemaSection =
    input.outputSchema !== undefined
      ? `\n\n[Required JSON Output Schema]\nRespond with valid JSON matching:\n${encodeJsonText(input.outputSchema)}`
      : "";
  const fullPrompt = [preamble, goal + schemaSection].filter(Boolean).join("\n\n");

  const launched = yield* threadLaunch
    .launch({
      commandId: CommandId.make(`wmcp_del_${yield* random.uuidV4()}`),
      projectId,
      title: taskTitle,
      titleRenamed: true,
      modelSelection,
      runtimeMode: targetRuntimeMode,
      interactionMode: caller.limits.interactionMode,
      ...(toolOverrides !== undefined ? { toolOverrides } : {}),
      workspaceStrategy,
      initialMessage: {
        messageId: MessageId.make(`wmcp_msg_${yield* random.uuidV4()}`),
        text: fullPrompt,
        attachments: [],
      },
      createdBy: "system",
      creationSource: "server",
    })
    .pipe(Effect.mapError(unavailable));

  recordDelegationHop(callerKey, targetAgent.id, goal);

  const worktreePath = launched.projection.thread.worktreePath ?? null;
  const branch = launched.projection.thread.branch ?? plannedBranch;

  yield* agentsService
    .recordOpenedSession({
      projectId,
      agentId: targetAgent.id,
      threadId: launched.threadId,
      kind: targetAgent.actions.fileEdits ? "coding" : "general_subagent",
      title: taskTitle,
      summary: goal.slice(0, 280),
      status: "running",
      worktreePath,
      branch,
      groupChatMessageId: null,
    })
    .pipe(Effect.ignore);

  if (scope.thread !== undefined) {
    const linkId = `wslink_${yield* random.uuidV4()}`;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT OR IGNORE INTO workshop_session_links(
        id, project_id, source_thread_id, target_thread_id, kind, label, created_at
      )
      VALUES(
        ${linkId}, ${projectId}, ${scope.thread.threadId}, ${launched.threadId},
        'factory_spawn', ${`MCP delegate -> ${targetAgent.name}`}, ${now}
      )
    `.pipe(Effect.ignore);
  }

  yield* sql`
    UPDATE workshop_project_settings
    SET agent_turns_used = agent_turns_used + 1, updated_at = ${DateTime.formatIso(yield* DateTime.now)}
    WHERE project_id = ${projectId}
  `.pipe(Effect.ignore);

  return {
    status: "delegated",
    threadId: launched.threadId,
    worktreePath,
    branch,
    message: `Delegated task to ${targetAgent.name}${worktreePath ? ` in worktree ${worktreePath}` : ""}.`,
  };
});

export const layer = McpToolAccess.toLayer(WorkshopToolkit, {
  workshop_profile: McpToolAccess.either(
    (input) => isProfileRead(input.action),
    McpToolAccess.reads((input) => handleProfileRead(input)),
    McpToolAccess.writes((input) => handleProfileWrite(input)),
  ),
  workshop_factory: McpToolAccess.either(
    (input) => isFactoryRead(input.action),
    McpToolAccess.reads((input) => handleFactoryRead(input)),
    McpToolAccess.writes((input) => handleFactoryWrite(input)),
  ),
});
