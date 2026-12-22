import {
  NonNegativeInt,
  ProjectId,
  type RuntimeMode,
  type ServerSettings as ServerSettingsValue,
  type ThreadToolOverrides,
  type TurnTokenUsage,
  type WorkshopAgentActions,
  type WorkshopAgentAskPolicy,
  type WorkshopAgentProfile,
  type WorkshopAgentSessionRecord,
  type WorkshopAgentUsageSummary,
  type WorkshopSpendSummary,
  type WorkshopStarterAgentKey,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { runtimeModeRank } from "../mcp/delegatedTaskModes.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageService from "../usage/UsageService.ts";
import {
  createOverrideRateTable,
  priceUsage,
  type PricedRecord,
  type RateTable,
} from "../usage/usagePricing.ts";

const TurnPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    model: Schema.optional(Schema.NullOr(Schema.String)),
    turnTokenUsage: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          inputTokens: Schema.optional(Schema.Number),
          outputTokens: Schema.optional(Schema.Number),
          cachedInputTokens: Schema.optional(Schema.Number),
          cacheCreationTokens: Schema.optional(Schema.Number),
          reasoningTokens: Schema.optional(Schema.Number),
          models: Schema.optional(Schema.Array(Schema.String)),
          otherUsage: Schema.optional(
            Schema.Union([
              Schema.Struct({
                inputTokens: Schema.optional(Schema.Number),
                outputTokens: Schema.optional(Schema.Number),
                cachedInputTokens: Schema.optional(Schema.Number),
                cacheCreationTokens: Schema.optional(Schema.Number),
              }),
              Schema.Array(
                Schema.Struct({
                  model: Schema.optional(Schema.NullOr(Schema.String)),
                  inputTokens: Schema.optional(Schema.Number),
                  outputTokens: Schema.optional(Schema.Number),
                  cachedInputTokens: Schema.optional(Schema.Number),
                  cacheCreationTokens: Schema.optional(Schema.Number),
                }),
              ),
            ]),
          ),
        }),
      ),
    ),
  }),
);
const decodeTurnPayload = Schema.decodeUnknownOption(TurnPayloadSchema);

const ModelSelectionPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    modelSelection: Schema.optional(
      Schema.Struct({
        model: Schema.optional(Schema.String),
      }),
    ),
  }),
);
const decodeModelSelectionPayload = Schema.decodeUnknownOption(ModelSelectionPayloadSchema);

interface ProviderTurnRow {
  readonly payload_json: string;
  readonly run_payload_json: string | null;
  readonly thread_payload_json: string | null;
}

interface RoomTurnUsageRow {
  readonly model: string;
  readonly input_tokens: number;
  readonly cached_input_tokens: number;
  readonly cache_creation_tokens: number;
  readonly output_tokens: number;
  readonly reasoning_tokens: number;
}

export function resolveWorkshopRuntimeMode(input: {
  readonly askBeforeActing: WorkshopAgentAskPolicy;
  readonly starterKey: WorkshopStarterAgentKey | null;
  readonly actions: WorkshopAgentActions;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly maxRuntimeMode?: RuntimeMode | undefined;
}): RuntimeMode {
  // Foreman and non-editing agents never auto-accept file edits.
  if (input.starterKey === "foreman" || !input.actions.fileEdits) {
    return "approval-required";
  }

  let desired: RuntimeMode;
  switch (input.askBeforeActing) {
    case "always":
      desired = "approval-required";
      break;
    case "smart":
      desired = "auto-accept-edits";
      break;
    case "minimal":
      desired = "auto";
      break;
  }

  if (input.maxRuntimeMode !== undefined) {
    if (runtimeModeRank(desired) > runtimeModeRank(input.maxRuntimeMode)) {
      desired = input.maxRuntimeMode;
    }
  }

  const supported = input.supportedRuntimeModes;
  if (supported === undefined || supported.length === 0 || supported.includes(desired)) {
    return desired;
  }

  // Step down to the broadest mode the provider actually advertises <= desired.
  const steppedDown = supported
    .filter((mode) => runtimeModeRank(mode) <= runtimeModeRank(desired))
    .toSorted((left, right) => runtimeModeRank(right) - runtimeModeRank(left))[0];
  return steppedDown ?? "approval-required";
}

