import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  WorkshopFactoryAutonomy,
  WorkshopFactoryBudget,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { providersIgnoringCheckedAtAtom } from "../state/server";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";

export interface FactoryProjectOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly label: string;
}

export function FactoryNewRunForm({
  projects,
  busy,
  onCreate,
  onCancel,
}: {
  readonly projects: readonly FactoryProjectOption[];
  readonly busy: boolean;
  readonly onCreate: (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly objective: string;
    readonly providerInstanceId: ProviderInstanceId;
    readonly model: string;
    readonly autonomy: WorkshopFactoryAutonomy;
    readonly budget: WorkshopFactoryBudget;
  }) => void;
  readonly onCancel?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [projectKey, setProjectKey] = useState(projects[0]?.key ?? "");
  const activeProject = projects.find((p) => p.key === projectKey) ?? projects[0] ?? null;
  const environmentId = activeProject?.environmentId ?? ("" as EnvironmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const enabledProviders = providers.filter((p) => p.enabled && p.models.length > 0);

  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const activeProvider =
    enabledProviders.find((p) => p.instanceId === selectedProviderId) ??
    enabledProviders[0] ??
    null;

  const [selectedModel, setSelectedModel] = useState<string>("");
  const activeModel =
    activeProvider?.models.find((m) => m.slug === selectedModel)?.slug ??
    activeProvider?.models[0]?.slug ??
    "";

  const [objective, setObjective] = useState("");
  const [autonomy, setAutonomy] = useState<WorkshopFactoryAutonomy>("balanced");
  const [maxSessions, setMaxSessions] = useState("3");
  const [maxSteps, setMaxSteps] = useState("8");
  const [maxRetries, setMaxRetries] = useState("2");
  const [maxDurationMinutes, setMaxDurationMinutes] = useState("30");

  const autonomyLabels: Record<WorkshopFactoryAutonomy, string> = {
    supervised: gt`Supervised`,
    balanced: gt`Balanced (default)`,
    delegated: gt`Delegated`,
    unattended: gt`Unattended`,
  };

  const clampInt = (raw: string, min: number, max: number, fallback: number) => {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };

  const canSubmit =
    !busy &&
    activeProject !== null &&
    activeProvider !== null &&
    activeModel.length > 0 &&
    objective.trim().length > 0;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium">{gt`Start a factory run`}</h2>
        <p className="text-xs text-muted-foreground">
          {gt`Describe your product objective in one line. The factory starts with a complexity-adapted requirements interview and locks all sessions to your chosen coding engine.`}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="factory-objective" className="text-xs font-medium">
          {gt`Product objective`}
        </label>
        <Textarea
          id="factory-objective"
          rows={3}
          placeholder={gt`Example: Build a social media sentiment analysis application`}
          value={objective}
          onChange={(event) => setObjective(event.target.value)}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">{gt`Project`}</span>
          <Select
            value={activeProject?.key ?? ""}
            onValueChange={(value) => {
              if (value) setProjectKey(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Project`}>
              <SelectValue>{activeProject?.label ?? gt`No project available`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map((project) => (
                <SelectItem key={project.key} value={project.key}>
                  {project.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">{gt`Autonomy level`}</span>
          <Select
            value={autonomy}
            onValueChange={(value) => {
              if (
                value === "supervised" ||
                value === "balanced" ||
                value === "delegated" ||
                value === "unattended"
              ) {
                setAutonomy(value);
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Autonomy level`}>
              <SelectValue>{autonomyLabels[autonomy]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="supervised">{autonomyLabels.supervised}</SelectItem>
              <SelectItem value="balanced">{autonomyLabels.balanced}</SelectItem>
              <SelectItem value="delegated">{autonomyLabels.delegated}</SelectItem>
              <SelectItem value="unattended">{autonomyLabels.unattended}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">{gt`Coding engine (locked)`}</span>
            <Badge variant="outline" size="sm">
              {gt`Same-engine`}
            </Badge>
          </div>
          <Select
            value={activeProvider?.instanceId ?? ""}
            onValueChange={(value) => {
              if (!value) return;
              setSelectedProviderId(value);
              const nextProvider = enabledProviders.find((p) => p.instanceId === value);
              setSelectedModel(nextProvider?.models[0]?.slug ?? "");
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Coding engine`}>
              <SelectValue>
                {activeProvider?.displayName ?? activeProvider?.instanceId ?? gt`No enabled engine`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {enabledProviders.map((provider) => (
                <SelectItem key={provider.instanceId} value={provider.instanceId}>
                  {provider.displayName ?? provider.instanceId}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">{gt`Model`}</span>
          <Select
            value={activeModel}
            onValueChange={(value) => {
              if (value) setSelectedModel(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Model`}>
              <SelectValue>
                {activeProvider?.models.find((m) => m.slug === activeModel)?.name ??
                  (activeModel || gt`No model available`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(activeProvider?.models ?? []).map((model) => (
                <SelectItem key={model.slug} value={model.slug}>
                  {model.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>

      <div className="flex flex-col gap-2 rounded-md border p-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium">{gt`Resource limits`}</span>
          <span className="text-xs text-muted-foreground">
            {gt`Enforced server-side before spawning sessions or retries`}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="factory-max-sessions" className="text-xs text-muted-foreground">
              {gt`Max sessions`}
            </label>
            <Input
              id="factory-max-sessions"
              size="sm"
              type="number"
              min={1}
              max={8}
              value={maxSessions}
              onChange={(event) => setMaxSessions(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="factory-max-steps" className="text-xs text-muted-foreground">
              {gt`Max steps`}
            </label>
            <Input
              id="factory-max-steps"
              size="sm"
              type="number"
              min={1}
              max={20}
              value={maxSteps}
              onChange={(event) => setMaxSteps(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="factory-max-retries" className="text-xs text-muted-foreground">
              {gt`Max retries`}
            </label>
            <Input
              id="factory-max-retries"
              size="sm"
              type="number"
              min={0}
              max={5}
              value={maxRetries}
              onChange={(event) => setMaxRetries(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="factory-max-duration" className="text-xs text-muted-foreground">
              {gt`Max minutes`}
            </label>
            <Input
              id="factory-max-duration"
              size="sm"
              type="number"
              min={5}
              max={240}
              value={maxDurationMinutes}
              onChange={(event) => setMaxDurationMinutes(event.target.value)}
            />
          </div>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {gt`Security controls stay active across every autonomy level: plan approval, isolated branch execution, deterministic verification gates, and local-only commits without auto-pushing or merging.`}
      </p>

      <div className="flex items-center justify-end gap-2">
        {onCancel && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            {gt`Cancel`}
          </Button>
        )}
        <Button
          size="sm"
          disabled={!canSubmit}
          onClick={() => {
            if (!activeProject || !activeProvider || !activeModel) return;
            onCreate({
              environmentId: activeProject.environmentId,
              projectId: activeProject.projectId,
              objective: objective.trim(),
              providerInstanceId: activeProvider.instanceId,
              model: activeModel,
              autonomy,
              budget: {
                maxSessions: clampInt(maxSessions, 1, 8, 3),
                maxSteps: clampInt(maxSteps, 1, 20, 8),
                maxRetries: clampInt(maxRetries, 0, 5, 2),
                maxDurationMinutes: clampInt(maxDurationMinutes, 5, 240, 30),
              },
            });
          }}
        >
          {gt`Begin requirements interview`}
        </Button>
      </div>
    </div>
  );
}
