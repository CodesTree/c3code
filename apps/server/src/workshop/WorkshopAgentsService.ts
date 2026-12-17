import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkshopAgentsError,
  type ModelSelection,
  type WorkshopAgentProfile,
  type WorkshopAgentScope,
  type WorkshopAgentSessionKind,
  type WorkshopAgentSessionRecord,
  type WorkshopAgentSessionStatus,
  type WorkshopAgentSkill,
  type WorkshopAgentSkillIndex,
  type WorkshopAgentsRequest,
  type WorkshopAgentsResult,
  type WorkshopStarterAgentKey,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  STARTER_AGENTS,
  buildAgentContextPreamble,
  isSafeIdentifier,
  parseSkillFrontmatter,
  slugifyAgentName,
} from "./starterAgents.ts";

interface AgentRow {
  readonly id: string;
  readonly scope: WorkshopAgentScope;
  readonly project_id: string | null;
  readonly slug: string;
  readonly name: string;
  readonly role_description: string;
  readonly is_starter: number;
  readonly starter_key: WorkshopStarterAgentKey | null;
  readonly is_active: number;
  readonly provider_instance_id: string | null;
  readonly model: string | null;
  readonly model_options_json: string | null;
  readonly tuning_thread_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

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
  const config = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;

  const agentsRootDir = path.resolve(config.stateDir, "workshop", "agents");

