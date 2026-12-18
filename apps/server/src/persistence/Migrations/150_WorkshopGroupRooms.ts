import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE workshop_group_rooms (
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
    CREATE INDEX workshop_group_rooms_project_idx
    ON workshop_group_rooms(project_id, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE workshop_group_room_members (
      room_id TEXT NOT NULL REFERENCES workshop_group_rooms(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES workshop_agents(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      seen_through_seq INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL,
      PRIMARY KEY (room_id, agent_id)
    )
  `;
  yield* sql`
    CREATE INDEX workshop_group_room_members_room_idx
    ON workshop_group_room_members(room_id, position ASC)
  `;

  yield* sql`
    CREATE TABLE workshop_group_room_events (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES workshop_group_rooms(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (
        kind IN ('user', 'member', 'handoff', 'settled', 'bounded', 'stopped', 'system', 'error')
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
    CREATE INDEX workshop_group_room_events_room_seq_idx
    ON workshop_group_room_events(room_id, seq ASC)
  `;
});
