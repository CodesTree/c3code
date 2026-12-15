import {
  WorkshopError,
  type WorkshopGlobalKnowledgeSummary,
  type WorkshopGraphLink,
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
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const isWorkshopError = Schema.is(WorkshopError);
const ARTIFACT_TYPES = ["command_execution", "dynamic_tool", "file_change", "mcp_tool"] as const;

function provenanceForKind(kind: WorkshopSummary["kind"]): WorkshopProvenance {
  if (kind === "artifacts") return "original";
  if (kind === "note" || kind === "handoff") return "summary";
  return "reconstructed";
}

function extractSnapshotIds(payload: unknown, key: "messages" | "artifacts"): string[] {
  if (!payload || typeof payload !== "object") return [];
  const entries = (payload as Record<string, unknown>)[key];
  if (!Array.isArray(entries)) return [];
  const ids: string[] = [];
  for (const entry of entries) {
    if (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
      ids.push((entry as { id: string }).id);
    }
  }
  return [...new Set(ids)];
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
  const parsed = yield* decodePayload(payloadJson).pipe(Effect.orElseSucceed(() => null));
  const sql = yield* SqlClient.SqlClient;
  if (kind === "artifacts") {
    const ids = extractSnapshotIds(parsed, "artifacts");
    if (!ids.length) return false;
    const [row] = yield* sql<{ count: number }>`
      SELECT count(*) AS count FROM orchestration_v2_projection_turn_items
      WHERE thread_id=${sourceThreadId} AND turn_item_id IN ${sql.in(ids)}`;
    return (row?.count ?? 0) < ids.length;
  }
  const ids = extractSnapshotIds(parsed, "messages");
  if (!ids.length) return false;
  const [row] = yield* sql<{ count: number }>`
    SELECT count(*) AS count FROM orchestration_v2_projection_messages
    WHERE thread_id=${sourceThreadId} AND message_id IN ${sql.in(ids)}`;
  return (row?.count ?? 0) < ids.length;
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
        const scope = request.action.projectId
          ? sql`AND w.project_id = ${request.action.projectId}`
          : sql``;
        const links = yield* sql<WorkshopGraphLink>`
          SELECT DISTINCT w.project_id AS projectId, w.source, w.target
          FROM workshop_transfers w
          JOIN projection_projects p ON p.project_id = w.project_id
          JOIN orchestration_v2_projection_threads s ON s.thread_id = w.source AND s.project_id = w.project_id
          JOIN orchestration_v2_projection_threads t ON t.thread_id = w.target AND t.project_id = w.project_id
          WHERE w.status = 'delivered' AND w.target IS NOT NULL ${scope}
            AND p.archived_at IS NULL AND p.deleted_at IS NULL
            AND s.archived_at IS NULL AND s.deleted_at IS NULL
            AND t.archived_at IS NULL AND t.deleted_at IS NULL
          ORDER BY w.decided_at DESC LIMIT 200`;
        const pending = yield* sql<WorkshopPendingReview>`
          SELECT w.id, w.project_id AS projectId, w.source, w.target, w.kind, w.reason, w.created_at AS createdAt
          FROM workshop_transfers w
          JOIN projection_projects p ON p.project_id = w.project_id
          JOIN orchestration_v2_projection_threads s ON s.thread_id = w.source AND s.project_id = w.project_id
          WHERE w.status = 'pending' ${scope}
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
    const records = yield* sql<WorkshopSummary>`
      SELECT id,source,target,reason,kind,event_id AS eventId,status,created_at AS createdAt,decided_at AS decidedAt
      FROM workshop_transfers WHERE project_id=${projectId}
      AND (source=${threadId} OR (status='delivered' AND (target=${threadId} OR target IS NULL)
        AND EXISTS(SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.thread_id=workshop_transfers.source
          AND t.project_id=${projectId} AND t.deleted_at IS NULL AND t.archived_at IS NULL)))
      ORDER BY status='pending' DESC, created_at DESC LIMIT 100`;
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
    return {
      records,
      detail,
      messages,
      artifacts,
      links: [],
      pending: [],
      globalKnowledge: [],
    } satisfies WorkshopResult;
  });
  return (request: WorkshopRequest) =>
    sql
      .withTransaction(transact(request))
      .pipe(Effect.mapError((error) => (isWorkshopError(error) ? error : unavailable)));
});
