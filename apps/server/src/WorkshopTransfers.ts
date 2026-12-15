import {
  WorkshopError,
  type WorkshopRequest,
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
const unavailable = new WorkshopError({ reason: "unavailable" });
const stale = new WorkshopError({ reason: "stale" });

// Construct once per authenticated socket. Disconnecting invalidates even an unspent review.
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  let reviewed: { id: string; token: string; payload: string } | undefined;

  const transact = Effect.fn("WorkshopTransfers.transact")(function* ({
    projectId,
    threadId,
    action,
  }: WorkshopRequest) {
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
      if (action.content.kind !== "note" && action.content.kind !== "handoff")
        return yield* unavailable;
      const payload = yield* encodePayload(action.content);
      yield* sql`INSERT INTO workshop_transfers(id,project_id,source,target,reason,kind,payload,created_at)
        VALUES(${action.id},${projectId},${threadId},${action.target},${action.reason},${action.content.kind},${payload},${now})`;
    } else if (action.type !== "list") {
      const [row] = yield* sql<
        Pick<WorkshopSummary, "status" | "source" | "target"> & { payload: string }
      >`
        SELECT status,source,target,payload FROM workshop_transfers WHERE id=${action.id} AND project_id=${projectId}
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
            reviewed?.id !== action.id ||
            action.review !== reviewed.token ||
            reviewed.payload !== row.payload
          )
            return yield* stale;
          reviewed = undefined;
          yield* sql`UPDATE workshop_transfers SET status='delivered',decided_at=${now} WHERE id=${action.id} AND status='pending'`;
        } else {
          const review = row.status === "pending" ? yield* random.uuidV4() : null;
          if (review) reviewed = { id: action.id, token: review, payload: row.payload };
          detail = { id: action.id, payload: row.payload, review };
        }
      }
    }
    const records = yield* sql<WorkshopSummary>`
      SELECT id,source,target,reason,kind,event_id AS eventId,status,created_at AS createdAt,decided_at AS decidedAt
      FROM workshop_transfers WHERE project_id=${projectId}
      AND (source=${threadId} OR (status='delivered' AND (target=${threadId} OR target IS NULL)))
      ORDER BY status='pending' DESC, created_at DESC LIMIT 100`;
    return { records, detail, messages: [] } satisfies WorkshopResult;
  });
  return (request: WorkshopRequest) =>
    sql
      .withTransaction(transact(request))
      .pipe(Effect.mapError((error) => (isWorkshopError(error) ? error : unavailable)));
});
