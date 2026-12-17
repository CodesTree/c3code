import * as Schema from "effect/Schema";
import {
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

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

export const WorkshopGraphLinkOrigin = Schema.Literals([
  "transfer",
  "dropped",
  "handoff",
  "agent_message",
]);
export type WorkshopGraphLinkOrigin = typeof WorkshopGraphLinkOrigin.Type;

const GraphLink = Schema.Struct({
  projectId: ProjectId,
  source: ThreadId,
  target: ThreadId,
  origin: WorkshopGraphLinkOrigin,
  count: NonNegativeInt,
  latestAt: Schema.String,
  latestSummary: Schema.NullOr(Schema.String),
});
export type WorkshopGraphLink = typeof GraphLink.Type;

const HeldContextItem = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  origin: WorkshopGraphLinkOrigin,
  direction: Schema.Literals(["incoming", "outgoing"]),
  source: ThreadId,
  target: Schema.NullOr(ThreadId),
  kind: Schema.String,
  title: Schema.String,
  preview: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  transferId: Schema.NullOr(Id),
});
export type WorkshopHeldContextItem = typeof HeldContextItem.Type;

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
  heldContext: Schema.Array(HeldContextItem),
});
export type WorkshopResult = typeof WorkshopResult.Type;
export class WorkshopError extends Schema.TaggedError<WorkshopError>()("WorkshopError", {
  reason: Schema.Literals(["unavailable", "stale", "tooLarge", "denied"]),
}) {}

const ShortText = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const ObjectiveText = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));
const MediumText = Schema.String.check(Schema.isMaxLength(2048));
const BoundedText = Schema.String.check(Schema.isMaxLength(8192));

export const WorkshopFactoryAutonomy = Schema.Literals([
  "supervised",
  "balanced",
  "delegated",
  "unattended",
]);
export type WorkshopFactoryAutonomy = typeof WorkshopFactoryAutonomy.Type;

export const WorkshopFactoryComplexity = Schema.Literals(["simple", "moderate", "complex"]);
export type WorkshopFactoryComplexity = typeof WorkshopFactoryComplexity.Type;

export const WorkshopFactoryRunStatus = Schema.Literals([
  "interviewing",
  "awaiting_approval",
  "running",
  "paused",
  "blocked",
  "interrupted",
  "verified",
  "delivered",
  "cancelled",
]);
export type WorkshopFactoryRunStatus = typeof WorkshopFactoryRunStatus.Type;

export const WorkshopFactoryStage = Schema.Literals([
  "requirements",
  "planning",
  "architecture",
  "implementation",
  "verification",
  "review",
  "delivery",
]);
export type WorkshopFactoryStage = typeof WorkshopFactoryStage.Type;

export const WorkshopFactoryAgentRole = Schema.Literals([
  "lead",
  "architect",
  "implementer",
  "verifier",
]);
export type WorkshopFactoryAgentRole = typeof WorkshopFactoryAgentRole.Type;

export const WorkshopFactoryStepStatus = Schema.Literals([
  "planned",
  "awaiting_approval",
  "running",
  "completed",
  "failed",
  "skipped",
]);
export type WorkshopFactoryStepStatus = typeof WorkshopFactoryStepStatus.Type;

export const WorkshopFactoryApprovalKind = Schema.Literals([
  "plan",
  "consequential_step",
  "verification_waiver",
  "recovery",
  "delivery",
]);
export type WorkshopFactoryApprovalKind = typeof WorkshopFactoryApprovalKind.Type;

const DimensionScore = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(3),
);

export const WorkshopFactoryComplexityAssessment = Schema.Struct({
  level: WorkshopFactoryComplexity,
  score: Schema.Int.check(Schema.isGreaterThanOrEqualTo(6), Schema.isLessThanOrEqualTo(18)),
  dimensions: Schema.Struct({
    scope: DimensionScore,
    uncertainty: DimensionScore,
    dependencies: DimensionScore,
    risk: DimensionScore,
    verification: DimensionScore,
    parallelizability: DimensionScore,
  }),
  rationale: MediumText,
});
export type WorkshopFactoryComplexityAssessment = typeof WorkshopFactoryComplexityAssessment.Type;

export const WorkshopFactoryInterviewQuestion = Schema.Struct({
  id: Id,
  question: ShortText,
  hint: Schema.String.check(Schema.isMaxLength(512)),
  answer: MediumText,
  required: Schema.Boolean,
});
export type WorkshopFactoryInterviewQuestion = typeof WorkshopFactoryInterviewQuestion.Type;

