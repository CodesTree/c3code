import {
  MessageId,
  NodeId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type ProjectId,
  ProviderSessionId,
  type ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

const TURN_TIMEOUT_MS = 180_000;

export class WorkshopGroupTurnError extends Schema.TaggedError<WorkshopGroupTurnError>()(
  "WorkshopGroupTurnError",
  {
    reason: Schema.Literals(["providerUnavailable", "turnFailed", "cancelled", "timeout"]),
    detail: Schema.String,
  },
) {}

export interface WorkshopGroupTurnInput {
  readonly roomId: string;
  readonly projectId: ProjectId;
  readonly agentId: string;
  readonly agentName: string;
  readonly cwd: string;
  readonly modelSelection: ModelSelection;
  /** Full prompt sent on cold turns (bootstrap + recent room history + delta). */
  readonly prompt: string;
  /** Compact delta-only prompt sent on warm turns when `bootstrapFingerprint` matches. */
  readonly warmPrompt?: string;
  /** Fingerprint of agent preamble + room metadata; mismatch triggers a clean re-bootstrap. */
  readonly bootstrapFingerprint?: string;
}

export interface WorkshopGroupTurnOutput {
  readonly text: string;
  readonly interrupted: boolean;
  readonly model?: string;
  readonly turnTokenUsage?: TurnTokenUsage | null;
}

export class WorkshopGroupTurnRunner extends Context.Service<
  WorkshopGroupTurnRunner,
  {
    readonly runTurn: (
      input: WorkshopGroupTurnInput,
    ) => Effect.Effect<WorkshopGroupTurnOutput, WorkshopGroupTurnError>;
    readonly evictRoom: (roomId: string) => Effect.Effect<void>;
    readonly evictMember: (roomId: string, agentId: string) => Effect.Effect<void>;
  }
>()("t3/workshop/WorkshopGroupTurnRunner") {}

interface ActiveTurnCollector {
  readonly attemptId: RunAttemptId;
  readonly runOrdinal: number;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  providerTurnId: ProviderTurnId | undefined;
  executedModel: string | undefined;
  turnTokenUsage: TurnTokenUsage | null;
  readonly assistantMessages: Map<string, string>;
  readonly terminal: Deferred.Deferred<
    {
      readonly status: "completed" | "interrupted" | "cancelled" | "failed";
      readonly threadDisposition: "reusable" | "broken";
      readonly failureMessage: string | null;
    },
    WorkshopGroupTurnError
  >;
}

interface WarmMemberSession {
  readonly key: string;
  readonly roomId: string;
  readonly agentId: string;
  readonly selectionKey: string;
  readonly cwd: string;
  readonly scope: Scope.Closeable;
  readonly threadId: ThreadId;
  readonly appThread: OrchestrationV2AppThread;
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly semaphore: Semaphore.Semaphore;
  providerThread: OrchestrationV2ProviderThread;
  runOrdinal: number;
  hasCompletedTurns: boolean;
  bootstrapFingerprint: string | null;
  activeTurn: ActiveTurnCollector | null;
  broken: boolean;
}

function makeReadOnlyGroupRuntimePolicy(
  cwd: string,
): ProviderAdapter.ProviderAdapterV2RuntimePolicy {
  // approvalPolicy: "never" + sandboxPolicy: readOnly makes ACP/Antigravity clientPolicy auto-deny
  // execute/edit/delete/move/fetch at the adapter boundary instead of short-circuiting to "ask".
  return {
    runtimeMode: "approval-required",
    approvalPolicy: "never",
    interactionMode: "default",
    cwd,
    sandboxPolicy: {
      type: "readOnly",
      access: {
        type: "restricted",
        includePlatformDefaults: true,
        readableRoots: [cwd],
      },
    },
  };
}

function modelSelectionKey(selection: ModelSelection): string {
  const options = selection.options
    ? selection.options.map((opt) => `${opt.id}=${String(opt.value)}`).join("&")
    : "";
  return `${selection.instanceId}::${selection.model}::${options}`;
}

function memberSessionKey(roomId: string, agentId: string): string {
  return `${roomId}::${agentId}`;
}

function collectAssistantReply(messages: ReadonlyMap<string, string>): string {
  const parts: string[] = [];
  for (const text of messages.values()) {
    const trimmed = text.trim();
    if (trimmed) parts.push(trimmed);
  }
  return parts.join("\n\n").trim();
}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const random = yield* SecureRandom.SecureRandom;
  const sessionsRef = yield* Ref.make<Map<string, WarmMemberSession>>(new Map());

  const closeWarmSession = Effect.fn("WorkshopGroupTurnRunner.closeWarmSession")(function* (
    warm: WarmMemberSession,
  ) {
    yield* Ref.update(sessionsRef, (current) => {
      if (current.get(warm.key) !== warm) return current;
      const next = new Map(current);
      next.delete(warm.key);
      return next;
    });
    yield* Scope.close(warm.scope, Exit.void).pipe(Effect.ignore);
  });

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const current = yield* Ref.getAndSet(sessionsRef, new Map());
      yield* Effect.forEach(
        Array.from(current.values()),
        (warm) => Scope.close(warm.scope, Exit.void).pipe(Effect.ignore),
        { concurrency: "unbounded" },
      );
    }),
  );

  const openWarmSession = Effect.fn("WorkshopGroupTurnRunner.openWarmSession")(function* (
    input: WorkshopGroupTurnInput,
  ) {
    const instance = yield* registry.getInstance(input.modelSelection.instanceId);
    if (!instance || !instance.enabled) {
      return yield* new WorkshopGroupTurnError({
        reason: "providerUnavailable",
        detail: `Provider instance '${input.modelSelection.instanceId}' is not available.`,
      });
    }

    const adapter = instance.orchestrationAdapter;
    const sessionScope = yield* Scope.make();
    const now = yield* DateTime.now;
    const shortId = (yield* random.uuidV4()).slice(0, 12);
    // Synthetic in-memory thread ID: never persisted in orchestration_threads or shown in the sidebar.
    const threadId = ThreadId.make(`workshop-group:${input.roomId}:${input.agentId}:${shortId}`);
    const providerSessionId = ProviderSessionId.make(
      `workshop-group-session:${input.roomId}:${input.agentId}:${shortId}`,
    );
    const runtimePolicy = makeReadOnlyGroupRuntimePolicy(input.cwd);

    const opened = yield* Effect.gen(function* () {
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId,
        modelSelection: input.modelSelection,
        runtimePolicy,
        promptSuggestions: Effect.succeed(false),
        backgroundCompaction: Effect.succeed(false),
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        title: `Group Chat · ${input.agentName}`.slice(0, 120),
        modelSelection: input.modelSelection,
        runtimePolicy,
        providerSessionId,
      });
      return { runtime, providerThread };
    }).pipe(
      Effect.provideService(Scope.Scope, sessionScope),
      Effect.onError(() => Scope.close(sessionScope, Exit.void).pipe(Effect.ignore)),
      Effect.mapError(
        (cause) =>
          new WorkshopGroupTurnError({
            reason: "providerUnavailable",
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      ),
    );

    const appThread: OrchestrationV2AppThread = {
      id: threadId,
      createdBy: "system",
      creationSource: "server",
      projectId: input.projectId,
      title: `Group Chat · ${input.agentName}`.slice(0, 120),
      providerInstanceId: input.modelSelection.instanceId,
      modelSelection: input.modelSelection,
      runtimeMode: runtimePolicy.runtimeMode,
      interactionMode: runtimePolicy.interactionMode,
      branch: null,
      worktreePath: input.cwd,
      activeProviderThreadId: opened.providerThread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    const semaphore = yield* Semaphore.make(1);
    const key = memberSessionKey(input.roomId, input.agentId);
    const warm: WarmMemberSession = {
      key,
      roomId: input.roomId,
      agentId: input.agentId,
      selectionKey: modelSelectionKey(input.modelSelection),
      cwd: input.cwd,
      scope: sessionScope,
      threadId,
      appThread,
      runtime: opened.runtime,
      semaphore,
      providerThread: opened.providerThread,
      runOrdinal: 0,
      hasCompletedTurns: false,
      bootstrapFingerprint: null,
      activeTurn: null,
      broken: false,
    };

    const handleEvent = Effect.fnUntraced(function* (
      event: ProviderAdapter.ProviderAdapterV2Event,
    ) {
      if (
        event.type === "provider_thread.updated" &&
        event.providerThread.id === warm.providerThread.id
      ) {
        warm.providerThread = event.providerThread;
        return;
      }
      const active = warm.activeTurn;
      if (!active) return;

      if (
        event.type === "provider_turn.updated" &&
        event.providerTurn.providerThreadId === active.providerThreadId &&
        event.providerTurn.runAttemptId === active.attemptId
      ) {
        active.providerTurnId = event.providerTurn.id;
        if (event.providerTurn.model) {
          active.executedModel = event.providerTurn.model;
        }
        if (event.providerTurn.turnTokenUsage) {
          active.turnTokenUsage = event.providerTurn.turnTokenUsage;
        }
        return;
      }

      if (event.type === "message.updated" && event.message.role === "assistant") {
        active.assistantMessages.set(event.message.id, event.message.text);
        return;
      }

      if (event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending") {
        // Group chat discussion turns are headless/conversational: decline unsolicited tool approvals so turns never hang.
        const req = event.runtimeRequest;
        const response: ProviderAdapter.ProviderAdapterV2RuntimeRequestResponseInput =
          req.kind === "user_input"
            ? { requestId: req.id, answers: {} }
            : {
                requestId: req.id,
                decision: "decline",
                feedback:
                  "Group chat discussions are conversational only. Reply directly in the room without modifying files or running shell commands.",
              };
        yield* warm.runtime.respondToRuntimeRequest(response).pipe(Effect.ignore);
        return;
      }

      if (
        event.type === "turn.terminal" &&
        event.providerThreadId === active.providerThreadId &&
        event.runOrdinal === active.runOrdinal
      ) {
        active.providerTurnId = event.providerTurnId;
        if (event.threadDisposition === "broken") {
          warm.broken = true;
        }
        yield* Deferred.succeed(active.terminal, {
          status: event.status,
          threadDisposition: event.threadDisposition,
          failureMessage: event.status === "failed" ? event.failure.message : null,
        });
      }
    });

    const subscription = warm.runtime.subscribeEvents
      ? yield* warm.runtime.subscribeEvents()
      : null;
    if (subscription) {
      yield* Scope.addFinalizer(sessionScope, subscription.close.pipe(Effect.ignore));
    }
    const eventStream = subscription ? subscription.events : warm.runtime.events;

    const pump = eventStream.pipe(
      Stream.runForEach(handleEvent),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          warm.broken = true;
          const active = warm.activeTurn;
          if (active) {
            yield* Deferred.fail(
              active.terminal,
              new WorkshopGroupTurnError({
                reason: "turnFailed",
                detail: String(cause),
              }),
            ).pipe(Effect.ignore);
          }
        }),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          warm.broken = true;
          const active = warm.activeTurn;
          if (active) {
            yield* Deferred.fail(
              active.terminal,
              new WorkshopGroupTurnError({
                reason: "turnFailed",
                detail: "Provider session event stream closed before turn completed.",
              }),
            ).pipe(Effect.ignore);
          }
        }),
      ),
    );

    const pumpFiber = yield* Effect.forkIn(pump, sessionScope);
    yield* Scope.addFinalizer(sessionScope, Fiber.interrupt(pumpFiber).pipe(Effect.ignore));
    // Yield once so a non-pre-subscribed Stream.fromPubSub consumer attaches before the first turn starts.
    if (!subscription) {
      yield* Effect.yieldNow;
    }

    const previous = (yield* Ref.get(sessionsRef)).get(key);
    yield* Ref.update(sessionsRef, (current) => {
      const next = new Map(current);
      next.set(key, warm);
      return next;
    });
    if (previous) {
      yield* Scope.close(previous.scope, Exit.void).pipe(Effect.ignore);
    }

    return warm;
  });

  const getOrOpenWarmSession = Effect.fn("WorkshopGroupTurnRunner.getOrOpenWarmSession")(function* (
    input: WorkshopGroupTurnInput,
  ) {
    const key = memberSessionKey(input.roomId, input.agentId);
    const wantedSelectionKey = modelSelectionKey(input.modelSelection);
    const existing = (yield* Ref.get(sessionsRef)).get(key);
    const fingerprintMatches =
      input.bootstrapFingerprint === undefined ||
      existing?.bootstrapFingerprint === input.bootstrapFingerprint;
    if (
      existing &&
      !existing.broken &&
      existing.selectionKey === wantedSelectionKey &&
      existing.cwd === input.cwd &&
      (!existing.hasCompletedTurns || fingerprintMatches)
    ) {
      return existing;
    }
    if (existing) {
      yield* closeWarmSession(existing);
    }
    return yield* openWarmSession(input);
  });

  const runTurn = Effect.fn("WorkshopGroupTurnRunner.runTurn")(function* (
    input: WorkshopGroupTurnInput,
  ) {
    const warm = yield* getOrOpenWarmSession(input);

    return yield* warm.semaphore.withPermits(1)(
      Effect.gen(function* () {
        if (warm.broken) {
          yield* closeWarmSession(warm);
          return yield* new WorkshopGroupTurnError({
            reason: "turnFailed",
            detail: "Group chat agent session closed unexpectedly; retrying on next turn.",
          });
        }

        const runOrdinal = warm.runOrdinal + 1;
        warm.runOrdinal = runOrdinal;
        const turnUuid = (yield* random.uuidV4()).slice(0, 12);
        const runId = RunId.make(`wg-run:${input.roomId}:${runOrdinal}:${turnUuid}`);
        const attemptId = RunAttemptId.make(`wg-attempt:${input.roomId}:${runOrdinal}:${turnUuid}`);
        const rootNodeId = NodeId.make(`wg-node:${input.roomId}:${runOrdinal}:${turnUuid}`);
        const messageId = MessageId.make(`wg-msg:${input.roomId}:${runOrdinal}:${turnUuid}`);
        const terminal = yield* Deferred.make<
          {
            readonly status: "completed" | "interrupted" | "cancelled" | "failed";
            readonly threadDisposition: "reusable" | "broken";
            readonly failureMessage: string | null;
          },
          WorkshopGroupTurnError
        >();

        const collector: ActiveTurnCollector = {
          attemptId,
          runOrdinal,
          providerThreadId: warm.providerThread.id,
          providerTurnId: undefined,
          executedModel: undefined,
          turnTokenUsage: null,
          assistantMessages: new Map(),
          terminal,
        };
        warm.activeTurn = collector;

        const runtimePolicy = makeReadOnlyGroupRuntimePolicy(input.cwd);
        const fingerprintMatches =
          input.bootstrapFingerprint === undefined ||
          warm.bootstrapFingerprint === input.bootstrapFingerprint;
        const useWarmPrompt =
          warm.hasCompletedTurns && fingerprintMatches && input.warmPrompt !== undefined;
        const promptToSend = useWarmPrompt ? input.warmPrompt : input.prompt;

        const cleanupActive = Effect.sync(() => {
          if (warm.activeTurn === collector) {
            warm.activeTurn = null;
          }
        });

        const interruptRunningTurn = Effect.gen(function* () {
          if (collector.providerTurnId) {
            yield* warm.runtime
              .interruptTurn({
                providerThread: warm.providerThread,
                providerTurnId: collector.providerTurnId,
              })
              .pipe(Effect.ignore);
          }
          warm.broken = true;
          yield* closeWarmSession(warm);
        });

        const result = yield* Effect.gen(function* () {
          yield* warm.runtime
            .startTurn({
              appThread: warm.appThread,
              threadId: warm.threadId,
              runId,
              runOrdinal,
              providerTurnOrdinal: runOrdinal,
              nativeThreadHasTurns: warm.hasCompletedTurns,
              attemptId,
              rootNodeId,
              providerThread: warm.providerThread,
              message: {
                messageId,
                text: promptToSend,
                attachments: [],
                createdBy: "user",
                creationSource: "server",
              },
              modelSelection: input.modelSelection,
              runtimePolicy,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new WorkshopGroupTurnError({
                    reason: "turnFailed",
                    detail: cause instanceof Error ? cause.message : String(cause),
                  }),
              ),
            );

          return yield* Deferred.await(terminal).pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(TURN_TIMEOUT_MS),
              orElse: () =>
                interruptRunningTurn.pipe(
                  Effect.andThen(
                    Effect.fail(
                      new WorkshopGroupTurnError({
                        reason: "timeout",
                        detail: `${input.agentName} timed out waiting for a reply.`,
                      }),
                    ),
                  ),
                ),
            }),
          );
        }).pipe(
          Effect.onInterrupt(() => interruptRunningTurn),
          Effect.ensuring(cleanupActive),
        );

        const text = collectAssistantReply(collector.assistantMessages);
        const resolvedModel =
          collector.executedModel ??
          collector.turnTokenUsage?.models?.[0] ??
          input.modelSelection.model;
        const turnTokenUsage = collector.turnTokenUsage;
        if (result.threadDisposition === "broken") {
          yield* closeWarmSession(warm);
        }

        if (result.status === "failed") {
          return yield* new WorkshopGroupTurnError({
            reason: "turnFailed",
            detail: result.failureMessage ?? `${input.agentName} failed to reply.`,
          });
        }
        if (result.status === "cancelled" || result.status === "interrupted") {
          return {
            text,
            interrupted: true,
            model: resolvedModel,
            turnTokenUsage,
          } satisfies WorkshopGroupTurnOutput;
        }

        warm.hasCompletedTurns = true;
        if (input.bootstrapFingerprint !== undefined) {
          warm.bootstrapFingerprint = input.bootstrapFingerprint;
        }
        return {
          text,
          interrupted: false,
          model: resolvedModel,
          turnTokenUsage,
        } satisfies WorkshopGroupTurnOutput;
      }),
    );
  });

  const evictRoom = Effect.fn("WorkshopGroupTurnRunner.evictRoom")(function* (roomId: string) {
    const matching = Array.from((yield* Ref.get(sessionsRef)).values()).filter(
      (warm) => warm.roomId === roomId,
    );
    yield* Effect.forEach(matching, closeWarmSession, { concurrency: "unbounded" });
  });

  const evictMember = Effect.fn("WorkshopGroupTurnRunner.evictMember")(function* (
    roomId: string,
    agentId: string,
  ) {
    const existing = (yield* Ref.get(sessionsRef)).get(memberSessionKey(roomId, agentId));
    if (existing) {
      yield* closeWarmSession(existing);
    }
  });

  return WorkshopGroupTurnRunner.of({
    runTurn,
    evictRoom,
    evictMember,
  });
});

export const layer = Layer.effect(WorkshopGroupTurnRunner, make);
