import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import { isWorkshopHostAuthorized } from "./workshopAuth.ts";
import * as WorkshopSessionGraph from "./WorkshopSessionGraph.ts";

function makeTestLayer() {
  const base = Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" }), NodeCrypto.layer);
  return Layer.merge(base, WorkshopSessionGraph.layer.pipe(Layer.provide(base)));
}

const seedProjectAndThread = Effect.fn("seedProjectAndThread")(function* (
  projectId: string,
  threadId: string,
  title: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-12-17T00:00:00.000Z";
  yield* sql`
    INSERT OR IGNORE INTO projection_projects(
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    )
    VALUES(${projectId}, ${projectId}, ${`/workspace/${projectId}`}, '[]', ${now}, ${now})
  `;
  yield* sql`
    INSERT OR IGNORE INTO orchestration_v2_projection_threads(
      thread_id, project_id, title, default_provider, runtime_mode,
      interaction_mode, created_at, updated_at, payload_json
    )
    VALUES(
      ${threadId}, ${projectId}, ${title}, 'codex', 'approval-required',
      'default', ${now}, ${now}, '{}'
    )
  `;
});

it("restricts Workshop RPCs to host bootstrap sessions", () => {
  assert.isTrue(isWorkshopHostAuthorized("desktop-bootstrap"));
  assert.isTrue(isWorkshopHostAuthorized("administrative-bootstrap"));
  for (const subject of ["one-time-token", "mcp-client", "cli-issued-session", "cloud-connect"]) {
    assert.isFalse(isWorkshopHostAuthorized(subject));
  }
});

it.effect(
  "auto-wires Factory badges and links, supports one-step manual links, and blocks cross-project linking",
  () => {
    const layer = makeTestLayer();
    return Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const graph = yield* WorkshopSessionGraph.WorkshopSessionGraph;
      const now = "2026-12-17T00:00:00.000Z";

      yield* seedProjectAndThread("proj-1", "t-1", "Backend Task");
      yield* seedProjectAndThread("proj-1", "t-2", "Frontend Task");
      yield* seedProjectAndThread("proj-2", "t-other", "Other Project Task");

      // Seed a Factory agent + opened session + auto-wired factory_collab link.
      yield* sql`
        INSERT INTO workshop_agents(
          id, scope, project_id, slug, name, role_description, is_starter, starter_key,
          is_active, created_at, updated_at
        )
        VALUES('agent-be', 'user', NULL, 'backend-builder', 'Backend Builder', 'Backend', 1, 'backend_builder', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO workshop_agent_sessions(
          id, project_id, agent_id, thread_id, kind, title, summary, status, branch, created_at, updated_at
        )
        VALUES('sess-1', 'proj-1', 'agent-be', 't-1', 'coding', 'Backend Task', 'Done', 'completed', 'workshop/backend-1', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO workshop_session_links(
          id, project_id, source_thread_id, target_thread_id, kind, label, created_at
        )
        VALUES('wl-auto', 'proj-1', 't-1', 't-2', 'factory_collab', 'Group Chat collab', ${now})
      `;

      // 1. Overview returns auto-wired Factory links + owning agent badge.
      const overview = yield* graph.handle({
        action: { type: "overview", projectId: ProjectId.make("proj-1") },
      });
      assert.strictEqual(overview.links.length, 1);
      assert.strictEqual(overview.links[0]?.origin, "factory_collab");
      assert.strictEqual(overview.agentBadges.length, 1);
      assert.strictEqual(overview.agentBadges[0]?.agentName, "Backend Builder");
      assert.strictEqual(overview.agentBadges[0]?.branch, "workshop/backend-1");

      // 2. Lightweight one-step link between two normal/project sessions works immediately (zero review tokens).
      const linked = yield* graph.handle({
        action: {
          type: "link",
          projectId: ProjectId.make("proj-1"),
          source: ThreadId.make("t-2"),
          target: ThreadId.make("t-1"),
          label: "Follow-up UI check",
        },
      });
      const manualEdge = linked.links.find((l) => l.origin === "manual_link");
      assert.isDefined(manualEdge);
      assert.strictEqual(manualEdge?.latestSummary, "Follow-up UI check");

      // 3. Cross-project linking is strictly rejected.
      const crossErr = yield* graph
        .handle({
          action: {
            type: "link",
            projectId: ProjectId.make("proj-1"),
            source: ThreadId.make("t-1"),
            target: ThreadId.make("t-other"),
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(crossErr.reason, "unavailable");

      // 4. Unlink removes only manual_link cleanly.
      const afterUnlink = yield* graph.handle({
        action: {
          type: "unlink",
          projectId: ProjectId.make("proj-1"),
          linkId: manualEdge!.id!,
        },
      });
      assert.isFalse(afterUnlink.links.some((l) => l.origin === "manual_link"));
      assert.isTrue(afterUnlink.links.some((l) => l.origin === "factory_collab"));
    }).pipe(Effect.provide(layer));
  },
);
