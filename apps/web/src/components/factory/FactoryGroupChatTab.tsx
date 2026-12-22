import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkshopAgentColor,
  WorkshopAgentsAction,
  WorkshopFactoryV2Action,
  WorkshopFactoryV2State,
  WorkshopGroupRoom,
  WorkshopGroupRoomMember,
} from "@t3tools/contracts";
import { detectComposerAgentTrigger, replaceTextRange } from "@t3tools/shared/composerTrigger";
import { useGT } from "gt-react";
import {
  CheckIcon,
  CornerDownRightIcon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
  PlayIcon,
  PlusIcon,
  SendIcon,
  SquareIcon,
  UsersIcon,
  WorkflowIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { AGENT_COLOR_DOT_CLASS } from "./agentColors";
import { AgentModelPicker } from "./AgentModelPicker";
import type { AgentActionOutcome } from "./FactoryAgentsTab";
import { GroupChatRoomDialog } from "./GroupChatRoomDialog";

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function AgentAvatar({
  name,
  color,
  size = "md",
}: {
  readonly name: string;
  readonly color: WorkshopAgentColor;
  readonly size?: "sm" | "md";
}) {
  const initial = name.trim().slice(0, 1).toUpperCase() || "A";
  const sizeClass = size === "sm" ? "size-5 text-2xs" : "size-7 text-xs";
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${sizeClass} ${AGENT_COLOR_DOT_CLASS[color]}`}
    >
      {initial}
    </span>
  );
}

function AvatarStack({ members }: { readonly members: readonly WorkshopGroupRoomMember[] }) {
  return (
    <span className="inline-flex items-center -space-x-1.5">
      {members.slice(0, 4).map((member) => (
        <span key={member.agentId} className="inline-flex rounded-full ring-2 ring-background">
          <AgentAvatar name={member.name} color={member.color} size="sm" />
        </span>
      ))}
    </span>
  );
}

function renderMessageWithMentions(content: string) {
  const regex = /(?:&|@)[a-zA-Z][a-zA-Z0-9_-]{0,63}/gu;
  const segments: Array<{
    readonly key: string;
    readonly text: string;
    readonly mention: boolean;
  }> = [];
  let cursor = 0;
  let match = regex.exec(content);
  while (match !== null) {
    const start = match.index;
    const token = match[0];
    if (start > cursor) {
      segments.push({
        key: `t-${cursor}`,
        text: content.slice(cursor, start),
        mention: false,
      });
    }
    segments.push({ key: `m-${start}-${token}`, text: token, mention: true });
    cursor = start + token.length;
    match = regex.exec(content);
  }
  if (cursor < content.length) {
    segments.push({ key: `t-${cursor}`, text: content.slice(cursor), mention: false });
  }
  return segments.map((segment) =>
    segment.mention ? (
      <span
        key={segment.key}
        className="rounded bg-primary/15 px-1 py-0.5 font-mono text-2xs font-medium text-primary"
      >
        {segment.text}
      </span>
    ) : (
      <span key={segment.key}>{segment.text}</span>
    ),
  );
}

interface MentionOption {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly color: WorkshopAgentColor | null;
}

function roomSelectionStorageKey(projectId: ProjectId): string {
  return `t3code:workshop:room:${projectId}`;
}

function roomDraftStorageKey(roomId: string): string {
  return `t3code:workshop:room-draft:${roomId}`;
}

function readStorage(key: string): string {
  try {
    return window.sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStorage(key: string, value: string) {
  try {
    if (value) {
      window.sessionStorage.setItem(key, value);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

export function FactoryGroupChatTab({
  environmentId,
  projectId,
  state,
  busy,
  onFactoryAction,
  onAgentAction,
  onInspectThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly state: WorkshopFactoryV2State;
  readonly busy: boolean;
  readonly onFactoryAction: (action: WorkshopFactoryV2Action) => Promise<boolean>;
  readonly onAgentAction: (action: WorkshopAgentsAction) => Promise<AgentActionOutcome | null>;
  readonly onInspectThread?: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [selectedRoomId, setSelectedRoomId] = useState<string>(() =>
    readStorage(roomSelectionStorageKey(projectId)),
  );
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [showMembersDrawer, setShowMembersDrawer] = useState(false);
  const [draftsByRoom, setDraftsByRoom] = useState<Record<string, string>>({});
  const [cursorPos, setCursorPos] = useState(0);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [dismissedRange, setDismissedRange] = useState<number | null>(null);

  const activeRoom: WorkshopGroupRoom | null =
    state.rooms.find((room) => room.id === selectedRoomId) ?? state.rooms[0] ?? null;

  const activeRoomId = activeRoom?.id ?? "";
  const draft =
    activeRoomId === ""
      ? ""
      : activeRoomId in draftsByRoom
        ? (draftsByRoom[activeRoomId] ?? "")
        : readStorage(roomDraftStorageKey(activeRoomId));

  function updateDraft(next: string) {
    if (!activeRoomId) return;
    setDraftsByRoom((prev) => ({ ...prev, [activeRoomId]: next }));
    writeStorage(roomDraftStorageKey(activeRoomId), next);
  }

  function selectRoom(roomId: string) {
    setSelectedRoomId(roomId);
    writeStorage(roomSelectionStorageKey(projectId), roomId);
    setShowMembersDrawer(false);
  }

  const isRunning = activeRoom?.status === "running";
  const isBounded = activeRoom?.status === "bounded";
  const unassignedMembers = activeRoom
    ? activeRoom.members.filter((member) => !member.providerInstanceId || !member.model)
    : [];
  const allMembersUnassigned =
    activeRoom !== null &&
    activeRoom.members.length > 0 &&
    unassignedMembers.length === activeRoom.members.length;

  // Inline `&agent` / `&everyone` autocomplete trigger scoped to the active room's seated members.
  const activeTokenTrigger = (() => {
    if (!activeRoom) return null;
    const clamped = Math.max(0, Math.min(draft.length, cursorPos));
    let start = clamped - 1;
    while (start >= 0 && !/\s/u.test(draft[start] ?? "")) {
      start -= 1;
    }
    const tokenStart = start + 1;
    const token = draft.slice(tokenStart, clamped);
    const detected = detectComposerAgentTrigger(token, tokenStart, clamped);
    if (!detected || dismissedRange === detected.rangeStart) return null;
    return detected;
  })();

  const mentionOptions: readonly MentionOption[] = (() => {
    if (!activeRoom || !activeTokenTrigger) return [];
    const q = activeTokenTrigger.query.trim().toLowerCase();
    const list: MentionOption[] = [];
    if (!q || "everyone".startsWith(q)) {
      list.push({
        slug: "everyone",
        name: gt`Everyone`,
        description: gt`Address all seated agents in this group`,
        color: null,
      });
    }
    for (const member of activeRoom.members) {
      if (
        !q ||
        member.slug.toLowerCase().includes(q) ||
        member.name.toLowerCase().includes(q) ||
        member.roleDescription.toLowerCase().includes(q)
      ) {
        list.push({
          slug: member.slug,
          name: member.name,
          description: member.roleDescription,
          color: member.color,
        });
      }
    }
    return list;
  })();

  const safeHighlightedIdx =
    mentionOptions.length > 0 ? Math.min(highlightedIdx, mentionOptions.length - 1) : 0;

  function applyMentionOption(option: MentionOption) {
    if (!activeTokenTrigger) return;
    const replacement = `&${option.slug} `;
    const replaced = replaceTextRange(
      draft,
      activeTokenTrigger.rangeStart,
      activeTokenTrigger.rangeEnd,
      replacement,
    );
    updateDraft(replaced.text);
    setCursorPos(replaced.cursor);
    setDismissedRange(null);
    setHighlightedIdx(0);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.cursor, replaced.cursor);
      }
    });
  }

  async function handleSend() {
    if (!activeRoom || busy || allMembersUnassigned) return;
    const trimmed = draft.trim();
    if (!trimmed || isRunning) return;
    const ok = await onFactoryAction({
      type: "sendRoomMessage",
      projectId,
      roomId: activeRoom.id,
      content: trimmed,
    });
    if (ok) {
      updateDraft("");
      setCursorPos(0);
      setDismissedRange(null);
    }
  }

  async function handleInlineModelAssign(
    agentId: string,
    next: { readonly providerInstanceId: ProviderInstanceId | null; readonly model: string | null },
  ) {
    await onAgentAction({
      type: "update",
      agentId,
      projectId,
      providerInstanceId: next.providerInstanceId,
      model: next.model,
    });
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex w-60 shrink-0 flex-col border-r bg-card/20">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2.5">
          <span className="text-xs font-semibold">{gt`Group chats`}</span>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => setCreateDialogOpen(true)}
          >
            <PlusIcon />
            {gt`New`}
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
          {state.rooms.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-4 text-center">
              <MessageSquarePlusIcon className="size-5 text-muted-foreground" />
              <p className="text-xs font-medium">{gt`No group chats yet`}</p>
              <p className="text-2xs text-muted-foreground">
                {gt`Pick 2 to 6 agents to collaborate in a shared conversation.`}
              </p>
              <Button size="xs" onClick={() => setCreateDialogOpen(true)}>
                <PlusIcon />
                {gt`New group chat`}
              </Button>
            </div>
          ) : (
            state.rooms.map((room) => {
              const selected = activeRoom?.id === room.id;
              const lastMessage = [...room.events]
                .reverse()
                .find((ev) => ev.kind === "member" || ev.kind === "user");
              return (
                <button
                  key={room.id}
                  type="button"
                  onClick={() => {
                    selectRoom(room.id);
                  }}
                  className={`flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? "border-primary/40 bg-accent/60"
                      : "border-transparent hover:bg-accent/30"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <AvatarStack members={room.members} />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">{room.name}</span>
                    <span className="text-2xs text-muted-foreground">{room.members.length}</span>
                  </div>
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
                      {room.status === "running" && room.activeAgentName
                        ? gt`${{ name: room.activeAgentName }} is replying...`
                        : lastMessage
                          ? lastMessage.content
                          : room.members.map((m) => m.name).join(", ")}
                    </span>
                    {room.status === "running" && (
                      <Badge size="sm" variant="info">
                        {gt`Live`}
                      </Badge>
                    )}
                    {room.status === "bounded" && (
                      <Badge size="sm" variant="warning">
                        {gt`Paused`}
                      </Badge>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!activeRoom ? (
          <div className="mx-auto my-auto flex max-w-md flex-col items-center gap-3 px-6 text-center">
            <div className="flex size-11 items-center justify-center rounded-full border bg-card">
              <UsersIcon className="size-5 text-muted-foreground" />
            </div>
            <h2 className="text-sm font-semibold">{gt`Create a multi-agent group chat`}</h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {gt`Pick 2 to 6 agents to talk directly in one shared conversation. Agents initialize in place without spawning separate sidebar sessions, mention each other with &name, and settle automatically when nobody has more to say.`}
            </p>
            <Button size="sm" onClick={() => setCreateDialogOpen(true)}>
              <PlusIcon />
              {gt`New group chat`}
            </Button>
          </div>
        ) : (
          <>
            <header className="flex flex-col gap-2 border-b bg-card/30 px-4 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AvatarStack members={activeRoom.members} />
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold">{activeRoom.name}</h2>
                    {activeRoom.purpose && (
                      <p className="truncate text-2xs text-muted-foreground">
                        {activeRoom.purpose}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {activeRoom.events.length > 0 && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy || isRunning}
                      onClick={() =>
                        void onFactoryAction({
                          type: "startWorkflowFromRoom",
                          projectId,
                          roomId: activeRoom.id,
                          templateKey: "feature-delivery",
                        })
                      }
                    >
                      <WorkflowIcon />
                      {gt`Run as workflow`}
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant={showMembersDrawer ? "secondary" : "ghost"}
                    onClick={() => setShowMembersDrawer((value) => !value)}
                  >
                    <UsersIcon />
                    <span>{activeRoom.members.length}</span>
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Manage group chat`}
                    onClick={() => setEditDialogOpen(true)}
                  >
                    <MoreHorizontalIcon />
                  </Button>
                </div>
              </div>

              {(showMembersDrawer || unassignedMembers.length > 0) && (
                <div className="flex flex-wrap gap-2 rounded-lg border bg-background/80 p-2">
                  {(showMembersDrawer ? activeRoom.members : unassignedMembers).map((member) => {
                    const needsModel = !member.providerInstanceId || !member.model;
                    return (
                      <div
                        key={member.agentId}
                        className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-xs"
                      >
                        <AgentAvatar name={member.name} color={member.color} size="sm" />
                        <div className="flex flex-col">
                          <span className="font-medium leading-tight">{member.name}</span>
                          <span className="font-mono text-2xs text-muted-foreground">
                            {`&${member.slug}`}
                          </span>
                        </div>
                        {needsModel ? (
                          <div className="min-w-44">
                            <AgentModelPicker
                              environmentId={environmentId}
                              providerInstanceId={member.providerInstanceId}
                              model={member.model}
                              disabled={busy}
                              onChange={(next) =>
                                void handleInlineModelAssign(member.agentId, next)
                              }
                            />
                          </div>
                        ) : (
                          <Badge size="sm" variant="outline">
                            {member.model}
                          </Badge>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </header>

            <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
              {activeRoom.events.length === 0 ? (
                <div className="mx-auto my-auto flex max-w-md flex-col items-center gap-1.5 text-center">
                  <p className="text-sm font-medium">{gt`Start the conversation`}</p>
                  <p className="text-xs text-muted-foreground">
                    {gt`Message the group directly or type &mention to assign a specific agent. Agents see each other's replies and settle automatically when nobody has more to say.`}
                  </p>
                </div>
              ) : (
                activeRoom.events.map((ev) => {
                  if (ev.kind === "user") {
                    return (
                      <div key={ev.id} className="ml-auto flex max-w-xl flex-col items-end gap-1">
                        <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                          <span className="font-medium text-foreground">{gt`You`}</span>
                          <span>{formatShortTime(ev.createdAt)}</span>
                        </div>
                        <div className="rounded-lg border border-primary/30 bg-primary/10 px-3.5 py-2 text-xs leading-relaxed whitespace-pre-wrap">
                          {renderMessageWithMentions(ev.content)}
                        </div>
                      </div>
                    );
                  }

                  if (ev.kind === "member") {
                    const color: WorkshopAgentColor = ev.agentColor ?? "indigo";
                    const label = ev.agentSlug ?? ev.agentName ?? "agent";
                    return (
                      <div key={ev.id} className="flex max-w-2xl items-start gap-2.5">
                        <AgentAvatar name={ev.agentName ?? label} color={color} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <span className="text-xs font-semibold">{label}</span>
                            <span className="text-2xs text-muted-foreground">
                              {formatShortTime(ev.createdAt)}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs leading-relaxed whitespace-pre-wrap text-foreground/95">
                            {renderMessageWithMentions(ev.content)}
                          </p>
                        </div>
                      </div>
                    );
                  }

                  if (ev.kind === "handoff") {
                    return (
                      <div
                        key={ev.id}
                        className="flex items-center justify-center gap-1.5 py-0.5 text-2xs text-muted-foreground"
                      >
                        <CornerDownRightIcon className="size-3 shrink-0" />
                        <span>
                          {gt`${{ from: ev.agentSlug ?? ev.agentName ?? "agent" }} asked ${{ to: ev.askedSlugs.join(", ") }}`}
                        </span>
                      </div>
                    );
                  }

                  if (ev.kind === "assignment") {
                    return (
                      <div
                        key={ev.id}
                        className="flex items-center justify-center gap-1.5 rounded-md border border-primary/25 bg-primary/5 px-3 py-1 text-2xs text-foreground"
                      >
                        <CornerDownRightIcon className="size-3 shrink-0 text-primary" />
                        <span>{ev.content}</span>
                      </div>
                    );
                  }

                  if (ev.kind === "workflow_update") {
                    return (
                      <div
                        key={ev.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-info/35 bg-info/5 px-3 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-1.5">
                          <WorkflowIcon className="size-3.5 shrink-0 text-info-foreground" />
                          <span>{ev.content}</span>
                        </div>
                        {ev.relatedThreadId && onInspectThread && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => onInspectThread(ev.relatedThreadId!)}
                          >
                            {gt`Inspect thread`}
                          </Button>
                        )}
                      </div>
                    );
                  }

                  if (ev.kind === "settled") {
                    return (
                      <div
                        key={ev.id}
                        className="flex flex-wrap items-center justify-between gap-2 pt-1 text-2xs text-muted-foreground"
                      >
                        <div className="flex items-center gap-1.5">
                          <CheckIcon className="size-3.5 shrink-0 text-success-foreground" />
                          <span>{gt`Settled: nobody had more to say`}</span>
                        </div>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy || isRunning}
                          onClick={() =>
                            void onFactoryAction({
                              type: "startWorkflowFromRoom",
                              projectId,
                              roomId: activeRoom.id,
                              templateKey: "feature-delivery",
                            })
                          }
                        >
                          <WorkflowIcon />
                          {gt`Run as workflow`}
                        </Button>
                      </div>
                    );
                  }

                  if (ev.kind === "bounded") {
                    return (
                      <div
                        key={ev.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground"
                      >
                        <span>{ev.content}</span>
                        {isBounded && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void onFactoryAction({
                                type: "continueRoomDiscussion",
                                projectId,
                                roomId: activeRoom.id,
                              })
                            }
                          >
                            <PlayIcon />
                            {gt`Continue`}
                          </Button>
                        )}
                      </div>
                    );
                  }

                  if (ev.kind === "error") {
                    return (
                      <div
                        key={ev.id}
                        className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground"
                      >
                        {ev.content}
                      </div>
                    );
                  }

                  return (
                    <div key={ev.id} className="text-center text-2xs text-muted-foreground">
                      {ev.content}
                    </div>
                  );
                })
              )}

              {isRunning && (
                <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
                  <span className="text-muted-foreground">
                    {activeRoom.activeAgentName
                      ? gt`${{ name: activeRoom.activeAgentName }} is replying (round ${{ round: activeRoom.activeRound + 1 }})...`
                      : gt`Group discussion in progress...`}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void onFactoryAction({
                        type: "stopRoomDiscussion",
                        projectId,
                        roomId: activeRoom.id,
                      })
                    }
                  >
                    <SquareIcon />
                    {gt`Stop`}
                  </Button>
                </div>
              )}
            </div>

            <div className="relative flex flex-col gap-2 border-t bg-background px-4 py-3">
              {activeTokenTrigger && (
                <div
                  role="listbox"
                  aria-label={gt`Mention agent`}
                  className="absolute right-4 bottom-full left-4 z-20 mb-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg"
                >
                  {mentionOptions.length === 0 ? (
                    <p className="px-2.5 py-2 text-xs text-muted-foreground">
                      {gt`No matching members in this group.`}
                    </p>
                  ) : (
                    mentionOptions.map((option, index) => {
                      const active = index === safeHighlightedIdx;
                      return (
                        <button
                          key={option.slug}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${
                            active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"
                          }`}
                          onMouseEnter={() => setHighlightedIdx(index)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => applyMentionOption(option)}
                        >
                          {option.color ? (
                            <span
                              aria-hidden="true"
                              className={`size-2.5 shrink-0 rounded-full ${AGENT_COLOR_DOT_CLASS[option.color]}`}
                            />
                          ) : (
                            <UsersIcon className="size-3 shrink-0 text-muted-foreground" />
                          )}
                          <span className="font-mono font-medium">{`&${option.slug}`}</span>
                          <span className="truncate font-medium">{option.name}</span>
                          <span className="min-w-0 flex-1 truncate text-muted-foreground">
                            {option.description}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              {allMembersUnassigned && (
                <p className="text-xs text-warning-foreground">
                  {gt`Assign a provider and model to at least one seated agent above before sending a message.`}
                </p>
              )}

              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Textarea
                    ref={textareaRef}
                    rows={2}
                    disabled={isRunning}
                    placeholder={gt`Message the group, or type &mention to assign...`}
                    value={draft}
                    onChange={(event) => {
                      updateDraft(event.target.value);
                      setCursorPos(event.target.selectionStart ?? event.target.value.length);
                      setDismissedRange(null);
                    }}
                    onClick={(event) => {
                      setCursorPos(event.currentTarget.selectionStart ?? draft.length);
                    }}
                    onKeyUp={(event) => {
                      setCursorPos(event.currentTarget.selectionStart ?? draft.length);
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (activeTokenTrigger && mentionOptions.length > 0) {
                        if (event.key === "ArrowDown") {
                          event.preventDefault();
                          setHighlightedIdx((prev) => (prev + 1) % mentionOptions.length);
                          return;
                        }
                        if (event.key === "ArrowUp") {
                          event.preventDefault();
                          setHighlightedIdx(
                            (prev) => (prev - 1 + mentionOptions.length) % mentionOptions.length,
                          );
                          return;
                        }
                        if (
                          event.key === "Tab" ||
                          (event.key === "Enter" && !event.metaKey && !event.ctrlKey)
                        ) {
                          event.preventDefault();
                          const picked = mentionOptions[safeHighlightedIdx];
                          if (picked) applyMentionOption(picked);
                          return;
                        }
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setDismissedRange(activeTokenTrigger.rangeStart);
                          return;
                        }
                      }
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void handleSend();
                      }
                    }}
                  />
                </div>
                {isRunning ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void onFactoryAction({
                        type: "stopRoomDiscussion",
                        projectId,
                        roomId: activeRoom.id,
                      })
                    }
                  >
                    <SquareIcon />
                    {gt`Stop`}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy || allMembersUnassigned || !draft.trim()}
                    onClick={() => void handleSend()}
                  >
                    <SendIcon />
                    {gt`Send`}
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {createDialogOpen && (
        <GroupChatRoomDialog
          key="create-group-room"
          open={createDialogOpen}
          onOpenChange={setCreateDialogOpen}
          mode="create"
          projectId={projectId}
          availableAgents={state.availableAgents}
          busy={busy}
          onFactoryAction={onFactoryAction}
          onRoomSaved={() => selectRoom("")}
        />
      )}

      {editDialogOpen && activeRoom && (
        <GroupChatRoomDialog
          key={`edit-group-room-${activeRoom.id}`}
          open={editDialogOpen}
          onOpenChange={setEditDialogOpen}
          mode="edit"
          projectId={projectId}
          availableAgents={state.availableAgents}
          room={activeRoom}
          busy={busy}
          onFactoryAction={onFactoryAction}
          onRoomDeleted={() => selectRoom("")}
        />
      )}
    </div>
  );
}
