import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
  type WorkshopRequest,
  type WorkshopThreadAction,
} from "@t3tools/contracts";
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
      const request = (action: WorkshopThreadAction, threadId = a): WorkshopRequest => ({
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
      const historyRequest = request({ type: "inspect", id: "history" });
      const original = (yield* next(historyRequest)).detail;
      assert.isFalse(original?.sourceExpired);
      yield* sql`UPDATE orchestration_v2_projection_messages SET updated_at='3',payload_json='{"text":"edited"}' WHERE message_id='reply'`;
      const changed = (yield* next(historyRequest)).detail;
      assert.isTrue(changed?.sourceExpired);
      assert.equal(changed?.payload, original?.payload);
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

it.effect("reports live delivered graph links and pending recovery items in overview", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    for (const pid of ["p1", "p2"])
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES(${pid},${pid},'/p','[]','','')`;
    for (const [tid, pid] of [
      ["a", "p1"],
      ["b", "p1"],
      ["c", "p2"],
    ] as const)
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${tid},${pid},'T','codex','default','default','','','{}')`;
    const p1 = ProjectId.make("p1"),
      p2 = ProjectId.make("p2"),
      a = ThreadId.make("a"),
      b = ThreadId.make("b"),
      c = ThreadId.make("c");
    const session = yield* WorkshopTransfers.make;
    yield* session({
      projectId: p1,
      threadId: a,
      action: {
        type: "prepare",
        id: "t-ab",
        target: b,
        reason: "forward",
        content: { kind: "note", text: "hi" },
      },
    });
    yield* session({
      projectId: p1,
      threadId: b,
      action: {
        type: "prepare",
        id: "t-ba",
        target: a,
        reason: "reverse",
        content: { kind: "note", text: "back" },
      },
    });
    yield* session({
      projectId: p2,
      threadId: c,
      action: {
        type: "prepare",
        id: "t-p2",
        target: null,
        reason: "project note",
        content: { kind: "note", text: "p2" },
      },
    });

    const before = yield* session({ action: { type: "overview", projectId: null } });
    assert.lengthOf(before.links, 0);
    assert.lengthOf(before.pending, 3);

    const tokenAb = (yield* session({
      projectId: p1,
      threadId: a,
      action: { type: "inspect", id: "t-ab" },
    })).detail?.review;
    if (!tokenAb) throw new Error("Expected review token");
    yield* session({
      projectId: p1,
      threadId: a,
      action: { type: "deliver", id: "t-ab", review: tokenAb },
    });

    const scoped = yield* session({ action: { type: "overview", projectId: p1 } });
    assert.deepEqual(scoped.links, [{ projectId: p1, source: a, target: b }]);
    assert.deepEqual(
      scoped.pending.map((item) => item.id),
      ["t-ba"],
    );

    yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at='2026-01-01T00:00:00Z' WHERE thread_id='b'`;
    const afterArchive = yield* session({ action: { type: "overview", projectId: p1 } });
    assert.isEmpty(afterArchive.links);
    assert.isEmpty(afterArchive.pending);
  }).pipe(
    Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), NodeCrypto.layer)),
  ),
);

it.effect("snapshots completed tool artifacts with provenance and reports expired sources", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES('p','P','/p','[]','','')`;
    for (const id of ["a", "b"])
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${id},'p','T','codex','default','default','','','{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json)
      VALUES
        ('cmd-1','a',1,'command_execution','completed','2026-01-01T00:00:01Z','{"title":"Run tests","output":"29 passed","exitCode":0}'),
        ('diff-1','a',2,'file_change','completed','2026-01-01T00:00:02Z','{"title":"Update auth","fileName":"auth.ts","diffStr":"+ok"}'),
        ('running-1','a',3,'command_execution','in_progress','2026-01-01T00:00:03Z','{"title":"Still running"}'),
        ('foreign-1','b',1,'dynamic_tool','completed','2026-01-01T00:00:04Z','{"title":"Secret tool","output":"secret"}')`;

    const p = ProjectId.make("p"),
      a = ThreadId.make("a"),
      b = ThreadId.make("b");
    const session = yield* WorkshopTransfers.make;

    const listed = yield* session({ projectId: p, threadId: a, action: { type: "list" } });
    assert.deepEqual(
      listed.artifacts.map((item) => item.id),
      [TurnItemId.make("diff-1"), TurnItemId.make("cmd-1")],
    );

    assert.isTrue(
      yield* Effect.isFailure(
        session({
          projectId: p,
          threadId: a,
          action: {
            type: "prepare",
            id: "bad-foreign",
            target: b,
            reason: "nope",
            content: { kind: "artifacts", items: [TurnItemId.make("foreign-1")] },
          },
        }),
      ),
    );
    assert.isTrue(
      yield* Effect.isFailure(
        session({
          projectId: p,
          threadId: a,
          action: {
            type: "prepare",
            id: "bad-running",
            target: b,
            reason: "nope",
            content: { kind: "artifacts", items: [TurnItemId.make("running-1")] },
          },
        }),
      ),
    );

    yield* session({
      projectId: p,
      threadId: a,
      action: {
        type: "prepare",
        id: "art-1",
        target: b,
        reason: "share verification evidence",
        content: {
          kind: "artifacts",
          items: [TurnItemId.make("cmd-1"), TurnItemId.make("diff-1")],
        },
      },
    });
    const inspected = yield* session({
      projectId: p,
      threadId: a,
      action: { type: "inspect", id: "art-1" },
    });
    assert.equal(inspected.detail?.provenance, "original");
    assert.isFalse(inspected.detail?.sourceExpired);
    assert.include(inspected.detail?.payload, "29 passed");
    assert.include(inspected.detail?.payload, "auth.ts");
    assert.notInclude(inspected.detail?.payload, "secret");

    yield* sql`UPDATE orchestration_v2_projection_turn_items SET updated_at='2026-01-02T00:00:00Z' WHERE turn_item_id='cmd-1'`;
    const revised = yield* session({
      projectId: p,
      threadId: a,
      action: { type: "inspect", id: "art-1" },
    });
    assert.isTrue(revised.detail?.sourceExpired);
    assert.equal(revised.detail?.payload, inspected.detail?.payload);
    yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id='cmd-1'`;
    const afterExpire = yield* session({
      projectId: p,
      threadId: a,
      action: { type: "inspect", id: "art-1" },
    });
    assert.isTrue(afterExpire.detail?.sourceExpired);
    assert.include(afterExpire.detail?.payload, "29 passed");
  }).pipe(
    Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), NodeCrypto.layer)),
  ),
);

