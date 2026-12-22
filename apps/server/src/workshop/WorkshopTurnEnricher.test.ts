import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkshopAgentSummons from "./WorkshopAgentSummons.ts";
import * as WorkshopSessionGraph from "./WorkshopSessionGraph.ts";
import * as WorkshopTurnEnricher from "./WorkshopTurnEnricher.ts";

function makeEnricherLayer(workshopEnabled: boolean) {
  const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      workshopEnabled,
    }),
  } as unknown as ServerSettings.ServerSettingsService["Service"]);

  const graphLayer = Layer.succeed(WorkshopSessionGraph.WorkshopSessionGraph, {
    liveContextForTarget: () => Effect.succeed("GRAPH_HANDOFF_CONTEXT"),
    handle: () => Effect.die("unused"),
  });

  const summonsLayer = Layer.succeed(WorkshopAgentSummons.WorkshopAgentSummons, {
    resolveForThreadMessage: ({ text }) =>
      Effect.succeed(text.includes("&builder") ? "SUMMONED_BUILDER_CONTEXT" : ""),
  });

  return WorkshopTurnEnricher.layerFromDeps.pipe(
    Layer.provide(Layer.mergeAll(settingsLayer, graphLayer, summonsLayer)),
  );
}

describe("WorkshopTurnEnricher", () => {
  it.effect("returns empty string when ServerSettings.workshopEnabled is false", () =>
    Effect.gen(function* () {
      const enricher = yield* Effect.serviceOption(WorkshopTurnEnricher.WorkshopTurnEnricher);
      const out = yield* WorkshopTurnEnricher.forProvider(enricher, {
        threadId: ThreadId.make("t-1"),
        projectId: ProjectId.make("p-1"),
        text: "Please ask &builder to inspect",
        isSlashCommand: false,
      });
      assert.strictEqual(out, "");
    }).pipe(Effect.provide(makeEnricherLayer(false))),
  );

  it.effect(
    "combines session graph and &agent summon context when enabled, and skips slash commands",
    () =>
      Effect.gen(function* () {
        const enricher = yield* Effect.serviceOption(WorkshopTurnEnricher.WorkshopTurnEnricher);
        const normal = yield* WorkshopTurnEnricher.forProvider(enricher, {
          threadId: ThreadId.make("t-1"),
          projectId: ProjectId.make("p-1"),
          text: "Please ask &builder to inspect",
          isSlashCommand: false,
        });
        assert.strictEqual(normal, "GRAPH_HANDOFF_CONTEXT\n\nSUMMONED_BUILDER_CONTEXT");

        const slash = yield* WorkshopTurnEnricher.forProvider(enricher, {
          threadId: ThreadId.make("t-1"),
          projectId: ProjectId.make("p-1"),
          text: "/compact &builder",
          isSlashCommand: true,
        });
        assert.strictEqual(slash, "");
      }).pipe(Effect.provide(makeEnricherLayer(true))),
  );
});
