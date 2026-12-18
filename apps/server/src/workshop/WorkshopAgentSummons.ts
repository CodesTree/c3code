import {
  ProjectId,
  ThreadId,
  WorkshopAgentActions,
  type WorkshopAgentAskPolicy,
  type WorkshopAgentConversationStyle,
  type WorkshopAgentScope,
  type WorkshopAgentSkillIndex,
  type WorkshopAgentWorktreePolicy,
  type WorkshopStarterAgentKey,
} from "@t3tools/contracts";
import { parseAgentSummons } from "@t3tools/shared/composerTrigger";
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
import {
  buildAgentContextPreamble,
  isSafeIdentifier,
  parseSkillFrontmatter,
  sanitizeAgentActions,
} from "./starterAgents.ts";

const MAX_SUMMONED_AGENTS_PER_TURN = 3;
const MAX_SUMMONED_CONTEXT_CHARS = 12_000;

interface SummonAgentRow {
  readonly id: string;
  readonly scope: WorkshopAgentScope;
  readonly project_id: string | null;
  readonly slug: string;
  readonly name: string;
  readonly conversation_style: WorkshopAgentConversationStyle;
  readonly starter_key: WorkshopStarterAgentKey | null;
  readonly disabled_skills_json: string;
  readonly actions_json: string;
  readonly mcp_servers_json: string | null;
  readonly ask_before_acting: WorkshopAgentAskPolicy;
  readonly worktree_policy: WorkshopAgentWorktreePolicy;
}

