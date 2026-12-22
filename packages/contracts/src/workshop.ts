import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
const ShortText = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const MediumText = Schema.String.check(Schema.isMaxLength(2048));
const BoundedText = Schema.String.check(Schema.isMaxLength(8192));
const MarkdownDoc = Schema.String.check(Schema.isMaxLength(65536));
const SkillSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/),
);

export class WorkshopError extends Schema.TaggedError<WorkshopError>()("WorkshopError", {
  reason: Schema.Literals(["unavailable", "stale", "tooLarge", "denied"]),
}) {}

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

export const WorkshopAgentColor = Schema.Literals([
  "indigo",
  "emerald",
  "amber",
  "rose",
  "sky",
  "violet",
  "teal",
  "slate",
]);
export type WorkshopAgentColor = typeof WorkshopAgentColor.Type;

export const WorkshopAgentConversationStyle = Schema.Literals([
  "concise",
  "balanced",
  "thorough",
  "direct",
]);
export type WorkshopAgentConversationStyle = typeof WorkshopAgentConversationStyle.Type;

export const WorkshopAgentActions = Schema.Struct({
  fileEdits: Schema.Boolean,
  shellCommands: Schema.Boolean,
  webSearch: Schema.Boolean,
  browserPreview: Schema.Boolean,
  gitLocalCommit: Schema.Boolean,
  subagentSpawn: Schema.Boolean,
});
export type WorkshopAgentActions = typeof WorkshopAgentActions.Type;

export const WorkshopAgentAskPolicy = Schema.Literals(["smart", "always", "minimal"]);
export type WorkshopAgentAskPolicy = typeof WorkshopAgentAskPolicy.Type;

export const WorkshopAgentWorktreePolicy = Schema.Literals(["isolated", "shared_root"]);
export type WorkshopAgentWorktreePolicy = typeof WorkshopAgentWorktreePolicy.Type;

export const WorkshopAgentLimits = Schema.Struct({
  maxSpendUsd: Schema.NullOr(Schema.Number),
  maxTokens: Schema.NullOr(NonNegativeInt),
  maxRetries: Schema.NullOr(NonNegativeInt),
  maxTurns: Schema.NullOr(NonNegativeInt),
});
export type WorkshopAgentLimits = typeof WorkshopAgentLimits.Type;

export const WorkshopAgentUsageSummary = Schema.Struct({
  sessionCount: NonNegativeInt,
  directSessionCount: NonNegativeInt,
  factorySessionCount: NonNegativeInt,
  measuredCostUsd: Schema.Number,
  estimatedCostUsd: Schema.Number,
  totalInputTokens: NonNegativeInt,
  totalOutputTokens: NonNegativeInt,
  pricingStatus: Schema.Literals(["measured", "estimated", "unavailable"]),
});
export type WorkshopAgentUsageSummary = typeof WorkshopAgentUsageSummary.Type;

export const WorkshopAgentSkillIndex = Schema.Struct({
  slug: SkillSlug,
  name: ShortText,
  description: Schema.String.check(Schema.isMaxLength(512)),
  filePath: Schema.String.check(Schema.isMaxLength(1024)),
  enabled: Schema.Boolean,
});
export type WorkshopAgentSkillIndex = typeof WorkshopAgentSkillIndex.Type;

export const WorkshopAgentSkill = Schema.Struct({
  slug: SkillSlug,
  name: ShortText,
  description: Schema.String.check(Schema.isMaxLength(512)),
  filePath: Schema.String.check(Schema.isMaxLength(1024)),
  enabled: Schema.Boolean,
  content: MarkdownDoc,
});
export type WorkshopAgentSkill = typeof WorkshopAgentSkill.Type;

