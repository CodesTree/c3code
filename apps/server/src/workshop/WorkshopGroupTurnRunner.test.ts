import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  type ModelSelection,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as WorkshopGroupTurnRunner from "./WorkshopGroupTurnRunner.ts";

function makeFakeProviderInstance(options: {
  readonly replies: readonly string[];
  readonly emitPendingApproval?: boolean;
}) {
  let openCalls = 0;
  let turnIndex = 0;
  const seenNativeHasTurns: boolean[] = [];
  const seenPrompts: string[] = [];
  const seenPolicies: ProviderAdapter.ProviderAdapterV2RuntimePolicy[] = [];
  const runtimeResponses: ProviderAdapter.ProviderAdapterV2RuntimeRequestResponseInput[] = [];

  const adapter = {
    instanceId: ProviderInstanceId.make("dev-fake"),
    driver: ProviderDriverKind.make("devReplay"),
    openSession: (openInput: ProviderAdapter.ProviderAdapterV2OpenSessionInput) =>
      Effect.gen(function* () {
        openCalls += 1;
        const pubsub = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const events = Stream.fromPubSub(pubsub);
        const now = yield* DateTime.now;
        const providerThreadId = ProviderThreadId.make(`pt-${openCalls}`);

        const sessionRuntime = {
          instanceId: ProviderInstanceId.make("dev-fake"),
          driver: ProviderDriverKind.make("devReplay"),
          providerSessionId: openInput.providerSessionId,
          providerSession: {
            id: openInput.providerSessionId,
            driver: ProviderDriverKind.make("devReplay"),
            providerInstanceId: ProviderInstanceId.make("dev-fake"),
            status: "ready" as const,
            createdAt: now,
            updatedAt: now,
          },
          events,
          ensureThread: () =>
            Effect.succeed({
              id: providerThreadId,
              driver: ProviderDriverKind.make("devReplay"),
              providerInstanceId: ProviderInstanceId.make("dev-fake"),
              providerSessionId: openInput.providerSessionId,
              status: "ready" as const,
              nativeThreadRef: {
                driver: ProviderDriverKind.make("devReplay"),
                nativeId: `native-${openCalls}`,
              },
              createdAt: now,
              updatedAt: now,
            }),
          startTurn: (turnInput: ProviderAdapter.ProviderAdapterV2TurnInput) =>
            Effect.gen(function* () {
              seenNativeHasTurns.push(Boolean(turnInput.nativeThreadHasTurns));
              seenPrompts.push(turnInput.message.text);
              seenPolicies.push(turnInput.runtimePolicy);
              const reply = options.replies[turnIndex] ?? "ok";
              turnIndex += 1;
              const providerTurnId = ProviderTurnId.make(`turn-${turnIndex}`);
              yield* PubSub.publish(pubsub, {
                type: "provider_turn.updated",
                driver: ProviderDriverKind.make("devReplay"),
                providerTurn: {
                  id: providerTurnId,
                  providerThreadId,
                  nodeId: turnInput.rootNodeId,
                  runAttemptId: turnInput.attemptId,
                  ordinal: PositiveInt.make(turnInput.providerTurnOrdinal),
                  status: "running",
                  model: "executed-fast-model",
                  turnTokenUsage: {
                    usageStatus: "complete",
                    usageScope: "main_agent",
                    hasSubagents: false,
                    inputTokens: 120,
                    outputTokens: 45,
                  },
                  startedAt: now,
                  updatedAt: now,
                } as never,
              });
              if (options.emitPendingApproval) {
                yield* PubSub.publish(pubsub, {
                  type: "runtime_request.updated",
                  driver: ProviderDriverKind.make("devReplay"),
                  runtimeRequest: {
                    id: RuntimeRequestId.make(`req-${turnIndex}`),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId,
                    providerTurnId,
                    kind: "approval",
                    status: "pending",
                    title: "Run shell command",
                    detail: "rm -rf /",
                    createdAt: now,
                    updatedAt: now,
                  } as never,
                });
              }
              yield* PubSub.publish(pubsub, {
                type: "message.updated",
                driver: ProviderDriverKind.make("devReplay"),
                message: {
                  id: MessageId.make(`assistant-${turnIndex}`),
                  threadId: turnInput.threadId,
                  runId: turnInput.runId,
                  nodeId: turnInput.rootNodeId,
                  role: "assistant",
                  text: reply,
                  streaming: false,
                  attachments: [],
                  createdAt: now,
                  updatedAt: now,
                } as never,
              });
              yield* PubSub.publish(pubsub, {
                type: "turn.terminal",
                driver: ProviderDriverKind.make("devReplay"),
                providerThreadId,
                providerTurnId,
                runOrdinal: PositiveInt.make(turnInput.runOrdinal),
                status: "completed",
                failure: null,
                threadDisposition: "reusable",
              });
            }),
          respondToRuntimeRequest: (
            response: ProviderAdapter.ProviderAdapterV2RuntimeRequestResponseInput,
          ) =>
            Effect.sync(() => {
              runtimeResponses.push(response);
            }),
          interruptTurn: () => Effect.void,
        } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;

        return sessionRuntime;
      }),
  } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];

  const instance = {
    instanceId: ProviderInstanceId.make("dev-fake"),
    driverKind: ProviderDriverKind.make("devReplay"),
    enabled: true,
    orchestrationAdapter: adapter,
  } as unknown as ProviderInstance;

  return {
    instance,
    getOpenCalls: () => openCalls,
    seenNativeHasTurns,
    seenPrompts,
    seenPolicies,
    runtimeResponses,
  };
}