  const assertContained = (candidate: string) => {
    const resolved = path.resolve(candidate);
    const rel = path.relative(agentsRootDir, resolved);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      return Effect.fail(invalidInput);
    }
    return Effect.succeed(resolved);
  };

  const agentDirFor = (row: Pick<AgentRow, "id" | "scope" | "project_id">) => {
    if (!isSafeIdentifier(row.id)) return Effect.fail(invalidInput);
    if (row.scope === "project") {
      if (!row.project_id || !isSafeIdentifier(row.project_id)) return Effect.fail(invalidInput);
      return assertContained(path.join(agentsRootDir, "projects", row.project_id, row.id));
    }
    return assertContained(path.join(agentsRootDir, "user", row.id));
  };

  // User-wide agents keep per-project memory isolated under each project's directory.
  const memoryPathFor = (
    row: Pick<AgentRow, "id" | "scope" | "project_id">,
    activeProjectId: ProjectId | null,
    agentDir: string,
  ) => {
    if (row.scope === "user" && activeProjectId !== null) {
      if (!isSafeIdentifier(activeProjectId)) return Effect.fail(invalidInput);
      return assertContained(
        path.join(agentsRootDir, "projects", activeProjectId, "memory", `${row.id}.md`),
      );
    }
    return assertContained(path.join(agentDir, "MEMORY.md"));
  };

  const readFileIfExists = Effect.fn("WorkshopAgentsService.readFileIfExists")(function* (
    filePath: string,
  ) {
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return "";
    return yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  });

  const writeMarkdownFile = Effect.fn("WorkshopAgentsService.writeMarkdownFile")(
    function* (filePath: string, content: string) {
      yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
      yield* fs.writeFileString(filePath, content);
    },
    Effect.mapError(() => unavailable),
  );

  const listSkillIndexes = Effect.fn("WorkshopAgentsService.listSkillIndexes")(function* (
    agentDir: string,
  ) {
    const skillsDir = yield* assertContained(path.join(agentDir, "skills"));
    const exists = yield* fs.exists(skillsDir).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [] as WorkshopAgentSkillIndex[];
    const entries = yield* fs
      .readDirectory(skillsDir)
      .pipe(Effect.orElseSucceed(() => [] as string[]));
    const indexes: WorkshopAgentSkillIndex[] = [];
    for (const slug of entries.toSorted()) {
      if (!isSafeIdentifier(slug)) continue;
      const skillFile = yield* assertContained(path.join(skillsDir, slug, "SKILL.md"));
      const fileExists = yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false));
      if (!fileExists) continue;
      const raw = yield* readFileIfExists(skillFile);
      const parsed = parseSkillFrontmatter(raw, slug);
      indexes.push({
        slug,
        name: parsed.name,
        description: parsed.description,
        filePath: skillFile,
      });
    }
    return indexes;
  });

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
        ORDER BY s.created_at DESC
        LIMIT 30
      `.pipe(Effect.mapError(() => unavailable));
      return rows.map(toSessionRecord);
    },
  );

  const hydrateAgentProfile = Effect.fn("WorkshopAgentsService.hydrateAgentProfile")(function* (
    row: AgentRow,
    activeProjectId: ProjectId | null,
  ) {
    const agentDir = yield* agentDirFor(row);
    const soulPath = yield* assertContained(path.join(agentDir, "SOUL.md"));
    const userPath = yield* assertContained(path.join(agentDir, "USER.md"));
    const memoryPath = yield* memoryPathFor(row, activeProjectId, agentDir);
    const [soulMarkdown, userMarkdown, memoryMarkdown, skills, openedSessions] = yield* Effect.all([
      readFileIfExists(soulPath),
      readFileIfExists(userPath),
      readFileIfExists(memoryPath),
      listSkillIndexes(agentDir),
      listOpenedSessionsForAgent(row.id, activeProjectId),
    ]);
    return {
      id: row.id,
      scope: row.scope,
      projectId: row.project_id ? ProjectId.make(row.project_id) : null,
      slug: row.slug,
      name: row.name,
      roleDescription: row.role_description,
      isStarter: row.is_starter === 1,
      starterKey: row.starter_key,
      isActive: row.is_active === 1,
      providerInstanceId: row.provider_instance_id
        ? ProviderInstanceId.make(row.provider_instance_id)
        : null,
      model: row.model,
      modelOptionsJson: row.model_options_json,
      tuningThreadId: row.tuning_thread_id ? ThreadId.make(row.tuning_thread_id) : null,
      soulMarkdown,
      userMarkdown,
      memoryMarkdown,
      skills,
      openedSessions,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } satisfies WorkshopAgentProfile;
  });

  const loadAgentRow = Effect.fn("WorkshopAgentsService.loadAgentRow")(function* (agentId: string) {
    const [row] = yield* sql<AgentRow>`
      SELECT id, scope, project_id, slug, name, role_description, is_starter, starter_key,
        is_active, provider_instance_id, model, model_options_json, tuning_thread_id,
        created_at, updated_at
      FROM workshop_agents
      WHERE id = ${agentId}
    `.pipe(Effect.mapError(() => unavailable));
    if (!row) return yield* unavailable;
    return row;
  });

  const ensureStarterAgents = Effect.fn("WorkshopAgentsService.ensureStarterAgents")(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const starter of STARTER_AGENTS) {
      const [existing] = yield* sql<{ readonly id: string }>`
          SELECT id FROM workshop_agents WHERE starter_key = ${starter.starterKey}
        `;
      if (!existing) {
        yield* sql`
            INSERT OR IGNORE INTO workshop_agents(
              id, scope, project_id, slug, name, role_description, is_starter, starter_key,
              is_active, provider_instance_id, model, model_options_json, tuning_thread_id,
              created_at, updated_at
            )
            VALUES(
              ${starter.id}, 'user', NULL, ${starter.slug}, ${starter.name},
              ${starter.roleDescription}, 1, ${starter.starterKey}, 1,
              NULL, NULL, NULL, NULL, ${now}, ${now}
            )
          `;
      }
      const agentId = existing?.id ?? starter.id;
      const agentDir = yield* assertContained(path.join(agentsRootDir, "user", agentId));
      const soulPath = yield* assertContained(path.join(agentDir, "SOUL.md"));
      const soulExists = yield* fs.exists(soulPath).pipe(Effect.orElseSucceed(() => false));
      if (!soulExists) {
        yield* writeMarkdownFile(soulPath, starter.soulMarkdown);
      }
    }
  }, mapToAgentsError);

  const listAgents = Effect.fn("WorkshopAgentsService.listAgents")(function* (
    projectId: ProjectId | null,
  ) {
    yield* ensureStarterAgents();
    const rows = projectId
      ? yield* sql<AgentRow>`
            SELECT id, scope, project_id, slug, name, role_description, is_starter, starter_key,
              is_active, provider_instance_id, model, model_options_json, tuning_thread_id,
              created_at, updated_at
            FROM workshop_agents
            WHERE scope = 'user' OR project_id = ${projectId}
            ORDER BY is_starter DESC, scope ASC, name ASC
          `
      : yield* sql<AgentRow>`
            SELECT id, scope, project_id, slug, name, role_description, is_starter, starter_key,
              is_active, provider_instance_id, model, model_options_json, tuning_thread_id,
              created_at, updated_at
            FROM workshop_agents
            WHERE scope = 'user'
            ORDER BY is_starter DESC, name ASC
          `;
    return yield* Effect.forEach(rows, (row) => hydrateAgentProfile(row, projectId));
  }, mapToAgentsError);

  const getAgentProfile = Effect.fn("WorkshopAgentsService.getAgentProfile")(function* (
    agentId: string,
    projectId: ProjectId | null,
  ) {
    yield* ensureStarterAgents();
    const row = yield* loadAgentRow(agentId);
    if (row.scope === "project" && projectId !== null && row.project_id !== projectId) {
      return yield* unavailable;
    }
    return yield* hydrateAgentProfile(row, projectId);
  }, mapToAgentsError);

  const resolveAgentModelSelection = Effect.fn("WorkshopAgentsService.resolveAgentModelSelection")(
    function* (agentId: string) {
      yield* ensureStarterAgents();
      const row = yield* loadAgentRow(agentId);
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
    const profile = yield* getAgentProfile(agentId, projectId);
    return buildAgentContextPreamble({
      agentName: profile.name,
      soulMarkdown: profile.soulMarkdown,
      userMarkdown: profile.userMarkdown,
      memoryMarkdown: profile.memoryMarkdown,
      skills: profile.skills,
    });
  }, mapToAgentsError);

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
      const row = yield* loadAgentRow(input.agentId);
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
        ORDER BY s.created_at DESC
        LIMIT 60
      `;
    return rows.map(toSessionRecord);
  }, mapToAgentsError);

  const handle = Effect.fn("WorkshopAgentsService.handle")(function* (
    request: WorkshopAgentsRequest,
  ) {
    yield* ensureStarterAgents();
    const { action } = request;
    const now = DateTime.formatIso(yield* DateTime.now);

    if (action.type === "list") {
      const agents = yield* listAgents(action.projectId);
      return {
        agents,
        agent: null,
        skill: null,
        tuningThreadId: null,
      } satisfies WorkshopAgentsResult;
    }

    if (action.type === "get") {
      const agent = yield* getAgentProfile(action.agentId, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return {
        agents,
        agent,
        skill: null,
        tuningThreadId: agent.tuningThreadId,
      } satisfies WorkshopAgentsResult;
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
      yield* sql`
        INSERT INTO workshop_agents(
          id, scope, project_id, slug, name, role_description, is_starter, starter_key,
          is_active, provider_instance_id, model, model_options_json, tuning_thread_id,
          created_at, updated_at
        )
        VALUES(
          ${id}, ${action.scope}, ${action.projectId}, ${slug}, ${action.name},
          ${action.roleDescription}, 0, NULL, 1,
          ${action.providerInstanceId}, ${action.model}, NULL, NULL, ${now}, ${now}
        )
      `.pipe(Effect.mapError(() => unavailable));

      const row = yield* loadAgentRow(id);
      const agentDir = yield* agentDirFor(row);
      yield* writeMarkdownFile(
        yield* assertContained(path.join(agentDir, "SOUL.md")),
        action.soulMarkdown ?? `# ${action.name}\n\n${action.roleDescription}\n`,
      );
      if (action.userMarkdown !== undefined) {
        yield* writeMarkdownFile(
          yield* assertContained(path.join(agentDir, "USER.md")),
          action.userMarkdown,
        );
      }
      if (action.memoryMarkdown !== undefined) {
        const memoryPath = yield* memoryPathFor(row, action.projectId, agentDir);
        yield* writeMarkdownFile(memoryPath, action.memoryMarkdown);
      }

      const agent = yield* hydrateAgentProfile(row, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return { agents, agent, skill: null, tuningThreadId: null } satisfies WorkshopAgentsResult;
    }

    if (action.type === "update") {
      const row = yield* loadAgentRow(action.agentId);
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
      const nextActive = action.isActive === undefined ? row.is_active : action.isActive ? 1 : 0;
      const nextOptions =
        action.modelOptionsJson === undefined ? row.model_options_json : action.modelOptionsJson;

      yield* sql`
        UPDATE workshop_agents
        SET slug = ${nextSlug},
            name = ${nextName},
            role_description = ${nextRole},
            is_active = ${nextActive},
            provider_instance_id = ${nextProvider},
            model = ${nextModel},
            model_options_json = ${nextOptions},
            updated_at = ${now}
        WHERE id = ${row.id}
      `.pipe(Effect.mapError(() => unavailable));

      const agentDir = yield* agentDirFor(row);
      if (action.soulMarkdown !== undefined) {
        yield* writeMarkdownFile(
          yield* assertContained(path.join(agentDir, "SOUL.md")),
          action.soulMarkdown,
        );
      }
      if (action.userMarkdown !== undefined) {
        yield* writeMarkdownFile(
          yield* assertContained(path.join(agentDir, "USER.md")),
          action.userMarkdown,
        );
      }
      if (action.memoryMarkdown !== undefined) {
        const memoryPath = yield* memoryPathFor(row, action.projectId, agentDir);
        yield* writeMarkdownFile(memoryPath, action.memoryMarkdown);
      }

      const updated = yield* loadAgentRow(row.id);
      const agent = yield* hydrateAgentProfile(updated, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return {
        agents,
        agent,
        skill: null,
        tuningThreadId: agent.tuningThreadId,
      } satisfies WorkshopAgentsResult;
    }

    if (action.type === "delete") {
      const row = yield* loadAgentRow(action.agentId);
      if (row.is_starter === 1) return yield* cannotDeleteStarter;
      const agentDir = yield* agentDirFor(row);
      yield* sql`DELETE FROM workshop_agents WHERE id = ${row.id}`.pipe(
        Effect.mapError(() => unavailable),
      );
      yield* fs.remove(agentDir, { recursive: true, force: true }).pipe(Effect.ignore);
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agents = yield* listAgents(scopeProjectId);
      return {
        agents,
        agent: null,
        skill: null,
        tuningThreadId: null,
      } satisfies WorkshopAgentsResult;
    }

    if (action.type === "clone") {
      if (action.scope === "user" && action.projectId !== null) return yield* invalidInput;
      if (action.scope === "project" && action.projectId === null) return yield* invalidInput;
      const sourceRow = yield* loadAgentRow(action.sourceAgentId);
      const sourceProfile = yield* hydrateAgentProfile(
        sourceRow,
        action.projectId ?? (sourceRow.project_id ? ProjectId.make(sourceRow.project_id) : null),
      );
      const id = `agent-${(yield* random.uuidV4()).slice(0, 12)}`;
      const nextName = action.name ?? `${sourceProfile.name} Copy`;
      const slug = slugifyAgentName(nextName);
      yield* sql`
        INSERT INTO workshop_agents(
          id, scope, project_id, slug, name, role_description, is_starter, starter_key,
          is_active, provider_instance_id, model, model_options_json, tuning_thread_id,
          created_at, updated_at
        )
        VALUES(
          ${id}, ${action.scope}, ${action.projectId}, ${slug}, ${nextName},
          ${sourceProfile.roleDescription}, 0, NULL, 1,
          ${sourceProfile.providerInstanceId}, ${sourceProfile.model},
          ${sourceProfile.modelOptionsJson}, NULL, ${now}, ${now}
        )
      `.pipe(Effect.mapError(() => unavailable));

      const clonedRow = yield* loadAgentRow(id);
      const clonedDir = yield* agentDirFor(clonedRow);
      yield* writeMarkdownFile(
        yield* assertContained(path.join(clonedDir, "SOUL.md")),
        sourceProfile.soulMarkdown,
      );
      if (sourceProfile.userMarkdown) {
        yield* writeMarkdownFile(
          yield* assertContained(path.join(clonedDir, "USER.md")),
          sourceProfile.userMarkdown,
        );
      }
      for (const skill of sourceProfile.skills) {
        const content = yield* readFileIfExists(skill.filePath);
        yield* writeMarkdownFile(
          yield* assertContained(path.join(clonedDir, "skills", skill.slug, "SKILL.md")),
          content,
        );
      }
      const agent = yield* hydrateAgentProfile(clonedRow, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return { agents, agent, skill: null, tuningThreadId: null } satisfies WorkshopAgentsResult;
    }

    if (action.type === "readSkill") {
      const row = yield* loadAgentRow(action.agentId);
      const agentDir = yield* agentDirFor(row);
      const skillFile = yield* assertContained(
        path.join(agentDir, "skills", action.slug, "SKILL.md"),
      );
      const exists = yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return yield* unavailable;
      const content = yield* readFileIfExists(skillFile);
      const parsed = parseSkillFrontmatter(content, action.slug);
      const skill: WorkshopAgentSkill = {
        slug: action.slug,
        name: parsed.name,
        description: parsed.description,
        filePath: skillFile,
        content,
      };
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agent = yield* hydrateAgentProfile(row, scopeProjectId);
      return {
        agents: [],
        agent,
        skill,
        tuningThreadId: agent.tuningThreadId,
      } satisfies WorkshopAgentsResult;
    }

    if (action.type === "saveSkill") {
      const row = yield* loadAgentRow(action.agentId);
      const agentDir = yield* agentDirFor(row);
      const skillFile = yield* assertContained(
        path.join(agentDir, "skills", action.slug, "SKILL.md"),
      );
      yield* writeMarkdownFile(skillFile, action.content);
      const parsed = parseSkillFrontmatter(action.content, action.slug);
      const skill: WorkshopAgentSkill = {
        slug: action.slug,
        name: parsed.name,
        description: parsed.description,
        filePath: skillFile,
        content: action.content,
      };
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agent = yield* hydrateAgentProfile(row, scopeProjectId);
      const agents = yield* listAgents(scopeProjectId);
      return {
        agents,
        agent,
        skill,
        tuningThreadId: agent.tuningThreadId,
      } satisfies WorkshopAgentsResult;
    }

    if (action.type === "deleteSkill") {
      const row = yield* loadAgentRow(action.agentId);
      const agentDir = yield* agentDirFor(row);
      const skillDir = yield* assertContained(path.join(agentDir, "skills", action.slug));
      yield* fs.remove(skillDir, { recursive: true, force: true }).pipe(Effect.ignore);
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const agent = yield* hydrateAgentProfile(row, scopeProjectId);
      const agents = yield* listAgents(scopeProjectId);
      return {
        agents,
        agent,
        skill: null,
        tuningThreadId: agent.tuningThreadId,
      } satisfies WorkshopAgentsResult;
    }

    if (action.type === "openTuningSession") {
      const row = yield* loadAgentRow(action.agentId);
      if (row.scope === "project" && row.project_id !== action.projectId) {
        return yield* unavailable;
      }
      const project = yield* projects
        .getById(action.projectId)
        .pipe(Effect.mapError(() => unavailable));
      if (Option.isNone(project)) return yield* unavailable;

      const modelSelection = yield* resolveAgentModelSelection(row.id);

      if (row.tuning_thread_id) {
        const existingThreadId = ThreadId.make(row.tuning_thread_id);
        const shell = yield* threadManagement
          .getThreadShell(existingThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell && !shell.archivedAt && !shell.deletedAt) {
          const agent = yield* hydrateAgentProfile(row, action.projectId);
          const agents = yield* listAgents(action.projectId);
          return {
            agents,
            agent,
            skill: null,
            tuningThreadId: existingThreadId,
          } satisfies WorkshopAgentsResult;
        }
      }

      const agentDir = yield* agentDirFor(row);
      const soulPath = yield* assertContained(path.join(agentDir, "SOUL.md"));
      const userPath = yield* assertContained(path.join(agentDir, "USER.md"));
      const memoryPath = yield* memoryPathFor(row, action.projectId, agentDir);
      const skillsDir = yield* assertContained(path.join(agentDir, "skills"));
      const preamble = yield* buildTurnContext(row.id, action.projectId);

      const commandId = CommandId.make(`workshop-tune:${row.id}:${yield* random.uuidV4()}`);
      const messageId = MessageId.make(`workshop-tune-msg:${yield* random.uuidV4()}`);
      const launched = yield* threadLaunch
        .launch({
          commandId,
          projectId: action.projectId,
          title: `[Tune Agent] ${row.name}`.slice(0, 120),
          titleRenamed: true,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId,
            text: [
              preamble,
              "",
              "## Personal Agent Tuning Session",
              `You are collaborating with the user to refine the agent profile **${row.name}**.`,
              `Profile files on disk:`,
              `- SOUL.md: \`${soulPath}\``,
              `- USER.md: \`${userPath}\``,
              `- MEMORY.md (scoped): \`${memoryPath}\``,
              `- Skills directory: \`${skillsDir}\` (each skill uses \`<slug>/SKILL.md\` with YAML frontmatter \`name\` and \`description\`)`,
              "",
              "Greet the user concisely and ask how they want to tune your persona, skills, or memory.",
            ].join("\n"),
            attachments: [],
          },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(() => unavailable));

      yield* sql`
        UPDATE workshop_agents
        SET tuning_thread_id = ${launched.threadId}, updated_at = ${now}
        WHERE id = ${row.id}
      `.pipe(Effect.mapError(() => unavailable));

      yield* recordOpenedSession({
        projectId: action.projectId,
        agentId: row.id,
        threadId: launched.threadId,
        kind: "tuning",
        title: `Personal tuning: ${row.name}`,
        summary: "Dedicated tuning thread for refining SOUL.md, SKILL.md, and memory.",
        status: "running",
        worktreePath: null,
        branch: null,
        groupChatMessageId: null,
      });

      const updatedRow = yield* loadAgentRow(row.id);
      const agent = yield* hydrateAgentProfile(updatedRow, action.projectId);
      const agents = yield* listAgents(action.projectId);
      return {
        agents,
        agent,
        skill: null,
        tuningThreadId: launched.threadId,
      } satisfies WorkshopAgentsResult;
    }

    return yield* invalidInput;
  }, mapToAgentsError);

  return WorkshopAgentsService.of({
    ensureStarterAgents: ensureStarterAgents(),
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

export const layer = Layer.effect(WorkshopAgentsService, make);