it.effect("requires fresh review to approve global knowledge and supports revocation", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const first = yield* WorkshopTransfers.make;
    yield* first({
      action: {
        type: "globalPrepare",
        id: "gk-1",
        title: "Verify before claim",
        category: "policy",
        content: "Always run deterministic checks before marking a milestone complete.",
      },
    });
    const token = (yield* first({ action: { type: "globalInspect", id: "gk-1" } })).detail?.review;
    if (!token) throw new Error("Expected global review token");

    const next = yield* WorkshopTransfers.make;
    assert.isTrue(
      yield* Effect.isFailure(
        next({ action: { type: "globalApprove", id: "gk-1", review: token } }),
      ),
    );
    const fresh = (yield* next({ action: { type: "globalInspect", id: "gk-1" } })).detail?.review;
    if (!fresh) throw new Error("Expected fresh global review token");

    const approved = yield* next({
      action: { type: "globalApprove", id: "gk-1", review: fresh },
    });
    assert.equal(approved.globalKnowledge[0]?.status, "approved");
    assert.isTrue(
      yield* Effect.isFailure(
        next({ action: { type: "globalApprove", id: "gk-1", review: fresh } }),
      ),
    );

    const revoked = yield* next({ action: { type: "globalRevoke", id: "gk-1" } });
    assert.equal(revoked.globalKnowledge[0]?.status, "revoked");
    assert.isTrue(yield* Effect.isFailure(next({ action: { type: "globalInspect", id: "gk-1" } })));
  }).pipe(
    Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), NodeCrypto.layer)),
  ),
);
