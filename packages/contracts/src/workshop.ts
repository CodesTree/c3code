import * as Schema from "effect/Schema";
import { MessageId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
const Note = TrimmedNonEmptyString.check(Schema.isMaxLength(8192));
const Field = Schema.String.check(Schema.isMaxLength(4096));
const Content = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("note"), text: Note }),
  Schema.Struct({
    kind: Schema.Literal("handoff"),
    objective: Note,
    decisions: Field,
    constraints: Field,
    findings: Field,
    references: Field,
  }),
  Schema.Struct({ kind: Schema.Literal("history") }),
  Schema.Struct({
    kind: Schema.Literal("selection"),
    messages: Schema.Array(MessageId).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
  Schema.Struct({ kind: Schema.Literal("reply"), message: MessageId }),
]);
export type WorkshopContent = typeof Content.Type;

export const WorkshopRequest = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  action: Schema.Union([
    Schema.Struct({ type: Schema.Literal("list") }),
    Schema.Struct({
      type: Schema.Literal("prepare"),
      id: Id,
      target: Schema.NullOr(ThreadId),
      reason: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
      content: Content,
    }),
    Schema.Struct({ type: Schema.Literals(["inspect", "revoke"]), id: Id }),
    Schema.Struct({ type: Schema.Literal("deliver"), id: Id, review: Id }),
  ]),
});
export type WorkshopRequest = typeof WorkshopRequest.Type;

const Summary = Schema.Struct({
  id: Id,
  source: ThreadId,
  target: Schema.NullOr(ThreadId),
  kind: Schema.Literals(["note", "handoff", "history", "selection", "reply"]),
  reason: Schema.String,
  eventId: Schema.NullOr(MessageId),
  status: Schema.Literals(["pending", "delivered", "revoked"]),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type WorkshopSummary = typeof Summary.Type;
export const WorkshopResult = Schema.Struct({
  records: Schema.Array(Summary),
  detail: Schema.NullOr(
    Schema.Struct({ id: Id, payload: Schema.String, review: Schema.NullOr(Id) }),
  ),
  messages: Schema.Array(
    Schema.Struct({ id: MessageId, role: Schema.String, preview: Schema.String }),
  ),
});
export type WorkshopResult = typeof WorkshopResult.Type;
export class WorkshopError extends Schema.TaggedError<WorkshopError>()("WorkshopError", {
  reason: Schema.Literals(["unavailable", "stale", "tooLarge", "denied"]),
}) {}
