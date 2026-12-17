import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function AgentModelPicker({
  environmentId,
  providerInstanceId,
  model,
  disabled = false,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly disabled?: boolean;
  readonly onChange: (next: {
    readonly providerInstanceId: ProviderInstanceId | null;
    readonly model: string | null;
  }) => void;
}) {
  const gt = useGT();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const enabledProviders = providers.filter((provider) => provider.enabled);
  const selectedProvider =
    enabledProviders.find((provider) => provider.instanceId === providerInstanceId) ?? null;

  const isUnassigned = providerInstanceId === null || model === null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {isUnassigned && (
        <Badge size="sm" variant="warning">
          {gt`Model required`}
        </Badge>
      )}
      <div className="w-36">
        <Select
          disabled={disabled || enabledProviders.length === 0}
          value={providerInstanceId ?? ""}
          onValueChange={(value) => {
            if (!value) {
              onChange({ providerInstanceId: null, model: null });
              return;
            }
            const nextProvider = enabledProviders.find(
              (candidate) => candidate.instanceId === value,
            );
            if (!nextProvider) return;
            const firstModel = nextProvider.models[0]?.slug ?? null;
            onChange({
              providerInstanceId: nextProvider.instanceId,
              model: firstModel,
            });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Provider`}>
            <SelectValue>
              {selectedProvider
                ? selectedProvider.instanceId
                : enabledProviders.length === 0
                  ? gt`No provider`
                  : gt`Pick provider`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {enabledProviders.map((provider) => (
              <SelectItem key={provider.instanceId} value={provider.instanceId}>
                {provider.instanceId}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="w-40">
        <Select
          disabled={disabled || !selectedProvider || selectedProvider.models.length === 0}
          value={model ?? ""}
          onValueChange={(value) => {
            if (!selectedProvider || !value) return;
            onChange({
              providerInstanceId: selectedProvider.instanceId,
              model: value,
            });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Model`}>
            <SelectValue>{model ?? gt`Pick model`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(selectedProvider?.models ?? []).map((candidate) => (
              <SelectItem key={candidate.slug} value={candidate.slug}>
                {candidate.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}
