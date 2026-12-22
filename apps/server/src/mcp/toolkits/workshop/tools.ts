import {
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  WorkshopWorkflowTemplateKey,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as WorkshopAgentCatalog from "../../../workshop/WorkshopAgentCatalog.ts";
import * as WorkshopAgentsService from "../../../workshop/WorkshopAgentsService.ts";
import * as WorkshopExecutionPolicy from "../../../workshop/WorkshopExecutionPolicy.ts";
import * as WorkshopFactoryService from "../../../workshop/WorkshopFactoryService.ts";
import * as WorkshopWorkflowService from "../../../workshop/WorkshopWorkflowService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const WORKSHOP_PROFILE_READ_ACTIONS = ["agents_list", "memory_read"] as const;
export const WORKSHOP_FACTORY_READ_ACTIONS = ["workflow_status"] as const;

const WorkshopProfileTool = Tool.make("workshop_profile", {
  description:
    "Workshop agent profiles and bounded project memory. agents_list: list active project agents. memory_read: read agent USER.md and project MEMORY.md. memory_add: append a bounded note to project MEMORY.md or USER.md. memory_propose / skill_propose: stage a security-scanned learning proposal in Dashboard Inbox for user approval.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...WORKSHOP_PROFILE_READ_ACTIONS,
      "memory_add",
      "memory_propose",
      "skill_propose",
    ]),
    projectId: Schema.optional(ProjectId),
    agentId: Schema.optional(TrimmedNonEmptyString),
    target: Schema.optional(Schema.Literals(["memory", "user", "skill"])),
    title: Schema.optional(TrimmedNonEmptyString),
    slug: Schema.optional(TrimmedNonEmptyString),
    content: Schema.optional(TrimmedNonEmptyString),
    mode: Schema.optional(Schema.Literals(["append", "replace"])),
  }),
  success: Schema.Struct({
    agents: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          slug: Schema.String,
          name: Schema.String,
          roleDescription: Schema.String,
          starterKey: Schema.NullOr(Schema.String),
          modelAssigned: Schema.Boolean,
          canEditFiles: Schema.Boolean,
        }),
      ),
    ),
    agentId: Schema.optional(Schema.String),
    memoryMarkdown: Schema.optional(Schema.String),
    userMarkdown: Schema.optional(Schema.String),
    truncated: Schema.optional(Schema.Boolean),
    inboxItemId: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    SqlClient.SqlClient,
    ThreadManagementService.ThreadManagementService,
    WorkshopAgentCatalog.WorkshopAgentCatalog,
    WorkshopAgentsService.WorkshopAgentsService,
    WorkshopWorkflowService.WorkshopWorkflowService,
  ],
})
  .annotate(Tool.Title, "Workshop agent profiles")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileWorkshopOff);

const WorkshopFactoryTool = Tool.make("workshop_factory", {
  description:
    "Workshop Factory worktree delegation and structured pipelines. delegate: spawn an assigned project agent in an isolated worktree (with optional JSON outputSchema); respects caller mode limits or stages an escalation gate. continue: send a follow-up to an existing worker thread. workflow_start: run feature-delivery, bugfix-triage, or scheduled-audit. workflow_status: read workflow runs and steps. escalate: open a product_decision or external_action pause gate in Dashboard Inbox.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...WORKSHOP_FACTORY_READ_ACTIONS,
      "delegate",
      "continue",
      "workflow_start",
      "escalate",
    ]),
    projectId: Schema.optional(ProjectId),
    agentId: Schema.optional(TrimmedNonEmptyString),
    threadId: Schema.optional(ThreadId),
    workflowRunId: Schema.optional(TrimmedNonEmptyString),
    templateKey: Schema.optional(WorkshopWorkflowTemplateKey),
    title: Schema.optional(TrimmedNonEmptyString),
    goal: Schema.optional(TrimmedNonEmptyString),
    gateKind: Schema.optional(Schema.Literals(["product_decision", "external_action"])),
    outputSchema: Schema.optional(Schema.Json),
  }),
  success: Schema.Struct({
    status: Schema.String,
    threadId: Schema.optional(ThreadId),
    worktreePath: Schema.optional(Schema.NullOr(Schema.String)),
    branch: Schema.optional(Schema.NullOr(Schema.String)),
    workflowRunId: Schema.optional(Schema.String),
    workflows: Schema.optional(Schema.Json),
    inboxItemId: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    SecureRandom.SecureRandom,
    SqlClient.SqlClient,
    ProjectService.ProjectService,
    GitWorkflowService.GitWorkflowService,
    ProviderRegistry.ProviderRegistry,
    ThreadLaunchService.ThreadLaunchService,
    ThreadManagementService.ThreadManagementService,
    WorkshopAgentCatalog.WorkshopAgentCatalog,
    WorkshopAgentsService.WorkshopAgentsService,
    WorkshopExecutionPolicy.WorkshopExecutionPolicy,
    WorkshopFactoryService.WorkshopFactoryService,
    WorkshopWorkflowService.WorkshopWorkflowService,
  ],
})
  .annotate(Tool.Title, "Workshop Factory")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileWorkshopFactoryOff);

export const WorkshopToolkit = Toolkit.make(WorkshopProfileTool, WorkshopFactoryTool);
