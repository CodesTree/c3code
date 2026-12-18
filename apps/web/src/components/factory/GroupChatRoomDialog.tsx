import type {
  ProjectId,
  WorkshopAgentProfile,
  WorkshopFactoryV2Action,
  WorkshopGroupRoom,
  WorkshopGroupRoomRoutingMode,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { SearchIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { AGENT_COLOR_DOT_CLASS } from "./agentColors";

const MIN_MEMBERS = 2;
const MAX_MEMBERS = 6;

function buildDefaultRoomName(selected: readonly WorkshopAgentProfile[]): string {
  if (selected.length === 0) return "";
  if (selected.length <= 3) return selected.map((a) => a.name).join(", ");
  return `${selected
    .slice(0, 2)
    .map((a) => a.name)
    .join(", ")} +${selected.length - 2}`;
}

export function GroupChatRoomDialog({
  open,
  onOpenChange,
  mode,
  projectId,
  availableAgents,
  room,
  busy,
  onFactoryAction,
  onRoomSaved,
  onRoomDeleted,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly mode: "create" | "edit";
  readonly projectId: ProjectId;
  readonly availableAgents: readonly WorkshopAgentProfile[];
  readonly room?: WorkshopGroupRoom | null;
  readonly busy: boolean;
  readonly onFactoryAction: (action: WorkshopFactoryV2Action) => Promise<boolean>;
  readonly onRoomSaved?: () => void;
  readonly onRoomDeleted?: () => void;
}) {
  const gt = useGT();
  const initialIds = mode === "edit" && room ? room.members.map((m) => m.agentId) : [];
  const [selectedIds, setSelectedIds] = useState<string[]>(initialIds);
  const [search, setSearch] = useState("");
  const [nameInput, setNameInput] = useState(mode === "edit" && room ? room.name : "");
  const [nameEdited, setNameEdited] = useState(mode === "edit");
  const [purpose, setPurpose] = useState(mode === "edit" && room ? room.purpose : "");
  const [notes, setNotes] = useState(mode === "edit" && room ? room.notes : "");
  const [routingMode, setRoutingMode] = useState<WorkshopGroupRoomRoutingMode>(
    mode === "edit" && room ? room.routingMode : "everyone",
  );
  const [leadAgentId, setLeadAgentId] = useState<string>(
    mode === "edit" && room?.leadAgentId ? room.leadAgentId : "",
  );
  const [showAdvanced, setShowAdvanced] = useState(mode === "edit");

  const activeAgents = availableAgents.filter((agent) => agent.isActive);
  const byId = new Map(activeAgents.map((agent) => [agent.id, agent]));
  const selectedAgents = selectedIds
    .map((id) => byId.get(id))
    .filter((agent): agent is WorkshopAgentProfile => agent !== undefined);
  const selectedSet = new Set(selectedIds);
  const autoName = buildDefaultRoomName(selectedAgents);
  const effectiveName = nameEdited ? nameInput : autoName;

  const trimmedQuery = search.trim().toLowerCase();
  const filteredAgents = activeAgents.filter((agent) => {
    if (!trimmedQuery) return true;
    return (
      agent.name.toLowerCase().includes(trimmedQuery) ||
      agent.slug.toLowerCase().includes(trimmedQuery) ||
      agent.roleDescription.toLowerCase().includes(trimmedQuery)
    );
  });

  const roomRunning = mode === "edit" && room?.status === "running";
  const countValid = selectedIds.length >= MIN_MEMBERS && selectedIds.length <= MAX_MEMBERS;

  function toggleAgent(agentId: string) {
    if (roomRunning) return;
    setSelectedIds((prev) => {
      if (prev.includes(agentId)) {
        return prev.filter((id) => id !== agentId);
      }
      if (prev.length >= MAX_MEMBERS) return prev;
      return [...prev, agentId];
    });
  }

  async function handleSubmit() {
    if (!countValid) return;
    const resolvedLead =
      routingMode === "lead"
        ? leadAgentId && selectedSet.has(leadAgentId)
          ? leadAgentId
          : (selectedIds[0] ?? null)
        : null;

    if (mode === "create") {
      const ok = await onFactoryAction({
        type: "createGroupRoom",
        projectId,
        name: effectiveName.trim() || autoName,
        memberAgentIds: selectedIds,
        purpose: purpose.trim(),
        notes: notes.trim(),
        routingMode,
        leadAgentId: resolvedLead,
      });
      if (ok) {
        onRoomSaved?.();
        onOpenChange(false);
      }
      return;
    }

    if (!room) return;
    const membersChanged =
      selectedIds.length !== room.members.length ||
      selectedIds.some((id, index) => room.members[index]?.agentId !== id);
    if (membersChanged) {
      const okMembers = await onFactoryAction({
        type: "updateGroupRoomMembers",
        projectId,
        roomId: room.id,
        memberAgentIds: selectedIds,
      });
      if (!okMembers) return;
    }

    const okSettings = await onFactoryAction({
      type: "updateGroupRoomSettings",
      projectId,
      roomId: room.id,
      name: effectiveName.trim() || room.name,
      purpose: purpose.trim(),
      notes: notes.trim(),
      routingMode,
      leadAgentId: resolvedLead,
    });
    if (okSettings) {
      onRoomSaved?.();
      onOpenChange(false);
    }
  }

  async function handleDelete() {
    if (!room) return;
    const ok = await onFactoryAction({
      type: "deleteGroupRoom",
      projectId,
      roomId: room.id,
    });
    if (ok) {
      onRoomDeleted?.();
      onOpenChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {mode === "create" ? gt`New group chat` : gt`Manage group chat`}
          </DialogTitle>
          <DialogDescription>
            {mode === "create"
              ? gt`Pick 2 to 6 agents. Membership is saved with this group chat on this project.`
              : gt`Update seated agents (2 to 6), rename the group, or adjust shared room context.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-3">
            {roomRunning && (
              <p className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-foreground">
                {gt`Stop the active discussion before changing seated agents.`}
              </p>
            )}

            <div className="flex items-center gap-2">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={gt`Search agents to add...`}
                  aria-label={gt`Search agents`}
                />
              </div>
            </div>

            <div className="flex min-h-7 flex-wrap items-center gap-1.5">
              {selectedAgents.length === 0 ? (
                <span className="text-xs text-muted-foreground">
                  {gt`No agents selected yet (pick at least 2).`}
                </span>
              ) : (
                selectedAgents.map((agent) => (
                  <span
                    key={agent.id}
                    className="inline-flex items-center gap-1 rounded-md border bg-secondary/60 px-2 py-0.5 text-xs font-medium"
                  >
                    <span
                      aria-hidden="true"
                      className={`size-2 rounded-full ${AGENT_COLOR_DOT_CLASS[agent.color]}`}
                    />
                    <span>{agent.name}</span>
                    {!roomRunning && (
                      <button
                        type="button"
                        aria-label={gt`Remove ${{ name: agent.name }}`}
                        className="ml-0.5 rounded text-muted-foreground hover:text-foreground"
                        onClick={() => toggleAgent(agent.id)}
                      >
                        <XIcon className="size-3" />
                      </button>
                    )}
                  </span>
                ))
              )}
            </div>

            <div className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border p-1.5">
              {filteredAgents.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                  {gt`No matching agents found.`}
                </p>
              ) : (
                filteredAgents.map((agent) => {
                  const checked = selectedSet.has(agent.id);
                  const atMax = !checked && selectedIds.length >= MAX_MEMBERS;
                  const disabled = roomRunning || atMax;
                  const initial = agent.name.trim().slice(0, 1).toUpperCase() || "A";
                  return (
                    <div
                      key={agent.id}
                      role="button"
                      tabIndex={disabled ? -1 : 0}
                      aria-disabled={disabled}
                      onClick={() => {
                        if (!disabled) toggleAgent(agent.id);
                      }}
                      onKeyDown={(event) => {
                        if (disabled) return;
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          toggleAgent(agent.id);
                        }
                      }}
                      className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors ${
                        checked
                          ? "bg-accent/60"
                          : disabled
                            ? "cursor-not-allowed opacity-50"
                            : "cursor-pointer hover:bg-accent/30"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${AGENT_COLOR_DOT_CLASS[agent.color]}`}
                      >
                        {initial}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium">{agent.name}</span>
                          {agent.model ? (
                            <Badge size="sm" variant="outline">
                              {agent.model}
                            </Badge>
                          ) : (
                            <Badge size="sm" variant="warning">
                              {gt`No model`}
                            </Badge>
                          )}
                        </div>
                        <span className="block truncate font-mono text-2xs text-muted-foreground">
                          {`&${agent.slug}`}
                        </span>
                      </div>
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={() => toggleAgent(agent.id)}
                        onClick={(event) => event.stopPropagation()}
                        aria-label={agent.name}
                      />
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-2xs font-medium text-muted-foreground">{gt`Group name`}</label>
              <Input
                value={effectiveName}
                onChange={(event) => {
                  setNameInput(event.target.value);
                  setNameEdited(true);
                }}
                placeholder={autoName || gt`Group name (e.g. Helper1, Hermes)`}
              />
            </div>

            <div>
              <Button
                size="xs"
                variant="ghost"
                type="button"
                onClick={() => setShowAdvanced((value) => !value)}
              >
                {showAdvanced ? gt`Hide room settings` : gt`Room purpose and routing`}
              </Button>
            </div>

            {showAdvanced && (
              <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3">
                <div className="flex flex-col gap-1">
                  <label className="text-2xs font-medium text-muted-foreground">
                    {gt`Room purpose`}
                  </label>
                  <Input
                    value={purpose}
                    onChange={(event) => setPurpose(event.target.value)}
                    placeholder={gt`Optional focus shared with every seated agent`}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-2xs font-medium text-muted-foreground">
                    {gt`Shared notes`}
                  </label>
                  <Textarea
                    rows={2}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    placeholder={gt`Constraints, conventions, or context visible to every agent in this room`}
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label className="text-2xs font-medium text-muted-foreground">
                      {gt`Unmentioned message routing`}
                    </label>
                    <Select
                      value={routingMode}
                      onValueChange={(value) => {
                        if (value === "everyone" || value === "lead") {
                          setRoutingMode(value);
                        }
                      }}
                    >
                      <SelectTrigger size="sm">
                        <SelectValue>
                          {routingMode === "lead" ? gt`Lead routes first` : gt`Everyone responds`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="everyone">{gt`Everyone responds`}</SelectItem>
                        <SelectItem value="lead">{gt`Lead routes first`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                  {routingMode === "lead" && selectedAgents.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <label className="text-2xs font-medium text-muted-foreground">
                        {gt`Room lead`}
                      </label>
                      <Select
                        value={
                          leadAgentId && selectedSet.has(leadAgentId)
                            ? leadAgentId
                            : (selectedAgents[0]?.id ?? "")
                        }
                        onValueChange={(value) => {
                          if (value) setLeadAgentId(value);
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {selectedAgents.find((a) => a.id === leadAgentId)?.name ??
                              selectedAgents[0]?.name}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {selectedAgents.map((agent) => (
                            <SelectItem key={agent.id} value={agent.id}>
                              {agent.name}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </DialogPanel>

        <DialogFooter>
          {mode === "edit" && room && (
            <div className="mr-auto">
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={busy}
                onClick={() => void handleDelete()}
              >
                <Trash2Icon />
                {gt`Delete group`}
              </Button>
            </div>
          )}
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            {gt`Cancel`}
          </Button>
          <Button size="sm" disabled={busy || !countValid} onClick={() => void handleSubmit()}>
            {mode === "create"
              ? gt`Create group (${{ count: selectedIds.length }})`
              : gt`Save group (${{ count: selectedIds.length }})`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
