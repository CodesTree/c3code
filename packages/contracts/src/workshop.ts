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

const MarkdownDoc = Schema.String.check(Schema.isMaxLength(65536));
const SkillSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/),
);

export const WorkshopAgentScope = Schema.Literals(["user", "project"]);
export type WorkshopAgentScope = typeof WorkshopAgentScope.Type;

export const WorkshopStarterAgentKey = Schema.Literals([
  "foreman",
  "task_evaluator",
  "backend_builder",
  "frontend_builder",
  "code_simplifier",
]);
export type WorkshopStarterAgentKey = typeof WorkshopStarterAgentKey.Type;

export const WorkshopAgentSkillIndex = Schema.Struct({
  slug: SkillSlug,
  name: ShortText,
  description: Schema.String.check(Schema.isMaxLength(512)),
  filePath: Schema.String.check(Schema.isMaxLength(1024)),
});
export type WorkshopAgentSkillIndex = typeof WorkshopAgentSkillIndex.Type;

export const WorkshopAgentSkill = Schema.Struct({
  slug: SkillSlug,
  name: ShortText,
  description: Schema.String.check(Schema.isMaxLength(512)),
  filePath: Schema.String.check(Schema.isMaxLength(1024)),
  content: MarkdownDoc,
});
export type WorkshopAgentSkill = typeof WorkshopAgentSkill.Type;

export const WorkshopAgentSessionKind = Schema.Literals([
  "coding",
  "tuning",
  "general_subagent",
  "review",
]);
export type WorkshopAgentSessionKind = typeof WorkshopAgentSessionKind.Type;

export const WorkshopAgentSessionStatus = Schema.Literals([
  "running",
  "completed",
  "failed",
  "paused",
  "cancelled",
]);
export type WorkshopAgentSessionStatus = typeof WorkshopAgentSessionStatus.Type;

export const WorkshopAgentSessionRecord = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  agentId: Id,
  agentName: ShortText,
  threadId: ThreadId,
  kind: WorkshopAgentSessionKind,
  title: ShortText,
  summary: MediumText,
  status: WorkshopAgentSessionStatus,
  worktreePath: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024))),
  branch: Schema.NullOr(ShortText),
  groupChatMessageId: Schema.NullOr(Id),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type WorkshopAgentSessionRecord = typeof WorkshopAgentSessionRecord.Type;

