import { useAtomValue } from "@effect/atom-react";
import {
  NonNegativeInt,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ThreadId,
  type WorkshopAgentActions,
  type WorkshopAgentAskPolicy,
  type WorkshopAgentColor,
  type WorkshopAgentConversationStyle,
  type WorkshopAgentExportBundle,
  type WorkshopAgentImportPreview,
  type WorkshopAgentProfile,
  type WorkshopAgentScope,
  type WorkshopAgentSkill,
  type WorkshopAgentWorktreePolicy,
  type WorkshopAgentsAction,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  LockIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { AGENT_COLORS, AGENT_COLOR_DOT_CLASS } from "./agentColors";
import { AgentCard } from "./AgentCard";
import { AgentImportDialog } from "./AgentImportDialog";
import { AgentModelPicker } from "./AgentModelPicker";

export interface AgentActionOutcome {
  readonly agent: WorkshopAgentProfile | null;
  readonly skill: WorkshopAgentSkill | null;
  readonly tuningThreadId: ThreadId | null;
  readonly directThreadId: ThreadId | null;
  readonly importPreview: WorkshopAgentImportPreview | null;
  readonly exportedBundle: WorkshopAgentExportBundle | null;
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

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
  readonly onAgentAction: (action: WorkshopAgentsAction) => Promise<AgentActionOutcome | null>;
  readonly onInspectThread: (threadId: ThreadId) => void;
  readonly onOpenNativeThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const configuredMcpNames = Object.keys(serverSettings?.mcpServers ?? {}).toSorted();
  const scheduledTasksResult = useAtomValue(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const scheduledTasks = AsyncResult.getOrElse(scheduledTasksResult, () => null)?.tasks ?? [];

  const [selectedId, setSelectedId] = useState<string>(agents[0]?.id ?? "");
  const activeAgent = agents.find((agent) => agent.id === selectedId) ?? agents[0] ?? null;

  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [newScope, setNewScope] = useState<WorkshopAgentScope>("project");
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("");

  const [draftKey, setDraftKey] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftRole, setDraftRole] = useState("");
  const [draftColor, setDraftColor] = useState<WorkshopAgentColor>("indigo");
  const [draftStyle, setDraftStyle] = useState<WorkshopAgentConversationStyle>("balanced");
  const [draftSoul, setDraftSoul] = useState("");
  const [draftUser, setDraftUser] = useState("");
  const [draftMemory, setDraftMemory] = useState("");
  const [draftActions, setDraftActions] = useState<WorkshopAgentActions>({
    fileEdits: true,
    shellCommands: true,
    webSearch: true,
    browserPreview: false,
    gitLocalCommit: true,
    subagentSpawn: false,
  });
  const [draftMcpServers, setDraftMcpServers] = useState<readonly string[] | null>(null);
  const [draftAskPolicy, setDraftAskPolicy] = useState<WorkshopAgentAskPolicy>("smart");
  const [draftWorktreePolicy, setDraftWorktreePolicy] =
    useState<WorkshopAgentWorktreePolicy>("isolated");
  const [draftMaxSpend, setDraftMaxSpend] = useState("");
  const [draftMaxTokens, setDraftMaxTokens] = useState("");
  const [draftMaxRetries, setDraftMaxRetries] = useState("");
  const [draftMaxTurns, setDraftMaxTurns] = useState("");

  const [editingSkillSlug, setEditingSkillSlug] = useState<string | null>(null);
  const [newSkillSlug, setNewSkillSlug] = useState("");
  const [skillContent, setSkillContent] = useState("");

  const nextDraftKey = activeAgent ? `${activeAgent.id}:${activeAgent.updatedAt}` : null;
  if (activeAgent && draftKey !== nextDraftKey) {
    setDraftKey(nextDraftKey);
    setDraftName(activeAgent.name);
    setDraftRole(activeAgent.roleDescription);
    setDraftColor(activeAgent.color);
    setDraftStyle(activeAgent.conversationStyle);
    setDraftSoul(activeAgent.soulMarkdown);
    setDraftUser(activeAgent.userMarkdown);
    setDraftMemory(activeAgent.memoryMarkdown);
    setDraftActions(activeAgent.actions);
    setDraftMcpServers(activeAgent.enabledMcpServers);
    setDraftAskPolicy(activeAgent.askBeforeActing);
    setDraftWorktreePolicy(activeAgent.worktreePolicy);
    setDraftMaxSpend(
      activeAgent.limits.maxSpendUsd === null ? "" : String(activeAgent.limits.maxSpendUsd),
    );
    setDraftMaxTokens(
      activeAgent.limits.maxTokens === null ? "" : String(activeAgent.limits.maxTokens),
    );
    setDraftMaxRetries(
      activeAgent.limits.maxRetries === null ? "" : String(activeAgent.limits.maxRetries),
    );
    setDraftMaxTurns(
      activeAgent.limits.maxTurns === null ? "" : String(activeAgent.limits.maxTurns),
    );
    setEditingSkillSlug(null);
    setSkillContent("");
  }

  const userAgents = agents.filter((agent) => agent.scope === "user");
  const projectAgents = agents.filter((agent) => agent.scope === "project");
  const isForeman = activeAgent?.starterKey === "foreman";

  const styleLabels: Record<WorkshopAgentConversationStyle, string> = {
    concise: gt`Concise`,
    balanced: gt`Balanced`,
    thorough: gt`Thorough`,
    direct: gt`Direct`,
  };

  const askPolicyLabels: Record<WorkshopAgentAskPolicy, string> = {
    smart: gt`Smart (recommended)`,
    always: gt`Always ask`,
    minimal: gt`Minimal`,
  };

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

  function parseOptionalNumber(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number.parseFloat(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }

  function parseOptionalNonNegInt(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? NonNegativeInt.make(parsed) : null;
  }

  async function handleSaveProfile() {
    if (!activeAgent) return;
    await onAgentAction({
      type: "update",
      agentId: activeAgent.id,
      projectId,
      name: draftName.trim() || activeAgent.name,
      roleDescription: draftRole.trim(),
      color: draftColor,
      conversationStyle: draftStyle,
      soulMarkdown: draftSoul,
      userMarkdown: draftUser,
      memoryMarkdown: draftMemory,
      actions: draftActions,
      enabledMcpServers: draftMcpServers,
      askBeforeActing: draftAskPolicy,
      worktreePolicy: draftWorktreePolicy,
      limits: {
        maxSpendUsd: parseOptionalNumber(draftMaxSpend),
        maxTokens: parseOptionalNonNegInt(draftMaxTokens),
        maxRetries: parseOptionalNonNegInt(draftMaxRetries),
        maxTurns: parseOptionalNonNegInt(draftMaxTurns),
      },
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

  async function handleOpenDirectChat(agentId: string, startNew = false) {
    const result = await onAgentAction({
      type: "openDirectChat",
      agentId,
      projectId,
      startNew,
    });
    const threadId = result?.directThreadId ?? result?.tuningThreadId ?? null;
    if (threadId) {
      onInspectThread(threadId);
    }
  }

  async function handleExport(format: "json" | "markdown") {
    if (!activeAgent) return;
    const result = await onAgentAction({
      type: "exportAgent",
      agentId: activeAgent.id,
      projectId,
    });
    if (!result?.exportedBundle) return;
    if (format === "markdown") {
      downloadTextFile(
        `${activeAgent.slug}.md`,
        result.exportedBundle.markdownExport,
        "text/markdown;charset=utf-8",
      );
    } else {
      downloadTextFile(
        `${activeAgent.slug}.agent.json`,
        JSON.stringify(result.exportedBundle, null, 2),
        "application/json;charset=utf-8",
      );
    }
  }

  const enabledSkillsCount = activeAgent
    ? activeAgent.skills.filter((skill) => skill.enabled).length
    : 0;
  const totalSkillsCount = activeAgent?.skills.length ?? 0;

  const actionItems: readonly {
    readonly key: keyof WorkshopAgentActions;
    readonly label: string;
    readonly description: string;
    readonly locked?: boolean;
  }[] = [
    {
      key: "fileEdits",
      label: gt`File edits`,
      description: gt`Modify project files inside the assigned workspace.`,
      locked: isForeman,
    },
    {
      key: "shellCommands",
      label: gt`Shell commands`,
      description: gt`Run build, test, and verification commands.`,
    },
    {
      key: "webSearch",
      label: gt`Web search`,
      description: gt`Look up documentation and references on the web.`,
    },
    {
      key: "browserPreview",
      label: gt`Browser preview`,
      description: gt`Inspect rendered UI inside C3 Code's preview browser.`,
    },
    {
      key: "gitLocalCommit",
      label: gt`Local Git commits`,
      description: gt`Create local commits on isolated worktree branches (never pushes).`,
      locked: isForeman,
    },
    {
      key: "subagentSpawn",
      label: gt`Sub-agent spawning`,
      description: gt`Delegate subtasks to ephemeral sub-agents.`,
      locked: isForeman,
    },
  ];
  const enabledActionsCount = actionItems.filter((item) => draftActions[item.key]).length;

  const matchingRoutines = activeAgent
    ? scheduledTasks.filter(
        (task) =>
          task.projectId === projectId &&
          (task.prompt.toLowerCase().includes(`&${activeAgent.slug.toLowerCase()}`) ||
            task.title.toLowerCase().includes(activeAgent.name.toLowerCase())),
      )
    : [];

  const totalAgentSpendUsd = activeAgent
    ? activeAgent.usage.measuredCostUsd + activeAgent.usage.estimatedCostUsd
    : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <aside className="flex w-full shrink-0 flex-col border-b lg:w-80 lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-xs font-medium">{gt`Agents`}</span>
          <div className="flex items-center gap-1">
            <Button size="xs" variant="ghost" onClick={() => setImportOpen(true)}>
              <UploadIcon />
              {gt`Import`}
            </Button>
            <Button size="xs" variant="outline" onClick={() => setCreating((value) => !value)}>
              <PlusIcon />
              {gt`New`}
            </Button>
          </div>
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

        <div className="flex-1 space-y-3 overflow-y-auto p-2">
          <div className="flex flex-col gap-1.5">
            <span className="px-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
              {gt`User-wide`} ({userAgents.length})
            </span>
            {userAgents.map((agent) => (
              <AgentCard
                key={agent.id}
                environmentId={environmentId}
                agent={agent}
                sessions={agent.openedSessions}
                selected={activeAgent?.id === agent.id}
                busy={busy}
                onSelect={() => setSelectedId(agent.id)}
                onStartDirectChat={() => void handleOpenDirectChat(agent.id, true)}
                onInspectThread={onInspectThread}
                onOpenNativeThread={onOpenNativeThread}
              />
            ))}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="px-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
              {gt`Project-specific`} ({projectAgents.length})
            </span>
            {projectAgents.length === 0 ? (
              <p className="px-1.5 text-2xs text-muted-foreground">
                {gt`No project-specific agents yet.`}
              </p>
            ) : (
              projectAgents.map((agent) => (
                <AgentCard
                  key={agent.id}
                  environmentId={environmentId}
                  agent={agent}
                  sessions={agent.openedSessions}
                  selected={activeAgent?.id === agent.id}
                  busy={busy}
                  onSelect={() => setSelectedId(agent.id)}
                  onStartDirectChat={() => void handleOpenDirectChat(agent.id, true)}
                  onInspectThread={onInspectThread}
                  onOpenNativeThread={onOpenNativeThread}
                />
              ))
            )}
          </div>
        </div>
      </aside>

      {activeAgent ? (
        <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 pb-8">
            <header className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${AGENT_COLOR_DOT_CLASS[draftColor]}`}
                >
                  {(draftName.trim()[0] ?? "A").toUpperCase()}
                </span>
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold">{activeAgent.name}</h2>
                    <span className="font-mono text-2xs text-muted-foreground">
                      {`&${activeAgent.slug}`}
                    </span>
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
                  size="sm"
                  disabled={busy || !activeAgent.providerInstanceId || !activeAgent.model}
                  onClick={() => void handleOpenDirectChat(activeAgent.id, false)}
                >
                  <MessageSquareIcon />
                  {gt`Chat with agent`}
                </Button>

                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label={gt`Agent actions menu`}
                        disabled={busy}
                      />
                    }
                  >
                    <MoreHorizontalIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem
                      disabled={!activeAgent.providerInstanceId || !activeAgent.model}
                      onClick={() => void handleOpenDirectChat(activeAgent.id, true)}
                    >
                      <MessageSquareIcon />
                      {gt`New 1-on-1 chat`}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem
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
                      {gt`Duplicate to project`}
                    </MenuItem>
                    <MenuItem
                      onClick={() =>
                        void onAgentAction({
                          type: "clone",
                          sourceAgentId: activeAgent.id,
                          scope: "user",
                          projectId: null,
                        })
                      }
                    >
                      <CopyIcon />
                      {gt`Duplicate user-wide`}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem onClick={() => void handleExport("json")}>
                      <DownloadIcon />
                      {gt`Export bundle (.json)`}
                    </MenuItem>
                    <MenuItem onClick={() => void handleExport("markdown")}>
                      <DownloadIcon />
                      {gt`Export Markdown (.md)`}
                    </MenuItem>
                    {!activeAgent.isStarter && (
                      <>
                        <MenuSeparator />
                        <MenuItem
                          variant="destructive"
                          onClick={() =>
                            void onAgentAction({ type: "delete", agentId: activeAgent.id })
                          }
                        >
                          <Trash2Icon />
                          {gt`Delete agent`}
                        </MenuItem>
                      </>
                    )}
                  </MenuPopup>
                </Menu>
              </div>
            </header>

            {/* 1. Who it is */}
            <section className="flex flex-col gap-3 rounded-lg border p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {gt`Who it is`}
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="agent-name-input" className="text-xs font-medium">
                    {gt`Name`}
                  </label>
                  <Input
                    id="agent-name-input"
                    size="sm"
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium">{gt`Color accent`}</span>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {AGENT_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={gt`Color ${{ color }}`}
                        aria-pressed={draftColor === color}
                        className={`size-6 rounded-full transition-transform ${AGENT_COLOR_DOT_CLASS[color]} ${
                          draftColor === color
                            ? "ring-2 ring-ring ring-offset-2"
                            : "opacity-75 hover:opacity-100"
                        }`}
                        onClick={() => setDraftColor(color)}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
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
                <div className="flex flex-col gap-1">
                  <label htmlFor="agent-style-select" className="text-xs font-medium">
                    {gt`Conversation style`}
                  </label>
                  <Select
                    value={draftStyle}
                    onValueChange={(value) => {
                      if (
                        value === "concise" ||
                        value === "balanced" ||
                        value === "thorough" ||
                        value === "direct"
                      ) {
                        setDraftStyle(value);
                      }
                    }}
                  >
                    <SelectTrigger id="agent-style-select" size="sm">
                      <SelectValue>{styleLabels[draftStyle]}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="concise">{styleLabels.concise}</SelectItem>
                      <SelectItem value="balanced">{styleLabels.balanced}</SelectItem>
                      <SelectItem value="thorough">{styleLabels.thorough}</SelectItem>
                      <SelectItem value="direct">{styleLabels.direct}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="agent-soul-editor" className="text-xs font-medium">
                  {gt`Instructions (${{ file: "SOUL.md" }})`}
                </label>
                <Textarea
                  id="agent-soul-editor"
                  rows={6}
                  value={draftSoul}
                  onChange={(event) => setDraftSoul(event.target.value)}
                />
              </div>
            </section>

            {/* 2. How it thinks */}
            <section className="flex flex-col gap-3 rounded-lg border p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {gt`How it thinks`}
                </h3>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void navigate({ to: "/settings/providers" })}
                >
                  {gt`AI providers & keys`}
                  <ArrowUpRightIcon />
                </Button>
              </div>

              <div className="flex flex-col gap-1.5 rounded-md border bg-card/40 p-3">
                <span className="text-xs font-medium">{gt`AI model`}</span>
                <p className="text-2xs text-muted-foreground">
                  {gt`Agents run strictly on their assigned provider and model with zero silent fallback.`}
                </p>
                <AgentModelPicker
                  environmentId={environmentId}
                  providerInstanceId={activeAgent.providerInstanceId}
                  model={activeAgent.model}
                  disabled={busy}
                  onChange={(next) => void handleModelChange(activeAgent, next)}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="agent-user-editor" className="text-xs font-medium">
                    {gt`Memory · ${{ file: "USER.md" }} (durable preferences)`}
                  </label>
                  <Textarea
                    id="agent-user-editor"
                    rows={4}
                    value={draftUser}
                    onChange={(event) => setDraftUser(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="agent-memory-editor" className="text-xs font-medium">
                    {gt`Memory · ${{ file: "MEMORY.md" }} (isolated to this project)`}
                  </label>
                  <Textarea
                    id="agent-memory-editor"
                    rows={4}
                    value={draftMemory}
                    onChange={(event) => setDraftMemory(event.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-card/40 p-3 text-xs">
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2 font-medium">
                    <span>{gt`Usage (30d)`}</span>
                    <Badge size="sm" variant="secondary">
                      {activeAgent.usage.pricingStatus === "measured"
                        ? gt`Measured`
                        : activeAgent.usage.pricingStatus === "estimated"
                          ? gt`Estimated`
                          : gt`Unavailable`}
                    </Badge>
                  </div>
                  <p className="text-2xs text-muted-foreground tabular-nums">
                    {gt`${{ sessions: activeAgent.usage.sessionCount }} sessions (${{ direct: activeAgent.usage.directSessionCount }} 1-on-1 · ${{ factory: activeAgent.usage.factorySessionCount }} Factory) · $${{ cost: totalAgentSpendUsd.toFixed(2) }} · ${{ input: activeAgent.usage.totalInputTokens.toLocaleString() }} in / ${{ output: activeAgent.usage.totalOutputTokens.toLocaleString() }} out`}
                  </p>
                </div>
                <Button size="xs" variant="ghost" onClick={() => void navigate({ to: "/usage" })}>
                  {gt`Full usage`}
                  <ArrowUpRightIcon />
                </Button>
              </div>
            </section>

            {/* 3. What it can use */}
            <section className="flex flex-col gap-3 rounded-lg border p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {gt`What it can use`}
              </h3>

              <div className="flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium">{gt`Skills (${{ file: "SKILL.md" }})`}</span>
                    <Badge size="sm" variant="secondary">
                      {gt`${{ enabled: enabledSkillsCount }} of ${{ total: totalSkillsCount }} on`}
                    </Badge>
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
                <p className="text-2xs text-muted-foreground">
                  {gt`Enabled skills expose only name + description frontmatter each turn; full SKILL.md bodies load on demand.`}
                </p>

                {activeAgent.skills.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {activeAgent.skills.map((skill) => (
                      <div
                        key={skill.slug}
                        className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                      >
                        <Switch
                          size="sm"
                          checked={skill.enabled}
                          disabled={busy}
                          aria-label={gt`Toggle skill ${{ name: skill.name }}`}
                          onCheckedChange={(enabled) =>
                            void onAgentAction({
                              type: "toggleSkill",
                              agentId: activeAgent.id,
                              projectId,
                              slug: skill.slug,
                              enabled,
                            })
                          }
                        />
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

              <div className="flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">{gt`Actions`}</span>
                  <Badge size="sm" variant="secondary">
                    {gt`${{ enabled: enabledActionsCount }} of ${{ total: actionItems.length }} on`}
                  </Badge>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {actionItems.map((item) => (
                    <label
                      key={item.key}
                      className="flex items-start justify-between gap-2 rounded-md border bg-card/40 p-2 text-xs"
                    >
                      <span className="flex flex-col gap-0.5">
                        <span className="flex items-center gap-1 font-medium">
                          <span>{item.label}</span>
                          {item.locked && <LockIcon className="size-3 text-muted-foreground" />}
                        </span>
                        <span className="text-2xs text-muted-foreground">{item.description}</span>
                      </span>
                      <Switch
                        size="sm"
                        checked={draftActions[item.key]}
                        disabled={busy || item.locked}
                        onCheckedChange={(checked) =>
                          setDraftActions((prev) => ({ ...prev, [item.key]: checked }))
                        }
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium">{gt`MCP servers`}</span>
                    <Badge size="sm" variant="secondary">
                      {draftMcpServers === null
                        ? gt`All enabled (${{ count: configuredMcpNames.length }})`
                        : gt`${{ enabled: draftMcpServers.length }} of ${{ total: configuredMcpNames.length }} on`}
                    </Badge>
                  </div>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void navigate({ to: "/settings/tools" })}
                  >
                    {gt`Configure MCP`}
                    <ArrowUpRightIcon />
                  </Button>
                </div>
                {configuredMcpNames.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    {gt`No MCP servers configured in C3 Code yet.`}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {configuredMcpNames.map((name) => {
                      const isOn = draftMcpServers === null || draftMcpServers.includes(name);
                      return (
                        <Button
                          key={name}
                          size="xs"
                          variant={isOn ? "secondary" : "outline"}
                          disabled={busy}
                          onClick={() => {
                            const current =
                              draftMcpServers === null
                                ? [...configuredMcpNames]
                                : [...draftMcpServers];
                            const next = isOn
                              ? current.filter((item) => item !== name)
                              : [...current, name].toSorted();
                            setDraftMcpServers(next);
                          }}
                        >
                          {name}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            {/* 4. How it works on its own */}
            <section className="flex flex-col gap-3 rounded-lg border p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {gt`How it works on its own`}
              </h3>

              <div className="flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ClockIcon className="size-3.5 text-muted-foreground" />
                    <span className="text-xs font-medium">{gt`Routines`}</span>
                    <Badge size="sm" variant="secondary">
                      {matchingRoutines.length}
                    </Badge>
                  </div>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void navigate({ to: "/settings/scheduled-tasks" })}
                  >
                    {gt`Manage scheduled tasks`}
                    <ArrowUpRightIcon />
                  </Button>
                </div>
                {matchingRoutines.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    {gt`No scheduled routines mention &${{ slug: activeAgent.slug }} yet. Mention &${{ slug: activeAgent.slug }} in any C3 Code scheduled task prompt to run this agent on a schedule.`}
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

              <div className="flex flex-col gap-1.5">
                <label htmlFor="agent-ask-policy" className="text-xs font-medium">
                  {gt`Ask before acting`}
                </label>
                <div className="w-60">
                  <Select
                    value={draftAskPolicy}
                    onValueChange={(value) => {
                      if (value === "smart" || value === "always" || value === "minimal") {
                        setDraftAskPolicy(value);
                      }
                    }}
                  >
                    <SelectTrigger id="agent-ask-policy" size="sm">
                      <SelectValue>{askPolicyLabels[draftAskPolicy]}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="smart">{askPolicyLabels.smart}</SelectItem>
                      <SelectItem value="always">{askPolicyLabels.always}</SelectItem>
                      <SelectItem value="minimal">{askPolicyLabels.minimal}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
                <p className="text-2xs text-muted-foreground">
                  {gt`Hard server safety gates on git push, merge, deploy, destructive actions, and budget/loop limits always apply regardless of this setting.`}
                </p>
              </div>
            </section>

            {/* 5. Advanced */}
            <section className="flex flex-col gap-3 rounded-lg border p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {gt`Advanced`}
              </h3>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium">{gt`Workspace scope`}</span>
                  <p className="text-xs text-muted-foreground">
                    {activeAgent.scope === "user"
                      ? gt`User-wide (available across all projects; memory stays isolated per project)`
                      : gt`Project-specific (visible only in this project)`}
                  </p>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="agent-worktree-policy" className="text-xs font-medium">
                    {gt`Default worktree policy`}
                  </label>
                  <Select
                    value={draftWorktreePolicy}
                    onValueChange={(value) => {
                      if (value === "isolated" || value === "shared_root") {
                        setDraftWorktreePolicy(value);
                      }
                    }}
                  >
                    <SelectTrigger id="agent-worktree-policy" size="sm">
                      <SelectValue>
                        {draftWorktreePolicy === "isolated"
                          ? gt`Isolated Git worktree`
                          : gt`Shared project root`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="isolated">{gt`Isolated Git worktree`}</SelectItem>
                      <SelectItem value="shared_root">{gt`Shared project root`}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium">{gt`Runtime & limits (optional overrides)`}</span>
                <div className="grid gap-2 sm:grid-cols-4">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="agent-limit-spend" className="text-2xs text-muted-foreground">
                      {gt`Spend cap ($)`}
                    </label>
                    <Input
                      id="agent-limit-spend"
                      size="sm"
                      type="number"
                      min="0"
                      step="0.5"
                      placeholder={gt`Project default`}
                      value={draftMaxSpend}
                      onChange={(event) => setDraftMaxSpend(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="agent-limit-tokens" className="text-2xs text-muted-foreground">
                      {gt`Token cap`}
                    </label>
                    <Input
                      id="agent-limit-tokens"
                      size="sm"
                      type="number"
                      min="0"
                      placeholder={gt`Unlimited`}
                      value={draftMaxTokens}
                      onChange={(event) => setDraftMaxTokens(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="agent-limit-retries" className="text-2xs text-muted-foreground">
                      {gt`Max retries`}
                    </label>
                    <Input
                      id="agent-limit-retries"
                      size="sm"
                      type="number"
                      min="0"
                      max="10"
                      placeholder={gt`Project default`}
                      value={draftMaxRetries}
                      onChange={(event) => setDraftMaxRetries(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="agent-limit-turns" className="text-2xs text-muted-foreground">
                      {gt`Max turns`}
                    </label>
                    <Input
                      id="agent-limit-turns"
                      size="sm"
                      type="number"
                      min="1"
                      max="100"
                      placeholder={gt`Project default`}
                      value={draftMaxTurns}
                      onChange={(event) => setDraftMaxTurns(event.target.value)}
                    />
                  </div>
                </div>
              </div>
            </section>

            <div className="flex justify-end">
              <Button size="sm" disabled={busy} onClick={() => void handleSaveProfile()}>
                {gt`Save agent settings`}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
          {gt`Select an agent profile to inspect or edit.`}
        </div>
      )}

      <AgentImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        environmentId={environmentId}
        projectId={projectId}
        busy={busy}
        onAgentAction={async (action) => {
          const outcome = await onAgentAction(action);
          if (!outcome) return null;
          return {
            agentId: outcome.agent?.id ?? null,
            importPreview: outcome.importPreview,
          };
        }}
        onImported={(agentId) => setSelectedId(agentId)}
      />
    </div>
  );
}
