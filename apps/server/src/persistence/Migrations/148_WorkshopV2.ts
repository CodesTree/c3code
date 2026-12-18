import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE workshop_agents (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('user', 'project')),
      project_id TEXT,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      role_description TEXT NOT NULL,
      is_starter INTEGER NOT NULL DEFAULT 0 CHECK (is_starter IN (0, 1)),
      starter_key TEXT,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      provider_instance_id TEXT,
      model TEXT,
      model_options_json TEXT,
      tuning_thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((scope = 'user' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX workshop_agents_starter_key_idx
    ON workshop_agents(starter_key)
    WHERE starter_key IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX workshop_agents_scope_project_idx
    ON workshop_agents(scope, project_id, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE workshop_project_roster (
      project_id TEXT NOT NULL,
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      added_at TEXT NOT NULL,
      PRIMARY KEY (project_id, agent_id)
    )
  `;

  yield* sql`
    CREATE TABLE workshop_agent_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('coding', 'tuning', 'general_subagent', 'review')),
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
    CREATE INDEX workshop_agent_sessions_agent_idx
    ON workshop_agent_sessions(agent_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX workshop_agent_sessions_project_idx
    ON workshop_agent_sessions(project_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX workshop_agent_sessions_thread_idx
    ON workshop_agent_sessions(thread_id)
  `;

  yield* sql`
    CREATE TABLE workshop_group_messages (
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
    CREATE INDEX workshop_group_messages_project_idx
    ON workshop_group_messages(project_id, created_at ASC)
  `;

  yield* sql`
    CREATE TABLE workshop_inbox_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('takeaway', 'subagent_output', 'pause_gate')),
      gate_kind TEXT CHECK (
        gate_kind IS NULL OR
        gate_kind IN ('external_action', 'budget_limit', 'loop_limit', 'product_decision', 'recovery')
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
    CREATE INDEX workshop_inbox_items_project_idx
    ON workshop_inbox_items(project_id, status, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE workshop_project_settings (
      project_id TEXT PRIMARY KEY,
      max_spend_usd REAL NOT NULL DEFAULT 25.0,
      max_agent_turns INTEGER NOT NULL DEFAULT 12,
      max_retries INTEGER NOT NULL DEFAULT 2,
      active_execution_status TEXT NOT NULL DEFAULT 'idle' CHECK (
        active_execution_status IN ('idle', 'running', 'paused', 'interrupted')
      ),
      agent_turns_used INTEGER NOT NULL DEFAULT 0,
      retries_used INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE workshop_session_links (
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
    CREATE INDEX workshop_session_links_project_idx
    ON workshop_session_links(project_id, created_at DESC)
  `;
});
