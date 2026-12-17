import {
  NonNegativeInt,
  ProjectId,
  ThreadId,
  WorkshopError,
  type WorkshopGlobalKnowledgeSummary,
  type WorkshopGraphLink,
  type WorkshopGraphLinkOrigin,
  type WorkshopHeldContextItem,
  type WorkshopPendingReview,
  type WorkshopProvenance,
  type WorkshopRequest,
  type WorkshopContent,
  type WorkshopResult,
  type WorkshopSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isWorkshopError = Schema.is(WorkshopError);
const ARTIFACT_TYPES = ["command_execution", "dynamic_tool", "file_change", "mcp_tool"] as const;

function provenanceForKind(kind: WorkshopSummary["kind"]): WorkshopProvenance {
  if (kind === "artifacts") return "original";
  if (kind === "note" || kind === "handoff") return "summary";
  return "reconstructed";
}

function trimSnippet(value: string, max = 220): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max - 1).trimEnd()}…`;
}

function summarizeTransferPayload(
  kind: WorkshopSummary["kind"],
  payloadJson: string,
): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (kind === "note") {
    return typeof record.text === "string" && record.text.trim() ? trimSnippet(record.text) : null;
  }
  if (kind === "handoff") {
    const parts: string[] = [];
    if (typeof record.objective === "string" && record.objective.trim()) {
      parts.push(record.objective.trim());
    }
    if (typeof record.decisions === "string" && record.decisions.trim()) {
      parts.push(`Decisions: ${record.decisions.trim()}`);
    }
    if (typeof record.findings === "string" && record.findings.trim()) {
      parts.push(`Findings: ${record.findings.trim()}`);
    }
    return parts.length > 0 ? trimSnippet(parts.join(" · ")) : null;
  }
  if (kind === "artifacts") {
    const items = Array.isArray(record.artifacts) ? record.artifacts : [];
    const titles = items
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        const entry = item as Record<string, unknown>;
        return typeof entry.title === "string"
          ? entry.title
          : typeof entry.toolName === "string"
            ? entry.toolName
            : typeof entry.fileName === "string"
              ? entry.fileName
              : typeof entry.type === "string"
                ? entry.type
                : "";
      })
      .filter((title) => title.trim().length > 0);
    if (items.length === 0) return null;
    const label = items.length === 1 ? "1 artifact" : `${items.length} artifacts`;
    return titles.length > 0 ? trimSnippet(`${label}: ${titles.slice(0, 3).join(", ")}`) : label;
  }
  const messages = Array.isArray(record.messages) ? record.messages : [];
  const texts = messages
    .map((item) => {
      if (!item || typeof item !== "object") return "";
      const entry = item as Record<string, unknown>;
      return typeof entry.text === "string" ? entry.text.trim() : "";
    })
    .filter((text) => text.length > 0);
  if (messages.length === 0) return null;
  const countLabel = messages.length === 1 ? "1 message" : `${messages.length} messages`;
  const latestText = texts.at(-1);
  return latestText ? trimSnippet(`${countLabel} · ${latestText}`) : countLabel;
}

export function authorized(subject: string) {
  return (
    subject === "desktop-bootstrap" ||
    subject === "administrative-bootstrap" ||
    subject === "reusable-dev-token-child"
  );
}

const unavailable = new WorkshopError({ reason: "unavailable" });
const stale = new WorkshopError({ reason: "stale" });

const snapshot = Effect.fn("WorkshopTransfers.snapshot")(function* (
  threadId: string,
  content: WorkshopContent,
) {
  if (content.kind === "note" || content.kind === "handoff")
    return yield* encodePayload({ ...content, provenance: "summary" });
  const sql = yield* SqlClient.SqlClient;
  if (content.kind === "artifacts") {
    const ids = [...new Set(content.items)];
    const [size] = yield* sql<{
      bytes: number;
    }>`SELECT sum(length(CAST(payload_json AS BLOB))) AS bytes
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id=${threadId} AND status='completed' AND type IN ${sql.in(ARTIFACT_TYPES)} AND turn_item_id IN ${sql.in(ids)}`;
    if (size && size.bytes > 262144) return yield* new WorkshopError({ reason: "tooLarge" });
    const rows = yield* sql<{
      id: string;
      type: string;
      version: string;
      title: string | null;
      toolName: string | null;
      fileName: string | null;
      input: string | null;
      output: string | null;
      diffStr: string | null;
      exitCode: number | null;
    }>`
      SELECT turn_item_id AS id, type, updated_at AS version,
        json_extract(payload_json,'$.title') AS title,
        json_extract(payload_json,'$.toolName') AS toolName,
        json_extract(payload_json,'$.fileName') AS fileName,
        json_extract(payload_json,'$.input') AS input,
        json_extract(payload_json,'$.output') AS output,
        json_extract(payload_json,'$.diffStr') AS diffStr,
        json_extract(payload_json,'$.exitCode') AS exitCode
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id=${threadId} AND status='completed' AND type IN ${sql.in(ARTIFACT_TYPES)} AND turn_item_id IN ${sql.in(ids)}
      ORDER BY ordinal, turn_item_id`;
    if (!rows.length || rows.length !== ids.length) return yield* unavailable;
    return yield* encodePayload({ kind: "artifacts", provenance: "original", artifacts: rows });
  }
  const ids =
    content.kind === "history"
      ? null
      : content.kind === "reply"
        ? [content.message]
        : [...new Set(content.messages)];
  const filter = ids ? sql`AND message_id IN ${sql.in(ids)}` : sql``;
  const [size] = yield* sql<{
    bytes: number;
  }>`SELECT sum(length(CAST(payload_json AS BLOB))) AS bytes FROM
    (SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} AND streaming=0 ${filter} LIMIT 501)`;
  if (size && size.bytes > 262144) return yield* new WorkshopError({ reason: "tooLarge" });
  const rows = yield* sql<{
    id: string;
    role: string;
    version: string;
    text: string;
    attachments: string | null;
  }>`
    SELECT message_id AS id,role,updated_at AS version,json_extract(payload_json,'$.text') AS text,
      json_extract(payload_json,'$.attachments') AS attachments
    FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} AND streaming=0 ${filter}
    ORDER BY created_at,message_id LIMIT 501`;
  if (
    !rows.length ||
    (ids && rows.length !== ids.length) ||
    (content.kind === "reply" && rows[0]?.role !== "assistant")
  )
    return yield* unavailable;
  if (rows.length > 500) return yield* new WorkshopError({ reason: "tooLarge" });
  return yield* encodePayload({
    kind: content.kind,
    provenance: "reconstructed",
    messages: rows,
  });
});

const hasExpiredSources = Effect.fn("WorkshopTransfers.hasExpiredSources")(function* (
  sourceThreadId: string,
  kind: WorkshopSummary["kind"],
  payloadJson: string,
) {
  if (kind === "note" || kind === "handoff") return false;
  const sql = yield* SqlClient.SqlClient;
  const [missing] =
    kind === "artifacts"
      ? yield* sql`
        SELECT 1 FROM json_each(${payloadJson}, '$.artifacts') AS captured
        WHERE NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items AS item
          WHERE item.thread_id=${sourceThreadId}
            AND item.turn_item_id=json_extract(captured.value,'$.id')
            AND item.updated_at=json_extract(captured.value,'$.version')
            AND item.status='completed'
        ) LIMIT 1`
      : yield* sql`
        SELECT 1 FROM json_each(${payloadJson}, '$.messages') AS captured
        WHERE NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages AS message
          WHERE message.thread_id=${sourceThreadId}
            AND message.message_id=json_extract(captured.value,'$.id')
            AND message.updated_at=json_extract(captured.value,'$.version')
            AND message.streaming=0
        ) LIMIT 1`;
  return missing !== undefined;
});

// Construct once per authenticated socket. Disconnecting invalidates even an unspent review.
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  let reviewed:
    | {
        id: string;
        token: string;
        payload: string;
        source: string;
        target: string | null;
        reason: string;
        projectId: string;
      }
    | undefined;

  let reviewedGlobal:
    | {
        id: string;
        token: string;
        title: string;
        category: WorkshopGlobalKnowledgeSummary["category"];
        content: string;
      }
    | undefined;

  const transact = Effect.fn("WorkshopTransfers.transact")(function* (request: WorkshopRequest) {
    if (!("threadId" in request)) {
      if (request.action.type === "overview") {
        const projectFilter = request.action.projectId;
        const scopeW = projectFilter ? sql`AND w.project_id = ${projectFilter}` : sql``;
        const scopeT = projectFilter ? sql`AND t.project_id = ${projectFilter}` : sql``;
        interface RawLinkRow {
          readonly projectId: ProjectId;
          readonly source: ThreadId;
          readonly target: ThreadId;
          readonly at: string;
          readonly summary: string | null;
        }
        const transferRows = yield* sql<RawLinkRow>`
          SELECT w.project_id AS projectId, w.source, w.target,
            coalesce(w.decided_at, w.created_at) AS at,
            w.reason AS summary
          FROM workshop_transfers w
          JOIN projection_projects p ON p.project_id = w.project_id
          JOIN orchestration_v2_projection_threads s ON s.thread_id = w.source AND s.project_id = w.project_id
          JOIN orchestration_v2_projection_threads t ON t.thread_id = w.target AND t.project_id = w.project_id
          WHERE w.status = 'delivered' AND w.target IS NOT NULL ${scopeW}
            AND p.archived_at IS NULL AND p.deleted_at IS NULL
            AND s.archived_at IS NULL AND s.deleted_at IS NULL
            AND t.archived_at IS NULL AND t.deleted_at IS NULL
          ORDER BY at DESC LIMIT 200`;
        const droppedRows = yield* sql<RawLinkRow>`
          SELECT t.project_id AS projectId, s.thread_id AS source, t.thread_id AS target,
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
          ORDER BY m.created_at DESC LIMIT 200`;
        const handoffRows = yield* sql<RawLinkRow>`
          SELECT t.project_id AS projectId, s.thread_id AS source, t.thread_id AS target,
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
          ORDER BY ct.updated_at DESC LIMIT 200`;
        const agentMessageRows = yield* sql<RawLinkRow>`
          SELECT t.project_id AS projectId, s.thread_id AS source, t.thread_id AS target,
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
          ORDER BY m.created_at DESC LIMIT 200`;

        const aggregated = new Map<
          string,
          {
            projectId: ProjectId;
            source: ThreadId;
            target: ThreadId;
            origin: WorkshopGraphLinkOrigin;
            count: number;
            latestAt: string;
            latestSummary: string | null;
          }
        >();
        const collectLinks = (rows: ReadonlyArray<RawLinkRow>, origin: WorkshopGraphLinkOrigin) => {
          for (const row of rows) {
            const key = JSON.stringify([origin, row.projectId, row.source, row.target]);
            const existing = aggregated.get(key);
            if (existing) {
              existing.count += 1;
            } else {
              aggregated.set(key, {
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
        collectLinks(transferRows, "transfer");
        collectLinks(droppedRows, "dropped");
        collectLinks(handoffRows, "handoff");
        collectLinks(agentMessageRows, "agent_message");

        const links: WorkshopGraphLink[] = [...aggregated.values()]
          .toSorted((a, b) => b.latestAt.localeCompare(a.latestAt))
          .slice(0, 200)
          .map((item) => ({
            ...item,
            count: NonNegativeInt.make(item.count),
          }));

        const pending = yield* sql<WorkshopPendingReview>`
          SELECT w.id, w.project_id AS projectId, w.source, w.target, w.kind, w.reason, w.created_at AS createdAt
          FROM workshop_transfers w
          JOIN projection_projects p ON p.project_id = w.project_id
          JOIN orchestration_v2_projection_threads s ON s.thread_id = w.source AND s.project_id = w.project_id
          WHERE w.status = 'pending' ${scopeW}
            AND p.archived_at IS NULL AND p.deleted_at IS NULL
            AND s.archived_at IS NULL AND s.deleted_at IS NULL
            AND (w.target IS NULL OR EXISTS(
              SELECT 1 FROM orchestration_v2_projection_threads t
              WHERE t.thread_id = w.target AND t.project_id = w.project_id
                AND t.archived_at IS NULL AND t.deleted_at IS NULL
            ))
          ORDER BY w.created_at DESC LIMIT 50`;
        return {
          records: [],
          detail: null,
          messages: [],
          artifacts: [],
          links,
          pending,
          globalKnowledge: [],
          heldContext: [],
        } satisfies WorkshopResult;
      }

      const globalApproval = reviewedGlobal;
      if (request.action.type === "globalApprove" || request.action.type === "globalInspect") {
        reviewedGlobal = undefined;
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      let detail: WorkshopResult["detail"] = null;
      if (request.action.type === "globalPrepare") {
        yield* sql`INSERT INTO workshop_global_knowledge(id,title,category,content,created_at)
          VALUES(${request.action.id},${request.action.title},${request.action.category},${request.action.content},${now})`;
      } else if (request.action.type !== "globalList") {
        const [row] = yield* sql<
          Pick<WorkshopGlobalKnowledgeSummary, "title" | "category" | "status"> & {
            content: string;
          }
        >`SELECT title,category,status,content FROM workshop_global_knowledge WHERE id=${request.action.id}`;
        if (!row || row.status === "revoked") return yield* unavailable;
        if (request.action.type === "globalRevoke") {
          yield* sql`UPDATE workshop_global_knowledge SET status='revoked',decided_at=${now} WHERE id=${request.action.id}`;
        } else if (request.action.type === "globalApprove") {
          if (
            row.status !== "pending" ||
            globalApproval?.id !== request.action.id ||
            globalApproval.title !== row.title ||
            globalApproval.category !== row.category ||
            globalApproval.content !== row.content ||
            request.action.review !== globalApproval.token
          )
            return yield* stale;
          yield* sql`UPDATE workshop_global_knowledge SET status='approved',decided_at=${now} WHERE id=${request.action.id} AND status='pending'`;
        } else {
          const review = row.status === "pending" ? yield* random.uuidV4() : null;
          if (review) {
            reviewedGlobal = {
              id: request.action.id,
              token: review,
              title: row.title,
              category: row.category,
              content: row.content,
            };
          }
          const payload = yield* encodePayload({
            scope: "global",
            category: row.category,
            title: row.title,
            content: row.content,
            provenance: "summary",
          });
          detail = {
            id: request.action.id,
            payload,
            review,
            provenance: "summary",
            sourceExpired: false,
          };
        }
      }
      const globalKnowledge = yield* sql<WorkshopGlobalKnowledgeSummary>`
        SELECT id,title,category,status,created_at AS createdAt,decided_at AS decidedAt
        FROM workshop_global_knowledge
        ORDER BY status='pending' DESC, created_at DESC LIMIT 100`;
      return {
        records: [],
        detail,
        messages: [],
        artifacts: [],
        links: [],
        pending: [],
        globalKnowledge,
        heldContext: [],
      } satisfies WorkshopResult;
    }
    const { projectId, threadId, action } = request;
    const approval = reviewed;
    if (action.type === "deliver" || action.type === "inspect") reviewed = undefined;
    const live = (id: string) => sql`
      SELECT 1 FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.thread_id = ${id} AND t.project_id = ${projectId} AND t.archived_at IS NULL AND t.deleted_at IS NULL
        AND p.archived_at IS NULL AND p.deleted_at IS NULL`;
    if (!(yield* live(threadId)).length) return yield* unavailable;
    const now = DateTime.formatIso(yield* DateTime.now);
    let detail: WorkshopResult["detail"] = null;
    if (action.type === "prepare") {
      if (
        action.target === threadId ||
        (action.target !== null && !(yield* live(action.target)).length)
      )
        return yield* unavailable;
      const payload = yield* snapshot(threadId, action.content);
      const eventId = action.content.kind === "reply" ? action.content.message : null;
      if (eventId && !action.target) return yield* unavailable;
      yield* sql`INSERT INTO workshop_transfers(id,project_id,source,target,reason,kind,event_id,payload,created_at)
        VALUES(${action.id},${projectId},${threadId},${action.target},${action.reason},${action.content.kind},${eventId},${payload},${now})`;
    } else if (action.type !== "list") {
      const [row] = yield* sql<
        Pick<WorkshopSummary, "status" | "source" | "target" | "reason" | "kind"> & {
          payload: string;
        }
      >`
        SELECT status,source,target,reason,kind,payload FROM workshop_transfers WHERE id=${action.id} AND project_id=${projectId}
        AND (source=${threadId} OR (status='delivered' AND (target=${threadId} OR target IS NULL)))`;
      if (!row || row.status === "revoked") return yield* unavailable;
      if (action.type === "revoke") {
        if (row.source !== threadId) return yield* unavailable;
        yield* sql`UPDATE workshop_transfers SET status='revoked',decided_at=${now} WHERE id=${action.id}`;
      } else {
        if (
          !(yield* live(row.source)).length ||
          (row.target !== null && !(yield* live(row.target)).length)
        )
          return yield* unavailable;
        if (action.type === "deliver") {
          if (
            row.status !== "pending" ||
            approval?.id !== action.id ||
            approval.projectId !== projectId ||
            approval.source !== row.source ||
            approval.target !== row.target ||
            approval.reason !== row.reason ||
            action.review !== approval.token ||
            approval.payload !== row.payload
          )
            return yield* stale;
          yield* sql`UPDATE workshop_transfers SET status='delivered',decided_at=${now} WHERE id=${action.id} AND status='pending'`;
        } else {
          const review = row.status === "pending" ? yield* random.uuidV4() : null;
          if (review)
            reviewed = {
              id: action.id,
              token: review,
              payload: row.payload,
              projectId,
              source: row.source,
              target: row.target,
              reason: row.reason,
            };
          const sourceExpired = yield* hasExpiredSources(row.source, row.kind, row.payload);
          detail = {
            id: action.id,
            payload: row.payload,
            review,
            provenance: provenanceForKind(row.kind),
            sourceExpired,
          };
        }
      }
    }
    const recordRows = yield* sql<WorkshopSummary & { readonly payload: string }>`
      SELECT id,source,target,reason,kind,event_id AS eventId,status,created_at AS createdAt,decided_at AS decidedAt,payload
      FROM workshop_transfers WHERE project_id=${projectId}
      AND (source=${threadId} OR (status='delivered' AND (target=${threadId} OR target IS NULL)
        AND EXISTS(SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.thread_id=workshop_transfers.source
          AND t.project_id=${projectId} AND t.deleted_at IS NULL AND t.archived_at IS NULL)))
      ORDER BY status='pending' DESC, created_at DESC LIMIT 100`;
    const records: WorkshopSummary[] = recordRows.map(
      ({ payload: _payload, ...summary }) => summary,
    );
    const messages = yield* sql<
      WorkshopResult["messages"][number]
    >`SELECT message_id AS id,role,substr(json_extract(payload_json,'$.text'),1,120) AS preview
      FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} AND streaming=0 ORDER BY created_at DESC,message_id DESC LIMIT 100`;
    const artifacts = yield* sql<WorkshopResult["artifacts"][number]>`
      SELECT turn_item_id AS id, type,
        coalesce(json_extract(payload_json,'$.title'), json_extract(payload_json,'$.toolName'), json_extract(payload_json,'$.fileName'), type) AS title,
        updated_at AS version
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id=${threadId} AND status='completed' AND type IN ${sql.in(ARTIFACT_TYPES)}
      ORDER BY ordinal DESC, turn_item_id DESC LIMIT 100`;
    const droppedContextRows = yield* sql<{
      readonly messageId: string;
      readonly source: ThreadId;
      readonly target: ThreadId;
      readonly title: string | null;
      readonly preview: string | null;
      readonly createdAt: string;
    }>`
      SELECT m.message_id AS messageId, s.thread_id AS source, t.thread_id AS target,
        coalesce(json_extract(rec.value, '$.title'), json_extract(rec.value, '$.label'), s.title) AS title,
        substr(nullif(trim(json_extract(m.payload_json, '$.text')), ''), 1, 240) AS preview,
        m.created_at AS createdAt
      FROM orchestration_v2_projection_messages m
      JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id AND t.project_id = ${projectId}
      JOIN json_each(m.payload_json, '$.context.records') AS rec
      JOIN orchestration_v2_projection_threads s
        ON s.thread_id = json_extract(rec.value, '$.threadId')
        AND s.project_id = ${projectId}
      WHERE m.role = 'user' AND m.streaming = 0
        AND json_type(m.payload_json, '$.context.records') = 'array'
        AND json_extract(rec.value, '$.kind') = 'thread'
        AND s.thread_id <> t.thread_id
        AND (t.thread_id = ${threadId} OR s.thread_id = ${threadId})
        AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY m.created_at DESC LIMIT 100`;
    const handoffContextRows = yield* sql<{
      readonly id: string;
      readonly source: ThreadId;
      readonly target: ThreadId;
      readonly kind: string;
      readonly strategy: string | null;
      readonly preview: string | null;
      readonly createdAt: string;
    }>`
      SELECT ct.context_transfer_id AS id, s.thread_id AS source, t.thread_id AS target,
        ct.type AS kind,
        coalesce(json_extract(h.payload_json, '$.strategy'), json_extract(ct.payload_json, '$.resolution.strategy')) AS strategy,
        substr(nullif(trim(json_extract(h.payload_json, '$.summaryText')), ''), 1, 240) AS preview,
        ct.updated_at AS createdAt
      FROM orchestration_v2_projection_context_transfers ct
      JOIN orchestration_v2_projection_threads s ON s.thread_id = ct.source_thread_id AND s.project_id = ${projectId}
      JOIN orchestration_v2_projection_threads t ON t.thread_id = ct.target_thread_id AND t.project_id = ${projectId}
      LEFT JOIN orchestration_v2_projection_context_handoffs h
        ON h.context_handoff_id = json_extract(ct.payload_json, '$.resolution.contextHandoffId')
      WHERE ct.source_thread_id <> ct.target_thread_id
        AND ct.status NOT IN ('failed', 'superseded')
        AND (ct.target_thread_id = ${threadId} OR ct.source_thread_id = ${threadId})
        AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY ct.updated_at DESC LIMIT 100`;
    const agentMessageContextRows = yield* sql<{
      readonly messageId: string;
      readonly source: ThreadId;
      readonly target: ThreadId;
      readonly senderTitle: string | null;
      readonly preview: string | null;
      readonly createdAt: string;
    }>`
      SELECT m.message_id AS messageId, s.thread_id AS source, t.thread_id AS target,
        s.title AS senderTitle,
        substr(nullif(trim(json_extract(m.payload_json, '$.text')), ''), 1, 240) AS preview,
        m.created_at AS createdAt
      FROM orchestration_v2_projection_messages m
      JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id AND t.project_id = ${projectId}
      JOIN orchestration_v2_projection_threads s
        ON s.thread_id = json_extract(m.payload_json, '$.senderThreadId')
        AND s.project_id = ${projectId}
      WHERE m.streaming = 0
        AND json_extract(m.payload_json, '$.senderThreadId') IS NOT NULL
        AND s.thread_id <> t.thread_id
        AND (t.thread_id = ${threadId} OR s.thread_id = ${threadId})
        AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY m.created_at DESC LIMIT 100`;

    const heldContext: WorkshopHeldContextItem[] = [
      ...recordRows
        .filter((row) => row.status === "delivered")
        .map((row) => ({
          id: `transfer:${row.id}`.slice(0, 200),
          origin: "transfer" as const,
          direction: (row.source === threadId ? "outgoing" : "incoming") as "incoming" | "outgoing",
          source: row.source,
          target: row.target,
          kind: row.kind,
          title: row.reason,
          preview: summarizeTransferPayload(row.kind, row.payload),
          createdAt: row.decidedAt ?? row.createdAt,
          transferId: row.id,
        })),
      ...droppedContextRows.map((row) => ({
        id: `dropped:${row.messageId}:${row.source}`.slice(0, 200),
        origin: "dropped" as const,
        direction: (row.target === threadId ? "incoming" : "outgoing") as "incoming" | "outgoing",
        source: row.source,
        target: row.target,
        kind: "dropped_thread",
        title: row.title && row.title.trim() ? row.title.trim() : row.source,
        preview: row.preview,
        createdAt: row.createdAt,
        transferId: null,
      })),
      ...handoffContextRows.map((row) => ({
        id: `handoff:${row.id}`.slice(0, 200),
        origin: "handoff" as const,
        direction: (row.target === threadId ? "incoming" : "outgoing") as "incoming" | "outgoing",
        source: row.source,
        target: row.target,
        kind: row.kind,
        title: row.strategy ? `${row.kind} (${row.strategy})` : row.kind,
        preview: row.preview,
        createdAt: row.createdAt,
        transferId: null,
      })),
      ...agentMessageContextRows.map((row) => ({
        id: `agent_message:${row.messageId}`.slice(0, 200),
        origin: "agent_message" as const,
        direction: (row.target === threadId ? "incoming" : "outgoing") as "incoming" | "outgoing",
        source: row.source,
        target: row.target,
        kind: "agent_message",
        title: row.senderTitle && row.senderTitle.trim() ? row.senderTitle.trim() : row.source,
        preview: row.preview,
        createdAt: row.createdAt,
        transferId: null,
      })),
    ]
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);

    return {
      records,
      detail,
      messages,
      artifacts,
      links: [],
      pending: [],
      globalKnowledge: [],
      heldContext,
    } satisfies WorkshopResult;
  });
  return (request: WorkshopRequest) =>
    sql
      .withTransaction(transact(request))
      .pipe(Effect.mapError((error) => (isWorkshopError(error) ? error : unavailable)));
});
