import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkshopAgentsError,
  type ModelSelection,
  type WorkshopAgentProfile,
  type WorkshopAgentSessionKind,
  type WorkshopAgentSessionRecord,
  type WorkshopAgentSessionStatus,
  type WorkshopAgentSkill,
  type WorkshopAgentsRequest,
  type WorkshopAgentsResult,
} from "@t3tools/contracts";
import { threadToolOverridesEqual } from "@t3tools/shared/agentTools";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as WorkshopAgentCatalog from "./WorkshopAgentCatalog.ts";
import * as WorkshopExecutionPolicy from "./WorkshopExecutionPolicy.ts";
import {
  buildAgentExportBundle,
  previewFromFiles,
  previewGitHubImport,
  previewLocalPathImport,
} from "./agentImportExport.ts";
import {
  isSafeIdentifier,
  parseSkillFrontmatter,
  sanitizeAgentActions,
  slugifyAgentName,
} from "./starterAgents.ts";

interface SessionRow {
  readonly id: string;
  readonly project_id: string;
  readonly agent_id: string;
  readonly agent_name: string;
  readonly thread_id: string;
  readonly kind: WorkshopAgentSessionKind;
  readonly title: string;
  readonly summary: string;
  readonly status: WorkshopAgentSessionStatus;
  readonly worktree_path: string | null;
  readonly branch: string | null;
  readonly group_chat_message_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const isAgentsError = Schema.is(WorkshopAgentsError);
const decodeModelOptions = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        value: Schema.Union([Schema.String, Schema.Boolean]),
      }),
    ),
  ),
);

const unavailable = new WorkshopAgentsError({ reason: "unavailable" });
const mapToAgentsError = Effect.mapError((error: unknown) =>
  isAgentsError(error) ? error : unavailable,
);
const invalidInput = new WorkshopAgentsError({ reason: "invalidInput" });
const modelUnassigned = new WorkshopAgentsError({ reason: "agentModelUnassigned" });
const providerUnavailable = new WorkshopAgentsError({ reason: "providerUnavailable" });
const cannotDeleteStarter = new WorkshopAgentsError({ reason: "cannotDeleteStarter" });

function emptyResult(overrides: Partial<WorkshopAgentsResult> = {}): WorkshopAgentsResult {
  return {
    agents: [],
    agent: null,
    skill: null,
    tuningThreadId: null,
    directThreadId: null,
    importPreview: null,
    exportedBundle: null,
    ...overrides,
  };
}

function modelSelectionsMatch(a: ModelSelection, b: ModelSelection): boolean {
  if (a.instanceId !== b.instanceId || a.model !== b.model) return false;
  const aOpts = a.options ?? [];
  const bOpts = b.options ?? [];
  if (aOpts.length !== bOpts.length) return false;
  return aOpts.every((opt, idx) => {
    const other = bOpts[idx];
    return other !== undefined && opt.id === other.id && opt.value === other.value;
  });
}

export class WorkshopAgentsService extends Context.Service<
  WorkshopAgentsService,
  {
    readonly ensureStarterAgents: Effect.Effect<void, WorkshopAgentsError>;
    readonly handle: (
      request: WorkshopAgentsRequest,
    ) => Effect.Effect<WorkshopAgentsResult, WorkshopAgentsError>;
    readonly listAgents: (
      projectId: ProjectId | null,
    ) => Effect.Effect<readonly WorkshopAgentProfile[], WorkshopAgentsError>;
    readonly getAgentProfile: (
      agentId: string,
      projectId: ProjectId | null,
    ) => Effect.Effect<WorkshopAgentProfile, WorkshopAgentsError>;
    readonly resolveAgentModelSelection: (
      agentId: string,
    ) => Effect.Effect<ModelSelection, WorkshopAgentsError>;
    readonly buildTurnContext: (
      agentId: string,
      projectId: ProjectId,
    ) => Effect.Effect<string, WorkshopAgentsError>;
    readonly recordOpenedSession: (input: {
      readonly projectId: ProjectId;
      readonly agentId: string;
      readonly threadId: ThreadId;
      readonly kind: WorkshopAgentSessionKind;
      readonly title: string;
      readonly summary: string;
      readonly status: WorkshopAgentSessionStatus;
      readonly worktreePath: string | null;
      readonly branch: string | null;
      readonly groupChatMessageId: string | null;
    }) => Effect.Effect<WorkshopAgentSessionRecord, WorkshopAgentsError>;
    readonly updateOpenedSession: (input: {
      readonly sessionId: string;
      readonly status?: WorkshopAgentSessionStatus;
      readonly summary?: string;
      readonly worktreePath?: string | null;
      readonly branch?: string | null;
    }) => Effect.Effect<void, WorkshopAgentsError>;
    readonly listProjectSessions: (
      projectId: ProjectId,
    ) => Effect.Effect<readonly WorkshopAgentSessionRecord[], WorkshopAgentsError>;
  }
