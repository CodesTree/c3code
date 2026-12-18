import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN color TEXT NOT NULL DEFAULT 'indigo'
  `;
  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN conversation_style TEXT NOT NULL DEFAULT 'balanced'
  `;
  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN disabled_skills_json TEXT NOT NULL DEFAULT '[]'
  `;
  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN actions_json TEXT NOT NULL DEFAULT '{}'
  `;
  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN mcp_servers_json TEXT
  `;
  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN ask_before_acting TEXT NOT NULL DEFAULT 'smart'
  `;
  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN worktree_policy TEXT NOT NULL DEFAULT 'isolated'
  `;
  yield* sql`
    ALTER TABLE workshop_agents
    ADD COLUMN limits_json TEXT NOT NULL DEFAULT '{}'
  `;

  // Rebuild workshop_agent_sessions to add 'direct' (unified 1-on-1 Chat with agent) to kind CHECK.
  yield* sql`
    CREATE TABLE workshop_agent_sessions_next (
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
    INSERT INTO workshop_agent_sessions_next(
      id, project_id, agent_id, thread_id, kind, title, summary, status,
      worktree_path, branch, group_chat_message_id, created_at, updated_at
    )
    SELECT id, project_id, agent_id, thread_id, kind, title, summary, status,
      worktree_path, branch, group_chat_message_id, created_at, updated_at
    FROM workshop_agent_sessions
  `;
  yield* sql`DROP TABLE workshop_agent_sessions`;
  yield* sql`ALTER TABLE workshop_agent_sessions_next RENAME TO workshop_agent_sessions`;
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
});