export function buildWorkshopToolOverrides(input: {
  readonly enabledMcpServers: readonly string[] | null;
  readonly browserPreview: boolean;
  readonly settings: ServerSettingsValue | null;
  readonly projectId: ProjectId;
}): ThreadToolOverrides | undefined {
  let mcpServers: Record<string, boolean> | undefined;
  if (input.enabledMcpServers !== null && input.settings !== null) {
    const allowSet = new Set(input.enabledMcpServers);
    const effective = resolveProjectSettings(input.settings, input.projectId).settings;
    const configuredNames = Object.keys(effective.mcpServers);
    if (configuredNames.length > 0) {
      mcpServers = Object.fromEntries(configuredNames.map((name) => [name, allowSet.has(name)]));
    }
  }

  const browserAccess = input.browserPreview ? undefined : false;
  if (mcpServers === undefined && browserAccess === undefined) {
    return undefined;
  }
  return {
    ...(mcpServers !== undefined ? { mcpServers } : {}),
    ...(browserAccess !== undefined ? { browserAccess } : {}),
  };
}

export function turnTokenUsageToPricedRecords(input: {
  readonly model: string;
  readonly usage: {
    readonly inputTokens?: number | undefined;
    readonly outputTokens?: number | undefined;
    readonly cachedInputTokens?: number | undefined;
    readonly cacheCreationTokens?: number | undefined;
    readonly reasoningTokens?: number | undefined;
    readonly models?: ReadonlyArray<string> | undefined;
    readonly otherUsage?:
      | {
          readonly inputTokens?: number | undefined;
          readonly outputTokens?: number | undefined;
          readonly cachedInputTokens?: number | undefined;
          readonly cacheCreationTokens?: number | undefined;
        }
      | ReadonlyArray<{
          readonly model?: string | null | undefined;
          readonly inputTokens?: number | undefined;
          readonly outputTokens?: number | undefined;
          readonly cachedInputTokens?: number | undefined;
          readonly cacheCreationTokens?: number | undefined;
        }>
      | undefined;
  };
}): readonly PricedRecord[] {
  const records: PricedRecord[] = [];
  const cached = Math.max(0, Math.round(input.usage.cachedInputTokens ?? 0));
  const cacheCreation = Math.max(0, Math.round(input.usage.cacheCreationTokens ?? 0));
  const rawInput = Math.max(0, Math.round(input.usage.inputTokens ?? 0));
  // TurnTokenUsage.inputTokens includes cache reads & writes; UsageTokenTotals.uncachedInputTokens excludes them.
  const uncachedInputTokens = Math.max(0, rawInput - cached - cacheCreation);
  const outputTokens = Math.max(0, Math.round(input.usage.outputTokens ?? 0));
  const reasoningTokens = Math.max(0, Math.round(input.usage.reasoningTokens ?? 0));
  const primaryModel = input.usage.models?.[0]?.trim() || input.model.trim();

  if (uncachedInputTokens > 0 || cached > 0 || cacheCreation > 0 || outputTokens > 0) {
    records.push({
      model: primaryModel,
      totals: {
        uncachedInputTokens: NonNegativeInt.make(uncachedInputTokens),
        cachedInputTokens: NonNegativeInt.make(cached),
        cacheCreationTokens: NonNegativeInt.make(cacheCreation),
        outputTokens: NonNegativeInt.make(outputTokens),
        reasoningTokens: NonNegativeInt.make(reasoningTokens),
      },
      speed: "standard",
      reportedCostUsd: null,
    });
  }

  const otherUsageEntries =
    input.usage.otherUsage === undefined
      ? []
      : Array.isArray(input.usage.otherUsage)
        ? input.usage.otherUsage
        : [input.usage.otherUsage];
  for (const sub of otherUsageEntries) {
    const subCached = Math.max(0, Math.round(sub.cachedInputTokens ?? 0));
    const subCacheCreation = Math.max(0, Math.round(sub.cacheCreationTokens ?? 0));
    const subRawInput = Math.max(0, Math.round(sub.inputTokens ?? 0));
    const subUncached = Math.max(0, subRawInput - subCached - subCacheCreation);
    const subOutput = Math.max(0, Math.round(sub.outputTokens ?? 0));
    if (subUncached > 0 || subCached > 0 || subCacheCreation > 0 || subOutput > 0) {
      records.push({
        model: ("model" in sub ? sub.model?.trim() : undefined) || primaryModel,
        totals: {
          uncachedInputTokens: NonNegativeInt.make(subUncached),
          cachedInputTokens: NonNegativeInt.make(subCached),
          cacheCreationTokens: NonNegativeInt.make(subCacheCreation),
          outputTokens: NonNegativeInt.make(subOutput),
          reasoningTokens: NonNegativeInt.make(0),
        },
        speed: "standard",
        reportedCostUsd: null,
      });
    }
  }

  return records;
}

