import { useAtomValue } from "@effect/atom-react";
import type {
  MessageId,
  ThreadId,
  TurnItemId,
  WorkshopContent,
  WorkshopGraphLinkOrigin,
  WorkshopResult,
  WorkshopSummary,
  WorkshopThreadAction,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowDownLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  InboxIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { randomUUID } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import type { ThreadShell } from "../types";
import type { NodeConnectionSummary } from "./sessionGraph";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { WorkshopContextDetail } from "./WorkshopContextDetail";
import {
  buildDefaultTransferReason,
  buildSessionPreviewEntries,
  formatCompactTimestamp,
  formatContextPreview,
} from "./workshopInboxFormat";

export function WorkshopInbox({
  thread,
  threads,
  review,
  connectTarget,
  focusPeer,
  connectionSummary,
  pendingReviewCount = 0,
  onSelectThread,
  onRecords,
}: {
  thread: ThreadShell;
  threads: readonly ThreadShell[];
  review: { id: string } | undefined;
  connectTarget: { targetId: ThreadId; nonce: number } | undefined;
  focusPeer: { peerId: ThreadId; nonce: number } | undefined;
  connectionSummary?: NodeConnectionSummary | undefined;
  pendingReviewCount?: number;
  onSelectThread: (threadId: ThreadId) => void;
  onRecords: () => void;
}) {
  const gt = useGT();
  const { environmentId, projectId, id: threadId } = thread;
  const allowed = useAtomValue(serverEnvironment.workshopTransfer.permissionAtom(environmentId));
  const send = useAtomCommand(serverEnvironment.workshopTransfer, { reportFailure: false });
  const [data, setData] = useState<WorkshopResult | null>(null);
  const [completedReview, setCompletedReview] = useState<typeof review>();
  const [sending, setBusy] = useState(false);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [compose, setCompose] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [showRevoked, setShowRevoked] = useState(false);
  const [peerFilter, setPeerFilter] = useState<ThreadId | null>(null);
  const [handledConnectNonce, setHandledConnectNonce] = useState<number | null>(null);
  const [handledPeerNonce, setHandledPeerNonce] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [text, setText] = useState("");
  const [selectedMode, setSelectedMode] = useState<WorkshopSummary["kind"] | null>(null);
  const [selected, setSelected] = useState<readonly MessageId[]>([]);
  const [selectedArtifacts, setSelectedArtifacts] = useState<readonly TurnItemId[]>([]);
  const [fields, setFields] = useState({
    decisions: "",
    constraints: "",
    findings: "",
    references: "",
  });
  const [watch, setWatch] = useState<{
    target: ThreadShell["id"];
    reason: string;
    since: string | null;
    id: string;
  } | null>(null);

  if (connectTarget && connectTarget.nonce !== handledConnectNonce) {
    setHandledConnectNonce(connectTarget.nonce);
    setTarget(connectTarget.targetId);
    setPeerFilter(null);
    setSelectedMode(null);
    setShowOptions(false);
    setCompose(true);
  }
  if (focusPeer && focusPeer.nonce !== handledPeerNonce) {
    setHandledPeerNonce(focusPeer.nonce);
    setCompose(false);
    setPeerFilter(focusPeer.peerId);
  }

  const peers = threads.filter(
    (t) => t.environmentId === environmentId && t.projectId === projectId && !t.archivedAt,
  );
  const title = (id: string | null) =>
    id === null ? gt`Project knowledge` : (peers.find((t) => t.id === id)?.title ?? id);
  const receiver = peers.find((t) => t.id === target)?.id;

  function closeDetail() {
    setData((prev) => (prev ? { ...prev, detail: null } : null));
  }

  function run(action: WorkshopThreadAction, options?: { readonly autoInspectId?: string }) {
    setBusy(true);
    setFailed(false);
    if (action.type === "inspect") {
      setInspectingId(action.id);
    } else {
      setInspectingId(null);
    }
    return submit(action, options);
  }

  async function submit(
    action: WorkshopThreadAction,
    options?: { readonly autoInspectId?: string },
  ) {
    const result = await send({ environmentId, input: { projectId, threadId, action } });
    if (action.type === "prepare" && action.content.kind === "reply") setWatch(null);
    if (result._tag === "Failure") {
      setBusy(false);
      setInspectingId(null);
      setCompletedReview(review);
      onRecords();
      setData(null);
      setFailed(true);
      return;
    }
    if (action.type === "prepare") {
      setSelected([]);
      setSelectedArtifacts([]);
      setFields({ decisions: "", constraints: "", findings: "", references: "" });
      setText("");
      setReason("");
      setSelectedMode(null);
      setShowOptions(false);
      setCompose(false);
      if (options?.autoInspectId) {
        const inspectResult = await send({
          environmentId,
          input: { projectId, threadId, action: { type: "inspect", id: options.autoInspectId } },
        });
        setBusy(false);
        setInspectingId(null);
        setCompletedReview(review);
        onRecords();
        if (inspectResult._tag === "Success") {
          setData(inspectResult.value);
          return;
        }
      }
    }
    if (action.type === "inspect") {
      setCompose(false);
    }
    setBusy(false);
    setInspectingId(null);
    setCompletedReview(review);
    onRecords();
    setData(result.value);
  }

  const inspect = useEffectEvent((id: string) => submit({ type: "inspect", id }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A recovery click requests a fresh socket-bound review from the host.
  useEffect(() => {
    if (review && allowed) void inspect(review.id);
  }, [review, allowed]);

  const loadList = useEffectEvent(() => submit({ type: "list" }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A canvas connect gesture or edge click loads the thread's inbox and connected context from the host.
  useEffect(() => {
    if ((connectTarget || focusPeer) && allowed) void loadList();
  }, [connectTarget, focusPeer, allowed]);

  const latest = thread.latestRun;
  const reply = latest?.status === "completed" ? latest.assistantMessageId : null;
  const staging = watch && reply && watch.since !== reply;
  const busy = sending || !!staging || (!!review && completedReview !== review);

  const prepareReply = useEffectEvent(submit);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stage a single review when the native session publishes a completed reply.
  useEffect(() => {
    if (!allowed || !data || !watch || sending || !reply || watch.since === reply) return;
    void prepareReply(
      {
        type: "prepare",
        target: watch.target,
        id: watch.id,
        reason: watch.reason,
        content: { kind: "reply", message: reply },
      },
      { autoInspectId: watch.id },
    );
  }, [allowed, data, watch, sending, reply]);

  if (!allowed) return null;

  const modes: Record<WorkshopSummary["kind"], string> = {
    history: gt`Session summary`,
    note: gt`Quick note`,
    selection: gt`Selected messages`,
    artifacts: gt`Tool outputs & diffs`,
    handoff: gt`Structured handoff`,
    reply: gt`Next reply`,
  };
  const handoffLabels = {
    objective: gt`Objective`,
    decisions: gt`Decisions`,
    constraints: gt`Constraints`,
    findings: gt`Findings`,
    references: gt`References`,
  };
  const originLabels: Record<WorkshopGraphLinkOrigin, string> = {
    transfer: gt`Shared summary`,
    dropped: gt`Prompt reference`,
    handoff: gt`Agent handoff`,
    agent_message: gt`Agent message`,
  };
  const originBadgeClasses: Record<WorkshopGraphLinkOrigin, string> = {
    transfer: "bg-primary/10 text-primary",
    dropped: "bg-success/10 text-success",
    handoff: "bg-info/10 text-info",
    agent_message: "bg-warning/10 text-warning",
  };

  const hasSessionMessages = (data?.messages.length ?? 0) > 0;
  const mode: WorkshopSummary["kind"] = selectedMode ?? (hasSessionMessages ? "history" : "note");
  const sessionPreviewEntries = buildSessionPreviewEntries(data?.messages ?? []);

  const content: WorkshopContent | null =
    mode === "handoff"
      ? { kind: "handoff", objective: text.trim(), ...fields }
      : mode === "selection"
        ? { kind: "selection", messages: selected }
        : mode === "artifacts"
          ? { kind: "artifacts", items: selectedArtifacts }
          : mode === "history"
            ? { kind: "history" }
            : mode === "note"
              ? { kind: "note", text: text.trim() }
              : null;

  const ready =
    mode === "reply"
      ? !!receiver && !watch
      : mode === "selection"
        ? selected.length > 0
        : mode === "artifacts"
          ? selectedArtifacts.length > 0
          : mode === "history"
            ? hasSessionMessages
            : !!text.trim();

  const resolvedReason =
    reason.trim() ||
    buildDefaultTransferReason({
      sourceTitle: thread.title,
      mode,
      modeLabel: modes[mode],
      noteText: text,
    });

  const detail = data?.detail ?? null;
  const allRecords = review
    ? (data?.records.toSorted((a, b) => Number(b.id === review.id) - Number(a.id === review.id)) ??
      [])
    : (data?.records ?? []);
  const pendingRecords = allRecords.filter((row) => row.status === "pending");
  const revokedRecords = allRecords.filter((row) => row.status === "revoked");
  const detailRecord = detail ? (allRecords.find((row) => row.id === detail.id) ?? null) : null;

  const visibleHeldContext = (data?.heldContext ?? []).filter((item) => {
    if (!peerFilter) return true;
    return item.source === peerFilter || item.target === peerFilter;
  });
  const incomingContext = visibleHeldContext.filter((item) => item.direction === "incoming");
  const outgoingContext = visibleHeldContext.filter((item) => item.direction === "outgoing");

  const detailRenderedInline =
    !!detail &&
    (pendingRecords.some((row) => row.id === detail.id) ||
      visibleHeldContext.some((item) => item.transferId === detail.id));

  const hasAnyContent =
    pendingRecords.length > 0 || visibleHeldContext.length > 0 || detail !== null;
  const showComposer = compose || !!watch || (!hasAnyContent && peerFilter === null);

  const headerPendingCount = data ? pendingRecords.length : pendingReviewCount;
  const headerIncomingCount = data
    ? incomingContext.length
    : (connectionSummary?.incomingCount ?? 0);
  const headerOutgoingCount = data
    ? outgoingContext.length
    : (connectionSummary?.outgoingCount ?? 0);

  const roleBadge = (role: string) =>
    role === "user"
      ? { label: gt`You`, className: "bg-primary/10 text-primary" }
      : role === "assistant"
        ? { label: gt`Assistant`, className: "bg-muted text-foreground" }
        : { label: role, className: "bg-muted text-muted-foreground" };

  function handleToggleInspect(transferId: string) {
    if (detail?.id === transferId) {
      closeDetail();
      return;
    }
    void run({ type: "inspect", id: transferId });
  }

  return (
    <div className="border-b bg-background/60 text-sm">
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setWatch(null);
            if (data) {
              onRecords();
              setData(null);
            } else void run({ type: "list" });
          }}
          aria-expanded={!!data}
        >
          {data ? <ChevronDownIcon /> : <ChevronRightIcon />}
          <InboxIcon />
          <span>{gt`Context inbox`}</span>
          {headerPendingCount > 0 && (
            <span className="rounded bg-warning/15 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-warning">
              {headerPendingCount} {gt`pending`}
            </span>
          )}
          {headerIncomingCount > 0 && (
            <span
              className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-primary"
              aria-label={gt`Received context`}
            >
              <ArrowDownLeftIcon className="size-3" />
              {headerIncomingCount}
            </span>
          )}
          {headerOutgoingCount > 0 && (
            <span
              className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground"
              aria-label={gt`Shared context`}
            >
              <ArrowUpRightIcon className="size-3" />
              {headerOutgoingCount}
            </span>
          )}
        </Button>
        {data && (
          <div className="ms-auto flex items-center gap-1">
            {hasAnyContent && !watch && (
              <Button
                variant={compose ? "secondary" : "outline"}
                size="sm"
                disabled={busy}
                aria-expanded={compose}
                onClick={() => {
                  setCompose((prev) => !prev);
                  if (!compose && peerFilter) setTarget(peerFilter);
                  if (!compose) setPeerFilter(null);
                }}
              >
                {compose ? <XIcon /> : <PlusIcon />}
                {compose ? gt`Cancel` : gt`Share context`}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={gt`Refresh`}
              onClick={() => void run({ type: "list" })}
            >
              <RefreshCwIcon />
            </Button>
          </div>
        )}
        {failed && (
          <span role="alert" className="text-xs text-destructive">
            {gt`Context unavailable. Reopen the inbox and review again.`}
          </span>
        )}
      </div>

      {data && (
        <div className="max-h-[54dvh] space-y-3 overflow-auto border-t bg-background px-3 py-3">
          {detail && detailRecord && !detailRenderedInline && (
            <WorkshopContextDetail
              key={detail.id}
              detail={detail}
              record={detailRecord}
              sourceTitle={title(detailRecord.source)}
              targetTitle={title(detailRecord.target)}
              modeLabel={modes[detailRecord.kind]}
              busy={busy}
              inline={false}
              canDiscard={detailRecord.source === threadId}
              onConfirm={(id, reviewToken) =>
                void run({ type: "deliver", id, review: reviewToken })
              }
              onDiscard={(id) => void run({ type: "revoke", id })}
              onClose={closeDetail}
            />
          )}

          {showComposer && (
            <fieldset
              disabled={busy}
              className="min-w-0 space-y-3 rounded-lg border bg-muted/20 p-3"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold">{gt`Share session context`}</span>
                  <span className="text-2xs text-muted-foreground">
                    {gt`Shared to inbox. Does not auto-run the target agent.`}
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-end">
                  <div className="min-w-0 space-y-1">
                    <span className="block text-2xs font-medium text-muted-foreground">
                      {gt`From`}
                    </span>
                    <div className="truncate rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium">
                      {thread.title}
                    </div>
                  </div>
                  <ArrowRightIcon className="hidden size-3.5 text-muted-foreground sm:mb-2 sm:block" />
                  <div className="min-w-0 space-y-1">
                    <span className="block text-2xs font-medium text-muted-foreground">
                      {gt`Share to`}
                    </span>
                    <Select value={target} onValueChange={(value) => setTarget(value ?? "")}>
                      <SelectTrigger size="sm" aria-label={gt`Share to`}>
                        <SelectValue>
                          {target === "@project"
                            ? title(null)
                            : receiver
                              ? title(receiver)
                              : gt`Choose a destination session`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="@project">{title(null)}</SelectItem>
                        {peers
                          .filter((t) => t.id !== threadId)
                          .map((t) => (
                            <SelectItem key={t.id} value={t.id}>
                              {t.title}
                            </SelectItem>
                          ))}
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
              </div>

              {mode === "history" && (
                <div className="space-y-1.5 rounded-md border bg-background/80 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-medium">{gt`Session snapshot to share`}</span>
                    <span className="text-2xs tabular-nums text-muted-foreground">
                      {data.messages.length === 1
                        ? gt`1 message`
                        : gt`${data.messages.length} messages`}
                      {data.artifacts.length > 0
                        ? ` · ${
                            data.artifacts.length === 1
                              ? gt`1 tool output`
                              : gt`${data.artifacts.length} tool outputs`
                          }`
                        : ""}
                    </span>
                  </div>
                  {sessionPreviewEntries.length > 0 ? (
                    <div className="space-y-1.5">
                      {sessionPreviewEntries.map((entry) => {
                        const badge = roleBadge(entry.role);
                        return (
                          <div key={entry.id} className="flex items-start gap-1.5 wrap-anywhere">
                            <span
                              className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                            <p className="line-clamp-2 text-muted-foreground">
                              {formatContextPreview(entry.text, 180)}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-muted-foreground">
                      {gt`This session has no messages yet. Switch to Quick note or Next reply below.`}
                    </p>
                  )}
                </div>
              )}

              {mode === "note" && (
                <div className="space-y-1">
                  <label className="block text-2xs font-medium text-muted-foreground">
                    {gt`Summary note`}
                  </label>
                  {!hasSessionMessages && (
                    <p className="text-2xs text-muted-foreground">
                      {gt`This session has no messages yet. Write a quick summary to share, or customize below to wait for the next reply.`}
                    </p>
                  )}
                  <Textarea
                    rows={3}
                    aria-label={gt`Summary note`}
                    placeholder={gt`Write a brief summary of decisions, findings, or next steps to pass along…`}
                    value={text}
                    maxLength={8192}
                    onChange={(e) => setText(e.target.value)}
                  />
                </div>
              )}

              {mode === "handoff" && (
                <div className="space-y-2">
                  <div className="space-y-1">
                    <label className="block text-2xs font-medium text-muted-foreground">
                      {gt`Objective`}
                    </label>
                    <Textarea
                      rows={2}
                      aria-label={gt`Objective`}
                      placeholder={gt`What should the receiving session continue or know?`}
                      value={text}
                      maxLength={8192}
                      onChange={(e) => setText(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(["decisions", "constraints", "findings", "references"] as const).map((k) => (
                      <div key={k} className="space-y-1">
                        <label className="block text-2xs font-medium text-muted-foreground">
                          {handoffLabels[k]}
                        </label>
                        <Textarea
                          rows={1}
                          aria-label={handoffLabels[k]}
                          placeholder={handoffLabels[k]}
                          maxLength={4096}
                          value={fields[k]}
                          onChange={(e) => setFields({ ...fields, [k]: e.target.value })}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {mode === "selection" && (
                <div className="space-y-1.5">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    {gt`Select messages to include`}
                  </span>
                  {data.messages.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{gt`No messages available yet.`}</p>
                  ) : (
                    <div className="max-h-36 space-y-1.5 overflow-auto rounded-md border bg-background/80 p-2">
                      {data.messages.map((m) => {
                        const badge = roleBadge(m.role);
                        return (
                          <label
                            className="flex items-start gap-2 text-xs wrap-anywhere"
                            key={m.id}
                          >
                            <Checkbox
                              checked={selected.includes(m.id)}
                              onCheckedChange={(checked) =>
                                setSelected(
                                  checked
                                    ? [...selected, m.id]
                                    : selected.filter((id) => id !== m.id),
                                )
                              }
                            />
                            <span
                              className={`shrink-0 rounded px-1 py-0.5 text-2xs font-medium ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                            <span className="line-clamp-2 text-foreground">
                              {formatContextPreview(m.preview, 180)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {mode === "artifacts" && (
                <div className="space-y-1.5">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    {gt`Select tool outputs & diffs`}
                  </span>
                  {data.artifacts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {gt`No completed tool outputs yet.`}
                    </p>
                  ) : (
                    <div className="max-h-36 space-y-1.5 overflow-auto rounded-md border bg-background/80 p-2">
                      {data.artifacts.map((item) => (
                        <label
                          className="flex items-start gap-2 text-xs wrap-anywhere"
                          key={item.id}
                        >
                          <Checkbox
                            checked={selectedArtifacts.includes(item.id)}
                            onCheckedChange={(checked) =>
                              setSelectedArtifacts(
                                checked
                                  ? [...selectedArtifacts, item.id]
                                  : selectedArtifacts.filter((id) => id !== item.id),
                              )
                            }
                          />
                          <span className="rounded bg-muted px-1 py-0.5 text-2xs font-medium text-muted-foreground">
                            {item.type}
                          </span>
                          <span>{item.title}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {mode === "reply" && (
                <p className="rounded-md border bg-background/80 p-2 text-xs text-muted-foreground">
                  {gt`Keep this inbox open. When this session finishes its next reply, it will appear here ready for your confirmation.`}
                </p>
              )}

              <div className="space-y-2 border-t pt-2">
                <button
                  type="button"
                  aria-expanded={showOptions}
                  className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setShowOptions((prev) => !prev)}
                >
                  <SlidersHorizontalIcon className="size-3" />
                  <span>{gt`Customize what's shared`}</span>
                  <span className="text-2xs text-muted-foreground">({modes[mode]})</span>
                  {showOptions ? (
                    <ChevronDownIcon className="size-3" />
                  ) : (
                    <ChevronRightIcon className="size-3" />
                  )}
                </button>

                {showOptions && (
                  <div className="grid gap-2 rounded-md border bg-background/70 p-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <span className="block text-2xs font-medium text-muted-foreground">
                        {gt`What to share`}
                      </span>
                      <Select
                        value={mode}
                        onValueChange={(value) => {
                          if (value) setSelectedMode(value);
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt`What to share`}>
                          <SelectValue>{modes[mode]}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {Object.entries(modes).map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <label className="block text-2xs font-medium text-muted-foreground">
                        {gt`Short label (optional)`}
                      </label>
                      <Input
                        placeholder={resolvedReason}
                        aria-label={gt`Short label (optional)`}
                        value={reason}
                        maxLength={256}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {watch ? (
                  <Button size="sm" variant="outline" onClick={() => setWatch(null)}>
                    {gt`Stop watching`}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy || (!receiver && target !== "@project") || !ready}
                    onClick={() => {
                      const id = randomUUID();
                      if (content) {
                        void run(
                          {
                            type: "prepare",
                            id,
                            target: receiver ?? null,
                            reason: resolvedReason,
                            content,
                          },
                          { autoInspectId: id },
                        );
                      } else if (receiver) {
                        setWatch({ target: receiver, id, reason: resolvedReason, since: reply });
                      }
                    }}
                  >
                    {mode === "reply" ? gt`Watch next reply` : gt`Preview & share`}
                  </Button>
                )}
                {!receiver && target !== "@project" && (
                  <span className="text-2xs text-muted-foreground">
                    {gt`Select a destination above to continue.`}
                  </span>
                )}
              </div>
            </fieldset>
          )}

          {pendingRecords.length > 0 && (
            <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-2.5">
              <p className="text-xs font-medium text-warning">
                {gt`Waiting for your confirmation`} ({pendingRecords.length})
              </p>
              {pendingRecords.map((row) => {
                const isExpanded = detail?.id === row.id && detailRecord !== null;
                return (
                  <div
                    key={row.id}
                    className="rounded-md border bg-background/95 p-2.5 text-xs wrap-anywhere"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-medium text-foreground">{row.reason}</p>
                        <p className="text-muted-foreground">
                          {title(row.source)} → {title(row.target)} · {modes[row.kind]}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant={isExpanded ? "secondary" : "default"}
                          aria-expanded={isExpanded}
                          disabled={busy}
                          onClick={() => handleToggleInspect(row.id)}
                        >
                          {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                          {isExpanded ? gt`Hide preview` : gt`Review & share`}
                        </Button>
                        {row.source === threadId && !isExpanded && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void run({ type: "revoke", id: row.id })}
                          >
                            {gt`Discard`}
                          </Button>
                        )}
                      </div>
                    </div>
                    {isExpanded && detail && detailRecord && (
                      <WorkshopContextDetail
                        key={detail.id}
                        detail={detail}
                        record={detailRecord}
                        sourceTitle={title(detailRecord.source)}
                        targetTitle={title(detailRecord.target)}
                        modeLabel={modes[detailRecord.kind]}
                        busy={busy}
                        inline
                        canDiscard={detailRecord.source === threadId}
                        onConfirm={(id, reviewToken) =>
                          void run({ type: "deliver", id, review: reviewToken })
                        }
                        onDiscard={(id) => void run({ type: "revoke", id })}
                        onClose={closeDetail}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {(visibleHeldContext.length > 0 || peerFilter !== null) && (
            <div className="space-y-3">
              {peerFilter !== null && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs">
                  <span className="font-medium text-foreground">
                    {gt`Connection`}: {title(peerFilter)}
                  </span>
                  {incomingContext.length > 0 && outgoingContext.length > 0 && (
                    <span className="rounded bg-info/15 px-1.5 py-0.5 text-2xs font-medium text-info">
                      ⇄ {gt`Bidirectional`}
                    </span>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ms-auto"
                    onClick={() => setPeerFilter(null)}
                  >
                    {gt`Show all`}
                  </Button>
                </div>
              )}

              {visibleHeldContext.length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                  {gt`No shared context recorded for this connection yet.`}
                </p>
              ) : (
                <>
                  {incomingContext.length > 0 && (
                    <div className="space-y-2">
                      <p className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                        <ArrowDownLeftIcon className="size-3 text-primary" />
                        {gt`Received`} ({incomingContext.length})
                      </p>
                      {incomingContext.map((item) => {
                        const isExpanded =
                          !!item.transferId &&
                          detail?.id === item.transferId &&
                          detailRecord !== null;
                        const isLoadingThis =
                          !!item.transferId && inspectingId === item.transferId && busy;
                        const cleanedPreview = item.preview
                          ? formatContextPreview(item.preview)
                          : null;
                        return (
                          <div
                            key={item.id}
                            className={`rounded-lg border p-2.5 text-xs transition-colors wrap-anywhere ${
                              isExpanded
                                ? "border-primary/40 bg-card"
                                : "border-border/80 bg-card/60 hover:border-border"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="font-medium text-foreground">{item.title}</p>
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <time
                                      dateTime={item.createdAt}
                                      className="shrink-0 text-2xs tabular-nums text-muted-foreground"
                                    >
                                      {formatCompactTimestamp(item.createdAt)}
                                    </time>
                                  }
                                />
                                <TooltipPopup side="top">
                                  {new Date(item.createdAt).toLocaleString()}
                                </TooltipPopup>
                              </Tooltip>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                              <span
                                className={`rounded px-1.5 py-0.5 font-medium ${originBadgeClasses[item.origin]}`}
                              >
                                {originLabels[item.origin]}
                              </span>
                              <span>{gt`From`}</span>
                              <button
                                type="button"
                                className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                                onClick={() => onSelectThread(item.source)}
                              >
                                {title(item.source)}
                              </button>
                              {item.target === null && (
                                <>
                                  <span>·</span>
                                  <span>{title(null)}</span>
                                </>
                              )}
                            </div>
                            {cleanedPreview && !isExpanded && (
                              <p className="mt-1.5 line-clamp-2 text-muted-foreground">
                                {cleanedPreview}
                              </p>
                            )}
                            {item.transferId && (
                              <div className="mt-2 flex items-center gap-1.5">
                                <Button
                                  size="xs"
                                  variant={isExpanded ? "secondary" : "outline"}
                                  aria-expanded={isExpanded}
                                  disabled={busy}
                                  onClick={() => {
                                    if (item.transferId) handleToggleInspect(item.transferId);
                                  }}
                                >
                                  {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                                  {isLoadingThis
                                    ? gt`Loading…`
                                    : isExpanded
                                      ? gt`Hide summary`
                                      : gt`View summary`}
                                </Button>
                              </div>
                            )}
                            {isExpanded && detail && detailRecord && (
                              <WorkshopContextDetail
                                key={detail.id}
                                detail={detail}
                                record={detailRecord}
                                sourceTitle={title(detailRecord.source)}
                                targetTitle={title(detailRecord.target)}
                                modeLabel={modes[detailRecord.kind]}
                                busy={busy}
                                inline
                                canDiscard={detailRecord.source === threadId}
                                onConfirm={(id, reviewToken) =>
                                  void run({ type: "deliver", id, review: reviewToken })
                                }
                                onDiscard={(id) => void run({ type: "revoke", id })}
                                onClose={closeDetail}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {outgoingContext.length > 0 && (
                    <div className="space-y-2">
                      <p className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                        <ArrowUpRightIcon className="size-3" />
                        {gt`Sent`} ({outgoingContext.length})
                      </p>
                      {outgoingContext.map((item) => {
                        const isExpanded =
                          !!item.transferId &&
                          detail?.id === item.transferId &&
                          detailRecord !== null;
                        const isLoadingThis =
                          !!item.transferId && inspectingId === item.transferId && busy;
                        const cleanedPreview = item.preview
                          ? formatContextPreview(item.preview)
                          : null;
                        return (
                          <div
                            key={item.id}
                            className={`rounded-lg border p-2.5 text-xs transition-colors wrap-anywhere ${
                              isExpanded
                                ? "border-primary/40 bg-card"
                                : "border-border/80 bg-card/60 hover:border-border"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="font-medium text-foreground">{item.title}</p>
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <time
                                      dateTime={item.createdAt}
                                      className="shrink-0 text-2xs tabular-nums text-muted-foreground"
                                    >
                                      {formatCompactTimestamp(item.createdAt)}
                                    </time>
                                  }
                                />
                                <TooltipPopup side="top">
                                  {new Date(item.createdAt).toLocaleString()}
                                </TooltipPopup>
                              </Tooltip>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                              <span
                                className={`rounded px-1.5 py-0.5 font-medium ${originBadgeClasses[item.origin]}`}
                              >
                                {originLabels[item.origin]}
                              </span>
                              <span>{gt`To`}</span>
                              {item.target ? (
                                <button
                                  type="button"
                                  className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                                  onClick={() => {
                                    if (item.target) onSelectThread(item.target);
                                  }}
                                >
                                  {title(item.target)}
                                </button>
                              ) : (
                                <span className="font-medium text-foreground">{title(null)}</span>
                              )}
                            </div>
                            {cleanedPreview && !isExpanded && (
                              <p className="mt-1.5 line-clamp-2 text-muted-foreground">
                                {cleanedPreview}
                              </p>
                            )}
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              {item.transferId && (
                                <Button
                                  size="xs"
                                  variant={isExpanded ? "secondary" : "outline"}
                                  aria-expanded={isExpanded}
                                  disabled={busy}
                                  onClick={() => {
                                    if (item.transferId) handleToggleInspect(item.transferId);
                                  }}
                                >
                                  {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                                  {isLoadingThis
                                    ? gt`Loading…`
                                    : isExpanded
                                      ? gt`Hide summary`
                                      : gt`View summary`}
                                </Button>
                              )}
                              {item.transferId && item.source === threadId && (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => {
                                    if (item.transferId) {
                                      void run({ type: "revoke", id: item.transferId });
                                    }
                                  }}
                                >
                                  {gt`Revoke`}
                                </Button>
                              )}
                            </div>
                            {isExpanded && detail && detailRecord && (
                              <WorkshopContextDetail
                                key={detail.id}
                                detail={detail}
                                record={detailRecord}
                                sourceTitle={title(detailRecord.source)}
                                targetTitle={title(detailRecord.target)}
                                modeLabel={modes[detailRecord.kind]}
                                busy={busy}
                                inline
                                canDiscard={detailRecord.source === threadId}
                                onConfirm={(id, reviewToken) =>
                                  void run({ type: "deliver", id, review: reviewToken })
                                }
                                onDiscard={(id) => void run({ type: "revoke", id })}
                                onClose={closeDetail}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {revokedRecords.length > 0 && (
            <div className="pt-1">
              <button
                type="button"
                aria-expanded={showRevoked}
                className="flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
                onClick={() => setShowRevoked((prev) => !prev)}
              >
                {showRevoked ? (
                  <ChevronDownIcon className="size-3" />
                ) : (
                  <ChevronRightIcon className="size-3" />
                )}
                {gt`Revoked transfers`} ({revokedRecords.length})
              </button>
              {showRevoked && (
                <div className="mt-1.5 space-y-1">
                  {revokedRecords.map((row) => (
                    <div
                      key={row.id}
                      className="rounded border bg-muted/20 px-2 py-1.5 text-2xs text-muted-foreground wrap-anywhere"
                    >
                      <span className="font-medium text-foreground">{row.reason}</span> ·{" "}
                      {title(row.source)} → {title(row.target)} · {modes[row.kind]}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