export const WorkshopAgentSessionKind = Schema.Literals([
  "coding",
  "tuning",
  "direct",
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
  color: WorkshopAgentColor,
  conversationStyle: WorkshopAgentConversationStyle,
  isStarter: Schema.Boolean,
  starterKey: Schema.NullOr(WorkshopStarterAgentKey),
  isActive: Schema.Boolean,
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  model: Schema.NullOr(ShortText),
  modelOptionsJson: Schema.NullOr(MediumText),
  tuningThreadId: Schema.NullOr(ThreadId),
  actions: WorkshopAgentActions,
  enabledMcpServers: Schema.NullOr(Schema.Array(ShortText)),
  askBeforeActing: WorkshopAgentAskPolicy,
  worktreePolicy: WorkshopAgentWorktreePolicy,
  limits: WorkshopAgentLimits,
  usage: WorkshopAgentUsageSummary,
  soulMarkdown: MarkdownDoc,
  userMarkdown: MarkdownDoc,
  memoryMarkdown: MarkdownDoc,
  skills: Schema.Array(WorkshopAgentSkillIndex),
  openedSessions: Schema.Array(WorkshopAgentSessionRecord),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type WorkshopAgentProfile = typeof WorkshopAgentProfile.Type;

export const WorkshopAgentImportSkill = Schema.Struct({
  slug: SkillSlug,
  name: ShortText,
  description: Schema.String.check(Schema.isMaxLength(512)),
  content: MarkdownDoc,
});
export type WorkshopAgentImportSkill = typeof WorkshopAgentImportSkill.Type;

export const WorkshopAgentImportFile = Schema.Struct({
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  content: MarkdownDoc,
});
export type WorkshopAgentImportFile = typeof WorkshopAgentImportFile.Type;

export const WorkshopAgentImportSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("localPath"),
    path: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  }),
  Schema.Struct({
    kind: Schema.Literal("githubUrl"),
    url: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  }),
  Schema.Struct({
    kind: Schema.Literal("uploadedFiles"),
    label: ShortText,
    files: Schema.Array(WorkshopAgentImportFile).check(Schema.isMaxLength(40)),
  }),
]);
export type WorkshopAgentImportSource = typeof WorkshopAgentImportSource.Type;

export const WorkshopImportSecuritySeverity = Schema.Literals(["low", "medium", "high"]);
export type WorkshopImportSecuritySeverity = typeof WorkshopImportSecuritySeverity.Type;

export const WorkshopImportSecurityFinding = Schema.Struct({
  severity: WorkshopImportSecuritySeverity,
  file: ShortText,
  message: MediumText,
});
export type WorkshopImportSecurityFinding = typeof WorkshopImportSecurityFinding.Type;

export const WorkshopAgentImportPreview = Schema.Struct({
  sourceKind: Schema.Literals(["localPath", "githubUrl", "uploadedFiles"]),
  sourceSummary: ShortText,
  name: ShortText,
  roleDescription: Schema.String.check(Schema.isMaxLength(512)),
  color: WorkshopAgentColor,
  conversationStyle: WorkshopAgentConversationStyle,
  soulMarkdown: MarkdownDoc,
  userMarkdown: MarkdownDoc,
  skills: Schema.Array(WorkshopAgentImportSkill),
  actions: WorkshopAgentActions,
  askBeforeActing: WorkshopAgentAskPolicy,
  worktreePolicy: WorkshopAgentWorktreePolicy,
  limits: WorkshopAgentLimits,
  warnings: Schema.Array(MediumText),
  securityFindings: Schema.optional(Schema.Array(WorkshopImportSecurityFinding)),
});
export type WorkshopAgentImportPreview = typeof WorkshopAgentImportPreview.Type;

