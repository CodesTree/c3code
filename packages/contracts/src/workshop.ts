import * as Schema from "effect/Schema";
import {
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
const Note = TrimmedNonEmptyString.check(Schema.isMaxLength(8192));
const Field = Schema.String.check(Schema.isMaxLength(4096));
const TransferKind = Schema.Literals([
  "note",
  "handoff",
  "history",
  "selection",
  "reply",
  "artifacts",
]);
export const WorkshopProvenance = Schema.Literals(["original", "reconstructed", "summary"]);
export type WorkshopProvenance = typeof WorkshopProvenance.Type;
export const WorkshopKnowledgeCategory = Schema.Literals(["skill", "policy", "profile", "lesson"]);
export type WorkshopKnowledgeCategory = typeof WorkshopKnowledgeCategory.Type;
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
  Schema.Struct({
    kind: Schema.Literal("artifacts"),
    items: Schema.Array(TurnItemId).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  }),
]);
export type WorkshopContent = typeof Content.Type;

const ThreadAction = Schema.Union([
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
]);

const GlobalAction = Schema.Union([
  Schema.Struct({ type: Schema.Literal("globalList") }),
  Schema.Struct({
    type: Schema.Literal("globalPrepare"),
    id: Id,
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
    category: WorkshopKnowledgeCategory,
    content: Note,
  }),
  Schema.Struct({ type: Schema.Literals(["globalInspect", "globalRevoke"]), id: Id }),
  Schema.Struct({ type: Schema.Literal("globalApprove"), id: Id, review: Id }),
]);

export const WorkshopRequest = Schema.Union([
  Schema.Struct({
    action: Schema.Struct({
      type: Schema.Literal("overview"),
      projectId: Schema.NullOr(ProjectId),
    }),
  }),
  Schema.Struct({
    action: GlobalAction,
  }),
  Schema.Struct({
    projectId: ProjectId,
    threadId: ThreadId,
    action: ThreadAction,
  }),
]);
export type WorkshopRequest = typeof WorkshopRequest.Type;
export type WorkshopThreadAction = typeof ThreadAction.Type;
export type WorkshopGlobalAction = typeof GlobalAction.Type;

const Summary = Schema.Struct({
  id: Id,
  source: ThreadId,
  target: Schema.NullOr(ThreadId),
  kind: TransferKind,
  reason: Schema.String,
  eventId: Schema.NullOr(MessageId),
  status: Schema.Literals(["pending", "delivered", "revoked"]),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type WorkshopSummary = typeof Summary.Type;

const GraphLink = Schema.Struct({
  projectId: ProjectId,
  source: ThreadId,
  target: ThreadId,
});
export type WorkshopGraphLink = typeof GraphLink.Type;

const PendingReview = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  source: ThreadId,
  target: Schema.NullOr(ThreadId),
  kind: TransferKind,
  reason: Schema.String,
  createdAt: Schema.String,
});
export type WorkshopPendingReview = typeof PendingReview.Type;

const GlobalKnowledgeSummary = Schema.Struct({
  id: Id,
  title: Schema.String,
  category: WorkshopKnowledgeCategory,
  status: Schema.Literals(["pending", "approved", "revoked"]),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type WorkshopGlobalKnowledgeSummary = typeof GlobalKnowledgeSummary.Type;

export const WorkshopResult = Schema.Struct({
  records: Schema.Array(Summary),
  detail: Schema.NullOr(
    Schema.Struct({
      id: Id,
      payload: Schema.String,
      review: Schema.NullOr(Id),
      provenance: WorkshopProvenance,
      sourceExpired: Schema.Boolean,
    }),
  ),
  messages: Schema.Array(
    Schema.Struct({ id: MessageId, role: Schema.String, preview: Schema.String }),
  ),
  artifacts: Schema.Array(
    Schema.Struct({
      id: TurnItemId,
      type: Schema.String,
      title: Schema.String,
      version: Schema.String,
    }),
  ),
  links: Schema.Array(GraphLink),
  pending: Schema.Array(PendingReview),
  globalKnowledge: Schema.Array(GlobalKnowledgeSummary),
});
export type WorkshopResult = typeof WorkshopResult.Type;
export class WorkshopError extends Schema.TaggedError<WorkshopError>()("WorkshopError", {
  reason: Schema.Literals(["unavailable", "stale", "tooLarge", "denied"]),
}) {}
