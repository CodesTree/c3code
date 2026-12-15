import { randomUUID } from "../lib/utils";
import { useAtomValue } from "@effect/atom-react";
import type { WorkshopRequest, WorkshopResult } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";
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
}: {
  thread: ThreadShell;
  threads: readonly ThreadShell[];
}) {
  const gt = useGT();
  const { environmentId, projectId, id: threadId } = thread;
  const allowed = useAtomValue(serverEnvironment.workshopTransfer.permissionAtom(environmentId));
  const send = useAtomCommand(serverEnvironment.workshopTransfer, { reportFailure: false });
  const [data, setData] = useState<WorkshopResult | null>(null);
  const [busy, setBusy] = useState(false);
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
  async function run(action: WorkshopRequest["action"]) {
    setBusy(true);
    setFailed(false);
    const result = await send({ environmentId, input: { projectId, threadId, action } });
    setBusy(false);
    if (result._tag === "Failure") {
      setData(null);
      setFailed(true);
      return;
    }
    setData(result.value);
    if (action.type === "prepare") {
      setText("");
      setReason("");
    }
  }
  if (!allowed) return null;
  const states = { pending: gt`Pending review`, delivered: gt`Delivered`, revoked: gt`Revoked` };
  const detail = data?.detail;
  return (
    <div className="border-b text-sm">
      <div className="flex items-center gap-2 px-3 py-1">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => (data ? setData(null) : void run({ type: "list" }))}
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
          <Select value={target} onValueChange={(value) => setTarget(value ?? "")}>
            <SelectTrigger size="sm" aria-label={gt`Recipient`}>
              <SelectValue>
                {target === "@project" ? title(null) : receiver ? title(receiver) : gt`Recipient`}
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
          <Textarea
            placeholder={gt`Note`}
            aria-label={gt`Note`}
            value={text}
            maxLength={8192}
            onChange={(e) => setText(e.target.value)}
          />
          <Button
            size="sm"
            disabled={
              busy || (!receiver && target !== "@project") || !text.trim() || !reason.trim()
            }
            onClick={() =>
              void run({
                type: "prepare",
                id: randomUUID(),
                target: receiver ?? null,
                reason: reason.trim(),
                content: { kind: "note", text: text.trim() },
              })
            }
          >{gt`Prepare for review`}</Button>
          {data.records.map((row) => (
            <div key={row.id} className="space-y-1 border-t pt-2 wrap-anywhere">
              <p className="font-medium">{row.reason}</p>
              <p>
                {title(row.source)} → {title(row.target)}
              </p>
              <p className="text-xs text-muted-foreground">
                {states[row.status]} · {new Date(row.decidedAt ?? row.createdAt).toLocaleString()}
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
                  <pre className="max-h-56 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
                    {detail.payload}
                  </pre>
                  <p className="text-xs">
                    {gt`Estimated tokens`} ≈ {Math.ceil(detail.payload.length / 4)}
                  </p>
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
