import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import {
  WORKSHOP_SCHEMA_MIGRATIONS,
  hasPendingWorkshopMigrations,
  runWorkshopMigrations,
} from "./WorkshopSchema.ts";

describe("WorkshopSchema", () => {
  it.effect(
    "upgrades a database migrated through 150, preserves rows, adds workflow & direct-chat tables, and stays read-only under query_only",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        assert.isTrue(yield* hasPendingWorkshopMigrations());

        // Seed legacy rows before w002 rebuilds workshop_inbox_items & workshop_group_room_events.
        yield* sql`
          INSERT INTO workshop_agents(
            id, scope, project_id, slug, name, role_description, is_starter, starter_key,
            is_active, tuning_thread_id, created_at, updated_at
          )
          VALUES(
            'agent-proj-1', 'project', 'proj-1', 'builder', 'Builder', 'Builds stuff',
            0, NULL, 1, 'thread-direct-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO workshop_inbox_items(
            id, project_id, kind, gate_kind, status, title, body, agent_id, thread_id,
            action_payload_json, created_at, decided_at
          )
          VALUES(
            'wi-legacy', 'proj-1', 'takeaway', NULL, 'open', 'Legacy item', 'Body',
            'agent-proj-1', NULL, '{}', '2026-01-01T00:00:00.000Z', NULL
          )
        `;
        yield* sql`
          INSERT INTO workshop_group_rooms(
            id, project_id, name, created_at, updated_at
          )
          VALUES('room-1', 'proj-1', 'Room 1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
        `;
        yield* sql`
          INSERT INTO workshop_group_room_events(
            id, room_id, seq, kind, content, created_at
          )
          VALUES('ev-1', 'room-1', 1, 'user', 'Hello room', '2026-01-01T00:00:00.000Z')
        `;

        const applied = yield* runWorkshopMigrations();
        assert.deepStrictEqual(applied, [...WORKSHOP_SCHEMA_MIGRATIONS]);
        assert.isFalse(yield* hasPendingWorkshopMigrations());

        // Verify direct chat backfill and preserved legacy rows.
        const directChats = yield* sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM workshop_direct_chats
          WHERE agent_id = 'agent-proj-1' AND project_id = 'proj-1'
        `;
        assert.deepStrictEqual(directChats, [{ thread_id: "thread-direct-1" }]);

        // Verify expanded CHECK constraints accept new kinds.
        yield* sql`
          INSERT INTO workshop_inbox_items(
            id, project_id, kind, gate_kind, status, title, body, agent_id, thread_id,
            action_payload_json, created_at, decided_at
          )
          VALUES(
            'wi-learn', 'proj-1', 'learning_proposal', NULL, 'open', 'Memory update', 'Diff',
            'agent-proj-1', NULL, '{}', '2026-01-01T00:00:01.000Z', NULL
          )
        `;
        yield* sql`
          INSERT INTO workshop_group_room_events(
            id, room_id, seq, kind, content, created_at
          )
          VALUES('ev-2', 'room-1', 2, 'assignment', 'Assigned @builder', '2026-01-01T00:00:01.000Z')
        `;
        yield* sql`
          INSERT INTO workshop_group_room_events(
            id, room_id, seq, kind, content, created_at
          )
          VALUES('ev-3', 'room-1', 3, 'workflow_update', 'Workflow started', '2026-01-01T00:00:02.000Z')
        `;

        const inboxCount = yield* sql<{ readonly cnt: number }>`
          SELECT COUNT(*) AS cnt FROM workshop_inbox_items
        `;
        assert.strictEqual(inboxCount[0]?.cnt, 2);

        // Verify query_only mode takes zero write locks on an already-migrated DB.
        yield* sql`PRAGMA query_only = ON`;
        assert.isFalse(yield* hasPendingWorkshopMigrations());
        assert.deepStrictEqual(yield* runWorkshopMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
