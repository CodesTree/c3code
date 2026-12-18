import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE workshop_global_knowledge (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('skill', 'policy', 'profile', 'lesson')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'revoked')),
      CHECK ((status = 'pending') = (decided_at IS NULL))
    )
  `;
  yield* sql`CREATE INDEX workshop_global_knowledge_status ON workshop_global_knowledge(status, created_at)`;
});
