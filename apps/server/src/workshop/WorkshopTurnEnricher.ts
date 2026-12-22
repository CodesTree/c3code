import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkshopAgentSummons from "./WorkshopAgentSummons.ts";
import * as WorkshopSessionGraph from "./WorkshopSessionGraph.ts";

export interface WorkshopTurnEnrichInput {
  readonly threadId: ThreadId;
  readonly projectId?: ProjectId | undefined;
  readonly text: string;
  readonly isSlashCommand: boolean;
}

/**
 * Single server-gated Turn enrichment seam collapsing WorkshopSessionGraph handoffs,
 * `&agent` summons, slash-command suppression, and ServerSettings.workshopEnabled checks
 * so core Orchestrator services stay decoupled from Workshop internals.
 */
export class WorkshopTurnEnricher extends Context.Service<
  WorkshopTurnEnricher,
  {
    readonly enrichTurn: (input: WorkshopTurnEnrichInput) => Effect.Effect<string>;
  }
>()("t3/workshop/WorkshopTurnEnricher") {}

export const forProvider = Effect.fn("WorkshopTurnEnricher.forProvider")(function* (
  serviceOption: Option.Option<WorkshopTurnEnricher["Service"]>,
  input: WorkshopTurnEnrichInput,
) {
  if (Option.isNone(serviceOption) || input.isSlashCommand) return "";
  return yield* serviceOption.value
    .enrichTurn(input)
    .pipe(Effect.catchCause(() => Effect.succeed("")));
});

const make = Effect.gen(function* () {
  const serverSettingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const sessionGraphOption = yield* Effect.serviceOption(WorkshopSessionGraph.WorkshopSessionGraph);
  const agentSummonsOption = yield* Effect.serviceOption(WorkshopAgentSummons.WorkshopAgentSummons);

  const enrichTurn = Effect.fn("WorkshopTurnEnricher.enrichTurn")(function* (
    input: WorkshopTurnEnrichInput,
  ) {
    if (input.isSlashCommand) return "";
    if (Option.isSome(serverSettingsOption)) {
      const enabled = yield* serverSettingsOption.value.getSettings.pipe(
        Effect.map((settings) => settings.workshopEnabled),
        Effect.orElseSucceed(() => false),
      );
      if (!enabled) return "";
    }

    const graphContext = Option.isSome(sessionGraphOption)
      ? yield* WorkshopSessionGraph.forProvider(sessionGraphOption.value, input.threadId)
      : "";
    const summonContext = yield* WorkshopAgentSummons.forProvider(agentSummonsOption, {
      threadId: input.threadId,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      text: input.text,
    });

    return [graphContext, summonContext].filter((part) => part !== "").join("\n\n");
  });

  return WorkshopTurnEnricher.of({ enrichTurn });
});

export const layerFromDeps = Layer.effect(WorkshopTurnEnricher, make);

export const layer = layerFromDeps.pipe(
  Layer.provide(Layer.mergeAll(WorkshopSessionGraph.layer, WorkshopAgentSummons.layer)),
);