const decodeStringArray = Schema.decodeOption(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodePartialActions = Schema.decodeOption(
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

function parseActions(
  raw: string,
  starterKey: WorkshopStarterAgentKey | null,
): WorkshopAgentActions {
  const decoded = decodePartialActions(raw);
  return sanitizeAgentActions(Option.isSome(decoded) ? decoded.value : null, starterKey);
}

export class WorkshopAgentSummons extends Context.Service<
  WorkshopAgentSummons,
  {
    readonly resolveForThreadMessage: (input: {
      readonly threadId: ThreadId;
      readonly projectId?: ProjectId;
      readonly text: string;
    }) => Effect.Effect<string>;
  }
>()("t3/workshop/WorkshopAgentSummons") {}

export const forProvider = Effect.fn("WorkshopAgentSummons.forProvider")(function* (
  serviceOption: Option.Option<WorkshopAgentSummons["Service"]>,
  input: {
    readonly threadId: ThreadId;
    readonly projectId?: ProjectId;
    readonly text: string;
  },
) {
  if (Option.isNone(serviceOption)) return "";
  return yield* serviceOption.value
    .resolveForThreadMessage(input)
    .pipe(Effect.catchCause(() => Effect.succeed("")));
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;

  const agentsRootDir = path.resolve(config.stateDir, "workshop", "agents");

  const assertContained = (candidate: string): string | null => {
    const resolved = path.resolve(candidate);
    const rel = path.relative(agentsRootDir, resolved);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    return resolved;
  };

  const readFileIfExists = Effect.fn("WorkshopAgentSummons.readFileIfExists")(function* (
    filePath: string | null,
  ) {
    if (!filePath) return "";
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return "";
    return yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  });

  const listEnabledSkillIndexes = Effect.fn("WorkshopAgentSummons.listEnabledSkillIndexes")(
    function* (agentDir: string, disabledSlugs: ReadonlySet<string>) {
      const skillsDir = assertContained(path.join(agentDir, "skills"));
      if (!skillsDir) return [] as WorkshopAgentSkillIndex[];
      const exists = yield* fs.exists(skillsDir).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return [] as WorkshopAgentSkillIndex[];
      const entries = yield* fs
        .readDirectory(skillsDir)
        .pipe(Effect.orElseSucceed(() => [] as string[]));
      const indexes: WorkshopAgentSkillIndex[] = [];
      for (const slug of entries.toSorted()) {
        if (!isSafeIdentifier(slug) || disabledSlugs.has(slug)) continue;
        const skillFile = assertContained(path.join(skillsDir, slug, "SKILL.md"));
        if (!skillFile) continue;
        const fileExists = yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false));
        if (!fileExists) continue;
        const raw = yield* readFileIfExists(skillFile);
        const parsed = parseSkillFrontmatter(raw, slug);
        indexes.push({
          slug,
          name: parsed.name,
          description: parsed.description,
          filePath: skillFile,
          enabled: true,
        });
      }
      return indexes;
    },
  );

  const resolveForThreadMessage = Effect.fn("WorkshopAgentSummons.resolveForThreadMessage")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly projectId?: ProjectId;
      readonly text: string;
    }) {
      const slugs = parseAgentSummons(input.text).slice(0, MAX_SUMMONED_AGENTS_PER_TURN);
      if (slugs.length === 0) return "";

      let projectId = input.projectId;
      let threadTitle = "Summoned chat";
      if (!projectId) {
        const [threadRow] = yield* sql<{ readonly projectId: string; readonly title: string }>`
          SELECT project_id AS projectId, title
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${input.threadId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
        if (!threadRow) return "";
        projectId = ProjectId.make(threadRow.projectId);
        threadTitle = threadRow.title || threadTitle;
      }

      if (!isSafeIdentifier(projectId)) return "";

      // Strictly project-isolated: only active user-wide agents or agents scoped to this exact project.
      const rows = yield* sql<SummonAgentRow>`
        SELECT id, scope, project_id, slug, name, conversation_style, starter_key,
          disabled_skills_json, actions_json, mcp_servers_json, ask_before_acting, worktree_policy
        FROM workshop_agents
        WHERE is_active = 1 AND (scope = 'user' OR project_id = ${projectId})
      `.pipe(Effect.orElseSucceed(() => [] as SummonAgentRow[]));

      const bySlug = new Map<string, SummonAgentRow>();
      for (const row of rows) {
        // Project-specific agent overrides user-wide agent when slugs match.
        const existing = bySlug.get(row.slug.toLowerCase());
        if (!existing || row.scope === "project") {
          bySlug.set(row.slug.toLowerCase(), row);
        }
      }

      const matched = slugs
        .map((slug) => bySlug.get(slug))
        .filter((row): row is SummonAgentRow => row !== undefined);
      if (matched.length === 0) return "";

      const now = DateTime.formatIso(yield* DateTime.now);
      const blocks: string[] = [];
      let totalChars = 0;

      for (const row of matched) {
        if (!isSafeIdentifier(row.id)) continue;
        const agentDir =
          row.scope === "project" && row.project_id
            ? assertContained(path.join(agentsRootDir, "projects", row.project_id, row.id))
            : assertContained(path.join(agentsRootDir, "user", row.id));
        if (!agentDir) continue;

        const soulPath = assertContained(path.join(agentDir, "SOUL.md"));
        const userPath = assertContained(path.join(agentDir, "USER.md"));
        const memoryPath =
          row.scope === "user"
            ? assertContained(
                path.join(agentsRootDir, "projects", projectId, "memory", `${row.id}.md`),
              )
            : assertContained(path.join(agentDir, "MEMORY.md"));

        const disabledDecoded = decodeStringArray(row.disabled_skills_json);
        const disabledSet = new Set(Option.isSome(disabledDecoded) ? disabledDecoded.value : []);
        const mcpDecoded =
          row.mcp_servers_json === null ? Option.none() : decodeStringArray(row.mcp_servers_json);

        const [soulMarkdown, userMarkdown, memoryMarkdown, skills] = yield* Effect.all([
          readFileIfExists(soulPath),
          readFileIfExists(userPath),
          readFileIfExists(memoryPath),
          listEnabledSkillIndexes(agentDir, disabledSet),
        ]);

        const preamble = buildAgentContextPreamble({
          agentName: row.name,
          conversationStyle: row.conversation_style,
          actions: parseActions(row.actions_json, row.starter_key),
          enabledMcpServers: Option.isSome(mcpDecoded) ? mcpDecoded.value : null,
          askBeforeActing: row.ask_before_acting,
          worktreePolicy: row.worktree_policy,
          soulMarkdown,
          userMarkdown,
          memoryMarkdown,
          skills,
        });

        const block = `<summoned_workshop_agent slug="${row.slug}" name="${row.name}">\n${preamble}\n</summoned_workshop_agent>`;
        if (totalChars + block.length > MAX_SUMMONED_CONTEXT_CHARS && blocks.length > 0) break;
        blocks.push(block.slice(0, MAX_SUMMONED_CONTEXT_CHARS - totalChars));
        totalChars += block.length;

        // Record this normal thread under the agent's opened sessions once so it appears in its card.
        const existingLink = yield* sql<{ readonly id: string }>`
          SELECT id FROM workshop_agent_sessions
          WHERE agent_id = ${row.id} AND thread_id = ${input.threadId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
        if (existingLink.length === 0) {
          const sessionId = `ws-sess-${(yield* random.uuidV4()).slice(0, 12)}`;
          yield* sql`
            INSERT INTO workshop_agent_sessions(
              id, project_id, agent_id, thread_id, kind, title, summary, status,
              worktree_path, branch, group_chat_message_id, created_at, updated_at
            )
            VALUES(
              ${sessionId}, ${projectId}, ${row.id}, ${input.threadId}, 'direct',
              ${threadTitle.slice(0, 256)}, ${`Summoned via &${row.slug} in chat.`}, 'running',
              NULL, NULL, NULL, ${now}, ${now}
            )
          `.pipe(Effect.ignore);
        }
      }

      if (blocks.length === 0) return "";
      return [
        "The user summoned the following Workshop agent profile(s) for this turn. Adopt their persona, boundaries, scoped memory, and available skills:",
        ...blocks,
      ].join("\n\n");
    },
  );

  return WorkshopAgentSummons.of({ resolveForThreadMessage });
});

export const layer = Layer.effect(WorkshopAgentSummons, make);
