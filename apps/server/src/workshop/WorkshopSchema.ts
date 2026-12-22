import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const WORKSHOP_SCHEMA_MIGRATIONS = [
  "w001_v2_base",
  "w002_workflows_usage_direct_chats",
] as const;

export type WorkshopSchemaMigrationId = (typeof WORKSHOP_SCHEMA_MIGRATIONS)[number];

const hasColumn = Effect.fn("WorkshopSchema.hasColumn")(function* (
  sql: SqlClient.SqlClient,
  tableName: string,
  columnName: string,
) {
  const cols = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${tableName})
  `;
  return cols.some((col) => col.name === columnName);
});

const tableExists = Effect.fn("WorkshopSchema.tableExists")(function* (
  sql: SqlClient.SqlClient,
  tableName: string,
) {
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${tableName}
  `;
  return rows.length > 0;
});

/**
 * Pure read-only check so CLI commands opening an already-current database
 * (or connections with `PRAGMA query_only = ON`) take zero write locks.
 */
export const hasPendingWorkshopMigrations = Effect.fn("WorkshopSchema.hasPending")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const exists = yield* tableExists(sql, "workshop_schema_migrations");
  if (!exists) return true;
  const applied = yield* sql<{ readonly id: string }>`
    SELECT id FROM workshop_schema_migrations
  `;
  const appliedSet = new Set(applied.map((row) => row.id));
  return WORKSHOP_SCHEMA_MIGRATIONS.some((id) => !appliedSet.has(id));
});

