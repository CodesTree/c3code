import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  WorkshopAgentsAction,
  WorkshopFactoryV2Action,
  WorkshopFactoryV2State,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, NetworkIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "~/env";
import {
  LAST_USED_PROJECT_STORAGE_KEY,
  lastUsedProjectKeySchema,
  writeLastUsedProjectKey,
} from "../hooks/useHandleNewThread";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useClientSettings } from "../hooks/useSettings";
import { useProjects } from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { FactoryAgentsTab } from "./factory/FactoryAgentsTab";
import { FactoryDashboardTab } from "./factory/FactoryDashboardTab";
import { FactoryGroupChatTab } from "./factory/FactoryGroupChatTab";
import {
  extractWorkshopFailureReason,
  hasActiveFactoryExecution,
  reconcileAgentMutationIntoState,
  resolveFactoryProjectOption,
} from "./factory/workshopStore";
import { graphKey } from "./sessionGraph";
import { Button } from "./ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { SidebarInset, SidebarTrigger } from "./ui/sidebar";
import WorkflowThreadPane from "./workflows/WorkflowThreadPane";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

type FactoryTab = "dashboard" | "group_chat" | "agents";

const FACTORY_PROJECT_STORAGE_KEY = "t3code:workshop:selectedProjectKey";

function readStoredProjectKey(): string {
  try {
    return window.sessionStorage.getItem(FACTORY_PROJECT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredProjectKey(key: string) {
  try {
    window.sessionStorage.setItem(FACTORY_PROJECT_STORAGE_KEY, key);
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

export default function FactoryPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const connectedIds = useConnectedEnvironmentIds();
  const connected = new Set(connectedIds);
  const projectList = useProjects().filter((project) => connected.has(project.environmentId));
  const clientSessionGraphEnabled = useClientSettings(
    (settings) =>
      settings.labsWarningAccepted && settings.workshopEnabled && settings.sessionGraphEnabled,
  );
  const labsWarningAccepted = useClientSettings((settings) => settings.labsWarningAccepted);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const sidebarProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const [lastUsedProjectKey] = useLocalStorage(
    LAST_USED_PROJECT_STORAGE_KEY,
    null,
    lastUsedProjectKeySchema,
  );
  const [storedFactoryProjectKey, setStoredFactoryProjectKey] = useState(readStoredProjectKey);

  const projectOptions = projectList.map((project) => ({
    key: graphKey(project.environmentId, project.id),
    scopedKey: scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
    logicalProjectKey: deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings),
    environmentId: project.environmentId,
    projectId: project.id,
    label: connected.size > 1 ? `${project.title} · ${project.environmentId}` : project.title,
  }));

  const activeProject = resolveFactoryProjectOption({
    options: projectOptions,
    lastUsedProjectKey,
    sidebarProjectScopeKeys,
    storedFactoryProjectKey,
  });
  const activeEnvId: EnvironmentId = activeProject?.environmentId ?? ("" as EnvironmentId);
  const activeProjectId: ProjectId | null = activeProject?.projectId ?? null;
  const projectReloadKey = activeProject ? activeProject.key : "";

  const [tab, setTab] = useState<FactoryTab>("group_chat");
  const [loadedState, setLoadedState] = useState<{
    readonly projectKey: string;
    readonly data: WorkshopFactoryV2State;
  } | null>(null);
  const [inspectTarget, setInspectTarget] = useState<{
    readonly projectKey: string;
    readonly threadId: ThreadId;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{
    readonly projectKey: string;
    readonly reason: string;
    readonly message: string;
  } | null>(null);

  const state = loadedState?.projectKey === projectReloadKey ? loadedState.data : null;
  const visibleErrorBanner = errorBanner?.projectKey === projectReloadKey ? errorBanner : null;
  const inspectThreadId =
    inspectTarget?.projectKey === projectReloadKey ? inspectTarget.threadId : null;
  const handleInspectThread = (threadId: ThreadId | null) => {
    setInspectTarget(threadId ? { projectKey: projectReloadKey, threadId } : null);
  };

  const allowed = useAtomValue(serverEnvironment.workshopFactory.permissionAtom(activeEnvId));
  const activeServerSettings = useAtomValue(serverEnvironment.settingsValueAtom(activeEnvId));
  const sessionGraphEnabled = activeServerSettings
    ? labsWarningAccepted &&
      activeServerSettings.workshopEnabled &&
      activeServerSettings.sessionGraphEnabled
    : clientSessionGraphEnabled;
  const sendFactory = useAtomCommand(serverEnvironment.workshopFactory, { reportFailure: false });
  const sendAgents = useAtomCommand(serverEnvironment.workshopAgents, { reportFailure: false });

  function errorLabel(reason: string): string {
    switch (reason) {
      case "agentModelUnassigned":
        return gt`Assign a provider and model to the agent before starting.`;
      case "providerUnavailable":
        return gt`The agent's predefined provider or model is unavailable. No fallback was applied.`;
      case "foremanCannotCode":
        return gt`The Foreman is a pure orchestrator and cannot run direct coding sessions.`;
      case "pausedByGate":
        return gt`Execution is paused by an open Dashboard Inbox gate. Approve or resolve it first.`;
      case "budgetExceeded":
        return gt`Spend cap reached. Review the Dashboard Inbox gate to adjust limits or resume.`;
      case "loopLimitExceeded":
        return gt`Agent turn limit reached. Review progress in the Dashboard Inbox to resume.`;
      case "gitError":
        return gt`Local commit requires an isolated Git worktree branch with uncommitted changes.`;
      case "denied":
        return gt`Host authorization is required for Software Factory operations.`;
      case "cannotDeleteStarter":
        return gt`Starter agents cannot be deleted, but you can edit, deactivate, or clone them.`;
      case "importBlocked":
        return gt`Import source blocked: only HTTPS GitHub URLs and bounded local files are allowed.`;
      case "importFailed":
        return gt`Could not parse an agent profile from that source. Check SOUL.md or bundle format.`;
      case "roomNotFound":
        return gt`That group chat no longer exists.`;
      case "roomBusy":
        return gt`Wait for the active group discussion to finish or stop it first.`;
      case "invalidRoomMembers":
        return gt`A group chat must include between 2 and 6 active agents.`;
      case "invalidState":
        return gt`That workflow or room is not in a valid state for this action.`;
      default:
        return gt`Factory operation failed (${{ reason }}).`;
    }
  }

  async function fetchProjectState(environmentId: EnvironmentId, projectId: ProjectId) {
    const result = await sendFactory({
      environmentId,
      input: { action: { type: "getState", projectId } },
    });
    if (result._tag === "Success") {
      return { ok: true as const, state: result.value.state };
    }
    const reason = extractWorkshopFailureReason(result.cause);
    return {
      ok: false as const,
      reason,
      error: errorLabel(reason),
    };
  }

  async function refreshProjectState(
    projectKey: string,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    options?: { readonly preserveError?: boolean },
  ) {
    const next = await fetchProjectState(environmentId, projectId);
    if (next.ok) {
      setLoadedState({ projectKey, data: next.state });
      if (!options?.preserveError) {
        setErrorBanner(null);
      }
      return true;
    }
    setErrorBanner({ projectKey, reason: next.reason, message: next.error });
    return false;
  }

  const loadActiveProject = useEffectEvent(() =>
    activeProject
      ? fetchProjectState(activeProject.environmentId, activeProject.projectId)
      : Promise.resolve(null),
  );

  const hasActiveRun = hasActiveFactoryExecution(state);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Chained poll while a group chat discussion or workflow pipeline is actively running so slow remote responses never overlap.
  useEffect(() => {
    if (!projectReloadKey || !hasActiveRun) return;
    let active = true;
    let timerId: number | null = null;
    const schedule = () => {
      timerId = window.setTimeout(() => {
        void loadActiveProject().then((next) => {
          if (!active) return;
          if (next && next.ok) {
            setLoadedState({ projectKey: projectReloadKey, data: next.state });
          }
          schedule();
        });
      }, 1500);
    };
    schedule();
    return () => {
      active = false;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [projectReloadKey, hasActiveRun]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the active project's Factory V2 state from the host server when switching projects.
  useEffect(() => {
    if (!projectReloadKey) return;
    let active = true;
    void loadActiveProject().then((next) => {
      if (!active || !next) return;
      if (next.ok) {
        setLoadedState({ projectKey: projectReloadKey, data: next.state });
        setErrorBanner(null);
      } else {
        setErrorBanner({ projectKey: projectReloadKey, reason: next.reason, message: next.error });
      }
    });
    return () => {
      active = false;
    };
  }, [projectReloadKey]);

  async function handleFactoryAction(action: WorkshopFactoryV2Action): Promise<boolean> {
    if (!activeProject) return false;
    const targetProjectKey = activeProject.key;
    setBusy(true);
    setErrorBanner(null);
    const result = await sendFactory({
      environmentId: activeProject.environmentId,
      input: { action },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setLoadedState({ projectKey: targetProjectKey, data: result.value.state });
      return true;
    }
    const reason = extractWorkshopFailureReason(result.cause);
    setErrorBanner({ projectKey: targetProjectKey, reason, message: errorLabel(reason) });
    // Keep the action's error visible while refreshing state so it does not flash and disappear.
    await refreshProjectState(
      targetProjectKey,
      activeProject.environmentId,
      activeProject.projectId,
      { preserveError: true },
    );
    return false;
  }

  async function handleAgentAction(action: WorkshopAgentsAction) {
    if (!activeProject) return null;
    const targetProjectKey = activeProject.key;
    setBusy(true);
    setErrorBanner(null);
    const result = await sendAgents({
      environmentId: activeProject.environmentId,
      input: { action },
    });
    setBusy(false);
    if (result._tag === "Success") {
      const reconciled = reconcileAgentMutationIntoState(state, action, {
        agents: result.value.agents,
        agent: result.value.agent,
      });
      if (reconciled.state !== state && reconciled.state !== null) {
        setLoadedState({ projectKey: targetProjectKey, data: reconciled.state });
      }
      if (reconciled.needsFullRefresh) {
        await refreshProjectState(
          targetProjectKey,
          activeProject.environmentId,
          activeProject.projectId,
        );
      }
      return {
        agent: result.value.agent,
        skill: result.value.skill,
        tuningThreadId: result.value.tuningThreadId,
        directThreadId: result.value.directThreadId,
        importPreview: result.value.importPreview,
        exportedBundle: result.value.exportedBundle,
      };
    }
    const reason = extractWorkshopFailureReason(result.cause);
    setErrorBanner({ projectKey: targetProjectKey, reason, message: errorLabel(reason) });
    return null;
  }

  function handleOpenNativeThread(threadId: ThreadId) {
    if (!activeProject) return;
    const ref = scopeThreadRef(activeProject.environmentId, threadId);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(ref),
    });
  }

  const openGateCount =
    state?.inbox.filter(
      (item) =>
        (item.kind === "pause_gate" || item.kind === "learning_proposal") && item.status === "open",
    ).length ?? 0;

  const inspectRef =
    activeProject && inspectThreadId
      ? scopeThreadRef(activeProject.environmentId, inspectThreadId)
      : null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">{gt`Software factory`}</h1>
        {activeProject && (
          <div className="w-52">
            <Select
              value={activeProject.key}
              onValueChange={(value) => {
                if (!value) return;
                const chosen = projectOptions.find((option) => option.key === value);
                if (!chosen) return;
                setStoredFactoryProjectKey(chosen.key);
                writeStoredProjectKey(chosen.key);
                writeLastUsedProjectKey(scopeProjectRef(chosen.environmentId, chosen.projectId));
                setInspectTarget(null);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Project`}>
                <SelectValue>{activeProject.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projectOptions.map((option) => (
                  <SelectItem key={option.key} value={option.key}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {sessionGraphEnabled && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void navigate({ to: "/session-graph" })}
            >
              <NetworkIcon />
              {gt`Session graph`}
            </Button>
          )}
        </div>
      </WorkspacePageHeader>

      {!activeProject || !activeProjectId ? (
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
          {gt`Open or connect a project to use Software Factory.`}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-1 border-b px-4 py-1.5" role="tablist">
            <Button
              role="tab"
              aria-selected={tab === "dashboard"}
              size="xs"
              variant={tab === "dashboard" ? "secondary" : "ghost"}
              onClick={() => setTab("dashboard")}
            >
              {openGateCount > 0 ? gt`Dashboard (${{ count: openGateCount }})` : gt`Dashboard`}
            </Button>
            <Button
              role="tab"
              aria-selected={tab === "group_chat"}
              size="xs"
              variant={tab === "group_chat" ? "secondary" : "ghost"}
              onClick={() => setTab("group_chat")}
            >
              {gt`Group Chat`}
            </Button>
            <Button
              role="tab"
              aria-selected={tab === "agents"}
              size="xs"
              variant={tab === "agents" ? "secondary" : "ghost"}
              onClick={() => setTab("agents")}
            >
              {gt`Agents`}
            </Button>
          </div>

          {visibleErrorBanner && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 border-b bg-destructive/10 px-4 py-2 text-xs text-destructive-foreground"
            >
              <span className="min-w-0 flex-1">{visibleErrorBanner.message}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {(visibleErrorBanner.reason === "pausedByGate" ||
                  visibleErrorBanner.reason === "budgetExceeded" ||
                  visibleErrorBanner.reason === "loopLimitExceeded") &&
                  tab !== "dashboard" && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setTab("dashboard");
                      }}
                    >
                      {gt`Open Dashboard`}
                    </Button>
                  )}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Dismiss error`}
                  onClick={() => setErrorBanner(null)}
                >
                  <XIcon />
                </Button>
              </div>
            </div>
          )}

          {!allowed && (
            <div className="border-b bg-warning/10 px-4 py-2 text-xs text-warning-foreground">
              {gt`Read-only session: host authorization is required to run Factory agents.`}
            </div>
          )}

          <div className="flex min-h-0 flex-1">
            <div
              className={
                inspectRef
                  ? "hidden min-w-0 flex-1 flex-col 2xl:flex"
                  : "flex min-w-0 flex-1 flex-col"
              }
            >
              {!state ? (
                <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                  {gt`Loading project workspace...`}
                </div>
              ) : tab === "dashboard" ? (
                <FactoryDashboardTab
                  key={activeProject.key}
                  projectId={activeProjectId}
                  state={state}
                  busy={busy || !allowed}
                  onFactoryAction={handleFactoryAction}
                  onInspectThread={handleInspectThread}
                  onOpenNativeThread={handleOpenNativeThread}
                />
              ) : tab === "group_chat" ? (
                <FactoryGroupChatTab
                  key={activeProject.key}
                  environmentId={activeProject.environmentId}
                  projectId={activeProjectId}
                  state={state}
                  busy={busy || !allowed}
                  onFactoryAction={handleFactoryAction}
                  onAgentAction={handleAgentAction}
                  onInspectThread={handleInspectThread}
                />
              ) : (
                <FactoryAgentsTab
                  key={activeProject.key}
                  environmentId={activeProject.environmentId}
                  projectId={activeProjectId}
                  agents={state.availableAgents}
                  busy={busy || !allowed}
                  onAgentAction={handleAgentAction}
                  onInspectThread={handleInspectThread}
                  onOpenNativeThread={handleOpenNativeThread}
                />
              )}
            </div>

            {inspectRef && (
              <section className="flex min-w-0 flex-1 flex-col border-l">
                <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Close session preview`}
                    onClick={() => setInspectTarget(null)}
                  >
                    <XIcon />
                  </Button>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">
                    {gt`Session preview`}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => handleOpenNativeThread(inspectRef.threadId)}
                  >
                    {gt`Open thread`}
                    <ArrowUpRightIcon />
                  </Button>
                </div>
                <WorkflowThreadPane
                  key={inspectRef.threadId}
                  viaEnvironmentId={inspectRef.environmentId}
                  threadRef={inspectRef}
                />
              </section>
            )}
          </div>
        </div>
      )}
    </SidebarInset>
  );
}