interface AggregatedUsageTotals {
  readonly turnCount: number;
  readonly measuredCostUsd: number;
  readonly estimatedCostUsd: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly unpricedRecords: number;
  readonly pricingStatus: "measured" | "estimated" | "unavailable";
}

function aggregatePricedRecords(
  records: readonly PricedRecord[],
  turnCount: number,
  rateTable: RateTable,
  overrides: RateTable | undefined,
): AggregatedUsageTotals {
  let measuredCostUsd = 0;
  let estimatedCostUsd = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let unpricedRecords = 0;

  for (const record of records) {
    const priced = priceUsage(rateTable, record, overrides);
    if (priced.costSource === "providerReported") {
      measuredCostUsd += priced.costUsd;
    } else if (priced.costSource === "modelPriced") {
      estimatedCostUsd += priced.costUsd;
    } else {
      unpricedRecords += 1;
    }
    totalInputTokens +=
      record.totals.uncachedInputTokens +
      record.totals.cachedInputTokens +
      record.totals.cacheCreationTokens;
    totalOutputTokens += record.totals.outputTokens;
  }

  const pricingStatus =
    measuredCostUsd > 0 && estimatedCostUsd === 0
      ? "measured"
      : estimatedCostUsd > 0 || measuredCostUsd > 0
        ? "estimated"
        : "unavailable";

  return {
    turnCount,
    measuredCostUsd: Math.round(measuredCostUsd * 10_000) / 10_000,
    estimatedCostUsd: Math.round(estimatedCostUsd * 10_000) / 10_000,
    totalInputTokens: Math.max(0, Math.round(totalInputTokens)),
    totalOutputTokens: Math.max(0, Math.round(totalOutputTokens)),
    unpricedRecords,
    pricingStatus,
  };
}

export type WorkshopAgentLimitCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "budgetExceeded" | "loopLimitExceeded";
      readonly title: string;
      readonly body: string;
    };

export class WorkshopExecutionPolicy extends Context.Service<
  WorkshopExecutionPolicy,
  {
    readonly resolveRuntimeModeForAgent: (input: {
      readonly providerInstanceId: string | null;
      readonly askBeforeActing: WorkshopAgentAskPolicy;
      readonly starterKey: WorkshopStarterAgentKey | null;
      readonly actions: WorkshopAgentActions;
    }) => Effect.Effect<RuntimeMode>;
    readonly buildToolOverridesForAgent: (input: {
      readonly projectId: ProjectId;
      readonly enabledMcpServers: readonly string[] | null;
      readonly browserPreview: boolean;
    }) => Effect.Effect<ThreadToolOverrides | undefined>;
    readonly computeProjectSpendSummary: (
      projectId: ProjectId,
      capUsd: number,
    ) => Effect.Effect<WorkshopSpendSummary>;
    readonly computeAgentUsageSummary: (input: {
      readonly agentId: string;
      readonly projectId: ProjectId | null;
      readonly openedSessions: readonly WorkshopAgentSessionRecord[];
    }) => Effect.Effect<WorkshopAgentUsageSummary>;
    readonly recordRoomTurnUsage: (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly agentId: string;
      readonly providerInstanceId: string;
      readonly model: string;
      readonly usage: TurnTokenUsage;
    }) => Effect.Effect<void>;
    readonly checkAgentLimits: (input: {
      readonly projectId: ProjectId;
      readonly agent: Pick<WorkshopAgentProfile, "id" | "name" | "limits">;
    }) => Effect.Effect<WorkshopAgentLimitCheckResult>;
  }
