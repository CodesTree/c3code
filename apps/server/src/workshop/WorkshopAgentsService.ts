import {
  CommandId,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  UsageDay,
  WorkshopAgentActions,
  WorkshopAgentLimits,
  WorkshopAgentsError,
  type ModelSelection,
  type UsageBucket,
  type WorkshopAgentAskPolicy,
  type WorkshopAgentColor,
  type WorkshopAgentConversationStyle,
  type WorkshopAgentProfile,
  type WorkshopAgentScope,
  type WorkshopAgentSessionKind,
  type WorkshopAgentSessionRecord,
  type WorkshopAgentSessionStatus,
  type WorkshopAgentSkill,
  type WorkshopAgentSkillIndex,
  type WorkshopAgentUsageSummary,
  type WorkshopAgentWorktreePolicy,
  type WorkshopAgentsRequest,
  type WorkshopAgentsResult,
  type WorkshopStarterAgentKey,
} from "@t3tools/contracts";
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
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageService from "../usage/UsageService.ts";
import {
  buildAgentExportBundle,
  previewFromFiles,
  previewGitHubImport,
  previewLocalPathImport,
} from "./agentImportExport.ts";
import {
  EMPTY_AGENT_LIMITS,
  STARTER_AGENTS,
  buildAgentContextPreamble,
  defaultAgentActions,
  isSafeIdentifier,
  parseSkillFrontmatter,
  sanitizeAgentActions,
  slugifyAgentName,
} from "./starterAgents.ts";

