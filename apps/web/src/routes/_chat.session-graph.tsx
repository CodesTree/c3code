import { createFileRoute, Navigate } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { useClientSettings, useClientSettingsHydrationStatus } from "../hooks/useSettings";

const SessionGraph = lazy(() => import("../components/SessionGraphPage"));

function GraphRoute() {
  const status = useClientSettingsHydrationStatus();
  const enabled = useClientSettings(
    (settings) =>
      settings.labsWarningAccepted && settings.workshopEnabled && settings.sessionGraphEnabled,
  );
  if (status === "pending") return null;
  if (!enabled) return <Navigate to="/" replace />;
  return (
    <Suspense fallback={null}>
      <SessionGraph />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/session-graph")({ component: GraphRoute });