export const WorkshopFactoryCriterion = Schema.Struct({
  id: Id,
  text: ShortText,
  mandatory: Schema.Boolean,
  status: Schema.Literals(["pending", "satisfied", "failed", "waived"]),
  evidence: MediumText,
});
export type WorkshopFactoryCriterion = typeof WorkshopFactoryCriterion.Type;

export const WorkshopFactoryAgentAllocation = Schema.Struct({
  role: WorkshopFactoryAgentRole,
  title: ShortText,
  isolatedSession: Schema.Boolean,
  rationale: MediumText,
  threadId: Schema.NullOr(ThreadId),
});
export type WorkshopFactoryAgentAllocation = typeof WorkshopFactoryAgentAllocation.Type;

export const WorkshopFactoryStep = Schema.Struct({
  id: Id,
  title: ShortText,
  stage: WorkshopFactoryStage,
  role: WorkshopFactoryAgentRole,
  prompt: BoundedText,
  dependsOn: Schema.Array(Id),
  consequential: Schema.Boolean,
  status: WorkshopFactoryStepStatus,
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(Schema.String),
  retries: NonNegativeInt,
  maxRetries: NonNegativeInt,
  summary: MediumText,
  error: Schema.NullOr(MediumText),
  updatedAt: Schema.String,
});
export type WorkshopFactoryStep = typeof WorkshopFactoryStep.Type;

export const WorkshopFactoryApproval = Schema.Struct({
  id: Id,
  kind: WorkshopFactoryApprovalKind,
  stepId: Schema.NullOr(Id),
  title: ShortText,
  rationale: MediumText,
  alternatives: Schema.Array(ShortText),
  risks: Schema.Array(ShortText),
  consequences: MediumText,
  status: Schema.Literals(["pending", "approved", "rejected"]),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type WorkshopFactoryApproval = typeof WorkshopFactoryApproval.Type;

export const WorkshopFactoryVerificationRecord = Schema.Struct({
  id: Id,
  command: ShortText,
  exitCode: Schema.NullOr(Schema.Int),
  passed: Schema.Boolean,
  output: BoundedText,
  ranAt: Schema.String,
  cwd: Schema.String.check(Schema.isMaxLength(1024)),
});
export type WorkshopFactoryVerificationRecord = typeof WorkshopFactoryVerificationRecord.Type;

export const WorkshopFactoryBudget = Schema.Struct({
  maxSessions: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(8)),
  maxSteps: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(20)),
  maxRetries: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(5)),
  maxDurationMinutes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(5),
    Schema.isLessThanOrEqualTo(240),
  ),
});
export type WorkshopFactoryBudget = typeof WorkshopFactoryBudget.Type;

export const WorkshopFactoryUsage = Schema.Struct({
  sessionsUsed: NonNegativeInt,
  stepsExecuted: NonNegativeInt,
  retriesUsed: NonNegativeInt,
  elapsedMs: NonNegativeInt,
});
export type WorkshopFactoryUsage = typeof WorkshopFactoryUsage.Type;

export const WorkshopFactoryDelivery = Schema.Struct({
  branch: Schema.NullOr(ShortText),
  worktreePath: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024))),
  baseRef: Schema.NullOr(ShortText),
  isGitRepo: Schema.Boolean,
  commitSha: Schema.NullOr(ShortText),
  commitMessage: Schema.NullOr(MediumText),
  deliveredAt: Schema.NullOr(Schema.String),
});
export type WorkshopFactoryDelivery = typeof WorkshopFactoryDelivery.Type;

export const WorkshopFactoryEvent = Schema.Struct({
  id: Id,
  kind: ShortText,
  message: MediumText,
  createdAt: Schema.String,
});
export type WorkshopFactoryEvent = typeof WorkshopFactoryEvent.Type;

export const WorkshopFactoryRunSummary = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  objective: ObjectiveText,
  status: WorkshopFactoryRunStatus,
  complexity: WorkshopFactoryComplexity,
  autonomy: WorkshopFactoryAutonomy,
  providerInstanceId: ProviderInstanceId,
  providerDriver: ProviderDriverKind,
  model: ShortText,
  pendingApprovalCount: NonNegativeInt,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type WorkshopFactoryRunSummary = typeof WorkshopFactoryRunSummary.Type;

