import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  WorkshopAgentImportFile,
  WorkshopAgentImportPreview,
  WorkshopAgentScope,
  WorkshopAgentsAction,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  FolderUpIcon,
  GithubIcon,
  HardDriveIcon,
  UploadIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
import { AgentModelPicker } from "./AgentModelPicker";

type ImportSourceTab = "upload" | "localPath" | "githubUrl";

export function AgentImportDialog({
  open,
  onOpenChange,
  environmentId,
  projectId,
  busy,
  onAgentAction,
  onImported,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly busy: boolean;
  readonly onAgentAction: (action: WorkshopAgentsAction) => Promise<{
    readonly agentId?: string | null;
    readonly importPreview?: WorkshopAgentImportPreview | null;
  } | null>;
  readonly onImported: (agentId: string) => void;
}) {
  const gt = useGT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [sourceTab, setSourceTab] = useState<ImportSourceTab>("upload");
  const [localPath, setLocalPath] = useState("");
  const [githubUrl, setGithubUrl] = useState("");
  const [preview, setPreview] = useState<WorkshopAgentImportPreview | null>(null);
  const [scope, setScope] = useState<WorkshopAgentScope>("project");
  const [providerInstanceId, setProviderInstanceId] = useState<ProviderInstanceId | null>(null);
  const [model, setModel] = useState<string | null>(null);

  function resetDialog() {
    setPreview(null);
    setLocalPath("");
    setGithubUrl("");
    setScope("project");
    setProviderInstanceId(null);
    setModel(null);
  }

  async function handleFileSelection(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files: WorkshopAgentImportFile[] = [];
    for (const file of Array.from(fileList).slice(0, 40)) {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith(".md") && !lower.endsWith(".markdown") && !lower.endsWith(".json")) {
        continue;
      }
      const content = await file.text();
      const relativePath =
        (file as File & { readonly webkitRelativePath?: string }).webkitRelativePath || file.name;
      files.push({ relativePath, content: content.slice(0, 65_536) });
    }
    if (files.length === 0) return;
    const label = files[0]?.relativePath.split("/")[0] || fileList[0]?.name || gt`Imported agent`;
    const result = await onAgentAction({
      type: "previewImport",
      source: { kind: "uploadedFiles", label, files },
    });
    if (result?.importPreview) {
      setPreview(result.importPreview);
    }
  }

  async function handlePreviewLocalPath() {
    if (!localPath.trim()) return;
    const result = await onAgentAction({
      type: "previewImport",
      source: { kind: "localPath", path: localPath.trim() },
    });
    if (result?.importPreview) {
      setPreview(result.importPreview);
    }
  }

  async function handlePreviewGitHub() {
    if (!githubUrl.trim()) return;
    const result = await onAgentAction({
      type: "previewImport",
      source: { kind: "githubUrl", url: githubUrl.trim() },
    });
    if (result?.importPreview) {
      setPreview(result.importPreview);
    }
  }

  async function handleConfirmImport() {
    if (!preview) return;
    const result = await onAgentAction({
      type: "confirmImport",
      scope,
      projectId: scope === "project" ? projectId : null,
      providerInstanceId,
      model,
      preview,
    });
    if (result?.agentId) {
      const importedId = result.agentId;
      resetDialog();
      onOpenChange(false);
      onImported(importedId);
    }
  }

  const enabledActionNames = preview
    ? [
        preview.actions.fileEdits ? gt`File edits` : null,
        preview.actions.shellCommands ? gt`Shell commands` : null,
        preview.actions.webSearch ? gt`Web search` : null,
        preview.actions.browserPreview ? gt`Browser preview` : null,
        preview.actions.gitLocalCommit ? gt`Local git commits` : null,
        preview.actions.subagentSpawn ? gt`Sub-agent spawn` : null,
      ].filter((label): label is string => label !== null)
    : [];

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) resetDialog();
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Import agent`}</DialogTitle>
          <DialogDescription>
            {gt`Import from a C3 export bundle, Hermes-style SOUL.md + skills folder, single Markdown file, or GitHub URL. Every import opens a review preview before saving.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {!preview ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5" role="tablist">
                <Button
                  role="tab"
                  aria-selected={sourceTab === "upload"}
                  size="xs"
                  variant={sourceTab === "upload" ? "secondary" : "outline"}
                  onClick={() => setSourceTab("upload")}
                >
                  <UploadIcon />
                  {gt`Upload file / folder`}
                </Button>
                <Button
                  role="tab"
                  aria-selected={sourceTab === "localPath"}
                  size="xs"
                  variant={sourceTab === "localPath" ? "secondary" : "outline"}
                  onClick={() => setSourceTab("localPath")}
                >
                  <HardDriveIcon />
                  {gt`Local path`}
                </Button>
                <Button
                  role="tab"
                  aria-selected={sourceTab === "githubUrl"}
                  size="xs"
                  variant={sourceTab === "githubUrl" ? "secondary" : "outline"}
                  onClick={() => setSourceTab("githubUrl")}
                >
                  <GithubIcon />
                  {gt`GitHub URL`}
                </Button>
              </div>

              {sourceTab === "upload" && (
                <div className="flex flex-col gap-2 rounded-lg border border-dashed p-4 text-xs">
                  <p className="text-muted-foreground">
                    {gt`Choose a portable .json bundle, single .md agent file, or an entire Hermes agent directory containing SOUL.md and skills/.`}
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.md,.markdown"
                    className="hidden"
                    onChange={(event) => {
                      void handleFileSelection(event.target.files);
                      event.target.value = "";
                    }}
                  />
                  <input
                    ref={folderInputRef}
                    type="file"
                    multiple
                    {...({ webkitdirectory: "" } as Record<string, string>)}
                    className="hidden"
                    onChange={(event) => {
                      void handleFileSelection(event.target.files);
                      event.target.value = "";
                    }}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <UploadIcon />
                      {gt`Choose .json or .md file`}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => folderInputRef.current?.click()}
                    >
                      <FolderUpIcon />
                      {gt`Choose agent folder`}
                    </Button>
                  </div>
                </div>
              )}

              {sourceTab === "localPath" && (
                <div className="flex flex-col gap-2">
                  <label htmlFor="import-local-path" className="text-xs font-medium">
                    {gt`Local file or directory path on host`}
                  </label>
                  <Input
                    id="import-local-path"
                    size="sm"
                    placeholder={gt`/path/to/agent-folder or /path/to/agent.md`}
                    value={localPath}
                    onChange={(event) => setLocalPath(event.target.value)}
                  />
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      disabled={busy || !localPath.trim()}
                      onClick={() => void handlePreviewLocalPath()}
                    >
                      {gt`Preview import`}
                    </Button>
                  </div>
                </div>
              )}

              {sourceTab === "githubUrl" && (
                <div className="flex flex-col gap-2">
                  <label htmlFor="import-github-url" className="text-xs font-medium">
                    {gt`GitHub file, folder, or repository URL`}
                  </label>
                  <Input
                    id="import-github-url"
                    size="sm"
                    placeholder={gt`https://github.com/owner/repo/tree/main/agents/reviewer`}
                    value={githubUrl}
                    onChange={(event) => setGithubUrl(event.target.value)}
                  />
                  <p className="text-2xs text-muted-foreground">
                    {gt`Only HTTPS GitHub URLs (github.com, raw.githubusercontent.com) are permitted. Content is inspected in preview before anything is saved.`}
                  </p>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      disabled={busy || !githubUrl.trim()}
                      onClick={() => void handlePreviewGitHub()}
                    >
                      {gt`Fetch & preview`}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                <span className="truncate font-mono text-2xs">{preview.sourceSummary}</span>
                <Button size="xs" variant="ghost" onClick={() => setPreview(null)}>
                  {gt`Change source`}
                </Button>
              </div>

              {(preview.securityFindings?.length ?? 0) > 0 && (
                <div className="flex flex-col gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2 font-medium text-destructive-foreground">
                    <span className="flex items-center gap-1.5">
                      <AlertTriangleIcon className="size-3.5" />
                      <span>{gt`Security scan findings`}</span>
                    </span>
                    <Badge size="sm" variant="error">
                      {preview.securityFindings?.length ?? 0}
                    </Badge>
                  </div>
                  <div className="flex flex-col gap-1">
                    {preview.securityFindings?.map((finding) => (
                      <div
                        key={`${finding.severity}:${finding.file}:${finding.message}`}
                        className="flex flex-wrap items-center gap-1.5 text-2xs"
                      >
                        <Badge
                          size="sm"
                          variant={
                            finding.severity === "high"
                              ? "error"
                              : finding.severity === "medium"
                                ? "warning"
                                : "secondary"
                          }
                        >
                          {finding.severity}
                        </Badge>
                        <span className="font-mono text-muted-foreground">{finding.file}</span>
                        <span>{finding.message}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {preview.warnings.length > 0 && (
                <div className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-warning-foreground">
                    <AlertTriangleIcon className="size-3.5" />
                    <span>{gt`Review before saving`}</span>
                  </div>
                  {preview.warnings.map((warning) => (
                    <p key={warning} className="text-2xs text-muted-foreground">
                      {warning}
                    </p>
                  ))}
                </div>
              )}

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="import-preview-name" className="text-xs font-medium">
                    {gt`Name`}
                  </label>
                  <Input
                    id="import-preview-name"
                    size="sm"
                    value={preview.name}
                    onChange={(event) => setPreview({ ...preview, name: event.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="import-preview-scope" className="text-xs font-medium">
                    {gt`Scope`}
                  </label>
                  <Select
                    value={scope}
                    onValueChange={(value) => {
                      if (value === "user" || value === "project") setScope(value);
                    }}
                  >
                    <SelectTrigger id="import-preview-scope" size="sm">
                      <SelectValue>
                        {scope === "project" ? gt`Project-specific` : gt`User-wide`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="project">{gt`Project-specific`}</SelectItem>
                      <SelectItem value="user">{gt`User-wide`}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="import-preview-role" className="text-xs font-medium">
                  {gt`Role description`}
                </label>
                <Input
                  id="import-preview-role"
                  size="sm"
                  value={preview.roleDescription}
                  onChange={(event) =>
                    setPreview({ ...preview, roleDescription: event.target.value })
                  }
                />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium">{gt`Assign C3 Code AI model`}</span>
                <AgentModelPicker
                  environmentId={environmentId}
                  providerInstanceId={providerInstanceId}
                  model={model}
                  disabled={busy}
                  onChange={(next) => {
                    setProviderInstanceId(next.providerInstanceId);
                    setModel(next.model);
                  }}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="import-preview-soul" className="text-xs font-medium">
                  {gt`${{ file: "SOUL.md" }} preview`}
                </label>
                <Textarea
                  id="import-preview-soul"
                  rows={5}
                  value={preview.soulMarkdown}
                  onChange={(event) => setPreview({ ...preview, soulMarkdown: event.target.value })}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium">
                  {gt`Requested actions (${{ count: enabledActionNames.length }})`}
                </span>
                <div className="flex flex-wrap gap-1">
                  {enabledActionNames.length === 0 ? (
                    <span className="text-2xs text-muted-foreground">{gt`None`}</span>
                  ) : (
                    enabledActionNames.map((label) => (
                      <Badge key={label} size="sm" variant="secondary">
                        {label}
                      </Badge>
                    ))
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium">
                  {gt`Imported skills (${{ count: preview.skills.length }})`}
                </span>
                {preview.skills.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">{gt`No SKILL.md files included.`}</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {preview.skills.map((skill) => (
                      <div
                        key={skill.slug}
                        className="rounded-md border bg-card/50 px-2.5 py-1.5 text-xs"
                      >
                        <div className="font-medium">
                          {skill.name}{" "}
                          <span className="font-mono text-2xs text-muted-foreground">
                            ({skill.slug})
                          </span>
                        </div>
                        {skill.description && (
                          <p className="text-2xs text-muted-foreground">{skill.description}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogPanel>

        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              resetDialog();
              onOpenChange(false);
            }}
          >
            {gt`Cancel`}
          </Button>
          {preview && (
            <Button
              size="sm"
              disabled={busy || !preview.name.trim()}
              onClick={() => void handleConfirmImport()}
            >
              {gt`Save imported agent`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