export const WorkshopAgentProfile = Schema.Struct({
  id: Id,
  scope: WorkshopAgentScope,
  projectId: Schema.NullOr(ProjectId),
  slug: SkillSlug,
  name: ShortText,
  roleDescription: Schema.String.check(Schema.isMaxLength(512)),
  isStarter: Schema.Boolean,
  starterKey: Schema.NullOr(WorkshopStarterAgentKey),
  isActive: Schema.Boolean,
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  model: Schema.NullOr(ShortText),
  modelOptionsJson: Schema.NullOr(MediumText),
  tuningThreadId: Schema.NullOr(ThreadId),
  soulMarkdown: MarkdownDoc,
  userMarkdown: MarkdownDoc,
  memoryMarkdown: MarkdownDoc,
  skills: Schema.Array(WorkshopAgentSkillIndex),
  openedSessions: Schema.Array(WorkshopAgentSessionRecord),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type WorkshopAgentProfile = typeof WorkshopAgentProfile.Type;

const WorkshopAgentsAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("list"),
    projectId: Schema.NullOr(ProjectId),
  }),
  Schema.Struct({
    type: Schema.Literal("get"),
    agentId: Id,
    projectId: Schema.NullOr(ProjectId),
  }),
  Schema.Struct({
    type: Schema.Literal("create"),
    scope: WorkshopAgentScope,
    projectId: Schema.NullOr(ProjectId),
    name: ShortText,
    roleDescription: Schema.String.check(Schema.isMaxLength(512)),
    providerInstanceId: Schema.NullOr(ProviderInstanceId),
    model: Schema.NullOr(ShortText),
    soulMarkdown: Schema.optional(MarkdownDoc),
    userMarkdown: Schema.optional(MarkdownDoc),
    memoryMarkdown: Schema.optional(MarkdownDoc),
  }),
  Schema.Struct({
    type: Schema.Literal("update"),
    agentId: Id,
    projectId: Schema.NullOr(ProjectId),
    name: Schema.optional(ShortText),
    roleDescription: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
    isActive: Schema.optional(Schema.Boolean),
    providerInstanceId: Schema.optional(Schema.NullOr(ProviderInstanceId)),
    model: Schema.optional(Schema.NullOr(ShortText)),
    modelOptionsJson: Schema.optional(Schema.NullOr(MediumText)),
    soulMarkdown: Schema.optional(MarkdownDoc),
    userMarkdown: Schema.optional(MarkdownDoc),
    memoryMarkdown: Schema.optional(MarkdownDoc),
  }),
  Schema.Struct({
    type: Schema.Literal("delete"),
    agentId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("clone"),
    sourceAgentId: Id,
    scope: WorkshopAgentScope,
    projectId: Schema.NullOr(ProjectId),
    name: Schema.optional(ShortText),
  }),
  Schema.Struct({
    type: Schema.Literal("readSkill"),
    agentId: Id,
    slug: SkillSlug,
  }),
  Schema.Struct({
    type: Schema.Literal("saveSkill"),
    agentId: Id,
    slug: SkillSlug,
    content: MarkdownDoc,
  }),
  Schema.Struct({
    type: Schema.Literal("deleteSkill"),
    agentId: Id,
    slug: SkillSlug,
  }),
  Schema.Struct({
    type: Schema.Literal("openTuningSession"),
    agentId: Id,
    projectId: ProjectId,
  }),
]);
export type WorkshopAgentsAction = typeof WorkshopAgentsAction.Type;

export const WorkshopAgentsRequest = Schema.Struct({
  action: WorkshopAgentsAction,
});
export type WorkshopAgentsRequest = typeof WorkshopAgentsRequest.Type;

export const WorkshopAgentsResult = Schema.Struct({
  agents: Schema.Array(WorkshopAgentProfile),
  agent: Schema.NullOr(WorkshopAgentProfile),
  skill: Schema.NullOr(WorkshopAgentSkill),
  tuningThreadId: Schema.NullOr(ThreadId),
});
export type WorkshopAgentsResult = typeof WorkshopAgentsResult.Type;

export class WorkshopAgentsError extends Schema.TaggedError<WorkshopAgentsError>()(
  "WorkshopAgentsError",
  {
    reason: Schema.Literals([
      "denied",
      "unavailable",
      "invalidInput",
      "agentModelUnassigned",
      "providerUnavailable",
      "cannotDeleteStarter",
    ]),
  },
) {}

export const WorkshopGroupMessageSenderKind = Schema.Literals(["user", "agent", "system"]);
export type WorkshopGroupMessageSenderKind = typeof WorkshopGroupMessageSenderKind.Type;

export const WorkshopGroupMessage = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  senderKind: WorkshopGroupMessageSenderKind,
  agentId: Schema.NullOr(Id),
  agentName: ShortText,
  content: BoundedText,
  relatedThreadId: Schema.NullOr(ThreadId),
  createdAt: Schema.String,
});
export type WorkshopGroupMessage = typeof WorkshopGroupMessage.Type;

export const WorkshopInboxItemKind = Schema.Literals(["takeaway", "subagent_output", "pause_gate"]);
export type WorkshopInboxItemKind = typeof WorkshopInboxItemKind.Type;

export const WorkshopPauseGateKind = Schema.Literals([
  "external_action",
  "budget_limit",
  "loop_limit",
  "product_decision",
  "recovery",
]);
export type WorkshopPauseGateKind = typeof WorkshopPauseGateKind.Type;

export const WorkshopInboxItemStatus = Schema.Literals([
  "open",
  "approved",
  "rejected",
  "dismissed",
]);
export type WorkshopInboxItemStatus = typeof WorkshopInboxItemStatus.Type;

