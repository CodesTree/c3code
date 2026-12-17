import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  WorkshopGlobalAction,
  WorkshopKnowledgeCategory,
  WorkshopResult,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookOpenIcon, ChevronDownIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { randomUUID } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";

export function WorkshopGlobalKnowledge({
  environmentId,
  enabled = true,
  children,
}: {
  environmentId: EnvironmentId | null;
  enabled?: boolean;
  children?: ReactNode;
}) {
  const gt = useGT();
  const allowed = useAtomValue(
    serverEnvironment.workshopTransfer.permissionAtom((environmentId ?? "") as EnvironmentId),
  );
  const send = useAtomCommand(serverEnvironment.workshopTransfer, { reportFailure: false });
  const [data, setData] = useState<WorkshopResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [compose, setCompose] = useState(false);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<WorkshopKnowledgeCategory>("lesson");
  const [content, setContent] = useState("");

  const showKnowledge = enabled && Boolean(environmentId) && allowed;

  const categories: Record<WorkshopKnowledgeCategory, string> = {
    skill: gt`Skill`,
    policy: gt`Policy`,
    profile: gt`Profile`,
    lesson: gt`Lesson`,
  };
  const states = {
    pending: gt`Pending review`,
    approved: gt`Approved`,
    revoked: gt`Revoked`,
  };

  async function run(action: WorkshopGlobalAction) {
    if (!environmentId) return;
    setBusy(true);
    setFailed(false);
    const result = await send({ environmentId, input: { action } });
    setBusy(false);
    if (result._tag === "Failure") {
      setData(null);
      setFailed(true);
      return;
    }
    setData(result.value);
    if (action.type === "globalPrepare" || action.type === "globalInspect") setCompose(false);
    if (action.type === "globalPrepare") {
      setTitle("");
      setContent("");
    }
  }

  const detail = data?.detail;
  const entries = data?.globalKnowledge ?? [];

  return (
    <div className="border-b bg-background/80">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        {children}
        {showKnowledge && (
          <div className="ms-auto flex items-center gap-1.5">
            <Button
              variant={data ? "secondary" : "outline"}
              size="sm"
              disabled={busy}
              aria-expanded={!!data}
              onClick={() => {
                if (data) setData(null);
                else void run({ type: "globalList" });
              }}
            >
              <BookOpenIcon />
              {gt`Global knowledge`}
              <ChevronDownIcon
                className={data ? "rotate-180 transition-transform" : "transition-transform"}
              />
            </Button>
            {data && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Refresh global knowledge`}
                disabled={busy}
                onClick={() => void run({ type: "globalList" })}
              >
                <RefreshCwIcon />
              </Button>
            )}
          </div>
        )}
      </div>
      {showKnowledge && failed && (
        <p role="alert" className="border-t px-3 py-1.5 text-xs text-destructive">
          {gt`Context unavailable. Reopen the inbox and review again.`}
        </p>
      )}
      {showKnowledge && data && (
        <div className="max-h-[40dvh] space-y-3 overflow-auto border-t bg-background px-3 py-3 text-sm">
          <p className="text-xs text-muted-foreground">
            {gt`Approved entries are shared across projects on this host. Do not include confidential project data.`}
          </p>
          {entries.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              aria-expanded={compose}
              onClick={() => setCompose(!compose)}
            >
              {compose ? gt`Hide` : gt`New`}
            </Button>
          )}
          {(compose || entries.length === 0) && (
            <fieldset disabled={busy} className="min-w-0 space-y-2">
              <Input
                placeholder={gt`Title`}
                aria-label={gt`Title`}
                value={title}
                maxLength={160}
                onChange={(e) => setTitle(e.target.value)}
              />
              <Select
                value={category}
                onValueChange={(value) => {
                  if (value) setCategory(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Category`}>
                  <SelectValue>{categories[category]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {(Object.keys(categories) as WorkshopKnowledgeCategory[]).map((key) => (
                    <SelectItem key={key} value={key}>
                      {categories[key]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Textarea
                aria-label={gt`Knowledge entry`}
                placeholder={gt`Knowledge entry`}
                value={content}
                maxLength={8192}
                onChange={(e) => setContent(e.target.value)}
              />
              <Button
                size="sm"
                disabled={busy || !title.trim() || !content.trim()}
                onClick={() =>
                  void run({
                    type: "globalPrepare",
                    id: randomUUID(),
                    title: title.trim(),
                    category,
                    content: content.trim(),
                  })
                }
              >
                {gt`Prepare for review`}
              </Button>
            </fieldset>
          )}
          {entries.map((row) => (
            <div key={row.id} className="space-y-1 border-t pt-2 wrap-anywhere">
              <p className="font-medium">{row.title}</p>
              <p className="text-xs text-muted-foreground">
                {categories[row.category]} · {states[row.status]} ·{" "}
                {new Date(row.decidedAt ?? row.createdAt).toLocaleString()}
              </p>
              {row.status !== "revoked" && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run({ type: "globalInspect", id: row.id })}
                  >
                    {gt`Inspect`}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void run({ type: "globalRevoke", id: row.id })}
                  >
                    {gt`Revoke`}
                  </Button>
                </div>
              )}
              {detail?.id === row.id && (
                <>
                  <p className="text-xs text-muted-foreground">
                    {gt`Estimated tokens`} ≈ {Math.ceil(detail.payload.length / 4)}
                  </p>
                  <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
                    {detail.payload}
                  </pre>
                  {detail.review && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        if (detail.review)
                          void run({ type: "globalApprove", id: row.id, review: detail.review });
                      }}
                    >
                      {gt`Approve global entry`}
                    </Button>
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
