import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId, type WorkshopRequest } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "./persistence/Migrations.ts";
import * as WorkshopTransfers from "./WorkshopTransfers.ts";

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
      const review = (yield* next(inspect)).detail?.review;
      if (!review) throw new Error("Expected fresh review");
      const confirm = request({ type: "deliver", id, review });
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='q' WHERE thread_id='b'`;
      assert.isTrue(yield* Effect.isFailure(next(confirm)));
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='p' WHERE thread_id='b'`;
      yield* next(confirm);
      assert.isTrue(yield* Effect.isFailure(next(confirm)));
      assert.include((yield* next(request({ type: "inspect", id }, b))).detail?.payload, "private");
      yield* next(request({ type: "revoke", id }));
      assert.isTrue(yield* Effect.isFailure(next(request({ type: "inspect", id }, b))));
    }).pipe(
      Effect.provide(
        Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), NodeCrypto.layer),
      ),
    ),
);
