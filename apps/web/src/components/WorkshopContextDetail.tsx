import type { WorkshopResult } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "./ui/button";
import {
  formatParsedPayloadForCopy,
  parseWorkshopPayload,
  type ParsedHandoffField,
} from "./workshopInboxFormat";

type WorkshopDetail = NonNullable<WorkshopResult["detail"]>;
type WorkshopRecord = WorkshopResult["records"][number];

export function WorkshopContextDetail({
  detail,
  record,
  sourceTitle,
  targetTitle,
  modeLabel,
  busy,
  inline,
  canDiscard,
  onConfirm,
  onDiscard,
  onClose,
}: {
  detail: WorkshopDetail;
  record: WorkshopRecord;
  sourceTitle: string;
  targetTitle: string;
  modeLabel: string;
  busy: boolean;
  inline: boolean;
  canDiscard: boolean;
  onConfirm: (id: string, review: NonNullable<WorkshopDetail["review"]>) => void;
  onDiscard: (id: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const [showRawPayload, setShowRawPayload] = useState(false);
  const [showAllMessages, setShowAllMessages] = useState(false);
  const [copied, setCopied] = useState(false);

  const parsedDetail = parseWorkshopPayload(detail.payload, record.kind);
  const estimatedTokens = Math.max(1, Math.ceil(detail.payload.length / 4));

  const provenanceLabels = {
    original: gt`Original tool artifact`,
    reconstructed: gt`Session snapshot`,
    summary: gt`Written summary`,
  };
  const handoffLabels: Record<ParsedHandoffField["key"], string> = {
    objective: gt`Objective`,
    decisions: gt`Decisions`,
    constraints: gt`Constraints`,
    findings: gt`Findings`,
    references: gt`References`,
  };

  const roleBadge = (role: string) =>
    role === "user"
      ? { label: gt`You`, className: "bg-primary/10 text-primary" }
      : role === "assistant"
        ? { label: gt`Assistant`, className: "bg-muted text-foreground" }
        : { label: role, className: "bg-muted text-muted-foreground" };

  function handleCopy() {
    const text = formatParsedPayloadForCopy(parsedDetail);
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <div
      className={
        inline
          ? "mt-2 space-y-2.5 border-t pt-2.5"
          : "space-y-2.5 rounded-lg border border-primary/30 bg-primary/5 p-3"
      }
    >
      {!inline && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`rounded px-1.5 py-0.5 text-2xs font-medium ${
                  detail.review ? "bg-warning/15 text-warning" : "bg-success/15 text-success"
                }`}
              >
                {detail.review ? gt`Ready to share` : gt`Shared snapshot`}
              </span>
              <span className="text-xs font-medium">{record.reason}</span>
            </div>
            <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{sourceTitle}</span>
              <ArrowRightIcon className="size-3 shrink-0" />
              <span className="font-medium text-foreground">{targetTitle}</span>
            </p>
          </div>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Close`}
            disabled={busy}
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
            {modeLabel}
          </span>
          <span>·</span>
          <span>{provenanceLabels[detail.provenance]}</span>
          <span>·</span>
          <span className="tabular-nums">
            ~{estimatedTokens} {gt`tokens`}
          </span>
        </div>
        <Button size="xs" variant="ghost" onClick={handleCopy}>
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? gt`Copied` : gt`Copy`}
        </Button>
      </div>

      {detail.sourceExpired && (
        <p role="status" className="rounded bg-warning/10 px-2 py-1 text-xs text-warning">
          {gt`Original source records are no longer available; showing captured snapshot.`}
        </p>
      )}

      <div className="space-y-2 rounded-md border bg-muted/20 p-2.5 text-xs">
        {parsedDetail.kind === "note" && (
          <p className="whitespace-pre-wrap wrap-anywhere text-foreground">{parsedDetail.text}</p>
        )}

        {parsedDetail.kind === "handoff" && (
          <div className="space-y-2">
            {parsedDetail.fields.map((field) => (
              <div key={field.key} className="space-y-0.5">
                <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                  {handoffLabels[field.key]}
                </p>
                <p className="whitespace-pre-wrap wrap-anywhere text-foreground">{field.value}</p>
              </div>
            ))}
          </div>
        )}

        {parsedDetail.kind === "messages" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-2xs text-muted-foreground">
              <span>
                {parsedDetail.messages.length === 1
                  ? gt`1 message captured`
                  : gt`${parsedDetail.messages.length} messages captured`}
              </span>
              {parsedDetail.messages.length > 4 && (
                <button
                  type="button"
                  className="cursor-pointer font-medium text-primary hover:underline"
                  onClick={() => setShowAllMessages((prev) => !prev)}
                >
                  {showAllMessages
                    ? gt`Show summary`
                    : gt`Show all ${parsedDetail.messages.length} messages`}
                </button>
              )}
            </div>
            <div className="max-h-56 space-y-1.5 overflow-auto">
              {(showAllMessages
                ? parsedDetail.messages
                : parsedDetail.messages.length > 4
                  ? [parsedDetail.messages[0]!, ...parsedDetail.messages.slice(-3)]
                  : parsedDetail.messages
              ).map((message) => {
                const badge = roleBadge(message.role);
                return (
                  <div
                    key={message.id}
                    className="space-y-1 rounded border bg-background/90 px-2.5 py-2 wrap-anywhere"
                  >
                    <span
                      className={`inline-block rounded px-1.5 py-0.5 text-2xs font-medium ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                    <p className="whitespace-pre-wrap text-foreground">{message.text}</p>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {parsedDetail.kind === "artifacts" && (
          <div className="max-h-56 space-y-1.5 overflow-auto">
            {parsedDetail.artifacts.map((artifact) => (
              <div
                key={artifact.id}
                className="space-y-1 rounded border bg-background/90 px-2.5 py-2 wrap-anywhere"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                    {artifact.type}
                  </span>
                  <span className="font-medium text-foreground">{artifact.title}</span>
                  {artifact.exitCode !== null && (
                    <span
                      className={`rounded px-1.5 py-0.5 text-2xs font-medium tabular-nums ${
                        artifact.exitCode === 0
                          ? "bg-success/10 text-success"
                          : "bg-destructive/10 text-destructive"
                      }`}
                    >
                      {gt`exit`} {artifact.exitCode}
                    </span>
                  )}
                </div>
                {artifact.snippet && (
                  <p className="line-clamp-4 font-mono text-2xs text-muted-foreground">
                    {artifact.snippet}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}

        {parsedDetail.kind === "raw" && (
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap text-xs">
            {parsedDetail.text}
          </pre>
        )}

        <div className="border-t pt-1.5">
          <button
            type="button"
            aria-expanded={showRawPayload}
            className="flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
            onClick={() => setShowRawPayload((prev) => !prev)}
          >
            {showRawPayload ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronRightIcon className="size-3" />
            )}
            {gt`Raw snapshot JSON`}
          </button>
          {showRawPayload && (
            <pre className="mt-1.5 max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-2xs whitespace-pre-wrap">
              {detail.payload}
            </pre>
          )}
        </div>
      </div>

      {detail.review && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              if (detail.review) onConfirm(record.id, detail.review);
            }}
          >
            {gt`Confirm & share`}
          </Button>
          {canDiscard && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDiscard(record.id)}>
              {gt`Discard`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
