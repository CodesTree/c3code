import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { MessageId, ProjectId, ThreadId, type WorkshopRequest } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "./persistence/Migrations.ts";
import * as WorkshopTransfers from "./WorkshopTransfers.ts";

it("restricts reviews to host bootstrap sessions", () => {
  assert.isTrue(WorkshopTransfers.authorized("desktop-bootstrap"));
  for (const subject of ["one-time-token", "mcp-client", "cli-issued-session", "cloud-connect"])
    assert.isFalse(WorkshopTransfers.authorized(subject));
});

it.effect(
  "holds interrupted transfers until a new review and checks both endpoints on delivery",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES('p','P','/p','[]','','')`;
      for (const id of ["a", "b"])
        yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${id},'p','T','codex','default','default','','','{}')`;
      const a = ThreadId.make("a"),
        b = ThreadId.make("b");
      const request = (action: WorkshopRequest["action"], threadId = a) => ({
        projectId: ProjectId.make("p"),
        threadId,
        action,
      });
      const first = yield* WorkshopTransfers.make;
      const id = "one";
      yield* first(
        request({
          type: "prepare",
          id,
          target: b,
          reason: "verify",
          content: { kind: "note", text: "private" },
        }),
      );
      const inspect = request({ type: "inspect", id });
      const token = (yield* first(inspect)).detail?.review;
      if (!token) throw new Error("Expected review token");
      const next = yield* WorkshopTransfers.make;
      assert.isTrue(yield* Effect.isFailure(next(request({ type: "deliver", id, review: token }))));
      assert.isEmpty((yield* next(request({ type: "list" }, b))).records);

      const message = MessageId.make("reply");
      yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
        VALUES('reply','a','assistant',0,'1','2','{"text":"original"}'),('other','b','user',0,'1','2','{"text":"secret"}')`;
      const prepare = {
        type: "prepare",
        id: "event",
        target: b,
        reason: "follow up",
        content: { kind: "reply", message },
      } as const;
      yield* next(request(prepare));
      assert.isTrue(yield* Effect.isFailure(next(request({ ...prepare, id: "duplicate" }))));
      assert.isTrue(
        yield* Effect.isFailure(
          next(
            request({
              ...prepare,
              id: "foreign",
              content: { kind: "selection", messages: [MessageId.make("other")] },
            }),
          ),
        ),
      );
      yield* next(request({ ...prepare, id: "history", content: { kind: "history" } }));
      yield* sql`DELETE FROM orchestration_v2_projection_messages`;
      const history = (yield* next(request({ type: "inspect", id: "history" }))).detail?.payload;
      assert.include(history, "original");
      assert.notInclude(history, "secret");
      const review = (yield* next(inspect)).detail?.review;
      if (!review) throw new Error("Expected fresh review");
      const confirm = request({ type: "deliver", id, review });
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='q' WHERE thread_id='b'`;
      assert.isTrue(yield* Effect.isFailure(next(confirm)));
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='p' WHERE thread_id='b'`;
      assert.isTrue(yield* Effect.isFailure(next(confirm)));
      const fresh = (yield* next(inspect)).detail?.review;
      if (!fresh) throw new Error("Expected a new review after the project changed");
      const deliver = request({ type: "deliver", id, review: fresh });
      yield* next(deliver);
      assert.isTrue(yield* Effect.isFailure(next(deliver)));
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='q' WHERE thread_id='a'`;
      assert.isEmpty((yield* next(request({ type: "list" }, b))).records);
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='p' WHERE thread_id='a'`;
      assert.include((yield* next(request({ type: "inspect", id }, b))).detail?.payload, "private");
      yield* next(request({ type: "revoke", id }));
      assert.isTrue(yield* Effect.isFailure(next(request({ type: "inspect", id }, b))));
    }).pipe(
      Effect.provide(
        Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), NodeCrypto.layer),
      ),
    ),
);
