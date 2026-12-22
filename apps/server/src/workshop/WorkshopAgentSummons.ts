import { ProjectId, ThreadId } from "@t3tools/contracts";
import { parseAgentSummons } from "@t3tools/shared/composerTrigger";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as WorkshopAgentCatalog from "./WorkshopAgentCatalog.ts";
import { isSafeIdentifier } from "./starterAgents.ts";

const MAX_SUMMONED_AGENTS_PER_TURN = 3;
const MAX_SUMMONED_CONTEXT_CHARS = 12_000;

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
  const random = yield* SecureRandom.SecureRandom;
  const catalog = yield* WorkshopAgentCatalog.WorkshopAgentCatalog;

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

      const rows = yield* catalog
        .listAgentRows(projectId, { activeOnly: true })
        .pipe(Effect.orElseSucceed(() => [] as readonly WorkshopAgentCatalog.WorkshopAgentRow[]));

      const bySlug = new Map<string, WorkshopAgentCatalog.WorkshopAgentRow>();
      for (const row of rows) {
        // Project-specific agent overrides user-wide agent when slugs match.
        const existing = bySlug.get(row.slug.toLowerCase());
        if (!existing || row.scope === "project") {
          bySlug.set(row.slug.toLowerCase(), row);
        }
      }

      const matched = slugs
        .map((slug) => bySlug.get(slug))
        .filter((row): row is WorkshopAgentCatalog.WorkshopAgentRow => row !== undefined);
      if (matched.length === 0) return "";

      const now = DateTime.formatIso(yield* DateTime.now);
      const blocks: string[] = [];
      let totalChars = 0;

      for (const row of matched) {
        const preambleOption = yield* catalog
          .buildTurnContextForRow(row, projectId)
          .pipe(Effect.option);
        if (Option.isNone(preambleOption)) continue;

        const block = `<summoned_workshop_agent slug="${row.slug}" name="${row.name}">\n${preambleOption.value}\n</summoned_workshop_agent>`;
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

export const layer = Layer.effect(WorkshopAgentSummons, make).pipe(
  Layer.provide(WorkshopAgentCatalog.layer),
);