interface AgentRow {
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
const StringArrayJson = Schema.fromJsonString(Schema.Array(Schema.String));
const AgentActionsJson = Schema.fromJsonString(WorkshopAgentActions);
const AgentLimitsJson = Schema.fromJsonString(WorkshopAgentLimits);
const decodeStringArray = Schema.decodeUnknownOption(StringArrayJson);
const encodeStringArrayJson = Schema.encodeEffect(StringArrayJson);
const encodeActionsJson = Schema.encodeEffect(AgentActionsJson);
const encodeLimitsJson = Schema.encodeEffect(AgentLimitsJson);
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

const unavailable = new WorkshopAgentsError({ reason: "unavailable" });
const mapToAgentsError = Effect.mapError((error: unknown) =>
  isAgentsError(error) ? error : unavailable,
);
const invalidInput = new WorkshopAgentsError({ reason: "invalidInput" });
const modelUnassigned = new WorkshopAgentsError({ reason: "agentModelUnassigned" });
const providerUnavailable = new WorkshopAgentsError({ reason: "providerUnavailable" });
const cannotDeleteStarter = new WorkshopAgentsError({ reason: "cannotDeleteStarter" });

function parseDisabledSkills(raw: string): Set<string> {
  const decoded = decodeStringArray(raw);
  return new Set(Option.isSome(decoded) ? decoded.value : []);
}

function parseEnabledMcpServers(raw: string | null): readonly string[] | null {
  if (raw === null) return null;
  const decoded = decodeStringArray(raw);
  return Option.isSome(decoded) ? decoded.value : null;
}

function parseActions(
  raw: string,
  starterKey: WorkshopStarterAgentKey | null,
): WorkshopAgentActions {
  const decoded = decodePartialActions(raw);
  return sanitizeAgentActions(Option.isSome(decoded) ? decoded.value : null, starterKey);
}

function parseLimits(raw: string): WorkshopAgentLimits {
  const decoded = decodePartialLimits(raw);
  if (Option.isNone(decoded)) return EMPTY_AGENT_LIMITS;
  return {
    maxSpendUsd: decoded.value.maxSpendUsd ?? null,
    maxTokens: decoded.value.maxTokens ?? null,
    maxRetries: decoded.value.maxRetries ?? null,
    maxTurns: decoded.value.maxTurns ?? null,
  };
}

function normalizeLimits(limits: WorkshopAgentLimits | undefined): WorkshopAgentLimits {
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

function formatUsageDay(dt: DateTime.Utc): UsageDay {
  return UsageDay.make(DateTime.formatIsoDateUtc(dt));
}

function buildAgentUsageSummary(
  model: string | null,
  openedSessions: readonly WorkshopAgentSessionRecord[],
  usageBuckets: readonly UsageBucket[] | null,
): WorkshopAgentUsageSummary {
  const directSessionCount = openedSessions.filter(
    (session) => session.kind === "direct" || session.kind === "tuning",
  ).length;
  const factorySessionCount = openedSessions.length - directSessionCount;

  if (!model || !usageBuckets || usageBuckets.length === 0) {
    return {
      sessionCount: NonNegativeInt.make(openedSessions.length),
      directSessionCount: NonNegativeInt.make(directSessionCount),
      factorySessionCount: NonNegativeInt.make(factorySessionCount),
      measuredCostUsd: 0,
      estimatedCostUsd: 0,
      totalInputTokens: NonNegativeInt.make(0),
      totalOutputTokens: NonNegativeInt.make(0),
      pricingStatus: "unavailable",
    };
  }

  const normalizedModel = model.trim().toLowerCase();
  let measuredCostUsd = 0;
  let estimatedCostUsd = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  for (const bucket of usageBuckets) {
    if (bucket.model.trim().toLowerCase() !== normalizedModel) continue;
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
  }

  const pricingStatus =
    measuredCostUsd > 0 && estimatedCostUsd === 0
      ? "measured"
      : estimatedCostUsd > 0 || measuredCostUsd > 0
        ? "estimated"
        : "unavailable";

  return {
    sessionCount: NonNegativeInt.make(openedSessions.length),
    directSessionCount: NonNegativeInt.make(directSessionCount),
    factorySessionCount: NonNegativeInt.make(factorySessionCount),
    measuredCostUsd: Math.round(measuredCostUsd * 10_000) / 10_000,
    estimatedCostUsd: Math.round(estimatedCostUsd * 10_000) / 10_000,
    totalInputTokens: NonNegativeInt.make(Math.max(0, Math.round(totalInputTokens))),
    totalOutputTokens: NonNegativeInt.make(Math.max(0, Math.round(totalOutputTokens))),
    pricingStatus,
  };
}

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
  const usageServiceOption = yield* Effect.serviceOption(UsageService.UsageService);
  const httpClientOption = yield* Effect.serviceOption(HttpClient.HttpClient);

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

  const readUsageBuckets = Effect.fn("WorkshopAgentsService.readUsageBuckets")(function* () {
    if (Option.isNone(usageServiceOption)) return null;
    const nowUtc = yield* DateTime.now;
    const sinceUtc = DateTime.subtract(nowUtc, { days: 30 });
    const summary = yield* usageServiceOption.value
      .readSummary({
        sinceDay: formatUsageDay(sinceUtc),
        untilDay: formatUsageDay(nowUtc),
        timeZone: "UTC",
        provisional: true,
        maxStaleMs: 60_000,
      })
      .pipe(Effect.option);
    return Option.isSome(summary) ? summary.value.buckets : null;
  });

  const listSkillIndexes = Effect.fn("WorkshopAgentsService.listSkillIndexes")(function* (
    agentDir: string,
    disabledSlugs: ReadonlySet<string>,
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
        enabled: !disabledSlugs.has(slug),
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
        ORDER BY s.created_at DESC, s.rowid DESC
        LIMIT 30
      `.pipe(Effect.mapError(() => unavailable));
      return rows.map(toSessionRecord);
    },
  );

  const hydrateAgentProfile = Effect.fn("WorkshopAgentsService.hydrateAgentProfile")(function* (
    row: AgentRow,
    activeProjectId: ProjectId | null,
    usageBuckets: readonly UsageBucket[] | null,
  ) {
    const agentDir = yield* agentDirFor(row);
    const soulPath = yield* assertContained(path.join(agentDir, "SOUL.md"));
    const userPath = yield* assertContained(path.join(agentDir, "USER.md"));
    const memoryPath = yield* memoryPathFor(row, activeProjectId, agentDir);
    const disabledSlugs = parseDisabledSkills(row.disabled_skills_json);
    const [soulMarkdown, userMarkdown, memoryMarkdown, skills, openedSessions] = yield* Effect.all([
      readFileIfExists(soulPath),
      readFileIfExists(userPath),
      readFileIfExists(memoryPath),
      listSkillIndexes(agentDir, disabledSlugs),
      listOpenedSessionsForAgent(row.id, activeProjectId),
    ]);
    const actions = parseActions(row.actions_json, row.starter_key);
    const enabledMcpServers = parseEnabledMcpServers(row.mcp_servers_json);
    const limits = parseLimits(row.limits_json);
    const usage = buildAgentUsageSummary(row.model, openedSessions, usageBuckets);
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
      tuningThreadId: row.tuning_thread_id ? ThreadId.make(row.tuning_thread_id) : null,
      actions,
      enabledMcpServers,
      askBeforeActing: row.ask_before_acting,
      worktreePolicy: row.worktree_policy,
      limits,
      usage,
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

  const ensureStarterAgents = Effect.fn("WorkshopAgentsService.ensureStarterAgents")(function* () {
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
        // Backfill distinct starter colors, styles, and action defaults for databases upgraded from 148.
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

  const listAgents = Effect.fn("WorkshopAgentsService.listAgents")(function* (
    projectId: ProjectId | null,
  ) {
    yield* ensureStarterAgents();
    const rows = projectId
      ? yield* sql<AgentRow>`
            SELECT id, scope, project_id, slug, name, role_description, color, conversation_style,
              is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
              tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
              ask_before_acting, worktree_policy, limits_json, created_at, updated_at
            FROM workshop_agents
            WHERE scope = 'user' OR project_id = ${projectId}
            ORDER BY is_starter DESC, scope ASC, name ASC
          `
      : yield* sql<AgentRow>`
            SELECT id, scope, project_id, slug, name, role_description, color, conversation_style,
              is_starter, starter_key, is_active, provider_instance_id, model, model_options_json,
              tuning_thread_id, disabled_skills_json, actions_json, mcp_servers_json,
              ask_before_acting, worktree_policy, limits_json, created_at, updated_at
            FROM workshop_agents
            WHERE scope = 'user'
            ORDER BY is_starter DESC, name ASC
          `;
    const usageBuckets = yield* readUsageBuckets();
    return yield* Effect.forEach(rows, (row) => hydrateAgentProfile(row, projectId, usageBuckets));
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
    const usageBuckets = yield* readUsageBuckets();
    return yield* hydrateAgentProfile(row, projectId, usageBuckets);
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
      conversationStyle: profile.conversationStyle,
      actions: profile.actions,
      enabledMcpServers: profile.enabledMcpServers,
      askBeforeActing: profile.askBeforeActing,
      worktreePolicy: profile.worktreePolicy,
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
      readonly kind: "direct" | "tuning";
    }) {
      const row = yield* loadAgentRow(input.agentId);
      if (row.scope === "project" && row.project_id !== input.projectId) {
        return yield* unavailable;
      }
      const project = yield* projects
        .getById(input.projectId)
        .pipe(Effect.mapError(() => unavailable));
      if (Option.isNone(project)) return yield* unavailable;

      const modelSelection = yield* resolveAgentModelSelection(row.id);

      if (!input.startNew && row.tuning_thread_id) {
        const existingThreadId = ThreadId.make(row.tuning_thread_id);
        const shell = yield* threadManagement
          .getThreadShell(existingThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell && !shell.archivedAt && !shell.deletedAt) {
          const usageBuckets = yield* readUsageBuckets();
          const agent = yield* hydrateAgentProfile(row, input.projectId, usageBuckets);
          const agents = yield* listAgents(input.projectId);
          return emptyResult({
            agents,
            agent,
            tuningThreadId: existingThreadId,
            directThreadId: existingThreadId,
          });
        }
      }

      const agentDir = yield* agentDirFor(row);
      const soulPath = yield* assertContained(path.join(agentDir, "SOUL.md"));
      const userPath = yield* assertContained(path.join(agentDir, "USER.md"));
      const memoryPath = yield* memoryPathFor(row, input.projectId, agentDir);
      const skillsDir = yield* assertContained(path.join(agentDir, "skills"));
      const preamble = yield* buildTurnContext(row.id, input.projectId);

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
          runtimeMode: "approval-required",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId,
            text: [
              preamble,
              "",
              "## 1-on-1 Direct Session",
              `You are chatting 1-on-1 with the user as **${row.name}**. The user may either assign you direct tasks in this project or ask you to refine your own profile files on disk:`,
              `- SOUL.md: \`${soulPath}\``,
              `- USER.md: \`${userPath}\``,
              `- MEMORY.md (project-scoped): \`${memoryPath}\``,
              `- Skills directory: \`${skillsDir}\` (each skill uses \`<slug>/SKILL.md\` with YAML frontmatter \`name\` and \`description\`)`,
              "",
              "Greet the user concisely and ask how you can help or how they want to tune your profile.",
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
        projectId: input.projectId,
        agentId: row.id,
        threadId: launched.threadId,
        kind: input.kind,
        title: `1-on-1 with ${row.name}`,
        summary: "Direct 1-on-1 chat for tasks or refining SOUL.md, skills, and memory.",
        status: "running",
        worktreePath: null,
        branch: null,
        groupChatMessageId: null,
      });

      const updatedRow = yield* loadAgentRow(row.id);
      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(updatedRow, input.projectId, usageBuckets);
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
    yield* ensureStarterAgents();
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
      const actionsJson = yield* encodeActionsJson(sanitizeAgentActions(action.actions, null));
      const mcpServersJson =
        action.enabledMcpServers === undefined || action.enabledMcpServers === null
          ? null
          : yield* encodeStringArrayJson(action.enabledMcpServers);
      const askBeforeActing = action.askBeforeActing ?? "smart";
      const worktreePolicy = action.worktreePolicy ?? "isolated";
      const limitsJson = yield* encodeLimitsJson(normalizeLimits(action.limits));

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

      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(row, action.projectId, usageBuckets);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents, agent });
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
      const nextColor = action.color ?? row.color;
      const nextStyle = action.conversationStyle ?? row.conversation_style;
      const nextActive = action.isActive === undefined ? row.is_active : action.isActive ? 1 : 0;
      const nextOptions =
        action.modelOptionsJson === undefined ? row.model_options_json : action.modelOptionsJson;
      const nextActionsJson =
        action.actions === undefined
          ? row.actions_json
          : yield* encodeActionsJson(sanitizeAgentActions(action.actions, row.starter_key));
      const nextMcpJson =
        action.enabledMcpServers === undefined
          ? row.mcp_servers_json
          : action.enabledMcpServers === null
            ? null
            : yield* encodeStringArrayJson(action.enabledMcpServers);
      const nextAsk = action.askBeforeActing ?? row.ask_before_acting;
      const nextWorktree = action.worktreePolicy ?? row.worktree_policy;
      const nextLimitsJson =
        action.limits === undefined
          ? row.limits_json
          : yield* encodeLimitsJson(normalizeLimits(action.limits));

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
      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(updated, action.projectId, usageBuckets);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({
        agents,
        agent,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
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
      return emptyResult({ agents });
    }

    if (action.type === "clone") {
      if (action.scope === "user" && action.projectId !== null) return yield* invalidInput;
      if (action.scope === "project" && action.projectId === null) return yield* invalidInput;
      const sourceRow = yield* loadAgentRow(action.sourceAgentId);
      const usageBuckets = yield* readUsageBuckets();
      const sourceProfile = yield* hydrateAgentProfile(
        sourceRow,
        action.projectId ?? (sourceRow.project_id ? ProjectId.make(sourceRow.project_id) : null),
        usageBuckets,
      );
      const id = `agent-${(yield* random.uuidV4()).slice(0, 12)}`;
      const nextName = action.name ?? `${sourceProfile.name} Copy`;
      const slug = slugifyAgentName(nextName);
      const clonedActionsJson = yield* encodeActionsJson(sourceProfile.actions);
      const clonedLimitsJson = yield* encodeLimitsJson(sourceProfile.limits);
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
      const agent = yield* hydrateAgentProfile(clonedRow, action.projectId, usageBuckets);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents, agent });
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
      const disabled = parseDisabledSkills(row.disabled_skills_json);
      const skill: WorkshopAgentSkill = {
        slug: action.slug,
        name: parsed.name,
        description: parsed.description,
        filePath: skillFile,
        enabled: !disabled.has(action.slug),
        content,
      };
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(row, scopeProjectId, usageBuckets);
      return emptyResult({
        agent,
        skill,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "saveSkill") {
      const row = yield* loadAgentRow(action.agentId);
      const agentDir = yield* agentDirFor(row);
      const skillFile = yield* assertContained(
        path.join(agentDir, "skills", action.slug, "SKILL.md"),
      );
      yield* writeMarkdownFile(skillFile, action.content);
      const parsed = parseSkillFrontmatter(action.content, action.slug);
      const disabled = parseDisabledSkills(row.disabled_skills_json);
      const skill: WorkshopAgentSkill = {
        slug: action.slug,
        name: parsed.name,
        description: parsed.description,
        filePath: skillFile,
        enabled: !disabled.has(action.slug),
        content: action.content,
      };
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(row, scopeProjectId, usageBuckets);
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
      const row = yield* loadAgentRow(action.agentId);
      const disabled = parseDisabledSkills(row.disabled_skills_json);
      if (action.enabled) {
        disabled.delete(action.slug);
      } else {
        disabled.add(action.slug);
      }
      const nextDisabledJson = yield* encodeStringArrayJson([...disabled].toSorted());
      yield* sql`
        UPDATE workshop_agents
        SET disabled_skills_json = ${nextDisabledJson}, updated_at = ${now}
        WHERE id = ${row.id}
      `.pipe(Effect.mapError(() => unavailable));
      const updated = yield* loadAgentRow(row.id);
      const scopeProjectId =
        action.projectId ?? (row.project_id ? ProjectId.make(row.project_id) : null);
      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(updated, scopeProjectId, usageBuckets);
      const agents = yield* listAgents(scopeProjectId);
      return emptyResult({
        agents,
        agent,
        tuningThreadId: agent.tuningThreadId,
        directThreadId: agent.tuningThreadId,
      });
    }

    if (action.type === "deleteSkill") {
      const row = yield* loadAgentRow(action.agentId);
      const agentDir = yield* agentDirFor(row);
      const skillDir = yield* assertContained(path.join(agentDir, "skills", action.slug));
      yield* fs.remove(skillDir, { recursive: true, force: true }).pipe(Effect.ignore);
      const disabled = parseDisabledSkills(row.disabled_skills_json);
      if (disabled.delete(action.slug)) {
        const nextDisabledJson = yield* encodeStringArrayJson([...disabled].toSorted());
        yield* sql`
          UPDATE workshop_agents
          SET disabled_skills_json = ${nextDisabledJson}, updated_at = ${now}
          WHERE id = ${row.id}
        `.pipe(Effect.mapError(() => unavailable));
      }
      const updated = yield* loadAgentRow(row.id);
      const scopeProjectId = row.project_id ? ProjectId.make(row.project_id) : null;
      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(updated, scopeProjectId, usageBuckets);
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
        startNew: action.startNew === true,
        kind: "direct",
      });
    }

    if (action.type === "openTuningSession") {
      return yield* launchDirectChatSession({
        agentId: action.agentId,
        projectId: action.projectId,
        startNew: false,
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
      const actionsJson = yield* encodeActionsJson(sanitizeAgentActions(preview.actions, null));
      const limitsJson = yield* encodeLimitsJson(normalizeLimits(preview.limits));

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

      const row = yield* loadAgentRow(id);
      const agentDir = yield* agentDirFor(row);
      yield* writeMarkdownFile(
        yield* assertContained(path.join(agentDir, "SOUL.md")),
        preview.soulMarkdown,
      );
      if (preview.userMarkdown) {
        yield* writeMarkdownFile(
          yield* assertContained(path.join(agentDir, "USER.md")),
          preview.userMarkdown,
        );
      }
      for (const skill of preview.skills) {
        const safeSlug = slugifyAgentName(skill.slug, "skill");
        if (!isSafeIdentifier(safeSlug)) continue;
        yield* writeMarkdownFile(
          yield* assertContained(path.join(agentDir, "skills", safeSlug, "SKILL.md")),
          skill.content,
        );
      }

      const usageBuckets = yield* readUsageBuckets();
      const agent = yield* hydrateAgentProfile(row, action.projectId, usageBuckets);
      const agents = yield* listAgents(action.projectId);
      return emptyResult({ agents, agent });
    }

    if (action.type === "exportAgent") {
      const row = yield* loadAgentRow(action.agentId);
      if (
        row.scope === "project" &&
        action.projectId !== null &&
        row.project_id !== action.projectId
      ) {
        return yield* unavailable;
      }
      const usageBuckets = yield* readUsageBuckets();
      const profile = yield* hydrateAgentProfile(row, action.projectId, usageBuckets);
      const skills = yield* Effect.forEach(profile.skills, (skill) =>
        readFileIfExists(skill.filePath).pipe(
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
