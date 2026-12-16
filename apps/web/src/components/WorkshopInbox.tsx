import { randomUUID } from "../lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { Checkbox } from "./ui/checkbox";
import type {
  MessageId,
  TurnItemId,
  WorkshopContent,
  WorkshopResult,
  WorkshopThreadAction,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import type { ThreadShell } from "../types";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Select, SelectTrigger, SelectPopup, SelectItem, SelectValue } from "./ui/select";

export function WorkshopInbox({
  thread,
  threads,
  review,
  onRecords,
}: {
  thread: ThreadShell;
  threads: readonly ThreadShell[];
  review: { id: string } | undefined;
  onRecords: () => void;
}) {
  const gt = useGT();
  const { environmentId, projectId, id: threadId } = thread;
  const allowed = useAtomValue(serverEnvironment.workshopTransfer.permissionAtom(environmentId));
  const send = useAtomCommand(serverEnvironment.workshopTransfer, { reportFailure: false });
  const [data, setData] = useState<WorkshopResult | null>(null);
  const [completedReview, setCompletedReview] = useState<typeof review>();
  const [sending, setBusy] = useState(false);
  const [compose, setCompose] = useState(false);
  const [failed, setFailed] = useState(false);
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [text, setText] = useState("");
  const peers = threads.filter(
    (t) => t.environmentId === environmentId && t.projectId === projectId && !t.archivedAt,
  );
  const title = (id: string | null) =>
    id === null ? gt`Project knowledge` : (peers.find((t) => t.id === id)?.title ?? id);
  const receiver = peers.find((t) => t.id === target)?.id;
  function run(action: WorkshopThreadAction) {
    setBusy(true);
    setFailed(false);
    return submit(action);
  }
  async function submit(action: WorkshopThreadAction) {
    const result = await send({ environmentId, input: { projectId, threadId, action } });
    if (action.type === "prepare" && action.content.kind === "reply") setWatch(null);
    setBusy(false);
    setCompletedReview(review);
    if (result._tag === "Failure") {
      onRecords();
      setData(null);
      setFailed(true);
      return;
    }
    onRecords();
    setData(result.value);
    if (action.type === "prepare" || action.type === "inspect") setCompose(false);
    if (action.type === "prepare") {
      setSelected([]);
      setSelectedArtifacts([]);
      setFields({ decisions: "", constraints: "", findings: "", references: "" });
      setText("");
      setReason("");
    }
  }
  const inspect = useEffectEvent((id: string) => submit({ type: "inspect", id }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A recovery click requests a fresh socket-bound review from the host.
  useEffect(() => {
    if (review && allowed) void inspect(review.id);
  }, [review, allowed]);
  const modes = {
    note: gt`Note`,
    handoff: gt`Structured handoff`,
    history: gt`Conversation text`,
    selection: gt`Selected messages`,
    artifacts: gt`Tool outputs & diffs`,
    reply: gt`Next reply`,
  };
  const provenanceLabels = {
    original: gt`Original tool artifact`,
    reconstructed: gt`Reconstructed conversation`,
    summary: gt`Authored summary`,
  };
  const [mode, setMode] = useState<keyof typeof modes>("note");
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
  const latest = thread.latestRun;
  const reply = latest?.status === "completed" ? latest.assistantMessageId : null;
  const staging = watch && reply && watch.since !== reply;
  const busy = sending || !!staging || (!!review && completedReview !== review);
  const prepareReply = useEffectEvent(submit);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stage a single review when the native session publishes a completed reply.
  useEffect(() => {
    if (!allowed || !data || !watch || sending || !reply || watch.since === reply) return;
    void prepareReply({
      type: "prepare",
      target: watch.target,
      id: watch.id,
      reason: watch.reason,
      content: { kind: "reply", message: reply },
    });
  }, [allowed, data, watch, sending, reply]);
  const labels = {
    decisions: gt`Decisions`,
    constraints: gt`Constraints`,
    findings: gt`Findings`,
    references: gt`References`,
  };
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
            ? true
            : !!text.trim();
  if (!allowed) return null;
  const states = { pending: gt`Pending review`, delivered: gt`Delivered`, revoked: gt`Revoked` };
  const detail = data?.detail;
  const records = review
    ? data?.records.toSorted((a, b) => Number(b.id === review.id) - Number(a.id === review.id))
    : data?.records;
  return (
    <div className="border-b text-sm">
      <div className="flex items-center gap-2 px-3 py-1">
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
        >{gt`Context inbox`}</Button>
        {data && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void run({ type: "list" })}
          >{gt`Refresh`}</Button>
        )}
        {failed && (
          <span role="alert">{gt`Context unavailable. Reopen the inbox and review again.`}</span>
        )}
      </div>
      {data && (
        <div className="max-h-[48dvh] space-y-3 overflow-auto px-3 pb-3">
          <p className="text-xs text-muted-foreground">{gt`Delivery stays in the graph. No agent will start.`}</p>
          {data.records.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !!watch}
              aria-expanded={compose}
              onClick={() => setCompose(!compose)}
            >
              {compose ? gt`Hide` : gt`New`}
            </Button>
          )}
          {(compose || !data.records.length || watch) && (
            <fieldset disabled={busy} className="min-w-0 space-y-2">
              <Select value={target} onValueChange={(value) => setTarget(value ?? "")}>
                <SelectTrigger size="sm" aria-label={gt`Recipient`}>
                  <SelectValue>
                    {target === "@project"
                      ? title(null)
                      : receiver
                        ? title(receiver)
                        : gt`Recipient`}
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
              <Input
                placeholder={gt`Reason`}
                aria-label={gt`Reason`}
                value={reason}
                maxLength={256}
                onChange={(e) => setReason(e.target.value)}
              />
              <Select
                value={mode}
                onValueChange={(v) => {
                  if (v) setMode(v);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Context`}>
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
              {(mode === "note" || mode === "handoff") && (
                <Textarea
                  aria-label={mode === "note" ? gt`Note` : gt`Objective`}
                  placeholder={mode === "note" ? gt`Note` : gt`Objective`}
                  value={text}
                  maxLength={8192}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
              {mode === "handoff" &&
                (["decisions", "constraints", "findings", "references"] as const).map((k) => (
                  <Textarea
                    key={k}
                    rows={1}
                    aria-label={labels[k]}
                    placeholder={labels[k]}
                    maxLength={4096}
                    value={fields[k]}
                    onChange={(e) => setFields({ ...fields, [k]: e.target.value })}
                  />
                ))}
              {mode === "selection" && (
                <div className="max-h-36 space-y-2 overflow-auto">
                  {data.messages.map((m) => (
                    <label className="flex gap-2 wrap-anywhere" key={m.id}>
                      <Checkbox
                        checked={selected.includes(m.id)}
                        onCheckedChange={(checked) =>
                          setSelected(
                            checked ? [...selected, m.id] : selected.filter((id) => id !== m.id),
                          )
                        }
                      />
                      {m.role} · {m.preview}
                    </label>
                  ))}
                </div>
              )}
              {mode === "artifacts" && (
                <div className="max-h-36 space-y-2 overflow-auto">
                  {data.artifacts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{gt`No completed tool outputs yet.`}</p>
                  ) : (
                    data.artifacts.map((item) => (
                      <label className="flex gap-2 wrap-anywhere" key={item.id}>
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
                        {item.type} · {item.title}
                      </label>
                    ))
                  )}
                </div>
              )}
              {mode === "history" && (
                <p>{gt`Reconstructed from available messages. Attachments are references only.`}</p>
              )}
              {mode === "reply" && (
                <p>{gt`Keep this inbox open to prepare the next reply for review.`}</p>
              )}
              {watch ? (
                <Button size="sm" onClick={() => setWatch(null)}>{gt`Stop watching`}</Button>
              ) : (
                <Button
                  size="sm"
                  disabled={
                    busy || (!receiver && target !== "@project") || !ready || !reason.trim()
                  }
                  onClick={() => {
                    const id = randomUUID();
                    if (content)
                      void run({
                        type: "prepare",
                        id,
                        target: receiver ?? null,
                        reason: reason.trim(),
                        content,
                      });
                    else if (receiver)
                      setWatch({ target: receiver, id, reason: reason.trim(), since: reply });
                  }}
                >
                  {mode === "reply" ? gt`Watch next reply` : gt`Prepare for review`}
                </Button>
              )}
            </fieldset>
          )}
          {records?.map((row) => (
            <div key={row.id} className="space-y-1 border-t pt-2 wrap-anywhere">
              <p className="font-medium">{row.reason}</p>
              <p>
                {title(row.source)} → {title(row.target)}
              </p>
              <p className="text-xs text-muted-foreground">
                {modes[row.kind]} · {states[row.status]} ·{" "}
                {new Date(row.decidedAt ?? row.createdAt).toLocaleString()}
              </p>
              {row.status !== "revoked" && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run({ type: "inspect", id: row.id })}
                  >{gt`Inspect`}</Button>
                  {row.source === threadId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void run({ type: "revoke", id: row.id })}
                    >{gt`Revoke`}</Button>
                  )}
                </div>
              )}
              {detail?.id === row.id && (
                <>
                  <p className="text-xs text-muted-foreground">
                    {provenanceLabels[detail.provenance]} · {gt`Estimated tokens`} ≈{" "}
                    {Math.ceil(detail.payload.length / 4)}
                  </p>
                  {detail.sourceExpired && (
                    <p role="status" className="text-xs text-warning">
                      {gt`Original source records are no longer available; showing captured snapshot.`}
                    </p>
                  )}
                  <pre className="max-h-56 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
                    {detail.payload}
                  </pre>
                  {detail.review && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        if (detail.review)
                          void run({ type: "deliver", id: row.id, review: detail.review });
                      }}
                    >{gt`Confirm delivery`}</Button>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