export const WorkshopFactoryRun = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  objective: ObjectiveText,
  status: WorkshopFactoryRunStatus,
  autonomy: WorkshopFactoryAutonomy,
  providerInstanceId: ProviderInstanceId,
  providerDriver: ProviderDriverKind,
  model: ShortText,
  complexity: WorkshopFactoryComplexityAssessment,
  questions: Schema.Array(WorkshopFactoryInterviewQuestion),
  criteria: Schema.Array(WorkshopFactoryCriterion),
  verificationCommand: Schema.NullOr(ShortText),
  verificationWaived: Schema.Boolean,
  agents: Schema.Array(WorkshopFactoryAgentAllocation),
  steps: Schema.Array(WorkshopFactoryStep),
  approvals: Schema.Array(WorkshopFactoryApproval),
  verifications: Schema.Array(WorkshopFactoryVerificationRecord),
  budget: WorkshopFactoryBudget,
  usage: WorkshopFactoryUsage,
  delivery: WorkshopFactoryDelivery,
  events: Schema.Array(WorkshopFactoryEvent),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type WorkshopFactoryRun = typeof WorkshopFactoryRun.Type;

const FactoryAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("list"),
    projectId: Schema.NullOr(ProjectId),
  }),
  Schema.Struct({
    type: Schema.Literal("get"),
    runId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("create"),
    id: Id,
    projectId: ProjectId,
    objective: ObjectiveText,
    providerInstanceId: ProviderInstanceId,
    model: ShortText,
    autonomy: WorkshopFactoryAutonomy,
    budget: WorkshopFactoryBudget,
  }),
  Schema.Struct({
    type: Schema.Literal("answerInterview"),
    runId: Id,
    answers: Schema.Array(Schema.Struct({ id: Id, answer: MediumText })).check(
      Schema.isMaxLength(20),
    ),
    criteria: Schema.Array(
      Schema.Struct({ id: Id, text: ShortText, mandatory: Schema.Boolean }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
    verificationCommand: Schema.NullOr(ShortText),
  }),
  Schema.Struct({
    type: Schema.Literal("approve"),
    runId: Id,
    approvalId: Id,
    review: Id,
    decision: Schema.Literals(["approved", "rejected"]),
    note: Schema.optional(MediumText),
  }),
  Schema.Struct({
    type: Schema.Literal("executeStep"),
    runId: Id,
    stepId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("syncRun"),
    runId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("runVerification"),
    runId: Id,
    command: Schema.optional(Schema.NullOr(ShortText)),
  }),
  Schema.Struct({
    type: Schema.Literal("updateCriterion"),
    runId: Id,
    criterionId: Id,
    status: Schema.Literals(["pending", "satisfied", "failed"]),
    evidence: MediumText,
  }),
  Schema.Struct({
    type: Schema.Literal("requestWaiver"),
    runId: Id,
    reason: ShortText,
  }),
  Schema.Struct({
    type: Schema.Literal("requestDelivery"),
    runId: Id,
    commitMessage: ShortText,
  }),
  Schema.Struct({
    type: Schema.Literal("deliver"),
    runId: Id,
    approvalId: Id,
    review: Id,
    commitMessage: ShortText,
  }),
  Schema.Struct({
    type: Schema.Literal("pause"),
    runId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("resume"),
    runId: Id,
    review: Schema.optional(Id),
  }),
  Schema.Struct({
    type: Schema.Literal("retryStep"),
    runId: Id,
    stepId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("steer"),
    runId: Id,
    note: MediumText,
    stepId: Schema.optional(Schema.NullOr(Id)),
  }),
  Schema.Struct({
    type: Schema.Literal("cancel"),
    runId: Id,
  }),
]);
export type WorkshopFactoryAction = typeof FactoryAction.Type;

export const WorkshopFactoryRequest = Schema.Struct({
  action: FactoryAction,
});
export type WorkshopFactoryRequest = typeof WorkshopFactoryRequest.Type;

export const WorkshopFactoryResult = Schema.Struct({
  runs: Schema.Array(WorkshopFactoryRunSummary),
  run: Schema.NullOr(WorkshopFactoryRun),
  review: Schema.NullOr(Id),
});
export type WorkshopFactoryResult = typeof WorkshopFactoryResult.Type;

export class WorkshopFactoryError extends Schema.TaggedError<WorkshopFactoryError>()(
  "WorkshopFactoryError",
  {
    reason: Schema.Literals([
      "denied",
      "unavailable",
      "stale",
      "invalidState",
      "budgetExceeded",
      "verificationBlocked",
      "providerMismatch",
      "gitError",
    ]),
  },
) {}
