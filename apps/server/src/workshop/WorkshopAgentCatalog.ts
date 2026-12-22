import {
  NonNegativeInt,
  ProjectId,
  ThreadId,
  WorkshopAgentActions,
  WorkshopAgentLimits,
  WorkshopAgentsError,
  type WorkshopAgentAskPolicy,
  type WorkshopAgentColor,
  type WorkshopAgentConversationStyle,
  type WorkshopAgentScope,
  type WorkshopAgentSkillIndex,
  type WorkshopAgentWorktreePolicy,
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
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import {
  EMPTY_AGENT_LIMITS,
  STARTER_AGENTS,
  buildAgentContextPreamble,
  defaultAgentActions,
  isSafeIdentifier,
  parseSkillFrontmatter,
  sanitizeAgentActions,
} from "./starterAgents.ts";

export const MAX_MEMORY_MD_CHARS = 2_200;
export const MAX_USER_MD_CHARS = 1_375;

export interface WorkshopAgentRow {
  readonly id: string;
  readonly scope: WorkshopAgentScope;
  readonly project_id: string | null;
  readonly slug: string;
  readonly name: string;
  readonly role_description: string;
  readonly color: WorkshopAgentColor;
  readonly conversation_style: WorkshopAgentConversationStyle;
  readonly is_starter: number;
  readonly starter_key: WorkshopStarterAgentKey | null;
  readonly is_active: number;
  readonly provider_instance_id: string | null;
  readonly model: string | null;
  readonly model_options_json: string | null;
  readonly tuning_thread_id: string | null;
  readonly disabled_skills_json: string;
  readonly actions_json: string;
  readonly mcp_servers_json: string | null;
  readonly ask_before_acting: WorkshopAgentAskPolicy;
  readonly worktree_policy: WorkshopAgentWorktreePolicy;
  readonly limits_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

const StringArrayJson = Schema.fromJsonString(Schema.Array(Schema.String));
const AgentActionsJson = Schema.fromJsonString(WorkshopAgentActions);
const AgentLimitsJson = Schema.fromJsonString(WorkshopAgentLimits);
const decodeStringArray = Schema.decodeUnknownOption(StringArrayJson);
export const encodeStringArrayJson = Schema.encodeEffect(StringArrayJson);
export const encodeActionsJson = Schema.encodeEffect(AgentActionsJson);
export const encodeLimitsJson = Schema.encodeEffect(AgentLimitsJson);

const decodePartialActions = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      fileEdits: Schema.optional(Schema.Boolean),
      shellCommands: Schema.optional(Schema.Boolean),
      webSearch: Schema.optional(Schema.Boolean),
      browserPreview: Schema.optional(Schema.Boolean),
      gitLocalCommit: Schema.optional(Schema.Boolean),
      subagentSpawn: Schema.optional(Schema.Boolean),
    }),
  ),
);

const decodePartialLimits = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      maxSpendUsd: Schema.optional(Schema.NullOr(Schema.Number)),
      maxTokens: Schema.optional(Schema.NullOr(NonNegativeInt)),
      maxRetries: Schema.optional(Schema.NullOr(NonNegativeInt)),
      maxTurns: Schema.optional(Schema.NullOr(NonNegativeInt)),
    }),
  ),
);

export function parseDisabledSkills(raw: string): Set<string> {
  const decoded = decodeStringArray(raw);
  return new Set(Option.isSome(decoded) ? decoded.value : []);
}

export function parseEnabledMcpServers(raw: string | null): readonly string[] | null {
  if (raw === null) return null;
  const decoded = decodeStringArray(raw);
  return Option.isSome(decoded) ? decoded.value : null;
}

export function parseAgentActions(
  raw: string,
  starterKey: WorkshopStarterAgentKey | null,
): WorkshopAgentActions {
  const decoded = decodePartialActions(raw);
  return sanitizeAgentActions(Option.isSome(decoded) ? decoded.value : null, starterKey);
}