describe("WorkshopGroupTurnRunner", () => {
  it.effect(
    "reuses warm sessionless provider runtimes across turns, declines tool approvals, and evicts on room close",
    () => {
      const fake = makeFakeProviderInstance({
        replies: ["Hi &hermes — hello!", "(pass)"],
        emitPendingApproval: true,
      });
      const registryLayer = Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (id: ProviderInstanceId) =>
          Effect.succeed(id === ProviderInstanceId.make("dev-fake") ? fake.instance : undefined),
      } as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]);

      const runnerLayer = WorkshopGroupTurnRunner.layer.pipe(
        Layer.provide(Layer.mergeAll(registryLayer, NodeCrypto.layer)),
      );

      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make("dev-fake"),
        model: "fast-model",
      };

      return Effect.gen(function* () {
        const runner = yield* WorkshopGroupTurnRunner.WorkshopGroupTurnRunner;

        const first = yield* runner.runTurn({
          roomId: "room-1",
          projectId: ProjectId.make("proj-1"),
          agentId: "agent-helper1",
          agentName: "Helper1",
          cwd: "/workspace/demo",
          modelSelection,
          prompt: "BOOTSTRAP_PREAMBLE\n\nSay hi to &hermes",
          warmPrompt: "Say hi to &hermes",
          bootstrapFingerprint: "fp-v1",
        });
        assert.strictEqual(first.text, "Hi &hermes — hello!");
        assert.isFalse(first.interrupted);
        assert.strictEqual(first.model, "executed-fast-model");
        assert.strictEqual(first.turnTokenUsage?.inputTokens, 120);
        assert.strictEqual(fake.getOpenCalls(), 1);
        assert.deepStrictEqual(fake.seenNativeHasTurns, [false]);
        assert.strictEqual(fake.seenPrompts[0], "BOOTSTRAP_PREAMBLE\n\nSay hi to &hermes");
        assert.strictEqual(fake.seenPolicies[0]?.approvalPolicy, "never");
        assert.strictEqual(
          (fake.seenPolicies[0]?.sandboxPolicy as { readonly type?: string } | undefined)?.type,
          "readOnly",
        );
        assert.strictEqual(fake.runtimeResponses[0]?.decision, "decline");

        const second = yield* runner.runTurn({
          roomId: "room-1",
          projectId: ProjectId.make("proj-1"),
          agentId: "agent-helper1",
          agentName: "Helper1",
          cwd: "/workspace/demo",
          modelSelection,
          prompt: "BOOTSTRAP_PREAMBLE\n\nRound 1 follow-up",
          warmPrompt: "Round 1 follow-up",
          bootstrapFingerprint: "fp-v1",
        });
        assert.strictEqual(second.text, "(pass)");
        assert.strictEqual(fake.getOpenCalls(), 1);
        assert.deepStrictEqual(fake.seenNativeHasTurns, [false, true]);
        // Warm turn with matching fingerprint sends delta only (no preamble cache busting).
        assert.strictEqual(fake.seenPrompts[1], "Round 1 follow-up");

        yield* runner.evictRoom("room-1");
        yield* runner.runTurn({
          roomId: "room-1",
          projectId: ProjectId.make("proj-1"),
          agentId: "agent-helper1",
          agentName: "Helper1",
          cwd: "/workspace/demo",
          modelSelection,
          prompt: "BOOTSTRAP_PREAMBLE\n\nFull replay + After eviction",
          warmPrompt: "After eviction",
          bootstrapFingerprint: "fp-v1",
        });
        assert.strictEqual(fake.getOpenCalls(), 2);
        // Cold turn after eviction sends full coldPrompt with history replay.
        assert.strictEqual(
          fake.seenPrompts[2],
          "BOOTSTRAP_PREAMBLE\n\nFull replay + After eviction",
        );
      }).pipe(Effect.scoped, Effect.provide(runnerLayer));
    },
  );
});
