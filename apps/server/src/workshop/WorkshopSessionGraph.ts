import {
  NonNegativeInt,
  ProjectId,
  ThreadId,
  WorkshopError,
  type WorkshopAgentSessionKind,
  type WorkshopSessionGraphAgentBadge,
  type WorkshopSessionGraphLink,
  type WorkshopSessionGraphLinkOrigin,
  type WorkshopSessionGraphRequest,
  type WorkshopSessionGraphResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

interface RawLinkRow {
  readonly id: string | null;
  readonly projectId: ProjectId;
  readonly source: ThreadId;
  readonly target: ThreadId;
  readonly at: string;
  readonly summary: string | null;
}

interface StoredSessionLinkRow {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly source: ThreadId;
  readonly target: ThreadId;
  readonly kind: "manual_link" | "factory_spawn" | "factory_collab";
  readonly at: string;
  readonly summary: string | null;
}

interface AgentBadgeRow {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly agentId: string;
  readonly agentName: string;
  readonly sessionKind: WorkshopAgentSessionKind;
  readonly branch: string | null;
}

const isWorkshopError = Schema.is(WorkshopError);
const unavailable = new WorkshopError({ reason: "unavailable" });
const mapToWorkshopError = Effect.mapError((error: unknown) =>
  isWorkshopError(error) ? error : unavailable,
);

export class WorkshopSessionGraph extends Context.Service<
  WorkshopSessionGraph,
  {
    readonly handle: (
      request: WorkshopSessionGraphRequest,
    ) => Effect.Effect<WorkshopSessionGraphResult, WorkshopError>;
  }
>()("t3/workshop/WorkshopSessionGraph") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const isLiveThreadInProject = Effect.fn("WorkshopSessionGraph.isLiveThreadInProject")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ readonly ok: number }>`
      SELECT 1 AS ok
      FROM orchestration_v2_projection_threads t
      JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.thread_id = ${threadId}
        AND t.project_id = ${projectId}
        AND t.archived_at IS NULL
        AND t.deleted_at IS NULL
        AND p.archived_at IS NULL
        AND p.deleted_at IS NULL
      LIMIT 1
    `;
    return rows.length > 0;
  });

  const loadOverview = Effect.fn("WorkshopSessionGraph.loadOverview")(function* (
    projectFilter: ProjectId | null,
  ) {
    const scopeLink = projectFilter ? sql`AND l.project_id = ${projectFilter}` : sql``;
    const scopeT = projectFilter ? sql`AND t.project_id = ${projectFilter}` : sql``;
    const scopeSess = projectFilter ? sql`AND s.project_id = ${projectFilter}` : sql``;

    const storedRows = yield* sql<StoredSessionLinkRow>`
      SELECT l.id, l.project_id AS projectId, l.source_thread_id AS source,
        l.target_thread_id AS target, l.kind, l.created_at AS at, l.label AS summary
      FROM workshop_session_links l
      JOIN projection_projects p ON p.project_id = l.project_id
      JOIN orchestration_v2_projection_threads s ON s.thread_id = l.source_thread_id AND s.project_id = l.project_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id = l.target_thread_id AND t.project_id = l.project_id
      WHERE l.source_thread_id <> l.target_thread_id ${scopeLink}
        AND p.archived_at IS NULL AND p.deleted_at IS NULL
        AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY l.created_at DESC
      LIMIT 200
    `;

    const droppedRows = yield* sql<RawLinkRow>`
      SELECT NULL AS id, t.project_id AS projectId, s.thread_id AS source, t.thread_id AS target,
        m.created_at AS at,
        substr(coalesce(nullif(trim(json_extract(m.payload_json, '$.text')), ''), json_extract(rec.value, '$.title'), json_extract(rec.value, '$.label'), ''), 1, 160) AS summary
      FROM orchestration_v2_projection_messages m
      JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
      JOIN projection_projects p ON p.project_id = t.project_id
      JOIN json_each(m.payload_json, '$.context.records') AS rec
      JOIN orchestration_v2_projection_threads s
        ON s.thread_id = json_extract(rec.value, '$.threadId')
        AND s.project_id = t.project_id
      WHERE m.role = 'user' AND m.streaming = 0
        AND json_type(m.payload_json, '$.context.records') = 'array'
        AND json_extract(rec.value, '$.kind') = 'thread'
        AND s.thread_id <> t.thread_id ${scopeT}
        AND p.archived_at IS NULL AND p.deleted_at IS NULL
        AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY m.created_at DESC
      LIMIT 200
    `;

    const handoffRows = yield* sql<RawLinkRow>`
      SELECT NULL AS id, t.project_id AS projectId, s.thread_id AS source, t.thread_id AS target,
        ct.updated_at AS at,
        substr(coalesce(nullif(trim(json_extract(h.payload_json, '$.summaryText')), ''), ct.type), 1, 160) AS summary
      FROM orchestration_v2_projection_context_transfers ct
      JOIN orchestration_v2_projection_threads s ON s.thread_id = ct.source_thread_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id = ct.target_thread_id AND t.project_id = s.project_id
      JOIN projection_projects p ON p.project_id = t.project_id
      LEFT JOIN orchestration_v2_projection_context_handoffs h
        ON h.context_handoff_id = json_extract(ct.payload_json, '$.resolution.contextHandoffId')
      WHERE ct.source_thread_id <> ct.target_thread_id
        AND ct.status NOT IN ('failed', 'superseded') ${scopeT}
        AND p.archived_at IS NULL AND p.deleted_at IS NULL
        AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY ct.updated_at DESC
      LIMIT 200
    `;

    const agentMessageRows = yield* sql<RawLinkRow>`
      SELECT NULL AS id, t.project_id AS projectId, s.thread_id AS source, t.thread_id AS target,
        m.created_at AS at,
        substr(coalesce(nullif(trim(json_extract(m.payload_json, '$.text')), ''), 'Agent message'), 1, 160) AS summary
      FROM orchestration_v2_projection_messages m
      JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
      JOIN projection_projects p ON p.project_id = t.project_id
      JOIN orchestration_v2_projection_threads s
        ON s.thread_id = json_extract(m.payload_json, '$.senderThreadId')
        AND s.project_id = t.project_id
      WHERE m.streaming = 0
        AND json_extract(m.payload_json, '$.senderThreadId') IS NOT NULL
        AND s.thread_id <> t.thread_id ${scopeT}
        AND p.archived_at IS NULL AND p.deleted_at IS NULL
        AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY m.created_at DESC
      LIMIT 200
    `;

    const aggregated = new Map<
      string,
      {
        id: string | null;
        projectId: ProjectId;
        source: ThreadId;
        target: ThreadId;
        origin: WorkshopSessionGraphLinkOrigin;
        count: number;
        latestAt: string;
        latestSummary: string | null;
      }
    >();

    const collectLinks = (
      rows: ReadonlyArray<RawLinkRow>,
      origin: WorkshopSessionGraphLinkOrigin,
    ) => {
      for (const row of rows) {
        const key = JSON.stringify([origin, row.projectId, row.source, row.target]);
        const existing = aggregated.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          aggregated.set(key, {
            id: row.id,
            projectId: row.projectId,
            source: row.source,
            target: row.target,
            origin,
            count: 1,
            latestAt: row.at,
            latestSummary: row.summary && row.summary.trim() ? row.summary.trim() : null,
          });
        }
      }
    };

    for (const row of storedRows) {
      collectLinks([row], row.kind);
    }
    collectLinks(droppedRows, "dropped");
    collectLinks(handoffRows, "handoff");
    collectLinks(agentMessageRows, "agent_message");

    const links: WorkshopSessionGraphLink[] = [...aggregated.values()]
      .toSorted((a, b) => b.latestAt.localeCompare(a.latestAt))
      .slice(0, 200)
      .map((item) => ({
        ...item,
        count: NonNegativeInt.make(item.count),
      }));

    const badgeRows = yield* sql<AgentBadgeRow>`
      SELECT s.thread_id AS threadId, s.project_id AS projectId, s.agent_id AS agentId,
        a.name AS agentName, s.kind AS sessionKind, s.branch
      FROM workshop_agent_sessions s
      JOIN workshop_agents a ON a.id = s.agent_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id = s.thread_id AND t.project_id = s.project_id
      JOIN projection_projects p ON p.project_id = s.project_id
      WHERE p.archived_at IS NULL AND p.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL ${scopeSess}
      ORDER BY s.created_at DESC
      LIMIT 300
    `;

    const seenThreads = new Set<string>();
    const agentBadges: WorkshopSessionGraphAgentBadge[] = [];
    for (const row of badgeRows) {
      if (seenThreads.has(row.threadId)) continue;
      seenThreads.add(row.threadId);
      agentBadges.push({
        threadId: row.threadId,
        projectId: row.projectId,
        agentId: row.agentId,
        agentName: row.agentName,
        sessionKind: row.sessionKind,
        branch: row.branch,
      });
    }

    return { links, agentBadges } satisfies WorkshopSessionGraphResult;
  });

  const handle = Effect.fn("WorkshopSessionGraph.handle")(function* (
    request: WorkshopSessionGraphRequest,
  ) {
    const { action } = request;
    if (action.type === "overview") {
      return yield* loadOverview(action.projectId);
    }

    if (action.type === "link") {
      if (action.source === action.target) return yield* unavailable;
      const [sourceOk, targetOk] = yield* Effect.all([
        isLiveThreadInProject(action.projectId, action.source),
        isLiveThreadInProject(action.projectId, action.target),
      ]);
      if (!sourceOk || !targetOk) return yield* unavailable;

      const now = DateTime.formatIso(yield* DateTime.now);
      const id = `wl-${(yield* random.uuidV4()).slice(0, 12)}`;
      yield* sql`
        INSERT INTO workshop_session_links(
          id, project_id, source_thread_id, target_thread_id, kind, label, created_at
        )
        VALUES(
          ${id}, ${action.projectId}, ${action.source}, ${action.target},
          'manual_link', ${(action.label ?? "Linked session").slice(0, 256)}, ${now}
        )
      `;
      return yield* loadOverview(action.projectId);
    }

    if (action.type === "unlink") {
      yield* sql`
        DELETE FROM workshop_session_links
        WHERE id = ${action.linkId}
          AND project_id = ${action.projectId}
          AND kind = 'manual_link'
      `;
      return yield* loadOverview(action.projectId);
    }

    return yield* unavailable;
  }, mapToWorkshopError);

  return WorkshopSessionGraph.of({ handle });
});

export const layer = Layer.effect(WorkshopSessionGraph, make);