export function parseAgentLimits(raw: string): WorkshopAgentLimits {
  const decoded = decodePartialLimits(raw);
  if (Option.isNone(decoded)) return EMPTY_AGENT_LIMITS;
  return {
    maxSpendUsd: decoded.value.maxSpendUsd ?? null,
    maxTokens: decoded.value.maxTokens ?? null,
    maxRetries: decoded.value.maxRetries ?? null,
    maxTurns: decoded.value.maxTurns ?? null,
  };
}

export function normalizeAgentLimits(limits: WorkshopAgentLimits | undefined): WorkshopAgentLimits {
  if (!limits) return EMPTY_AGENT_LIMITS;
  return {
    maxSpendUsd:
      limits.maxSpendUsd !== null && Number.isFinite(limits.maxSpendUsd) && limits.maxSpendUsd >= 0
        ? limits.maxSpendUsd
        : null,
    maxTokens: limits.maxTokens,
    maxRetries: limits.maxRetries,
    maxTurns: limits.maxTurns,
  };
}

const isAgentsError = Schema.is(WorkshopAgentsError);
const unavailable = new WorkshopAgentsError({ reason: "unavailable" });
const invalidInput = new WorkshopAgentsError({ reason: "invalidInput" });
const mapToAgentsError = Effect.mapError((error: unknown) =>
  isAgentsError(error) ? error : unavailable,
);

export interface WorkshopAgentProfileFiles {
  readonly agentDir: string;
  readonly soulPath: string;
  readonly userPath: string;
  readonly memoryPath: string;
  readonly skillsDir: string;
  readonly soulMarkdown: string;
  readonly userMarkdown: string;
  readonly memoryMarkdown: string;
  readonly skills: readonly WorkshopAgentSkillIndex[];
}

/**
 * Orchestration-free deep module owning Workshop agent profile storage,
 * path-guarded Markdown/skill files, per-(agent, project) direct-chat lookup,
 * and context preamble assembly.
 */
export class WorkshopAgentCatalog extends Context.Service<
  WorkshopAgentCatalog,
  {
    readonly ensureStarterAgents: Effect.Effect<void, WorkshopAgentsError>;
    readonly loadAgentRow: (
      agentId: string,
    ) => Effect.Effect<WorkshopAgentRow, WorkshopAgentsError>;
    readonly listAgentRows: (
      projectId: ProjectId | null,
      options?: { readonly activeOnly?: boolean },
    ) => Effect.Effect<readonly WorkshopAgentRow[], WorkshopAgentsError>;
    readonly resolvePaths: (
      row: Pick<WorkshopAgentRow, "id" | "scope" | "project_id">,
      activeProjectId: ProjectId | null,
    ) => Effect.Effect<
      {
        readonly agentDir: string;
        readonly soulPath: string;
        readonly userPath: string;
        readonly memoryPath: string;
        readonly skillsDir: string;
      },
      WorkshopAgentsError
    >;
    readonly assertContained: (candidate: string) => Effect.Effect<string, WorkshopAgentsError>;
    readonly readFileIfExists: (filePath: string) => Effect.Effect<string>;
    readonly writeMarkdownFile: (
      filePath: string,
      content: string,
    ) => Effect.Effect<void, WorkshopAgentsError>;
    readonly loadProfileFiles: (
      row: WorkshopAgentRow,
      activeProjectId: ProjectId | null,
    ) => Effect.Effect<WorkshopAgentProfileFiles, WorkshopAgentsError>;
    readonly buildTurnContextForRow: (
      row: WorkshopAgentRow,
      projectId: ProjectId,
    ) => Effect.Effect<string, WorkshopAgentsError>;
    readonly getDirectChatThreadId: (
      agentId: string,
      projectId: ProjectId,
    ) => Effect.Effect<ThreadId | null, WorkshopAgentsError>;
    readonly setDirectChatThreadId: (
      agentId: string,
      projectId: ProjectId,
      threadId: ThreadId,
    ) => Effect.Effect<void, WorkshopAgentsError>;
    readonly listDirectChatThreadIdsForAgent: (
      agentId: string,
      projectId: ProjectId | null,
    ) => Effect.Effect<readonly { readonly projectId: ProjectId; readonly threadId: ThreadId }[]>;
    readonly appendMemoryEntry: (input: {
      readonly agentId: string;
      readonly projectId: ProjectId;
      readonly target: "memory" | "user";
      readonly entry: string;
    }) => Effect.Effect<
      { readonly content: string; readonly truncated: boolean },
      WorkshopAgentsError
    >;
    readonly writeSkillFile: (input: {
      readonly agentId: string;
      readonly slug: string;
      readonly content: string;
    }) => Effect.Effect<{ readonly filePath: string }, WorkshopAgentsError>;
  }