export const WorkshopInboxItem = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  kind: WorkshopInboxItemKind,
  gateKind: Schema.NullOr(WorkshopPauseGateKind),
  status: WorkshopInboxItemStatus,
  title: ShortText,
  body: BoundedText,
  agentId: Schema.NullOr(Id),
  agentName: Schema.NullOr(ShortText),
  threadId: Schema.NullOr(ThreadId),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type WorkshopInboxItem = typeof WorkshopInboxItem.Type;

export const WorkshopProjectExecutionStatus = Schema.Literals([
  "idle",
  "running",
  "paused",
  "interrupted",
]);
export type WorkshopProjectExecutionStatus = typeof WorkshopProjectExecutionStatus.Type;

export const WorkshopProjectSettings = Schema.Struct({
  projectId: ProjectId,
  maxSpendUsd: Schema.Number,
  maxAgentTurns: NonNegativeInt,
  maxRetries: NonNegativeInt,
  activeExecutionStatus: WorkshopProjectExecutionStatus,
  agentTurnsUsed: NonNegativeInt,
  retriesUsed: NonNegativeInt,
  updatedAt: Schema.String,
});
export type WorkshopProjectSettings = typeof WorkshopProjectSettings.Type;

export const WorkshopSpendSummary = Schema.Struct({
  measuredCostUsd: Schema.Number,
  estimatedCostUsd: Schema.Number,
  totalInputTokens: NonNegativeInt,
  totalOutputTokens: NonNegativeInt,
  unpricedRecords: NonNegativeInt,
  pricingStatus: Schema.Literals(["measured", "estimated", "unavailable"]),
  capUsd: Schema.Number,
  isOverCap: Schema.Boolean,
});
export type WorkshopSpendSummary = typeof WorkshopSpendSummary.Type;

export const WorkshopExternalActionKind = Schema.Literals([
  "git_push",
  "git_merge",
  "deploy",
  "destructive",
]);
export type WorkshopExternalActionKind = typeof WorkshopExternalActionKind.Type;

export const WorkshopFactoryV2State = Schema.Struct({
  projectId: ProjectId,
  settings: WorkshopProjectSettings,
  roster: Schema.Array(WorkshopAgentProfile),
  availableAgents: Schema.Array(WorkshopAgentProfile),
  messages: Schema.Array(WorkshopGroupMessage),
  sessions: Schema.Array(WorkshopAgentSessionRecord),
  inbox: Schema.Array(WorkshopInboxItem),
  spend: WorkshopSpendSummary,
});
export type WorkshopFactoryV2State = typeof WorkshopFactoryV2State.Type;

const WorkshopFactoryV2Action = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("getState"),
    projectId: ProjectId,
  }),
  Schema.Struct({
    type: Schema.Literal("setProjectRoster"),
    projectId: ProjectId,
    agentId: Id,
    member: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("updateSettings"),
    projectId: ProjectId,
    maxSpendUsd: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
    maxAgentTurns: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(100)),
    ),
    maxRetries: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(10)),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("sendGroupMessage"),
    projectId: ProjectId,
    content: BoundedText,
    targetAgentId: Schema.optional(Schema.NullOr(Id)),
  }),
  Schema.Struct({
    type: Schema.Literal("delegateToAgent"),
    projectId: ProjectId,
    agentId: Id,
    taskTitle: ShortText,
    taskPrompt: BoundedText,
  }),
  Schema.Struct({
    type: Schema.Literal("requestExternalAction"),
    projectId: ProjectId,
    actionKind: WorkshopExternalActionKind,
    title: ShortText,
    body: BoundedText,
    threadId: Schema.optional(Schema.NullOr(ThreadId)),
  }),
  Schema.Struct({
    type: Schema.Literal("requestProductDecision"),
    projectId: ProjectId,
    title: ShortText,
    body: BoundedText,
    agentId: Schema.optional(Schema.NullOr(Id)),
    threadId: Schema.optional(Schema.NullOr(ThreadId)),
  }),
  Schema.Struct({
    type: Schema.Literal("resolveInboxItem"),
    projectId: ProjectId,
    itemId: Id,
    decision: Schema.Literals(["approved", "rejected", "dismissed"]),
    note: Schema.optional(MediumText),
  }),
  Schema.Struct({
    type: Schema.Literal("commitWorktree"),
    projectId: ProjectId,
    sessionId: Id,
    commitMessage: ShortText,
  }),
  Schema.Struct({
    type: Schema.Literal("syncSessions"),
    projectId: ProjectId,
  }),
  Schema.Struct({
    type: Schema.Literal("pauseExecution"),
    projectId: ProjectId,
  }),
  Schema.Struct({
    type: Schema.Literal("resumeExecution"),
    projectId: ProjectId,
  }),
]);
export type WorkshopFactoryV2Action = typeof WorkshopFactoryV2Action.Type;

