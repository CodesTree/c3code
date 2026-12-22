import type {
  EnvironmentId,
  ProjectId,
  ScheduledTask,
  WorkshopAgentProfile,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, ClockIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export function AgentRoutinesSection({
  environmentId,
  projectId,
  agent,
  scheduledTasks,
  busy,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly agent: WorkshopAgentProfile;
  readonly scheduledTasks: readonly ScheduledTask[];
  readonly busy: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [creatingRoutine, setCreatingRoutine] = useState(false);
  const [routineMessage, setRoutineMessage] = useState<string | null>(null);
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "workshop agent routine",
  });

  const matchingRoutines = scheduledTasks.filter(
    (task) =>
      task.projectId === projectId &&
      (task.prompt.toLowerCase().includes(`&${agent.slug.toLowerCase()}`) ||
        task.title.toLowerCase().includes(agent.name.toLowerCase())),
  );

  const hasModel = agent.providerInstanceId !== null && agent.model !== null;

  async function handleCreateAuditRoutine() {
    if (!agent.providerInstanceId || !agent.model) return;
    setCreatingRoutine(true);
    setRoutineMessage(null);
    const result = await upsertTask({
      environmentId,
      input: {
        title: gt`${{ name: agent.name }}: Daily scheduled audit`,
        prompt: `&${agent.slug} Run a read-only scheduled audit of recent changes in this project. If Workshop Factory tools are available, call workshop_factory(action="workflow_start", templateKey="scheduled-audit", goal="Daily audit by ${agent.name}"). Summarize high-priority risks and learning takeaways.`,
        enabled: true,
        schedule: {
          type: "interval",
          everyMs: 24 * 60 * 60 * 1_000,
        },
        projectId,
        threadId: null,
        workspaceStrategy: { type: "root" },
        modelSelection: {
          instanceId: agent.providerInstanceId,
          model: agent.model,
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        creationSource: "web",
      },
    });
    setCreatingRoutine(false);
    if (result._tag === "Success") {
      setRoutineMessage(gt`Created daily scheduled audit routine in Scheduled Tasks.`);
    } else {
      setRoutineMessage(gt`Could not create routine. Check Scheduled Tasks permissions.`);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClockIcon className="size-3.5 text-muted-foreground" />
          <span className="text-xs font-medium">{gt`Routines`}</span>
          <Badge size="sm" variant="secondary">
            {matchingRoutines.length}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || creatingRoutine || !hasModel}
            onClick={() => void handleCreateAuditRoutine()}
          >
            <PlusIcon />
            {gt`Create audit routine`}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void navigate({ to: "/settings/scheduled-tasks" })}
          >
            {gt`Manage scheduled tasks`}
            <ArrowUpRightIcon />
          </Button>
        </div>
      </div>

      {!hasModel && (
        <p className="text-2xs text-muted-foreground">
          {gt`Assign a model to this agent to create a scheduled audit routine.`}
        </p>
      )}
      {routineMessage && <p className="text-2xs text-muted-foreground">{routineMessage}</p>}

      {matchingRoutines.length === 0 ? (
        <p className="text-2xs text-muted-foreground">
          {gt`No scheduled routines mention &${{ slug: agent.slug }} yet. Create an audit routine above or mention &${{ slug: agent.slug }} in any C3 Code scheduled task.`}
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {matchingRoutines.map((task) => (
            <div
              key={task.id}
              className="flex items-center justify-between gap-2 rounded-md border bg-card/40 px-2.5 py-1.5 text-xs"
            >
              <span className="truncate font-medium">{task.title}</span>
              <Badge size="sm" variant={task.enabled ? "success" : "secondary"}>
                {task.enabled ? gt`Enabled` : gt`Paused`}
              </Badge>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
