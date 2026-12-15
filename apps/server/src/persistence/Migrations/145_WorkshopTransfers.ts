import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE workshop_transfers (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      source TEXT NOT NULL,
      target TEXT,
      reason TEXT NOT NULL,
      kind TEXT NOT NULL,
      event_id TEXT,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'revoked')),
      CHECK (source <> target),
      CHECK ((status = 'pending') = (decided_at IS NULL)),
      UNIQUE (project_id, source, target, event_id)
    )
  `;
  yield* sql`CREATE INDEX workshop_outbox ON workshop_transfers(project_id, source, created_at)`;
  yield* sql`CREATE INDEX workshop_inbox ON workshop_transfers(project_id, target, created_at)`;
});
