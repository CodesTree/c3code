import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  WorkshopAgentProfile,
  WorkshopAgentsAction,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { BotIcon, SlidersHorizontalIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { AgentModelPicker } from "./AgentModelPicker";
import type { AgentActionOutcome } from "./FactoryAgentsTab";
import { WORKSHOP_ROLE_TEMPLATES, type WorkshopRoleTemplate } from "./workshopStore";

export function AgentRoleTemplatesBar({
  environmentId,
  projectId,
  agents,
  busy,
  onAgentAction,
  onSelectAgent,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly agents: readonly WorkshopAgentProfile[];
  readonly busy: boolean;
  readonly onAgentAction: (action: WorkshopAgentsAction) => Promise<AgentActionOutcome | null>;
  readonly onSelectAgent: (agentId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [bulkProvider, setBulkProvider] = useState<ProviderInstanceId | null>(null);
  const [bulkModel, setBulkModel] = useState<string | null>(null);

  const unassignedCount = agents.filter(
    (agent) => agent.isActive && (!agent.providerInstanceId || !agent.model),
  ).length;

  async function handleCreateFromTemplate(template: WorkshopRoleTemplate) {
    const created = await onAgentAction({
      type: "create",
      scope: "project",
      projectId,
      name: m(template.name) ?? template.name,
      roleDescription: m(template.roleDescription) ?? template.roleDescription,
      color: template.color,
      providerInstanceId: null,
      model: null,
      soulMarkdown: template.soulMarkdown,
    });
    if (!created?.agent) return;
    await onAgentAction({
      type: "update",
      agentId: created.agent.id,
      projectId,
      actions: template.actions,
      askBeforeActing: template.askBeforeActing,
      worktreePolicy: template.worktreePolicy,
    });
    onSelectAgent(created.agent.id);
  }

  async function handleBulkAssign() {
    if (!bulkProvider || !bulkModel) return;
    await onAgentAction({
      type: "assignModelToUnassigned",
      projectId,
      providerInstanceId: bulkProvider,
      model: bulkModel,
    });
  }

  return (
    <div className="flex flex-col gap-2.5 border-b bg-card/30 px-3 py-2.5">
      {unassignedCount > 0 && (
        <div className="flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning/5 p-2">
          <div className="flex items-center justify-between gap-2 text-2xs">
            <span className="flex items-center gap-1 font-medium text-warning-foreground">
              <SlidersHorizontalIcon className="size-3 shrink-0" />
              {gt`Assign model to unassigned`}
            </span>
            <Badge size="sm" variant="warning">
              {unassignedCount}
            </Badge>
          </div>
          <AgentModelPicker
            environmentId={environmentId}
            providerInstanceId={bulkProvider}
            model={bulkModel}
            disabled={busy}
            onChange={(next) => {
              setBulkProvider(next.providerInstanceId);
              setBulkModel(next.model);
            }}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !bulkProvider || !bulkModel}
            onClick={() => void handleBulkAssign()}
          >
            {gt`Apply to unassigned (${{ count: unassignedCount }})`}
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="flex items-center gap-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          <BotIcon className="size-3 shrink-0" />
          {gt`Role templates`}
        </span>
        <div className="flex flex-wrap gap-1">
          {WORKSHOP_ROLE_TEMPLATES.map((template) => (
            <Button
              key={template.key}
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void handleCreateFromTemplate(template)}
            >
              {m(template.name)}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
