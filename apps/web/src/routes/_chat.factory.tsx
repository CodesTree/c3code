import { createFileRoute, Navigate } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { useClientSettings, useClientSettingsHydrationStatus } from "../hooks/useSettings";

const Factory = lazy(() => import("../components/FactoryPage"));

function FactoryRoute() {
  const status = useClientSettingsHydrationStatus();
  const enabled = useClientSettings(
    (settings) =>
      settings.labsWarningAccepted && settings.workshopEnabled && settings.workshopFactoryEnabled,
  );
  if (status === "pending") return null;
  if (!enabled) return <Navigate to="/" replace />;
  return (
    <Suspense fallback={null}>
      <Factory />
    </Suspense>
  );
}

export const Route = createFileRoute("/_chat/factory")({ component: FactoryRoute });