const applyW001Base = Effect.fn("WorkshopSchema.w001_v2_base")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_agents (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('user', 'project')),
      project_id TEXT,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      role_description TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT 'indigo',
      conversation_style TEXT NOT NULL DEFAULT 'balanced',
      is_starter INTEGER NOT NULL DEFAULT 0 CHECK (is_starter IN (0, 1)),
      starter_key TEXT,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      provider_instance_id TEXT,
      model TEXT,
      model_options_json TEXT,
      tuning_thread_id TEXT,
      disabled_skills_json TEXT NOT NULL DEFAULT '[]',
      actions_json TEXT NOT NULL DEFAULT '{}',
      mcp_servers_json TEXT,
      ask_before_acting TEXT NOT NULL DEFAULT 'smart',
      worktree_policy TEXT NOT NULL DEFAULT 'isolated',
      limits_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((scope = 'user' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
    )
  `;
  // Guard against databases upgraded from 148 without 149 columns.
  const optionalAgentColumns: ReadonlyArray<readonly [string, string]> = [
    ["color", "ALTER TABLE workshop_agents ADD COLUMN color TEXT NOT NULL DEFAULT 'indigo'"],
    [
      "conversation_style",
      "ALTER TABLE workshop_agents ADD COLUMN conversation_style TEXT NOT NULL DEFAULT 'balanced'",
    ],
    [
      "disabled_skills_json",
      "ALTER TABLE workshop_agents ADD COLUMN disabled_skills_json TEXT NOT NULL DEFAULT '[]'",
    ],
    [
      "actions_json",
      "ALTER TABLE workshop_agents ADD COLUMN actions_json TEXT NOT NULL DEFAULT '{}'",
    ],
    ["mcp_servers_json", "ALTER TABLE workshop_agents ADD COLUMN mcp_servers_json TEXT"],
    [
      "ask_before_acting",
      "ALTER TABLE workshop_agents ADD COLUMN ask_before_acting TEXT NOT NULL DEFAULT 'smart'",
    ],
    [
      "worktree_policy",
      "ALTER TABLE workshop_agents ADD COLUMN worktree_policy TEXT NOT NULL DEFAULT 'isolated'",
    ],
    [
      "limits_json",
      "ALTER TABLE workshop_agents ADD COLUMN limits_json TEXT NOT NULL DEFAULT '{}'",
    ],
  ];
  for (const [col, ddl] of optionalAgentColumns) {
    if (!(yield* hasColumn(sql, "workshop_agents", col))) {
      yield* sql.unsafe(ddl);
    }
  }
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS workshop_agents_starter_key_idx
    ON workshop_agents(starter_key)
    WHERE starter_key IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_agents_scope_project_idx
    ON workshop_agents(scope, project_id, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_project_roster (
      project_id TEXT NOT NULL,
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      added_at TEXT NOT NULL,
      PRIMARY KEY (project_id, agent_id)
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_agent_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('coding', 'tuning', 'direct', 'general_subagent', 'review')),
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'paused', 'cancelled')),
      worktree_path TEXT,
      branch TEXT,
      group_chat_message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_agent_sessions_agent_idx
    ON workshop_agent_sessions(agent_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_agent_sessions_project_idx
    ON workshop_agent_sessions(project_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_agent_sessions_thread_idx
    ON workshop_agent_sessions(thread_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_group_messages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      sender_kind TEXT NOT NULL CHECK (sender_kind IN ('user', 'agent', 'system')),
      agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
      content TEXT NOT NULL,
      related_thread_id TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_group_messages_project_idx
    ON workshop_group_messages(project_id, created_at ASC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_inbox_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('takeaway', 'subagent_output', 'pause_gate', 'learning_proposal')),
      gate_kind TEXT CHECK (
        gate_kind IS NULL OR
        gate_kind IN ('external_action', 'budget_limit', 'loop_limit', 'product_decision', 'recovery', 'escalation')
      ),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected', 'dismissed')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
      thread_id TEXT,
      action_payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      decided_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_inbox_items_project_idx
    ON workshop_inbox_items(project_id, status, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_project_settings (
      project_id TEXT PRIMARY KEY,
      max_spend_usd REAL NOT NULL DEFAULT 25.0,
      max_agent_turns INTEGER NOT NULL DEFAULT 12,
      max_retries INTEGER NOT NULL DEFAULT 2,
      active_execution_status TEXT NOT NULL DEFAULT 'idle' CHECK (
        active_execution_status IN ('idle', 'running', 'paused', 'interrupted')
      ),
      agent_turns_used INTEGER NOT NULL DEFAULT 0,
      retries_used INTEGER NOT NULL DEFAULT 0,
      verify_command TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_session_links (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      source_thread_id TEXT NOT NULL,
      target_thread_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('manual_link', 'factory_spawn', 'factory_collab')),
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      CHECK (source_thread_id <> target_thread_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_session_links_project_idx
    ON workshop_session_links(project_id, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_group_rooms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      routing_mode TEXT NOT NULL DEFAULT 'everyone' CHECK (routing_mode IN ('everyone', 'lead')),
      lead_agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'idle' CHECK (
        status IN ('idle', 'running', 'settled', 'bounded', 'paused')
      ),
      active_agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
      active_round INTEGER NOT NULL DEFAULT 0,
      active_discussion_id TEXT,
      continue_grants INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_group_rooms_project_idx
    ON workshop_group_rooms(project_id, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_group_room_members (
      room_id TEXT NOT NULL REFERENCES workshop_group_rooms(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      seen_through_seq INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL,
      PRIMARY KEY (room_id, agent_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_group_room_members_room_idx
    ON workshop_group_room_members(room_id, position ASC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_group_room_events (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES workshop_group_rooms(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (
        kind IN (
          'user', 'member', 'handoff', 'assignment', 'workflow_update',
          'settled', 'bounded', 'stopped', 'system', 'error'
        )
      ),
      agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
      agent_name TEXT,
      agent_slug TEXT,
      agent_color TEXT,
      round_index INTEGER,
      discussion_id TEXT,
      content TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE (room_id, seq)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_group_room_events_room_seq_idx
    ON workshop_group_room_events(room_id, seq ASC)
  `;
});