export const WorkshopAgentExportBundle = Schema.Struct({
  formatVersion: Schema.Literal(1),
  exportedAt: Schema.String,
  agent: Schema.Struct({
    name: ShortText,
    slug: SkillSlug,
    roleDescription: Schema.String.check(Schema.isMaxLength(512)),
    color: WorkshopAgentColor,
    conversationStyle: WorkshopAgentConversationStyle,
    soulMarkdown: MarkdownDoc,
    userMarkdown: MarkdownDoc,
    skills: Schema.Array(WorkshopAgentImportSkill),
    actions: WorkshopAgentActions,
    askBeforeActing: WorkshopAgentAskPolicy,
    worktreePolicy: WorkshopAgentWorktreePolicy,
    limits: WorkshopAgentLimits,
  }),
  markdownExport: MarkdownDoc,
});
export type WorkshopAgentExportBundle = typeof WorkshopAgentExportBundle.Type;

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
    color: Schema.optional(WorkshopAgentColor),
    conversationStyle: Schema.optional(WorkshopAgentConversationStyle),
    providerInstanceId: Schema.NullOr(ProviderInstanceId),
    model: Schema.NullOr(ShortText),
    actions: Schema.optional(WorkshopAgentActions),
    enabledMcpServers: Schema.optional(Schema.NullOr(Schema.Array(ShortText))),
    askBeforeActing: Schema.optional(WorkshopAgentAskPolicy),
    worktreePolicy: Schema.optional(WorkshopAgentWorktreePolicy),
    limits: Schema.optional(WorkshopAgentLimits),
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
    color: Schema.optional(WorkshopAgentColor),
    conversationStyle: Schema.optional(WorkshopAgentConversationStyle),
    isActive: Schema.optional(Schema.Boolean),
    providerInstanceId: Schema.optional(Schema.NullOr(ProviderInstanceId)),
    model: Schema.optional(Schema.NullOr(ShortText)),
    modelOptionsJson: Schema.optional(Schema.NullOr(MediumText)),
    actions: Schema.optional(WorkshopAgentActions),
    enabledMcpServers: Schema.optional(Schema.NullOr(Schema.Array(ShortText))),
    askBeforeActing: Schema.optional(WorkshopAgentAskPolicy),
    worktreePolicy: Schema.optional(WorkshopAgentWorktreePolicy),
    limits: Schema.optional(WorkshopAgentLimits),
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
    type: Schema.Literal("toggleSkill"),
    agentId: Id,
    projectId: Schema.NullOr(ProjectId),
    slug: SkillSlug,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("deleteSkill"),
    agentId: Id,
    slug: SkillSlug,
  }),
  Schema.Struct({
    type: Schema.Literal("openDirectChat"),
    agentId: Id,
    projectId: ProjectId,
    startNew: Schema.optional(Schema.Boolean),
    setupViaChat: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("assignModelToUnassigned"),
    projectId: Schema.NullOr(ProjectId),
    providerInstanceId: ProviderInstanceId,
    model: ShortText,
  }),
  Schema.Struct({
    type: Schema.Literal("openTuningSession"),
    agentId: Id,
    projectId: ProjectId,
  }),
  Schema.Struct({
    type: Schema.Literal("previewImport"),
    source: WorkshopAgentImportSource,
  }),
  Schema.Struct({
    type: Schema.Literal("confirmImport"),
    scope: WorkshopAgentScope,
    projectId: Schema.NullOr(ProjectId),
    providerInstanceId: Schema.NullOr(ProviderInstanceId),
    model: Schema.NullOr(ShortText),
    preview: WorkshopAgentImportPreview,
  }),
  Schema.Struct({
    type: Schema.Literal("exportAgent"),
    agentId: Id,
    projectId: Schema.NullOr(ProjectId),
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
  directThreadId: Schema.NullOr(ThreadId),
  importPreview: Schema.NullOr(WorkshopAgentImportPreview),
  exportedBundle: Schema.NullOr(WorkshopAgentExportBundle),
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
      "importBlocked",
      "importFailed",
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

export const WorkshopGroupRoomStatus = Schema.Literals([
  "idle",
  "running",
  "settled",
  "bounded",
  "paused",
]);
export type WorkshopGroupRoomStatus = typeof WorkshopGroupRoomStatus.Type;

export const WorkshopGroupRoomRoutingMode = Schema.Literals(["everyone", "lead"]);
export type WorkshopGroupRoomRoutingMode = typeof WorkshopGroupRoomRoutingMode.Type;

export const WorkshopGroupRoomEventKind = Schema.Literals([
  "user",
  "member",
  "handoff",
  "assignment",
  "workflow_update",
  "settled",
  "bounded",
  "stopped",
  "system",
  "error",
]);
export type WorkshopGroupRoomEventKind = typeof WorkshopGroupRoomEventKind.Type;

export const WorkshopGroupRoomMember = Schema.Struct({
  agentId: Id,
  slug: SkillSlug,
  name: ShortText,
  roleDescription: Schema.String.check(Schema.isMaxLength(512)),
  color: WorkshopAgentColor,
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  model: Schema.NullOr(ShortText),
  position: NonNegativeInt,
  seenThroughSeq: NonNegativeInt,
  addedAt: Schema.String,
});
export type WorkshopGroupRoomMember = typeof WorkshopGroupRoomMember.Type;

export const WorkshopGroupRoomEvent = Schema.Struct({
  id: Id,
  roomId: Id,
  seq: NonNegativeInt,
  kind: WorkshopGroupRoomEventKind,
  agentId: Schema.NullOr(Id),
  agentName: Schema.NullOr(ShortText),
  agentSlug: Schema.NullOr(SkillSlug),
  agentColor: Schema.NullOr(WorkshopAgentColor),
  roundIndex: Schema.NullOr(NonNegativeInt),
  discussionId: Schema.NullOr(Id),
  content: BoundedText,
  askedSlugs: Schema.Array(SkillSlug),
  askedNames: Schema.Array(ShortText),
  reason: Schema.NullOr(ShortText),
  relatedThreadId: Schema.NullOr(ThreadId),
  createdAt: Schema.String,
});
export type WorkshopGroupRoomEvent = typeof WorkshopGroupRoomEvent.Type;

export const WorkshopGroupRoom = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  name: ShortText,
  purpose: Schema.String.check(Schema.isMaxLength(512)),
  notes: MediumText,
  routingMode: WorkshopGroupRoomRoutingMode,
  leadAgentId: Schema.NullOr(Id),
  status: WorkshopGroupRoomStatus,
  activeAgentId: Schema.NullOr(Id),
  activeAgentName: Schema.NullOr(ShortText),
  activeRound: NonNegativeInt,
  activeDiscussionId: Schema.NullOr(Id),
  continueGrants: NonNegativeInt,
  members: Schema.Array(WorkshopGroupRoomMember),
  events: Schema.Array(WorkshopGroupRoomEvent),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type WorkshopGroupRoom = typeof WorkshopGroupRoom.Type;

export const WorkshopInboxItemKind = Schema.Literals([
  "takeaway",
  "subagent_output",
  "pause_gate",
  "learning_proposal",
]);
export type WorkshopInboxItemKind = typeof WorkshopInboxItemKind.Type;

export const WorkshopPauseGateKind = Schema.Literals([
  "external_action",
  "budget_limit",
  "loop_limit",
  "product_decision",
  "recovery",
  "escalation",
]);
export type WorkshopPauseGateKind = typeof WorkshopPauseGateKind.Type;

export const WorkshopInboxItemStatus = Schema.Literals([
  "open",
  "approved",
  "rejected",
  "dismissed",
]);
export type WorkshopInboxItemStatus = typeof WorkshopInboxItemStatus.Type;

export const WorkshopLearningProposalTarget = Schema.Literals(["memory", "user", "skill"]);
export type WorkshopLearningProposalTarget = typeof WorkshopLearningProposalTarget.Type;

export const WorkshopLearningProposal = Schema.Struct({
  target: WorkshopLearningProposalTarget,
  agentId: Id,
  slug: Schema.optional(SkillSlug),
  mode: Schema.Literals(["append", "replace"]),
  content: MarkdownDoc,
  securityFindings: Schema.optional(Schema.Array(WorkshopImportSecurityFinding)),
});
export type WorkshopLearningProposal = typeof WorkshopLearningProposal.Type;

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
  learningProposal: Schema.optional(Schema.NullOr(WorkshopLearningProposal)),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type WorkshopInboxItem = typeof WorkshopInboxItem.Type;

export const WorkshopWorkflowTemplateKey = Schema.Literals([
  "feature-delivery",
  "bugfix-triage",
  "scheduled-audit",
]);
export type WorkshopWorkflowTemplateKey = typeof WorkshopWorkflowTemplateKey.Type;

export const WorkshopWorkflowStatus = Schema.Literals([
  "running",
  "paused",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type WorkshopWorkflowStatus = typeof WorkshopWorkflowStatus.Type;

export const WorkshopWorkflowStepKind = Schema.Literals([
  "evaluate",
  "diagnose",
  "build",
  "verify",
  "review",
  "deliver",
  "distill",
  "inspect",
]);
export type WorkshopWorkflowStepKind = typeof WorkshopWorkflowStepKind.Type;

export const WorkshopWorkflowStepStatus = Schema.Literals([
  "pending",
  "running",
  "completed",
  "failed",
  "skipped",
  "paused",
  "cancelled",
]);
export type WorkshopWorkflowStepStatus = typeof WorkshopWorkflowStepStatus.Type;

export const WorkshopWorkflowStepRun = Schema.Struct({
  id: Id,
  workflowRunId: Id,
  stepKey: ShortText,
  stepKind: WorkshopWorkflowStepKind,
  agentId: Schema.NullOr(Id),
  agentName: Schema.NullOr(ShortText),
  threadId: Schema.NullOr(ThreadId),
  worktreePath: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024))),
  branch: Schema.NullOr(ShortText),
  checkpointRef: Schema.NullOr(ShortText),
  status: WorkshopWorkflowStepStatus,
  attempt: NonNegativeInt,
  summary: MediumText,
  error: Schema.NullOr(MediumText),
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
});
export type WorkshopWorkflowStepRun = typeof WorkshopWorkflowStepRun.Type;

export const WorkshopWorkflowRun = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  templateKey: WorkshopWorkflowTemplateKey,
  sourceRoomId: Schema.NullOr(Id),
  title: ShortText,
  goal: BoundedText,
  status: WorkshopWorkflowStatus,
  currentStepKey: Schema.NullOr(ShortText),
  hopCount: NonNegativeInt,
  steps: Schema.Array(WorkshopWorkflowStepRun),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type WorkshopWorkflowRun = typeof WorkshopWorkflowRun.Type;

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
  verifyCommand: Schema.optional(Schema.NullOr(MediumText)),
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
  rooms: Schema.Array(WorkshopGroupRoom),
  workflows: Schema.Array(WorkshopWorkflowRun),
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
    verifyCommand: Schema.optional(Schema.NullOr(MediumText)),
  }),
  Schema.Struct({
    type: Schema.Literal("startWorkflow"),
    projectId: ProjectId,
    templateKey: WorkshopWorkflowTemplateKey,
    title: Schema.optional(ShortText),
    goal: BoundedText,
    sourceRoomId: Schema.optional(Schema.NullOr(Id)),
    targetAgentIds: Schema.optional(Schema.Array(Id).check(Schema.isMaxLength(6))),
    skipEvaluator: Schema.optional(Schema.Boolean),
    enableSimplifierReview: Schema.optional(Schema.Boolean),
    enableDistill: Schema.optional(Schema.Boolean),
    maxRetries: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(5)),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("startWorkflowFromRoom"),
    projectId: ProjectId,
    roomId: Id,
    templateKey: Schema.optional(WorkshopWorkflowTemplateKey),
    goal: Schema.optional(BoundedText),
  }),
  Schema.Struct({
    type: Schema.Literal("cancelWorkflow"),
    projectId: ProjectId,
    workflowRunId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("resumeWorkflow"),
    projectId: ProjectId,
    workflowRunId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("archiveWorktree"),
    projectId: ProjectId,
    sessionId: Id,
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
    type: Schema.Literal("pauseExecution"),
    projectId: ProjectId,
  }),
  Schema.Struct({
    type: Schema.Literal("resumeExecution"),
    projectId: ProjectId,
  }),
  Schema.Struct({
    type: Schema.Literal("createGroupRoom"),
    projectId: ProjectId,
    name: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
    memberAgentIds: Schema.Array(Id).check(Schema.isMinLength(2), Schema.isMaxLength(6)),
    purpose: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
    notes: Schema.optional(MediumText),
    routingMode: Schema.optional(WorkshopGroupRoomRoutingMode),
    leadAgentId: Schema.optional(Schema.NullOr(Id)),
  }),
  Schema.Struct({
    type: Schema.Literal("updateGroupRoomMembers"),
    projectId: ProjectId,
    roomId: Id,
    memberAgentIds: Schema.Array(Id).check(Schema.isMinLength(2), Schema.isMaxLength(6)),
  }),
  Schema.Struct({
    type: Schema.Literal("updateGroupRoomSettings"),
    projectId: ProjectId,
    roomId: Id,
    name: Schema.optional(ShortText),
    purpose: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
    notes: Schema.optional(MediumText),
    routingMode: Schema.optional(WorkshopGroupRoomRoutingMode),
    leadAgentId: Schema.optional(Schema.NullOr(Id)),
  }),
  Schema.Struct({
    type: Schema.Literal("deleteGroupRoom"),
    projectId: ProjectId,
    roomId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("sendRoomMessage"),
    projectId: ProjectId,
    roomId: Id,
    content: BoundedText,
  }),
  Schema.Struct({
    type: Schema.Literal("stopRoomDiscussion"),
    projectId: ProjectId,
    roomId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("continueRoomDiscussion"),
    projectId: ProjectId,
    roomId: Id,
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
      "roomNotFound",
      "roomBusy",
      "invalidRoomMembers",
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
  agentColor: WorkshopAgentColor,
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