>()("t3/workshop/WorkshopAgentCatalog") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;

  const agentsRootDir = path.resolve(config.stateDir, "workshop", "agents");

  const assertContained = (candidate: string) => {
    const resolved = path.resolve(candidate);
    const rel = path.relative(agentsRootDir, resolved);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      return Effect.fail(invalidInput);
    }
    return Effect.succeed(resolved);
  };

  const agentDirFor = (row: Pick<WorkshopAgentRow, "id" | "scope" | "project_id">) => {
    if (!isSafeIdentifier(row.id)) return Effect.fail(invalidInput);
    if (row.scope === "project") {
      if (!row.project_id || !isSafeIdentifier(row.project_id)) return Effect.fail(invalidInput);
      return assertContained(path.join(agentsRootDir, "projects", row.project_id, row.id));
    }
    return assertContained(path.join(agentsRootDir, "user", row.id));
  };

  const memoryPathFor = (
    row: Pick<WorkshopAgentRow, "id" | "scope" | "project_id">,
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

  const resolvePaths = Effect.fn("WorkshopAgentCatalog.resolvePaths")(function* (
    row: Pick<WorkshopAgentRow, "id" | "scope" | "project_id">,
    activeProjectId: ProjectId | null,
  ) {
    const agentDir = yield* agentDirFor(row);
    const soulPath = yield* assertContained(path.join(agentDir, "SOUL.md"));
    const userPath = yield* assertContained(path.join(agentDir, "USER.md"));
    const memoryPath = yield* memoryPathFor(row, activeProjectId, agentDir);
    const skillsDir = yield* assertContained(path.join(agentDir, "skills"));
    return { agentDir, soulPath, userPath, memoryPath, skillsDir };
  });

  const readFileIfExists = Effect.fn("WorkshopAgentCatalog.readFileIfExists")(function* (
    filePath: string,
  ) {
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return "";
    return yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  });

  const writeMarkdownFile = Effect.fn("WorkshopAgentCatalog.writeMarkdownFile")(
    function* (filePath: string, content: string) {
      yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
      yield* fs.writeFileString(filePath, content);
    },
    Effect.mapError(() => unavailable),
  );

  const listSkillIndexes = Effect.fn("WorkshopAgentCatalog.listSkillIndexes")(function* (
    skillsDir: string,
    disabledSlugs: ReadonlySet<string>,
  ) {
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
        enabled: !disabledSlugs.has(slug),
      });
    }
    return indexes;
  });

  const loadAgentRow = Effect.fn("WorkshopAgentCatalog.loadAgentRow")(function* (agentId: string) {
    const [row] = yield* sql<WorkshopAgentRow>`
      SELECT id, scope, project_id, slug, name, role_description, color, conversation_style,
        is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
        tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
        ask_before_acting, worktree_policy, limits_json, created_at, updated_at
      FROM workshop_agents
      WHERE id = ${agentId}
    `.pipe(Effect.mapError(() => unavailable));
    if (!row) return yield* unavailable;
    return row;
  });

  const listAgentRows = Effect.fn("WorkshopAgentCatalog.listAgentRows")(function* (
    projectId: ProjectId | null,
    options?: { readonly activeOnly?: boolean },
  ) {
    const activeClause = options?.activeOnly ? sql`AND is_active = 1` : sql``;
    return projectId
      ? yield* sql<WorkshopAgentRow>`
          SELECT id, scope, project_id, slug, name, role_description, color, conversation_style,
            is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
            tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
            ask_before_acting, worktree_policy, limits_json, created_at, updated_at
          FROM workshop_agents
          WHERE (scope = 'user' OR project_id = ${projectId}) ${activeClause}
          ORDER BY is_starter DESC, scope ASC, name ASC
        `
      : yield* sql<WorkshopAgentRow>`
          SELECT id, scope, project_id, slug, name, role_description, color, conversation_style,
            is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
            tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
            ask_before_acting, worktree_policy, limits_json, created_at, updated_at
          FROM workshop_agents
          WHERE scope = 'user' ${activeClause}
          ORDER BY is_starter DESC, name ASC
        `;
  }, mapToAgentsError);

  const ensureStarterAgents = Effect.fn("WorkshopAgentCatalog.ensureStarterAgents")(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const starter of STARTER_AGENTS) {
      const [existing] = yield* sql<{ readonly id: string; readonly actions_json: string }>`
        SELECT id, actions_json FROM workshop_agents WHERE starter_key = ${starter.starterKey}
      `;
      const defaultActionsJson = yield* encodeActionsJson(defaultAgentActions(starter.starterKey));
      if (!existing) {
        yield* sql`
          INSERT OR IGNORE INTO workshop_agents(
            id, scope, project_id, slug, name, role_description, color, conversation_style,
            is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
            tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
            ask_before_acting, worktree_policy, limits_json, created_at, updated_at
          )
          VALUES(
            ${starter.id}, 'user', NULL, ${starter.slug}, ${starter.name},
            ${starter.roleDescription}, ${starter.color}, ${starter.conversationStyle},
            1, ${starter.starterKey}, 1, NULL, NULL, NULL, NULL,
            '[]', ${defaultActionsJson}, NULL, 'smart', 'isolated', '{}', ${now}, ${now}
          )
        `;
      } else if (existing.actions_json === "{}") {
        yield* sql`
          UPDATE workshop_agents
          SET color = ${starter.color},
              conversation_style = ${starter.conversationStyle},
              actions_json = ${defaultActionsJson}
          WHERE id = ${existing.id}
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

  const loadProfileFiles = Effect.fn("WorkshopAgentCatalog.loadProfileFiles")(function* (
    row: WorkshopAgentRow,
    activeProjectId: ProjectId | null,
  ) {
    const paths = yield* resolvePaths(row, activeProjectId);
    const disabledSlugs = parseDisabledSkills(row.disabled_skills_json);
    const [soulMarkdown, userMarkdown, memoryMarkdown, skills] = yield* Effect.all([
      readFileIfExists(paths.soulPath),
      readFileIfExists(paths.userPath),
      readFileIfExists(paths.memoryPath),
      listSkillIndexes(paths.skillsDir, disabledSlugs),
    ]);
    return {
      ...paths,
      soulMarkdown,
      userMarkdown,
      memoryMarkdown,
      skills,
    } satisfies WorkshopAgentProfileFiles;
  });

  const buildTurnContextForRow = Effect.fn("WorkshopAgentCatalog.buildTurnContextForRow")(
    function* (row: WorkshopAgentRow, projectId: ProjectId) {
      const files = yield* loadProfileFiles(row, projectId);
      return buildAgentContextPreamble({
        agentName: row.name,
        conversationStyle: row.conversation_style,
        actions: parseAgentActions(row.actions_json, row.starter_key),
        enabledMcpServers: parseEnabledMcpServers(row.mcp_servers_json),
        askBeforeActing: row.ask_before_acting,
        worktreePolicy: row.worktree_policy,
        soulMarkdown: files.soulMarkdown,
        userMarkdown: files.userMarkdown,
        memoryMarkdown: files.memoryMarkdown,
        skills: files.skills,
      });
    },
    mapToAgentsError,
  );

  const getDirectChatThreadId = Effect.fn("WorkshopAgentCatalog.getDirectChatThreadId")(function* (
    agentId: string,
    projectId: ProjectId,
  ) {
    const [row] = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id
      FROM workshop_direct_chats
      WHERE agent_id = ${agentId} AND project_id = ${projectId}
      LIMIT 1
    `.pipe(Effect.orElseSucceed(() => []));
    return row ? ThreadId.make(row.thread_id) : null;
  }, mapToAgentsError);

  const setDirectChatThreadId = Effect.fn("WorkshopAgentCatalog.setDirectChatThreadId")(function* (
    agentId: string,
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO workshop_direct_chats(agent_id, project_id, thread_id, created_at, updated_at)
      VALUES(${agentId}, ${projectId}, ${threadId}, ${now}, ${now})
      ON CONFLICT(agent_id, project_id) DO UPDATE SET
        thread_id = excluded.thread_id,
        updated_at = excluded.updated_at
    `;
  }, mapToAgentsError);

  const listDirectChatThreadIdsForAgent = Effect.fn(
    "WorkshopAgentCatalog.listDirectChatThreadIdsForAgent",
  )(function* (agentId: string, projectId: ProjectId | null) {
    const rows = yield* (
      projectId !== null
        ? sql<{ readonly project_id: string; readonly thread_id: string }>`
            SELECT project_id, thread_id
            FROM workshop_direct_chats
            WHERE agent_id = ${agentId} AND project_id = ${projectId}
          `
        : sql<{ readonly project_id: string; readonly thread_id: string }>`
            SELECT project_id, thread_id
            FROM workshop_direct_chats
            WHERE agent_id = ${agentId}
          `
    ).pipe(Effect.orElseSucceed(() => []));
    return rows.map((row) => ({
      projectId: ProjectId.make(row.project_id),
      threadId: ThreadId.make(row.thread_id),
    }));
  });

  const appendMemoryEntry = Effect.fn("WorkshopAgentCatalog.appendMemoryEntry")(function* (input: {
    readonly agentId: string;
    readonly projectId: ProjectId;
    readonly target: "memory" | "user";
    readonly entry: string;
  }) {
    const trimmed = input.entry.trim();
    if (!trimmed) return yield* invalidInput;
    const row = yield* loadAgentRow(input.agentId);
    if (row.scope === "project" && row.project_id !== input.projectId) {
      return yield* unavailable;
    }
    const paths = yield* resolvePaths(row, input.projectId);
    const targetPath = input.target === "user" ? paths.userPath : paths.memoryPath;
    const maxChars = input.target === "user" ? MAX_USER_MD_CHARS : MAX_MEMORY_MD_CHARS;
    const existing = (yield* readFileIfExists(targetPath)).trimEnd();
    const bullet = trimmed.startsWith("- ") ? trimmed : `- ${trimmed}`;
    const combined = existing ? `${existing}\n${bullet}\n` : `${bullet}\n`;
    const truncated = combined.length > maxChars;
    let finalContent = combined;
    if (truncated) {
      // Drop oldest lines from the front so the newly appended entry is preserved.
      const lines = combined.split("\n");
      while (lines.length > 1 && lines.join("\n").length > maxChars) {
        lines.shift();
      }
      const joined = lines.join("\n");
      finalContent = joined.length > maxChars ? joined.slice(joined.length - maxChars) : joined;
    }
    yield* writeMarkdownFile(targetPath, finalContent);
    return { content: finalContent, truncated };
  }, mapToAgentsError);

  const writeSkillFile = Effect.fn("WorkshopAgentCatalog.writeSkillFile")(function* (input: {
    readonly agentId: string;
    readonly slug: string;
    readonly content: string;
  }) {
    if (!isSafeIdentifier(input.slug)) return yield* invalidInput;
    const row = yield* loadAgentRow(input.agentId);
    const paths = yield* resolvePaths(row, row.project_id ? ProjectId.make(row.project_id) : null);
    const skillFile = yield* assertContained(path.join(paths.skillsDir, input.slug, "SKILL.md"));
    yield* writeMarkdownFile(skillFile, input.content);
    return { filePath: skillFile };
  }, mapToAgentsError);

  return WorkshopAgentCatalog.of({
    ensureStarterAgents: ensureStarterAgents(),
    loadAgentRow,
    listAgentRows,
    resolvePaths,
    assertContained,
    readFileIfExists,
    writeMarkdownFile,
    loadProfileFiles,
    buildTurnContextForRow,
    getDirectChatThreadId,
    setDirectChatThreadId,
    listDirectChatThreadIdsForAgent,
    appendMemoryEntry,
    writeSkillFile,
  });
});

export const layer = Layer.effect(WorkshopAgentCatalog, make);