export const WorkshopFactoryV2Request = Schema.Struct({
  action: WorkshopFactoryV2Action,
});
export type WorkshopFactoryV2Request = typeof WorkshopFactoryV2Request.Type;

export const WorkshopFactoryV2Result = Schema.Struct({
  state: WorkshopFactoryV2State,
});
export type WorkshopFactoryV2Result = typeof WorkshopFactoryV2Result.Type;

export class WorkshopFactoryV2Error extends Schema.TaggedError<WorkshopFactoryV2Error>()(
  "WorkshopFactoryV2Error",
  {
    reason: Schema.Literals([
      "denied",
      "unavailable",
      "invalidState",
      "agentModelUnassigned",
      "providerUnavailable",
      "foremanCannotCode",
      "pausedByGate",
      "budgetExceeded",
      "loopLimitExceeded",
      "gitError",
    ]),
  },
) {}

export const WorkshopSessionGraphLinkOrigin = Schema.Literals([
  "factory_spawn",
  "factory_collab",
  "manual_link",
  "dropped",
  "handoff",
  "agent_message",
]);
export type WorkshopSessionGraphLinkOrigin = typeof WorkshopSessionGraphLinkOrigin.Type;

export const WorkshopSessionGraphLink = Schema.Struct({
  id: Schema.NullOr(Id),
  projectId: ProjectId,
  source: ThreadId,
  target: ThreadId,
  origin: WorkshopSessionGraphLinkOrigin,
  count: NonNegativeInt,
  latestAt: Schema.String,
  latestSummary: Schema.NullOr(Schema.String),
});
export type WorkshopSessionGraphLink = typeof WorkshopSessionGraphLink.Type;

export const WorkshopSessionGraphAgentBadge = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  agentId: Id,
  agentName: ShortText,
  sessionKind: WorkshopAgentSessionKind,
  branch: Schema.NullOr(ShortText),
});
export type WorkshopSessionGraphAgentBadge = typeof WorkshopSessionGraphAgentBadge.Type;

const WorkshopSessionGraphAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("overview"),
    projectId: Schema.NullOr(ProjectId),
  }),
  Schema.Struct({
    type: Schema.Literal("link"),
    projectId: ProjectId,
    source: ThreadId,
    target: ThreadId,
    label: Schema.optional(ShortText),
  }),
  Schema.Struct({
    type: Schema.Literal("unlink"),
    projectId: ProjectId,
    linkId: Id,
  }),
]);
export type WorkshopSessionGraphAction = typeof WorkshopSessionGraphAction.Type;

export const WorkshopSessionGraphRequest = Schema.Struct({
  action: WorkshopSessionGraphAction,
});
export type WorkshopSessionGraphRequest = typeof WorkshopSessionGraphRequest.Type;

export const WorkshopSessionGraphResult = Schema.Struct({
  links: Schema.Array(WorkshopSessionGraphLink),
  agentBadges: Schema.Array(WorkshopSessionGraphAgentBadge),
});
export type WorkshopSessionGraphResult = typeof WorkshopSessionGraphResult.Type;