>()("t3/workshop/WorkshopExecutionPolicy") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const providersOption = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const serverSettingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const usageServiceOption = yield* Effect.serviceOption(UsageService.UsageService);

  const loadPricingTables = Effect.fn("WorkshopExecutionPolicy.loadPricingTables")(function* () {
    const rateTable: RateTable = Option.isSome(usageServiceOption)
      ? yield* usageServiceOption.value.getRateTable.pipe(
          Effect.orElseSucceed(() => new Map() as RateTable),
        )
      : (new Map() as RateTable);
    const settings = Option.isSome(serverSettingsOption)
      ? yield* serverSettingsOption.value.getSettings.pipe(Effect.orElseSucceed(() => null))
      : null;
    const overrides =
      settings && Object.keys(settings.usagePriceOverrides).length > 0
        ? createOverrideRateTable(settings.usagePriceOverrides)
        : undefined;
    return { rateTable, overrides };
  });

  const collectRecordsFromRows = (
    providerTurnRows: readonly ProviderTurnRow[],
    roomTurnRows: readonly RoomTurnUsageRow[],
  ): { readonly records: readonly PricedRecord[]; readonly turnCount: number } => {
    const records: PricedRecord[] = [];
    for (const row of providerTurnRows) {
      const decoded = decodeTurnPayload(row.payload_json);
      if (Option.isNone(decoded) || !decoded.value.turnTokenUsage) continue;
      const runModel = row.run_payload_json
        ? Option.getOrUndefined(decodeModelSelectionPayload(row.run_payload_json))?.modelSelection
            ?.model
        : undefined;
      const threadModel = row.thread_payload_json
        ? Option.getOrUndefined(decodeModelSelectionPayload(row.thread_payload_json))
            ?.modelSelection?.model
        : undefined;
      const fallbackModel =
        decoded.value.model?.trim() || runModel?.trim() || threadModel?.trim() || "";
      records.push(
        ...turnTokenUsageToPricedRecords({
          model: fallbackModel,
          usage: decoded.value.turnTokenUsage,
        }),
      );
    }

    for (const row of roomTurnRows) {
      records.push(
        ...turnTokenUsageToPricedRecords({
          model: row.model,
          usage: {
            inputTokens: row.input_tokens,
            cachedInputTokens: row.cached_input_tokens,
            cacheCreationTokens: row.cache_creation_tokens,
            outputTokens: row.output_tokens,
            reasoningTokens: row.reasoning_tokens,
          },
        }),
      );
    }

    return {
      records,
      turnCount: providerTurnRows.length + roomTurnRows.length,
    };
  };

  const aggregateScopeUsage = Effect.fn("WorkshopExecutionPolicy.aggregateScopeUsage")(
    function* (input: { readonly projectId: ProjectId | null; readonly agentId: string | null }) {
      // Deduplicate Workshop-owned thread IDs and exclude casual `&agent` summons on normal threads.
      const readProviderTurns = (): Effect.Effect<readonly ProviderTurnRow[]> => {
        if (input.agentId !== null && input.projectId !== null) {
          return sql<ProviderTurnRow>`
            SELECT pt.payload_json, r.payload_json AS run_payload_json, t.payload_json AS thread_payload_json
            FROM orchestration_v2_projection_provider_turns pt
            LEFT JOIN orchestration_v2_projection_run_attempts ra ON ra.attempt_id = pt.run_attempt_id
            LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ra.run_id
            LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
            WHERE pt.thread_id IN (
              SELECT DISTINCT thread_id
              FROM workshop_agent_sessions
              WHERE agent_id = ${input.agentId}
                AND project_id = ${input.projectId}
                AND summary NOT LIKE 'Summoned via &%'
            )
          `.pipe(Effect.orElseSucceed(() => [] as readonly ProviderTurnRow[]));
        }
        if (input.agentId !== null) {
          return sql<ProviderTurnRow>`
            SELECT pt.payload_json, r.payload_json AS run_payload_json, t.payload_json AS thread_payload_json
            FROM orchestration_v2_projection_provider_turns pt
            LEFT JOIN orchestration_v2_projection_run_attempts ra ON ra.attempt_id = pt.run_attempt_id
            LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ra.run_id
            LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
            WHERE pt.thread_id IN (
              SELECT DISTINCT thread_id
              FROM workshop_agent_sessions
              WHERE agent_id = ${input.agentId}
                AND summary NOT LIKE 'Summoned via &%'
            )
          `.pipe(Effect.orElseSucceed(() => [] as readonly ProviderTurnRow[]));
        }
        if (input.projectId !== null) {
          return sql<ProviderTurnRow>`
            SELECT pt.payload_json, r.payload_json AS run_payload_json, t.payload_json AS thread_payload_json
            FROM orchestration_v2_projection_provider_turns pt
            LEFT JOIN orchestration_v2_projection_run_attempts ra ON ra.attempt_id = pt.run_attempt_id
            LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ra.run_id
            LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
            WHERE pt.thread_id IN (
              SELECT DISTINCT thread_id
              FROM workshop_agent_sessions
              WHERE project_id = ${input.projectId}
                AND summary NOT LIKE 'Summoned via &%'
            )
          `.pipe(Effect.orElseSucceed(() => [] as readonly ProviderTurnRow[]));
        }
        return Effect.succeed([] as readonly ProviderTurnRow[]);
      };

      const readRoomTurns = (): Effect.Effect<readonly RoomTurnUsageRow[]> => {
        if (input.agentId !== null && input.projectId !== null) {
          return sql<RoomTurnUsageRow>`
            SELECT model, input_tokens, cached_input_tokens, cache_creation_tokens,
              output_tokens, reasoning_tokens
            FROM workshop_room_turn_usage
            WHERE agent_id = ${input.agentId} AND project_id = ${input.projectId}
          `.pipe(Effect.orElseSucceed(() => [] as readonly RoomTurnUsageRow[]));
        }
        if (input.agentId !== null) {
          return sql<RoomTurnUsageRow>`
            SELECT model, input_tokens, cached_input_tokens, cache_creation_tokens,
              output_tokens, reasoning_tokens
            FROM workshop_room_turn_usage
            WHERE agent_id = ${input.agentId}
          `.pipe(Effect.orElseSucceed(() => [] as readonly RoomTurnUsageRow[]));
        }
        if (input.projectId !== null) {
          return sql<RoomTurnUsageRow>`
            SELECT model, input_tokens, cached_input_tokens, cache_creation_tokens,
              output_tokens, reasoning_tokens
            FROM workshop_room_turn_usage
            WHERE project_id = ${input.projectId}
          `.pipe(Effect.orElseSucceed(() => [] as readonly RoomTurnUsageRow[]));
        }
        return Effect.succeed([] as readonly RoomTurnUsageRow[]);
      };

      const providerTurnRows = yield* readProviderTurns();
      const roomTurnRows = yield* readRoomTurns();

      const { records, turnCount } = collectRecordsFromRows(providerTurnRows, roomTurnRows);
      const { rateTable, overrides } = yield* loadPricingTables();
      return aggregatePricedRecords(records, turnCount, rateTable, overrides);
    },
  );

  const resolveRuntimeModeForAgent = Effect.fn(
    "WorkshopExecutionPolicy.resolveRuntimeModeForAgent",
  )(function* (input: {
    readonly providerInstanceId: string | null;
    readonly askBeforeActing: WorkshopAgentAskPolicy;
    readonly starterKey: WorkshopStarterAgentKey | null;
    readonly actions: WorkshopAgentActions;
  }) {
    let supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
    if (input.providerInstanceId && Option.isSome(providersOption)) {
      const available = yield* providersOption.value.getProviders.pipe(
        Effect.orElseSucceed(() => []),
      );
      const matched = available.find((p) => p.instanceId === input.providerInstanceId);
      supportedRuntimeModes = matched?.supportedRuntimeModes;
    }
    const maxRuntimeMode = Option.isSome(serverSettingsOption)
      ? serverSettingsOption.value.managedPolicy?.limits?.maxRuntimeMode
      : undefined;

    return resolveWorkshopRuntimeMode({
      askBeforeActing: input.askBeforeActing,
      starterKey: input.starterKey,
      actions: input.actions,
      supportedRuntimeModes,
      maxRuntimeMode,
    });
  });

  const buildToolOverridesForAgent = Effect.fn(
    "WorkshopExecutionPolicy.buildToolOverridesForAgent",
  )(function* (input: {
    readonly projectId: ProjectId;
    readonly enabledMcpServers: readonly string[] | null;
    readonly browserPreview: boolean;
  }) {
    const settings = Option.isSome(serverSettingsOption)
      ? yield* serverSettingsOption.value.getSettings.pipe(Effect.orElseSucceed(() => null))
      : null;
    return buildWorkshopToolOverrides({
      enabledMcpServers: input.enabledMcpServers,
      browserPreview: input.browserPreview,
      settings,
      projectId: input.projectId,
    });
  });

  const computeProjectSpendSummary = Effect.fn(
    "WorkshopExecutionPolicy.computeProjectSpendSummary",
  )(function* (projectId: ProjectId, capUsd: number) {
    const totals = yield* aggregateScopeUsage({ projectId, agentId: null });
    const totalCostUsd = totals.measuredCostUsd + totals.estimatedCostUsd;
    return {
      measuredCostUsd: totals.measuredCostUsd,
      estimatedCostUsd: totals.estimatedCostUsd,
      totalInputTokens: NonNegativeInt.make(totals.totalInputTokens),
      totalOutputTokens: NonNegativeInt.make(totals.totalOutputTokens),
      unpricedRecords: NonNegativeInt.make(totals.unpricedRecords),
      pricingStatus: totals.pricingStatus,
      capUsd,
      isOverCap: capUsd > 0 && totalCostUsd >= capUsd,
    } satisfies WorkshopSpendSummary;
  });

  const computeAgentUsageSummary = Effect.fn("WorkshopExecutionPolicy.computeAgentUsageSummary")(
    function* (input: {
      readonly agentId: string;
      readonly projectId: ProjectId | null;
      readonly openedSessions: readonly WorkshopAgentSessionRecord[];
    }) {
      const directSessionCount = input.openedSessions.filter(
        (session) => session.kind === "direct" || session.kind === "tuning",
      ).length;
      const factorySessionCount = input.openedSessions.length - directSessionCount;
      const totals = yield* aggregateScopeUsage({
        projectId: input.projectId,
        agentId: input.agentId,
      });
      return {
        sessionCount: NonNegativeInt.make(input.openedSessions.length),
        directSessionCount: NonNegativeInt.make(directSessionCount),
        factorySessionCount: NonNegativeInt.make(factorySessionCount),
        measuredCostUsd: totals.measuredCostUsd,
        estimatedCostUsd: totals.estimatedCostUsd,
        totalInputTokens: NonNegativeInt.make(totals.totalInputTokens),
        totalOutputTokens: NonNegativeInt.make(totals.totalOutputTokens),
        pricingStatus: totals.pricingStatus,
      } satisfies WorkshopAgentUsageSummary;
    },
  );

  const recordRoomTurnUsage = Effect.fn("WorkshopExecutionPolicy.recordRoomTurnUsage")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly agentId: string;
      readonly providerInstanceId: string;
      readonly model: string;
      readonly usage: TurnTokenUsage;
    }) {
      const inputTokens = Math.max(0, Math.round(input.usage.inputTokens ?? 0));
      const cachedInputTokens = Math.max(0, Math.round(input.usage.cachedInputTokens ?? 0));
      const cacheCreationTokens = Math.max(0, Math.round(input.usage.cacheCreationTokens ?? 0));
      const outputTokens = Math.max(0, Math.round(input.usage.outputTokens ?? 0));
      const reasoningTokens = Math.max(0, Math.round(input.usage.reasoningTokens ?? 0));
      if (
        inputTokens === 0 &&
        cachedInputTokens === 0 &&
        cacheCreationTokens === 0 &&
        outputTokens === 0
      ) {
        return;
      }
      const id = `wrtu-${(yield* random.uuidV4()).slice(0, 12)}`;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO workshop_room_turn_usage(
          id, project_id, room_id, agent_id, provider_instance_id, model,
          input_tokens, cached_input_tokens, cache_creation_tokens,
          output_tokens, reasoning_tokens, created_at
        )
        VALUES(
          ${id}, ${input.projectId}, ${input.roomId}, ${input.agentId},
          ${input.providerInstanceId}, ${input.model},
          ${inputTokens}, ${cachedInputTokens}, ${cacheCreationTokens},
          ${outputTokens}, ${reasoningTokens}, ${now}
        )
      `.pipe(Effect.ignore);
    },
  );

  const checkAgentLimits = Effect.fn("WorkshopExecutionPolicy.checkAgentLimits")(function* (input: {
    readonly projectId: ProjectId;
    readonly agent: Pick<WorkshopAgentProfile, "id" | "name" | "limits">;
  }) {
    const { limits } = input.agent;
    if (limits.maxSpendUsd === null && limits.maxTurns === null && limits.maxTokens === null) {
      return { ok: true } satisfies WorkshopAgentLimitCheckResult;
    }

    const totals = yield* aggregateScopeUsage({
      projectId: input.projectId,
      agentId: input.agent.id,
    });
    const totalSpendUsd = totals.measuredCostUsd + totals.estimatedCostUsd;
    if (
      limits.maxSpendUsd !== null &&
      limits.maxSpendUsd > 0 &&
      totalSpendUsd >= limits.maxSpendUsd
    ) {
      return {
        ok: false,
        reason: "budgetExceeded",
        title: `${input.agent.name} spend cap reached ($${limits.maxSpendUsd.toFixed(2)})`,
        body: `Agent "${input.agent.name}" reached its configured project spend cap ($${limits.maxSpendUsd.toFixed(2)}). Increase the cap or approve resuming.`,
      } satisfies WorkshopAgentLimitCheckResult;
    }
    if (limits.maxTurns !== null && totals.turnCount >= limits.maxTurns) {
      return {
        ok: false,
        reason: "loopLimitExceeded",
        title: `${input.agent.name} turn limit reached (${limits.maxTurns})`,
        body: `Agent "${input.agent.name}" reached its configured project turn limit (${limits.maxTurns}). Review progress and approve resuming.`,
      } satisfies WorkshopAgentLimitCheckResult;
    }
    const totalTokens = totals.totalInputTokens + totals.totalOutputTokens;
    if (limits.maxTokens !== null && limits.maxTokens > 0 && totalTokens >= limits.maxTokens) {
      return {
        ok: false,
        reason: "budgetExceeded",
        title: `${input.agent.name} token cap reached (${limits.maxTokens.toLocaleString()})`,
        body: `Agent "${input.agent.name}" reached its configured token budget (${totalTokens.toLocaleString()} / ${limits.maxTokens.toLocaleString()}). Increase the cap or approve resuming.`,
      } satisfies WorkshopAgentLimitCheckResult;
    }

    return { ok: true } satisfies WorkshopAgentLimitCheckResult;
  });

  return WorkshopExecutionPolicy.of({
    resolveRuntimeModeForAgent,
    buildToolOverridesForAgent,
    computeProjectSpendSummary,
    computeAgentUsageSummary,
    recordRoomTurnUsage,
    checkAgentLimits,
  });
});

export const layer = Layer.effect(WorkshopExecutionPolicy, make);