>()("t3/workshop/WorkshopAgentsService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const orchestratorOption = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const catalog = yield* WorkshopAgentCatalog.WorkshopAgentCatalog;
  const policy = yield* WorkshopExecutionPolicy.WorkshopExecutionPolicy;
  const httpClientOption = yield* Effect.serviceOption(HttpClient.HttpClient);

  const validateProviderModel = Effect.fn("WorkshopAgentsService.validateProviderModel")(function* (
    providerInstanceId: ProviderInstanceId | null,
    model: string | null,
  ) {
    if (providerInstanceId === null && model === null) return;
    if (providerInstanceId === null || model === null || model.trim().length === 0) {
      return yield* invalidInput;
    }
    const available = yield* providers.getProviders;
    const matched = available.find(
      (candidate) => candidate.instanceId === providerInstanceId && candidate.enabled,
    );
    if (!matched) return yield* providerUnavailable;
    if (
      matched.models.length > 0 &&
      !matched.models.some((candidate) => candidate.slug === model)
    ) {
      return yield* providerUnavailable;
    }
  });

  const toSessionRecord = (row: SessionRow): WorkshopAgentSessionRecord => ({
    id: row.id,
    projectId: ProjectId.make(row.project_id),
    agentId: row.agent_id,
    agentName: row.agent_name,
    threadId: ThreadId.make(row.thread_id),
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    status: row.status,
    worktreePath: row.worktree_path,
    branch: row.branch,
    groupChatMessageId: row.group_chat_message_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  const listOpenedSessionsForAgent = Effect.fn("WorkshopAgentsService.listOpenedSessionsForAgent")(
    function* (agentId: string, projectId: ProjectId | null) {
      const scope = projectId ? sql`AND s.project_id = ${projectId}` : sql``;
      const rows = yield* sql<SessionRow>`
        SELECT s.id, s.project_id, s.agent_id, a.name AS agent_name, s.thread_id,
          s.kind, s.title, s.summary, s.status, s.worktree_path, s.branch,
          s.group_chat_message_id, s.created_at, s.updated_at
        FROM workshop_agent_sessions s
        JOIN workshop_agents a ON a.id = s.agent_id
        WHERE s.agent_id = ${agentId} ${scope}
        ORDER BY s.created_at DESC, s.rowid DESC
        LIMIT 30
      `.pipe(Effect.mapError(() => unavailable));
      return rows.map(toSessionRecord);
    },
  );

  const hydrateAgentProfile = Effect.fn("WorkshopAgentsService.hydrateAgentProfile")(function* (
    row: WorkshopAgentCatalog.WorkshopAgentRow,
    activeProjectId: ProjectId | null,
  ) {
    const [files, openedSessions, directThreadId] = yield* Effect.all([
      catalog.loadProfileFiles(row, activeProjectId),
      listOpenedSessionsForAgent(row.id, activeProjectId),
      activeProjectId !== null
        ? catalog.getDirectChatThreadId(row.id, activeProjectId)
        : Effect.succeed(row.tuning_thread_id ? ThreadId.make(row.tuning_thread_id) : null),
    ]);
    const actions = WorkshopAgentCatalog.parseAgentActions(row.actions_json, row.starter_key);
    const enabledMcpServers = WorkshopAgentCatalog.parseEnabledMcpServers(row.mcp_servers_json);
    const limits = WorkshopAgentCatalog.parseAgentLimits(row.limits_json);
    const usage = yield* policy.computeAgentUsageSummary({
      agentId: row.id,
      projectId: activeProjectId,
      openedSessions,
    });
    return {
      id: row.id,
      scope: row.scope,
      projectId: row.project_id ? ProjectId.make(row.project_id) : null,
      slug: row.slug,
      name: row.name,
      roleDescription: row.role_description,
      color: row.color,
      conversationStyle: row.conversation_style,
      isStarter: row.is_starter === 1,
      starterKey: row.starter_key,
      isActive: row.is_active === 1,
      providerInstanceId: row.provider_instance_id
        ? ProviderInstanceId.make(row.provider_instance_id)
        : null,
      model: row.model,
      modelOptionsJson: row.model_options_json,
      tuningThreadId: directThreadId,
      actions,
      enabledMcpServers,
      askBeforeActing: row.ask_before_acting,
      worktreePolicy: row.worktree_policy,
      limits,
      usage,
      soulMarkdown: files.soulMarkdown,
      userMarkdown: files.userMarkdown,
      memoryMarkdown: files.memoryMarkdown,
      skills: files.skills,
      openedSessions,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } satisfies WorkshopAgentProfile;
  });

  const listAgents = Effect.fn("WorkshopAgentsService.listAgents")(function* (
    projectId: ProjectId | null,
  ) {
    yield* catalog.ensureStarterAgents;
    const rows = yield* catalog.listAgentRows(projectId);
    return yield* Effect.forEach(rows, (row) => hydrateAgentProfile(row, projectId));
  }, mapToAgentsError);

  const getAgentProfile = Effect.fn("WorkshopAgentsService.getAgentProfile")(function* (
    agentId: string,
    projectId: ProjectId | null,
  ) {
    yield* catalog.ensureStarterAgents;
    const row = yield* catalog.loadAgentRow(agentId);
    if (row.scope === "project" && projectId !== null && row.project_id !== projectId) {
      return yield* unavailable;
    }
    return yield* hydrateAgentProfile(row, projectId);
  }, mapToAgentsError);

  const resolveAgentModelSelection = Effect.fn("WorkshopAgentsService.resolveAgentModelSelection")(
    function* (agentId: string) {
      yield* catalog.ensureStarterAgents;
      const row = yield* catalog.loadAgentRow(agentId);
      if (!row.provider_instance_id || !row.model) {
        return yield* modelUnassigned;
      }
      const instanceId = ProviderInstanceId.make(row.provider_instance_id);
      yield* validateProviderModel(instanceId, row.model);
      let options: ModelSelection["options"];
      if (row.model_options_json) {
        const parsed = yield* decodeModelOptions(row.model_options_json).pipe(Effect.option);
        if (Option.isSome(parsed)) {
          options = parsed.value;
        }
      }
      return {
        instanceId,
        model: row.model,
        ...(options ? { options } : {}),
      } satisfies ModelSelection;
    },
    mapToAgentsError,
  );

  const buildTurnContext = Effect.fn("WorkshopAgentsService.buildTurnContext")(function* (
    agentId: string,
    projectId: ProjectId,
  ) {
    yield* catalog.ensureStarterAgents;
    const row = yield* catalog.loadAgentRow(agentId);
    if (row.scope === "project" && row.project_id !== projectId) {
      return yield* unavailable;
    }
    return yield* catalog.buildTurnContextForRow(row, projectId);
  }, mapToAgentsError);

  const syncIdleDirectChatConfig = Effect.fn("WorkshopAgentsService.syncIdleDirectChatConfig")(
    function* (input: {
      readonly row: WorkshopAgentCatalog.WorkshopAgentRow;
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly modelSelection: ModelSelection;
    }) {
      if (Option.isNone(orchestratorOption)) return;
      const shell = yield* threadManagement
        .getThreadShell(input.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      // Idle-only follow_profile_config sync: never detach or mutate an active run.
      if (!shell || shell.archivedAt || shell.deletedAt || shell.activeRunId !== null) return;

      const actions = WorkshopAgentCatalog.parseAgentActions(
        input.row.actions_json,
        input.row.starter_key,
      );
      const enabledMcpServers = WorkshopAgentCatalog.parseEnabledMcpServers(
        input.row.mcp_servers_json,
      );
      const desiredRuntimeMode = yield* policy.resolveRuntimeModeForAgent({
        providerInstanceId: input.modelSelection.instanceId,
        askBeforeActing: input.row.ask_before_acting,
        starterKey: input.row.starter_key,
        actions,
      });
      const desiredToolOverrides = yield* policy.buildToolOverridesForAgent({
        projectId: input.projectId,
        enabledMcpServers,
        browserPreview: actions.browserPreview,
      });

      const orchestrator = orchestratorOption.value;
      if (!modelSelectionsMatch(shell.modelSelection, input.modelSelection)) {
        const commandId = CommandId.make(`workshop-sync-model:${yield* random.uuidV4()}`);
        const type = modelSelectionCommandType(shell.providerInstanceId, input.modelSelection);
        yield* orchestrator
          .dispatch({
            type,
            commandId,
            threadId: input.threadId,
            modelSelection: input.modelSelection,
          })
          .pipe(Effect.ignore);
      }

      if (shell.runtimeMode !== desiredRuntimeMode) {
        const commandId = CommandId.make(`workshop-sync-mode:${yield* random.uuidV4()}`);
        yield* orchestrator
          .dispatch({
            type: "thread.runtime-mode.set",
            commandId,
            threadId: input.threadId,
            runtimeMode: desiredRuntimeMode,
          })
          .pipe(Effect.ignore);
      }

      if (!threadToolOverridesEqual(shell.toolOverrides, desiredToolOverrides)) {
        const commandId = CommandId.make(`workshop-sync-tools:${yield* random.uuidV4()}`);
        yield* orchestrator
          .dispatch({
            type: "thread.tool-overrides.set",
            commandId,
            threadId: input.threadId,
            toolOverrides: desiredToolOverrides ?? {},
          })
          .pipe(Effect.ignore);
      }
    },
  );

  const recordOpenedSession = Effect.fn("WorkshopAgentsService.recordOpenedSession")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly agentId: string;
      readonly threadId: ThreadId;
      readonly kind: WorkshopAgentSessionKind;
      readonly title: string;
      readonly summary: string;
      readonly status: WorkshopAgentSessionStatus;
      readonly worktreePath: string | null;
      readonly branch: string | null;
      readonly groupChatMessageId: string | null;
    }) {
      const row = yield* catalog.loadAgentRow(input.agentId);
      const now = DateTime.formatIso(yield* DateTime.now);
      const id = `ws-sess-${(yield* random.uuidV4()).slice(0, 12)}`;
      yield* sql`
        INSERT INTO workshop_agent_sessions(
          id, project_id, agent_id, thread_id, kind, title, summary, status,
          worktree_path, branch, group_chat_message_id, created_at, updated_at
        )
        VALUES(
          ${id}, ${input.projectId}, ${input.agentId}, ${input.threadId}, ${input.kind},
          ${input.title.slice(0, 256)}, ${input.summary.slice(0, 2048)}, ${input.status},
          ${input.worktreePath}, ${input.branch}, ${input.groupChatMessageId}, ${now}, ${now}
        )
      `;
      return {
        id,
        projectId: input.projectId,
        agentId: input.agentId,
        agentName: row.name,
        threadId: input.threadId,
        kind: input.kind,
        title: input.title.slice(0, 256),
        summary: input.summary.slice(0, 2048),
        status: input.status,
        worktreePath: input.worktreePath,
        branch: input.branch,
        groupChatMessageId: input.groupChatMessageId,
        createdAt: now,
        updatedAt: now,
      } satisfies WorkshopAgentSessionRecord;
    },
    mapToAgentsError,
  );

  const updateOpenedSession = Effect.fn("WorkshopAgentsService.updateOpenedSession")(
    function* (input: {
      readonly sessionId: string;
      readonly status?: WorkshopAgentSessionStatus;
      readonly summary?: string;
      readonly worktreePath?: string | null;
      readonly branch?: string | null;
    }) {
      const [existing] = yield* sql<{
        readonly status: WorkshopAgentSessionStatus;
        readonly summary: string;
        readonly worktree_path: string | null;
        readonly branch: string | null;
      }>`
        SELECT status, summary, worktree_path, branch
        FROM workshop_agent_sessions
        WHERE id = ${input.sessionId}
      `;
      if (!existing) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE workshop_agent_sessions
        SET status = ${input.status ?? existing.status},
            summary = ${(input.summary ?? existing.summary).slice(0, 2048)},
            worktree_path = ${input.worktreePath === undefined ? existing.worktree_path : input.worktreePath},
            branch = ${input.branch === undefined ? existing.branch : input.branch},
            updated_at = ${now}
        WHERE id = ${input.sessionId}
      `;
    },
    mapToAgentsError,
  );

  const listProjectSessions = Effect.fn("WorkshopAgentsService.listProjectSessions")(function* (
    projectId: ProjectId,
  ) {
    const rows = yield* sql<SessionRow>`
      SELECT s.id, s.project_id, s.agent_id, a.name AS agent_name, s.thread_id,
        s.kind, s.title, s.summary, s.status, s.worktree_path, s.branch,
        s.group_chat_message_id, s.created_at, s.updated_at
      FROM workshop_agent_sessions s
      JOIN workshop_agents a ON a.id = s.agent_id
      WHERE s.project_id = ${projectId}
      ORDER BY s.created_at DESC, s.rowid DESC
      LIMIT 60
    `;
    return rows.map(toSessionRecord);
  }, mapToAgentsError);

  const launchDirectChatSession = Effect.fn("WorkshopAgentsService.launchDirectChatSession")(
    function* (input: {
      readonly agentId: string;
      readonly projectId: ProjectId;
      readonly startNew: boolean;
      readonly setupViaChat: boolean;
      readonly kind: "direct" | "tuning";
    }) {
      const row = yield* catalog.loadAgentRow(input.agentId);
      if (row.scope === "project" && row.project_id !== input.projectId) {
        return yield* unavailable;
      }
      const project = yield* projects
        .getById(input.projectId)
        .pipe(Effect.mapError(() => unavailable));
      if (Option.isNone(project)) return yield* unavailable;

      const modelSelection = yield* resolveAgentModelSelection(row.id);

      // Strictly scope reusable 1-on-1 chats by (agent_id, project_id) via workshop_direct_chats.
      if (!input.startNew) {
        const existingThreadId = yield* catalog.getDirectChatThreadId(row.id, input.projectId);
        if (existingThreadId !== null) {
          const shell = yield* threadManagement
            .getThreadShell(existingThreadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (shell && !shell.archivedAt && !shell.deletedAt) {
            yield* syncIdleDirectChatConfig({
              row,
              projectId: input.projectId,
              threadId: existingThreadId,
              modelSelection,
            });
            const agent = yield* hydrateAgentProfile(row, input.projectId);
            const agents = yield* listAgents(input.projectId);
            return emptyResult({
              agents,
              agent,
              tuningThreadId: existingThreadId,
              directThreadId: existingThreadId,
            });
          }
        }
      }

      const paths = yield* catalog.resolvePaths(row, input.projectId);
      const preamble = yield* catalog.buildTurnContextForRow(row, input.projectId);
      const actions = WorkshopAgentCatalog.parseAgentActions(row.actions_json, row.starter_key);
      const enabledMcpServers = WorkshopAgentCatalog.parseEnabledMcpServers(row.mcp_servers_json);
      const runtimeMode = yield* policy.resolveRuntimeModeForAgent({
        providerInstanceId: modelSelection.instanceId,
        askBeforeActing: row.ask_before_acting,
        starterKey: row.starter_key,
        actions,
      });
      const toolOverrides = yield* policy.buildToolOverridesForAgent({
        projectId: input.projectId,
        enabledMcpServers,
        browserPreview: actions.browserPreview,
      });

      const kickoffBlock = input.setupViaChat
        ? [
            "## Conversational Setup Kickoff (Task-First)",
            `You are setting up your profile as **${row.name}** in this project. If the user already gives you a concrete task, handle the task first; otherwise ask 2–3 brief, targeted questions to tailor your SOUL.md, USER.md, project MEMORY.md, and private skills.`,
            "When proposing updates to memory or skills, use `workshop_profile` (or edit only the profile paths below when explicitly asked).",
          ]
        : [
            "## 1-on-1 Direct Session",
            `You are chatting 1-on-1 with the user as **${row.name}**. The user may either assign you direct tasks in this project or ask you to refine your own profile files on disk:`,
          ];

      const now = DateTime.formatIso(yield* DateTime.now);
      const commandId = CommandId.make(`workshop-chat:${row.id}:${yield* random.uuidV4()}`);
      const messageId = MessageId.make(`workshop-chat-msg:${yield* random.uuidV4()}`);
      const launched = yield* threadLaunch
        .launch({
          commandId,
          projectId: input.projectId,
          title: `[${row.name}] 1-on-1 Chat`.slice(0, 120),
          titleRenamed: true,
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          ...(toolOverrides !== undefined ? { toolOverrides } : {}),
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId,
            text: [
              preamble,
              "",
              ...kickoffBlock,
              `- SOUL.md: \`${paths.soulPath}\``,
              `- USER.md: \`${paths.userPath}\``,
              `- MEMORY.md (project-scoped): \`${paths.memoryPath}\``,
              `- Skills directory: \`${paths.skillsDir}\` (each skill uses \`<slug>/SKILL.md\` with YAML frontmatter \`name\` and \`description\`)`,
              "",
              input.setupViaChat
                ? "Introduce yourself in one sentence and ask 2–3 crisp setup questions (or invite their first task)."
                : "Greet the user concisely and ask how you can help or how they want to tune your profile.",
            ].join("\n"),
            attachments: [],
          },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(() => unavailable));

      yield* catalog.setDirectChatThreadId(row.id, input.projectId, launched.threadId);
      if (row.scope === "project") {
        yield* sql`
          UPDATE workshop_agents
          SET tuning_thread_id = ${launched.threadId}, updated_at = ${now}
          WHERE id = ${row.id}
        `.pipe(Effect.mapError(() => unavailable));
      }

      yield* recordOpenedSession({
        projectId: input.projectId,
        agentId: row.id,
        threadId: launched.threadId,
        kind: input.kind,
        title: input.setupViaChat ? `Setup chat with ${row.name}` : `1-on-1 with ${row.name}`,
        summary: input.setupViaChat
          ? "Conversational setup session for tailoring SOUL.md, USER.md, memory, and skills."
          : "Direct 1-on-1 chat for tasks or refining SOUL.md, skills, and memory.",
        status: "running",
        worktreePath: null,
        branch: null,
        groupChatMessageId: null,
      });

      const updatedRow = yield* catalog.loadAgentRow(row.id);
      const agent = yield* hydrateAgentProfile(updatedRow, input.projectId);
      const agents = yield* listAgents(input.projectId);
      return emptyResult({
        agents,
        agent,
        tuningThreadId: launched.threadId,
        directThreadId: launched.threadId,
      });
    },
  );

  const handle = Effect.fn("WorkshopAgentsService.handle")(function* (
    request: WorkshopAgentsRequest,
  ) {
    yield* catalog.ensureStarterAgents;
    const { action } = request;
    const now = DateTime.formatIso(yield* DateTime.now);

    if (action.type === "list") {
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents });
    }

    if (action.type === "get") {
      const agent = yield* getAgentProfile(action.agentId, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({
        agents,
        agent,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "assignModelToUnassigned") {
      yield* validateProviderModel(action.providerInstanceId, action.model);
      if (action.projectId !== null) {
        yield* sql`
          UPDATE workshop_agents
          SET provider_instance_id = ${action.providerInstanceId},
              model = ${action.model},
              updated_at = ${now}
          WHERE (scope = 'user' OR project_id = ${action.projectId})
            AND (provider_instance_id IS NULL OR model IS NULL)
        `.pipe(Effect.mapError(() => unavailable));
      } else {
        yield* sql`
          UPDATE workshop_agents
          SET provider_instance_id = ${action.providerInstanceId},
              model = ${action.model},
              updated_at = ${now}
          WHERE scope = 'user'
            AND (provider_instance_id IS NULL OR model IS NULL)
        `.pipe(Effect.mapError(() => unavailable));
      }
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents });
    }

    if (action.type === "create") {
      if (action.scope === "user" && action.projectId !== null) return yield* invalidInput;
      if (action.scope === "project" && action.projectId === null) return yield* invalidInput;
      if (action.projectId !== null) {
        const project = yield* projects
          .getById(action.projectId)
          .pipe(Effect.mapError(() => unavailable));
        if (Option.isNone(project)) return yield* unavailable;
      }
      yield* validateProviderModel(action.providerInstanceId, action.model);

      const id = `agent-${(yield* random.uuidV4()).slice(0, 12)}`;
      const slug = slugifyAgentName(action.name);
      const color = action.color ?? "indigo";
      const conversationStyle = action.conversationStyle ?? "balanced";
      const actionsJson = yield* WorkshopAgentCatalog.encodeActionsJson(
        sanitizeAgentActions(action.actions, null),
      );
      const mcpServersJson =
        action.enabledMcpServers === undefined || action.enabledMcpServers === null
          ? null
          : yield* WorkshopAgentCatalog.encodeStringArrayJson(action.enabledMcpServers);
      const askBeforeActing = action.askBeforeActing ?? "smart";
      const worktreePolicy = action.worktreePolicy ?? "isolated";
      const limitsJson = yield* WorkshopAgentCatalog.encodeLimitsJson(
        WorkshopAgentCatalog.normalizeAgentLimits(action.limits),
      );

      yield* sql`
        INSERT INTO workshop_agents(
          id, scope, project_id, slug, name, role_description, color, conversation_style,
          is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
          tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
          ask_before_acting, worktree_policy, limits_json, created_at, updated_at
        )
        VALUES(
          ${id}, ${action.scope}, ${action.projectId}, ${slug}, ${action.name},
          ${action.roleDescription}, ${color}, ${conversationStyle},
          0, NULL, 1, ${action.providerInstanceId}, ${action.model}, NULL, NULL,
          '[]', ${actionsJson}, ${mcpServersJson}, ${askBeforeActing}, ${worktreePolicy},
          ${limitsJson}, ${now}, ${now}
        )
      `.pipe(Effect.mapError(() => unavailable));

      const row = yield* catalog.loadAgentRow(id);
      const paths = yield* catalog.resolvePaths(row, action.projectId);
      yield* catalog.writeMarkdownFile(
        paths.soulPath,
        action.soulMarkdown ?? `# ${action.name}\n\n${action.roleDescription}\n`,
      );
      if (action.userMarkdown !== undefined) {
        yield* catalog.writeMarkdownFile(paths.userPath, action.userMarkdown);
      }
      if (action.memoryMarkdown !== undefined) {
        yield* catalog.writeMarkdownFile(paths.memoryPath, action.memoryMarkdown);
      }

      const agent = yield* hydrateAgentProfile(row, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents, agent });
    }

    if (action.type === "update") {
      const row = yield* catalog.loadAgentRow(action.agentId);
      if (
        row.scope === "project" &&
        action.projectId !== null &&
        row.project_id !== action.projectId
      ) {
        return yield* unavailable;
      }
      const nextProvider =
        action.providerInstanceId === undefined
          ? row.provider_instance_id
            ? ProviderInstanceId.make(row.provider_instance_id)
            : null
          : action.providerInstanceId;
      const nextModel = action.model === undefined ? row.model : action.model;
      yield* validateProviderModel(nextProvider, nextModel);

      const nextName = action.name ?? row.name;
      const nextSlug = action.name ? slugifyAgentName(action.name, row.slug) : row.slug;
      const nextRole = action.roleDescription ?? row.role_description;
      const nextColor = action.color ?? row.color;
      const nextStyle = action.conversationStyle ?? row.conversation_style;
      const nextActive = action.isActive === undefined ? row.is_active : action.isActive ? 1 : 0;
      const nextOptions =
        action.modelOptionsJson === undefined ? row.model_options_json : action.modelOptionsJson;
      const nextActionsJson =
        action.actions === undefined
          ? row.actions_json
          : yield* WorkshopAgentCatalog.encodeActionsJson(
              sanitizeAgentActions(action.actions, row.starter_key),
            );
      const nextMcpJson =
        action.enabledMcpServers === undefined
          ? row.mcp_servers_json
          : action.enabledMcpServers === null
            ? null
            : yield* WorkshopAgentCatalog.encodeStringArrayJson(action.enabledMcpServers);
      const nextAsk = action.askBeforeActing ?? row.ask_before_acting;
      const nextWorktree = action.worktreePolicy ?? row.worktree_policy;
      const nextLimitsJson =
        action.limits === undefined
          ? row.limits_json
          : yield* WorkshopAgentCatalog.encodeLimitsJson(
              WorkshopAgentCatalog.normalizeAgentLimits(action.limits),
            );

      yield* sql`
        UPDATE workshop_agents
        SET slug = ${nextSlug},
            name = ${nextName},
            role_description = ${nextRole},
            color = ${nextColor},
            conversation_style = ${nextStyle},
            is_active = ${nextActive},
            provider_instance_id = ${nextProvider},
            model = ${nextModel},
            model_options_json = ${nextOptions},
            actions_json = ${nextActionsJson},
            mcp_servers_json = ${nextMcpJson},
            ask_before_acting = ${nextAsk},
            worktree_policy = ${nextWorktree},
            limits_json = ${nextLimitsJson},
            updated_at = ${now}
        WHERE id = ${row.id}
      `.pipe(Effect.mapError(() => unavailable));

      const paths = yield* catalog.resolvePaths(row, action.projectId);
      if (action.soulMarkdown !== undefined) {
        yield* catalog.writeMarkdownFile(paths.soulPath, action.soulMarkdown);
      }
      if (action.userMarkdown !== undefined) {
        yield* catalog.writeMarkdownFile(paths.userPath, action.userMarkdown);
      }
      if (action.memoryMarkdown !== undefined) {
        yield* catalog.writeMarkdownFile(paths.memoryPath, action.memoryMarkdown);
      }

      const updated = yield* catalog.loadAgentRow(row.id);

      // Idle-only follow_profile_config sync for existing 1-on-1 direct chats.
      if (updated.provider_instance_id && updated.model) {
        const resolvedSelectionOption = yield* resolveAgentModelSelection(updated.id).pipe(
          Effect.option,
        );
        if (Option.isSome(resolvedSelectionOption)) {
          const directChats = yield* catalog.listDirectChatThreadIdsForAgent(
            updated.id,
            action.projectId,
          );
          yield* Effect.forEach(directChats, (dc) =>
            syncIdleDirectChatConfig({
              row: updated,
              projectId: dc.projectId,
              threadId: dc.threadId,
              modelSelection: resolvedSelectionOption.value,
            }),
          );
        }
      }

      const agent = yield* hydrateAgentProfile(updated, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({
        agents,
        agent,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "delete") {
      const row = yield* catalog.loadAgentRow(action.agentId);
      if (row.is_starter === 1) return yield* cannotDeleteStarter;
      const paths = yield* catalog.resolvePaths(row, null);
      yield* sql`DELETE FROM workshop_agents WHERE id = ${row.id}`.pipe(
        Effect.mapError(() => unavailable),
      );
      yield* fs.remove(paths.agentDir, { recursive: true, force: true }).pipe(Effect.ignore);
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agents = yield* listAgents(scopeProjectId);
      return emptyResult({ agents });
    }

    if (action.type === "clone") {
      if (action.scope === "user" && action.projectId !== null) return yield* invalidInput;
      if (action.scope === "project" && action.projectId === null) return yield* invalidInput;
      const sourceRow = yield* catalog.loadAgentRow(action.sourceAgentId);
      const sourceProfile = yield* hydrateAgentProfile(
        sourceRow,
        action.projectId ?? (sourceRow.project_id ? ProjectId.make(sourceRow.project_id) : null),
      );
      const id = `agent-${(yield* random.uuidV4()).slice(0, 12)}`;
      const nextName = action.name ?? `${sourceProfile.name} Copy`;
      const slug = slugifyAgentName(nextName);
      const clonedActionsJson = yield* WorkshopAgentCatalog.encodeActionsJson(
        sourceProfile.actions,
      );
      const clonedLimitsJson = yield* WorkshopAgentCatalog.encodeLimitsJson(sourceProfile.limits);
      yield* sql`
        INSERT INTO workshop_agents(
          id, scope, project_id, slug, name, role_description, color, conversation_style,
          is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
          tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
          ask_before_acting, worktree_policy, limits_json, created_at, updated_at
        )
        VALUES(
          ${id}, ${action.scope}, ${action.projectId}, ${slug}, ${nextName},
          ${sourceProfile.roleDescription}, ${sourceProfile.color}, ${sourceProfile.conversationStyle},
          0, NULL, 1, ${sourceProfile.providerInstanceId}, ${sourceProfile.model},
          ${sourceProfile.modelOptionsJson}, NULL, ${sourceRow.disabled_skills_json},
          ${clonedActionsJson}, ${sourceRow.mcp_servers_json},
          ${sourceProfile.askBeforeActing}, ${sourceProfile.worktreePolicy},
          ${clonedLimitsJson}, ${now}, ${now}
        )
      `.pipe(Effect.mapError(() => unavailable));

      const clonedRow = yield* catalog.loadAgentRow(id);
      const clonedPaths = yield* catalog.resolvePaths(clonedRow, action.projectId);
      yield* catalog.writeMarkdownFile(clonedPaths.soulPath, sourceProfile.soulMarkdown);
      if (sourceProfile.userMarkdown) {
        yield* catalog.writeMarkdownFile(clonedPaths.userPath, sourceProfile.userMarkdown);
      }
      for (const skill of sourceProfile.skills) {
        const content = yield* catalog.readFileIfExists(skill.filePath);
        yield* catalog.writeMarkdownFile(
          yield* catalog.assertContained(path.join(clonedPaths.skillsDir, skill.slug, "SKILL.md")),
          content,
        );
      }
      const agent = yield* hydrateAgentProfile(clonedRow, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents, agent });
    }

    if (action.type === "readSkill") {
      if (!isSafeIdentifier(action.slug)) return yield* invalidInput;
      const row = yield* catalog.loadAgentRow(action.agentId);
      const paths = yield* catalog.resolvePaths(row, null);
      const skillFile = yield* catalog.assertContained(
        path.join(paths.skillsDir, action.slug, "SKILL.md"),
      );
      const exists = yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return yield* unavailable;
      const content = yield* catalog.readFileIfExists(skillFile);
      const parsed = parseSkillFrontmatter(content, action.slug);
      const disabled = WorkshopAgentCatalog.parseDisabledSkills(row.disabled_skills_json);
      const skill: WorkshopAgentSkill = {
        slug: action.slug,
        name: parsed.name,
        description: parsed.description,
        filePath: skillFile,
        enabled: !disabled.has(action.slug),
        content,
      };
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agent = yield* hydrateAgentProfile(row, scopeProjectId);
      return emptyResult({
        agent,
        skill,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "saveSkill") {
      const row = yield* catalog.loadAgentRow(action.agentId);
      const { filePath } = yield* catalog.writeSkillFile({
        agentId: row.id,
        slug: action.slug,
        content: action.content,
      });
      const parsed = parseSkillFrontmatter(action.content, action.slug);
      const disabled = WorkshopAgentCatalog.parseDisabledSkills(row.disabled_skills_json);
      const skill: WorkshopAgentSkill = {
        slug: action.slug,
        name: parsed.name,
        description: parsed.description,
        filePath,
        enabled: !disabled.has(action.slug),
        content: action.content,
      };
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agent = yield* hydrateAgentProfile(row, scopeProjectId);
      const agents = yield* listAgents(scopeProjectId);
      return emptyResult({
        agents,
        agent,
        skill,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "toggleSkill") {
      const row = yield* catalog.loadAgentRow(action.agentId);
      const disabled = WorkshopAgentCatalog.parseDisabledSkills(row.disabled_skills_json);
      if (action.enabled) {
        disabled.delete(action.slug);
      } else {
        disabled.add(action.slug);
      }
      const nextDisabledJson = yield* WorkshopAgentCatalog.encodeStringArrayJson(
        [...disabled].toSorted(),
      );
      yield* sql`
        UPDATE workshop_agents
        SET disabled_skills_json = ${nextDisabledJson}, updated_at = ${now}
        WHERE id = ${row.id}
      `.pipe(Effect.mapError(() => unavailable));
      const updated = yield* catalog.loadAgentRow(row.id);
      const scopeProjectId =
        action.projectId ?? (row.project_id ? ProjectId.make(row.project_id) : null);
      const agent = yield* hydrateAgentProfile(updated, scopeProjectId);
      const agents = yield* listAgents(scopeProjectId);
      return emptyResult({
        agents,
        agent,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "deleteSkill") {
      if (!isSafeIdentifier(action.slug)) return yield* invalidInput;
      const row = yield* catalog.loadAgentRow(action.agentId);
      const paths = yield* catalog.resolvePaths(row, null);
      const skillDir = yield* catalog.assertContained(path.join(paths.skillsDir, action.slug));
      yield* fs.remove(skillDir, { recursive: true, force: true }).pipe(Effect.ignore);
      const disabled = WorkshopAgentCatalog.parseDisabledSkills(row.disabled_skills_json);
      if (disabled.delete(action.slug)) {
        const nextDisabledJson = yield* WorkshopAgentCatalog.encodeStringArrayJson(
          [...disabled].toSorted(),
        );
        yield* sql`
          UPDATE workshop_agents
          SET disabled_skills_json = ${nextDisabledJson}, updated_at = ${now}
          WHERE id = ${row.id}
        `.pipe(Effect.mapError(() => unavailable));
      }
      const updated = yield* catalog.loadAgentRow(row.id);
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agent = yield* hydrateAgentProfile(updated, scopeProjectId);
      const agents = yield* listAgents(scopeProjectId);
      return emptyResult({
        agents,
        agent,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "openDirectChat") {
      return yield* launchDirectChatSession({
        agentId: action.agentId,
        projectId: action.projectId,
        startNew: action.startNew === true || action.setupViaChat === true,
        setupViaChat: action.setupViaChat === true,
        kind: "direct",
      });
    }

    if (action.type === "openTuningSession") {
      return yield* launchDirectChatSession({
        agentId: action.agentId,
        projectId: action.projectId,
        startNew: false,
        setupViaChat: false,
        kind: "tuning",
      });
    }

    if (action.type === "previewImport") {
      if (action.source.kind === "localPath") {
        const importPreview = yield* previewLocalPathImport(fs, path, action.source.path);
        return emptyResult({ importPreview });
      }
      if (action.source.kind === "githubUrl") {
        const importPreview = yield* previewGitHubImport(httpClientOption, action.source.url);
        return emptyResult({ importPreview });
      }
      const importPreview = previewFromFiles({
        label: action.source.label,
        sourceKind: "uploadedFiles",
        sourceSummary: action.source.label,
        files: action.source.files,
      });
      if (!importPreview) {
        return yield* new WorkshopAgentsError({ reason: "importFailed" });
      }
      return emptyResult({ importPreview });
    }

    if (action.type === "confirmImport") {
      if (action.scope === "user" && action.projectId !== null) return yield* invalidInput;
      if (action.scope === "project" && action.projectId === null) return yield* invalidInput;
      if (action.projectId !== null) {
        const project = yield* projects
          .getById(action.projectId)
          .pipe(Effect.mapError(() => unavailable));
        if (Option.isNone(project)) return yield* unavailable;
      }
      yield* validateProviderModel(action.providerInstanceId, action.model);

      const { preview } = action;
      const id = `agent-${(yield* random.uuidV4()).slice(0, 12)}`;
      const slug = slugifyAgentName(preview.name);
      const actionsJson = yield* WorkshopAgentCatalog.encodeActionsJson(
        sanitizeAgentActions(preview.actions, null),
      );
      const limitsJson = yield* WorkshopAgentCatalog.encodeLimitsJson(
        WorkshopAgentCatalog.normalizeAgentLimits(preview.limits),
      );

      yield* sql`
        INSERT INTO workshop_agents(
          id, scope, project_id, slug, name, role_description, color, conversation_style,
          is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
          tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
          ask_before_acting, worktree_policy, limits_json, created_at, updated_at
        )
        VALUES(
          ${id}, ${action.scope}, ${action.projectId}, ${slug}, ${preview.name},
          ${preview.roleDescription}, ${preview.color}, ${preview.conversationStyle},
          0, NULL, 1, ${action.providerInstanceId}, ${action.model}, NULL, NULL,
          '[]', ${actionsJson}, NULL, ${preview.askBeforeActing}, ${preview.worktreePolicy},
          ${limitsJson}, ${now}, ${now}
        )
      `.pipe(Effect.mapError(() => unavailable));

      const row = yield* catalog.loadAgentRow(id);
      const paths = yield* catalog.resolvePaths(row, action.projectId);
      yield* catalog.writeMarkdownFile(paths.soulPath, preview.soulMarkdown);
      if (preview.userMarkdown) {
        yield* catalog.writeMarkdownFile(paths.userPath, preview.userMarkdown);
      }
      for (const skill of preview.skills) {
        const safeSlug = slugifyAgentName(skill.slug, "skill");
        if (!isSafeIdentifier(safeSlug)) continue;
        yield* catalog.writeMarkdownFile(
          yield* catalog.assertContained(path.join(paths.skillsDir, safeSlug, "SKILL.md")),
          skill.content,
        );
      }

      const agent = yield* hydrateAgentProfile(row, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents, agent });
    }

    if (action.type === "exportAgent") {
      const row = yield* catalog.loadAgentRow(action.agentId);
      if (
        row.scope === "project" &&
        action.projectId !== null &&
        row.project_id !== action.projectId
      ) {
        return yield* unavailable;
      }
      const profile = yield* hydrateAgentProfile(row, action.projectId);
      const skills = yield* Effect.forEach(profile.skills, (skill) =>
        catalog.readFileIfExists(skill.filePath).pipe(
          Effect.map((content) => ({
            slug: skill.slug,
            name: skill.name,
            description: skill.description,
            content,
          })),
        ),
      );
      const exportedBundle = buildAgentExportBundle({
        profile,
        skills,
        exportedAt: now,
      });
      return emptyResult({ agent: profile, exportedBundle });
    }

    return yield* unavailable;
  }, mapToAgentsError);

  return WorkshopAgentsService.of({
    ensureStarterAgents: catalog.ensureStarterAgents,
    handle,
    listAgents,
    getAgentProfile,
    resolveAgentModelSelection,
    buildTurnContext,
    recordOpenedSession,
    updateOpenedSession,
    listProjectSessions,
  });
});

export const layer = Layer.effect(WorkshopAgentsService, make).pipe(
  Layer.provide(Layer.mergeAll(WorkshopAgentCatalog.layer, WorkshopExecutionPolicy.layer)),
);
