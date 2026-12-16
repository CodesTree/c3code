import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE workshop_factory_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      objective TEXT NOT NULL,
      status TEXT NOT NULL CHECK (
        status IN (
          'interviewing',
          'awaiting_approval',
          'running',
          'paused',
          'blocked',
          'interrupted',
          'verified',
          'delivered',
          'cancelled'
        )
      ),
      complexity TEXT NOT NULL CHECK (complexity IN ('simple', 'moderate', 'complex')),
      autonomy TEXT NOT NULL CHECK (autonomy IN ('supervised', 'balanced', 'delegated', 'unattended')),
      provider_instance_id TEXT NOT NULL,
      provider_driver TEXT NOT NULL,
      model TEXT NOT NULL,
      state_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX workshop_factory_runs_project ON workshop_factory_runs(project_id, updated_at DESC)`;
  yield* sql`CREATE INDEX workshop_factory_runs_status ON workshop_factory_runs(status, updated_at DESC)`;
  yield* sql`
    CREATE TABLE workshop_factory_events (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES workshop_factory_runs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX workshop_factory_events_run ON workshop_factory_events(run_id, created_at ASC)`;
});
