import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkshopAgentProfile,
  WorkshopAgentScope,
  WorkshopAgentSkill,
  WorkshopAgentsAction,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CopyIcon, PlusIcon, SlidersHorizontalIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { AgentModelPicker } from "./AgentModelPicker";
import { OpenedSessionsDropdown } from "./OpenedSessionsDropdown";

export function FactoryAgentsTab({
  environmentId,
  projectId,
  agents,
  busy,
  onAgentAction,
  onInspectThread,
  onOpenNativeThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly agents: readonly WorkshopAgentProfile[];
  readonly busy: boolean;
  readonly onAgentAction: (action: WorkshopAgentsAction) => Promise<{
    readonly agent: WorkshopAgentProfile | null;
    readonly skill: WorkshopAgentSkill | null;
    readonly tuningThreadId: ThreadId | null;
  } | null>;
  readonly onInspectThread: (threadId: ThreadId) => void;
  readonly onOpenNativeThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [selectedId, setSelectedId] = useState<string>(agents[0]?.id ?? "");
  const activeAgent = agents.find((agent) => agent.id === selectedId) ?? agents[0] ?? null;

  const [creating, setCreating] = useState(false);
  const [newScope, setNewScope] = useState<WorkshopAgentScope>("project");
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("");

  const [draftAgentId, setDraftAgentId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftRole, setDraftRole] = useState("");
  const [draftSoul, setDraftSoul] = useState("");
  const [draftUser, setDraftUser] = useState("");
  const [draftMemory, setDraftMemory] = useState("");

  const [editingSkillSlug, setEditingSkillSlug] = useState<string | null>(null);
  const [newSkillSlug, setNewSkillSlug] = useState("");
  const [skillContent, setSkillContent] = useState("");

  if (activeAgent && draftAgentId !== activeAgent.id) {
    setDraftAgentId(activeAgent.id);
    setDraftName(activeAgent.name);
    setDraftRole(activeAgent.roleDescription);
    setDraftSoul(activeAgent.soulMarkdown);
    setDraftUser(activeAgent.userMarkdown);
    setDraftMemory(activeAgent.memoryMarkdown);
    setEditingSkillSlug(null);
    setSkillContent("");
  }

  const userAgents = agents.filter((agent) => agent.scope === "user");
  const projectAgents = agents.filter((agent) => agent.scope === "project");

  async function handleCreate() {
    if (!newName.trim()) return;
    const result = await onAgentAction({
      type: "create",
      scope: newScope,
      projectId: newScope === "project" ? projectId : null,
      name: newName.trim(),
      roleDescription: newRole.trim() || gt`Custom specialist agent`,
      providerInstanceId: null,
      model: null,
    });
    if (result?.agent) {
      setSelectedId(result.agent.id);
      setCreating(false);
      setNewName("");
      setNewRole("");
    }
  }

  async function handleSaveProfile() {
    if (!activeAgent) return;
    await onAgentAction({
      type: "update",
      agentId: activeAgent.id,
      projectId,
      name: draftName.trim() || activeAgent.name,
      roleDescription: draftRole.trim(),
      soulMarkdown: draftSoul,
      userMarkdown: draftUser,
      memoryMarkdown: draftMemory,
    });
  }

  async function handleModelChange(
    agent: WorkshopAgentProfile,
    next: { readonly providerInstanceId: ProviderInstanceId | null; readonly model: string | null },
  ) {
    await onAgentAction({
      type: "update",
      agentId: agent.id,
      projectId,
      providerInstanceId: next.providerInstanceId,
      model: next.model,
    });
  }

  async function handleOpenSkill(slug: string) {
    if (!activeAgent) return;
    const result = await onAgentAction({
      type: "readSkill",
      agentId: activeAgent.id,
      slug,
    });
    if (result?.skill) {
      setEditingSkillSlug(result.skill.slug);
      setSkillContent(result.skill.content);
    }
  }

  async function handleSaveSkill() {
    if (!activeAgent) return;
    const slug = (editingSkillSlug ?? newSkillSlug).trim().toLowerCase();
    if (!slug) return;
    const result = await onAgentAction({
      type: "saveSkill",
      agentId: activeAgent.id,
      slug,
      content: skillContent,
    });
    if (result?.skill) {
      setEditingSkillSlug(result.skill.slug);
      setNewSkillSlug("");
    }
  }

  async function handleOpenTuning() {
    if (!activeAgent) return;
    const result = await onAgentAction({
      type: "openTuningSession",
      agentId: activeAgent.id,
      projectId,
    });
    if (result?.tuningThreadId) {
      onInspectThread(result.tuningThreadId);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <aside className="flex w-full shrink-0 flex-col border-b lg:w-72 lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-xs font-medium">{gt`Agent profiles`}</span>
          <Button size="xs" variant="outline" onClick={() => setCreating((value) => !value)}>
            <PlusIcon />
            {gt`New`}
          </Button>
        </div>

        {creating && (
          <div className="flex flex-col gap-2 border-b bg-accent/20 p-3">
            <Select
              value={newScope}
              onValueChange={(value) => {
                if (value === "user" || value === "project") setNewScope(value);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Agent scope`}>
                <SelectValue>
                  {newScope === "project" ? gt`Project agent` : gt`User-wide agent`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="project">{gt`Project agent`}</SelectItem>
                <SelectItem value="user">{gt`User-wide agent`}</SelectItem>
              </SelectPopup>
            </Select>
            <Input
              size="sm"
              placeholder={gt`Agent name`}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
            />
            <Input
              size="sm"
              placeholder={gt`Short role description`}
              value={newRole}
              onChange={(event) => setNewRole(event.target.value)}
            />
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setCreating(false)}>
                {gt`Cancel`}
              </Button>
              <Button
                size="xs"
                disabled={busy || !newName.trim()}
                onClick={() => void handleCreate()}
              >
                {gt`Create`}
              </Button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-2">
          <div className="mb-3 flex flex-col gap-1">
            <span className="px-2 py-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
              {gt`User-wide`} ({userAgents.length})
            </span>
            {userAgents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                className={`flex flex-col gap-1 rounded-md border px-2.5 py-2 text-left transition-colors ${
                  activeAgent?.id === agent.id
                    ? "border-primary bg-accent/40"
                    : "border-transparent hover:bg-accent/25"
                }`}
                onClick={() => setSelectedId(agent.id)}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-xs font-medium">{agent.name}</span>
                  {agent.model ? (
                    <Badge size="sm" variant="secondary">
                      {agent.model}
                    </Badge>
                  ) : (
                    <Badge size="sm" variant="warning">
                      {gt`Unassigned`}
                    </Badge>
                  )}
                </div>
                <p className="line-clamp-1 text-2xs text-muted-foreground">
                  {agent.roleDescription}
                </p>
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-1">
            <span className="px-2 py-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
              {gt`Project-specific`} ({projectAgents.length})
            </span>
            {projectAgents.length === 0 ? (
              <p className="px-2 py-1 text-2xs text-muted-foreground">
                {gt`No project-specific agents yet.`}
              </p>
            ) : (
              projectAgents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  className={`flex flex-col gap-1 rounded-md border px-2.5 py-2 text-left transition-colors ${
                    activeAgent?.id === agent.id
                      ? "border-primary bg-accent/40"
                      : "border-transparent hover:bg-accent/25"
                  }`}
                  onClick={() => setSelectedId(agent.id)}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-medium">{agent.name}</span>
                    {agent.model ? (
                      <Badge size="sm" variant="secondary">
                        {agent.model}
                      </Badge>
                    ) : (
                      <Badge size="sm" variant="warning">
                        {gt`Unassigned`}
                      </Badge>
                    )}
                  </div>
                  <p className="line-clamp-1 text-2xs text-muted-foreground">
                    {agent.roleDescription}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      </aside>

      {activeAgent ? (
        <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-medium">{activeAgent.name}</h2>
                  <Badge size="sm" variant="outline">
                    {activeAgent.scope === "user" ? gt`User-wide` : gt`Project`}
                  </Badge>
                  {activeAgent.isStarter && (
                    <Badge size="sm" variant="secondary">
                      {gt`Starter`}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">{activeAgent.roleDescription}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs">
                  <Switch
                    size="sm"
                    checked={activeAgent.isActive}
                    disabled={busy}
                    onCheckedChange={(checked) =>
                      void onAgentAction({
                        type: "update",
                        agentId: activeAgent.id,
                        projectId,
                        isActive: checked,
                      })
                    }
                  />
                  <span>{gt`Active`}</span>
                </label>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !activeAgent.providerInstanceId || !activeAgent.model}
                  onClick={() => void handleOpenTuning()}
                >
                  <SlidersHorizontalIcon />
                  {gt`Personal tuning session`}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void onAgentAction({
                      type: "clone",
                      sourceAgentId: activeAgent.id,
                      scope: "project",
                      projectId,
                    })
                  }
                >
                  <CopyIcon />
                  {gt`Clone to project`}
                </Button>
                {!activeAgent.isStarter && (
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={busy}
                    onClick={() => void onAgentAction({ type: "delete", agentId: activeAgent.id })}
                  >
                    <Trash2Icon />
                    {gt`Delete`}
                  </Button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5 rounded-lg border p-3">
              <span className="text-xs font-medium">{gt`Predefined provider & model`}</span>
              <p className="text-2xs text-muted-foreground">
                {gt`Agents run strictly on their assigned provider and model with no silent fallback.`}
              </p>
              <AgentModelPicker
                environmentId={environmentId}
                providerInstanceId={activeAgent.providerInstanceId}
                model={activeAgent.model}
                disabled={busy}
                onChange={(next) => void handleModelChange(activeAgent, next)}
              />
            </div>

            <div className="rounded-lg border p-3">
              <OpenedSessionsDropdown
                sessions={activeAgent.openedSessions}
                onInspectThread={onInspectThread}
                onOpenNativeThread={onOpenNativeThread}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="agent-name-input" className="text-xs font-medium">
                  {gt`Display name`}
                </label>
                <Input
                  id="agent-name-input"
                  size="sm"
                  value={draftName}
                  onChange={(event) => setDraftName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="agent-role-input" className="text-xs font-medium">
                  {gt`Role summary`}
                </label>
                <Input
                  id="agent-role-input"
                  size="sm"
                  value={draftRole}
                  onChange={(event) => setDraftRole(event.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="agent-soul-editor" className="text-xs font-medium">
                {gt`${{ file: "SOUL.md" }} (persona & boundaries)`}
              </label>
              <Textarea
                id="agent-soul-editor"
                rows={7}
                value={draftSoul}
                onChange={(event) => setDraftSoul(event.target.value)}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="agent-user-editor" className="text-xs font-medium">
                  {gt`${{ file: "USER.md" }} (durable preferences)`}
                </label>
                <Textarea
                  id="agent-user-editor"
                  rows={5}
                  value={draftUser}
                  onChange={(event) => setDraftUser(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="agent-memory-editor" className="text-xs font-medium">
                  {gt`${{ file: "MEMORY.md" }} (isolated to this project)`}
                </label>
                <Textarea
                  id="agent-memory-editor"
                  rows={5}
                  value={draftMemory}
                  onChange={(event) => setDraftMemory(event.target.value)}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <Button size="sm" disabled={busy} onClick={() => void handleSaveProfile()}>
                {gt`Save profile & memory`}
              </Button>
            </div>

            <div className="flex flex-col gap-2 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-medium">
                    {gt`Progressive-disclosure skills (${{ file: "SKILL.md" }})`}
                  </h3>
                  <p className="text-2xs text-muted-foreground">
                    {gt`Only name and description frontmatter are indexed each turn; full bodies load on demand.`}
                  </p>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setEditingSkillSlug(null);
                    setNewSkillSlug("new-skill");
                    setSkillContent(
                      "---\nname: New Skill\ndescription: Concise summary of when to load this skill\n---\n\n# Instructions\n",
                    );
                  }}
                >
                  <PlusIcon />
                  {gt`Add skill`}
                </Button>
              </div>

              {activeAgent.skills.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  {activeAgent.skills.map((skill) => (
                    <div
                      key={skill.slug}
                      className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                    >
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        onClick={() => void handleOpenSkill(skill.slug)}
                      >
                        <div className="truncate font-medium">
                          {skill.name}{" "}
                          <span className="font-mono text-2xs text-muted-foreground">
                            ({skill.slug})
                          </span>
                        </div>
                        {skill.description && (
                          <div className="truncate text-2xs text-muted-foreground">
                            {skill.description}
                          </div>
                        )}
                      </button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete skill`}
                        disabled={busy}
                        onClick={() =>
                          void onAgentAction({
                            type: "deleteSkill",
                            agentId: activeAgent.id,
                            slug: skill.slug,
                          })
                        }
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {(editingSkillSlug !== null || newSkillSlug.length > 0) && (
                <div className="mt-1 flex flex-col gap-2 border-t pt-2">
                  {editingSkillSlug === null && (
                    <Input
                      size="sm"
                      placeholder={gt`skill-slug (lowercase letters, numbers, hyphens)`}
                      value={newSkillSlug}
                      onChange={(event) => setNewSkillSlug(event.target.value)}
                    />
                  )}
                  <Textarea
                    rows={6}
                    value={skillContent}
                    onChange={(event) => setSkillContent(event.target.value)}
                  />
                  <div className="flex justify-end gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setEditingSkillSlug(null);
                        setNewSkillSlug("");
                        setSkillContent("");
                      }}
                    >
                      {gt`Cancel`}
                    </Button>
                    <Button size="xs" disabled={busy} onClick={() => void handleSaveSkill()}>
                      {gt`Save skill`}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
          {gt`Select an agent profile to inspect or edit.`}
        </div>
      )}
    </div>
  );
}