const applyW002WorkflowsUsageDirectChats = Effect.fn(
  "WorkshopSchema.w002_workflows_usage_direct_chats",
)(function* (sql: SqlClient.SqlClient) {
  // 1. Dedicated per-(agent, project) direct chat registry so &agent summons never collide.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_direct_chats (
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (agent_id, project_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_direct_chats_project_idx
    ON workshop_direct_chats(project_id, updated_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_direct_chats_thread_idx
    ON workshop_direct_chats(thread_id)
  `;
  // Backfill existing project-scoped tuning_thread_id entries into workshop_direct_chats.
  yield* sql`
    INSERT OR IGNORE INTO workshop_direct_chats(agent_id, project_id, thread_id, created_at, updated_at)
    SELECT id, project_id, tuning_thread_id, created_at, updated_at
    FROM workshop_agents
    WHERE scope = 'project' AND project_id IS NOT NULL AND tuning_thread_id IS NOT NULL
  `;
  // Backfill legacy tuning/direct sessions created by WorkshopAgentsService (excluding "&slug" summons).
  yield* sql`
    INSERT OR IGNORE INTO workshop_direct_chats(agent_id, project_id, thread_id, created_at, updated_at)
    SELECT s.agent_id, s.project_id, s.thread_id, s.created_at, s.updated_at
    FROM workshop_agent_sessions s
    WHERE (s.kind = 'tuning' OR (s.kind = 'direct' AND s.summary NOT LIKE 'Summoned via &%'))
      AND s.rowid = (
        SELECT MAX(s2.rowid)
        FROM workshop_agent_sessions s2
        WHERE s2.agent_id = s.agent_id
          AND s2.project_id = s.project_id
          AND (s2.kind = 'tuning' OR (s2.kind = 'direct' AND s2.summary NOT LIKE 'Summoned via &%'))
      )
  `;

  // 2. Durable Workshop Workflow tables.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_workflow_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      template_key TEXT NOT NULL CHECK (
        template_key IN ('feature-delivery', 'bugfix-triage', 'scheduled-audit')
      ),
      source_room_id TEXT REFERENCES workshop_group_rooms(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'running' CHECK (
        status IN ('running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted')
      ),
      current_step_key TEXT,
      hop_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_workflow_runs_project_idx
    ON workshop_workflow_runs(project_id, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_workflow_step_runs (
      id TEXT PRIMARY KEY,
      workflow_run_id TEXT NOT NULL REFERENCES workshop_workflow_runs(id) ON DELETE CASCADE,
      step_key TEXT NOT NULL,
      step_kind TEXT NOT NULL CHECK (
        step_kind IN ('evaluate', 'diagnose', 'build', 'verify', 'review', 'deliver', 'distill', 'inspect')
      ),
      agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
      thread_id TEXT,
      worktree_path TEXT,
      branch TEXT,
      checkpoint_ref TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'running', 'completed', 'failed', 'skipped', 'paused', 'cancelled')
      ),
      attempt INTEGER NOT NULL DEFAULT 1,
      output_json TEXT,
      summary TEXT NOT NULL DEFAULT '',
      error TEXT,
      started_at TEXT,
      completed_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_workflow_step_runs_run_idx
    ON workshop_workflow_step_runs(workflow_run_id, started_at ASC, id ASC)
  `;

  // 3. Per-turn billed token usage captured from sessionless group chat rooms.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workshop_room_turn_usage (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      room_id TEXT NOT NULL REFERENCES workshop_group_rooms(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      provider_instance_id TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workshop_room_turn_usage_project_agent_idx
    ON workshop_room_turn_usage(project_id, agent_id, created_at DESC)
  `;

  // 4. User-configured project verify_command for workflow verify steps.
  if (!(yield* hasColumn(sql, "workshop_project_settings", "verify_command"))) {
    yield* sql`ALTER TABLE workshop_project_settings ADD COLUMN verify_command TEXT`;
  }

  // 5. Rebuild workshop_inbox_items if its CHECK constraint lacks 'learning_proposal' or 'escalation'.
  const [inboxSchema] = yield* sql<{ readonly sql: string | null }>`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workshop_inbox_items'
  `;
  if (
    inboxSchema?.sql &&
    (!inboxSchema.sql.includes("learning_proposal") || !inboxSchema.sql.includes("escalation"))
  ) {
    yield* sql`
      CREATE TABLE workshop_inbox_items_next (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (
          kind IN ('takeaway', 'subagent_output', 'pause_gate', 'learning_proposal')
        ),
        gate_kind TEXT CHECK (
          gate_kind IS NULL OR
          gate_kind IN (
            'external_action', 'budget_limit', 'loop_limit', 'product_decision', 'recovery', 'escalation'
          )
        ),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected', 'dismissed')),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
        thread_id TEXT,
        action_payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        decided_at TEXT
      )
    `;
    yield* sql`
      INSERT INTO workshop_inbox_items_next(
        id, project_id, kind, gate_kind, status, title, body, agent_id, thread_id,
        action_payload_json, created_at, decided_at
      )
      SELECT id, project_id, kind, gate_kind, status, title, body, agent_id, thread_id,
        action_payload_json, created_at, decided_at
      FROM workshop_inbox_items
    `;
    yield* sql`DROP TABLE workshop_inbox_items`;
    yield* sql`ALTER TABLE workshop_inbox_items_next RENAME TO workshop_inbox_items`;
    yield* sql`
      CREATE INDEX workshop_inbox_items_project_idx
      ON workshop_inbox_items(project_id, status, created_at DESC)
    `;
  }

  // 6. Rebuild workshop_group_room_events if its CHECK constraint lacks 'assignment' or 'workflow_update'.
  const [eventsSchema] = yield* sql<{ readonly sql: string | null }>`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workshop_group_room_events'
  `;
  if (
    eventsSchema?.sql &&
    (!eventsSchema.sql.includes("assignment") || !eventsSchema.sql.includes("workflow_update"))
  ) {
    yield* sql`
      CREATE TABLE workshop_group_room_events_next (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL REFERENCES workshop_group_rooms(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (
          kind IN (
            'user', 'member', 'handoff', 'assignment', 'workflow_update',
            'settled', 'bounded', 'stopped', 'system', 'error'
          )
        ),
        agent_id TEXT REFERENCES workshop_agents(id) ON DELETE SET NULL,
        agent_name TEXT,
        agent_slug TEXT,
        agent_color TEXT,
        round_index INTEGER,
        discussion_id TEXT,
        content TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE (room_id, seq)
      )
    `;
    yield* sql`
      INSERT INTO workshop_group_room_events_next(
        id, room_id, seq, kind, agent_id, agent_name, agent_slug, agent_color,
        round_index, discussion_id, content, metadata_json, created_at
      )
      SELECT id, room_id, seq, kind, agent_id, agent_name, agent_slug, agent_color,
        round_index, discussion_id, content, metadata_json, created_at
      FROM workshop_group_room_events
    `;
    yield* sql`DROP TABLE workshop_group_room_events`;
    yield* sql`ALTER TABLE workshop_group_room_events_next RENAME TO workshop_group_room_events`;
    yield* sql`
      CREATE INDEX workshop_group_room_events_room_seq_idx
      ON workshop_group_room_events(room_id, seq ASC)
    `;
  }
});

/**
 * Idempotently runs all pending Workshop schema migrations inside a standalone
 * `workshop_schema_migrations` registry, keeping future Workshop DDL off core `Migrations.ts`.
 */
export const runWorkshopMigrations = Effect.fn("WorkshopSchema.runWorkshopMigrations")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const pending = yield* hasPendingWorkshopMigrations();
    if (!pending) return [] as readonly WorkshopSchemaMigrationId[];

    const appliedNow: WorkshopSchemaMigrationId[] = [];
    const now = DateTime.formatIso(yield* DateTime.now);

    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
        CREATE TABLE IF NOT EXISTS workshop_schema_migrations (
          id TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        )
      `;
        const existing = yield* sql<{ readonly id: string }>`
        SELECT id FROM workshop_schema_migrations
      `;
        const appliedSet = new Set(existing.map((row) => row.id));

        if (!appliedSet.has("w001_v2_base")) {
          yield* applyW001Base(sql);
          yield* sql`
          INSERT INTO workshop_schema_migrations(id, applied_at)
          VALUES('w001_v2_base', ${now})
        `;
          appliedNow.push("w001_v2_base");
        }

        if (!appliedSet.has("w002_workflows_usage_direct_chats")) {
          yield* applyW002WorkflowsUsageDirectChats(sql);
          yield* sql`
          INSERT INTO workshop_schema_migrations(id, applied_at)
          VALUES('w002_workflows_usage_direct_chats', ${now})
        `;
          appliedNow.push("w002_workflows_usage_direct_chats");
        }
      }),
    );

    return appliedNow as readonly WorkshopSchemaMigrationId[];
  },
);
