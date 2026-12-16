import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type GitRunStackedActionInput,
  type OrchestrationV2ThreadShellSnapshot,
  type ServerProvider,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "./orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "./persistence/Migrations.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as WorkshopFactory from "./WorkshopFactory.ts";

function makeTestEnv(options?: {
  readonly isGitRepo?: boolean;
  readonly verificationExitCode?: number;
  readonly turnStatus?: "running" | "completed" | "failed";
}) {
  const isGitRepo = options?.isGitRepo ?? true;
  let verificationExitCode = options?.verificationExitCode ?? 0;
  let turnStatus = options?.turnStatus ?? "completed";
  const launchedCalls: ThreadLaunchService.ThreadLaunchInput[] = [];
  const committedCalls: GitRunStackedActionInput[] = [];
  let threadCounter = 0;

  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("dev-replay"),
    driver: ProviderDriverKind.make("devReplay"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: IsoDateTime.make("2026-12-17T00:00:00.000Z"),
    models: [
      {
        slug: "showcase",
        name: "Showcase",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };

  const projectLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      Effect.succeed(
        id === ProjectId.make("proj-1")
          ? Option.some({
              id: ProjectId.make("proj-1"),
              title: "Demo Project",
              workspaceRoot: "/workspace/demo",
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-12-17T00:00:00.000Z",
              updatedAt: "2026-12-17T00:00:00.000Z",
              archivedAt: null,
              deletedAt: null,
            })
          : Option.none(),
      ),
  } as unknown as ProjectService.ProjectService["Service"]);

  const providerLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
    getProviders: Effect.succeed([provider]),
  } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

  const launchLayer = Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
    launch: (input: ThreadLaunchService.ThreadLaunchInput) =>
      Effect.sync(() => {
        launchedCalls.push(input);
        threadCounter += 1;
        const threadId = ThreadId.make(`thread-${threadCounter}`);
        const branch =
          input.workspaceStrategy.type === "worktree"
            ? (input.workspaceStrategy.branch ?? "workshop/factory-test")
            : input.workspaceStrategy.type === "existing_worktree"
              ? (input.workspaceStrategy.branch ?? "workshop/factory-test")
              : null;
        const worktreePath =
          input.workspaceStrategy.type === "worktree"
            ? "/workspace/demo-worktrees/factory"
            : input.workspaceStrategy.type === "existing_worktree"
              ? input.workspaceStrategy.worktreePath
              : null;
        return {
          threadId,
          resumed: false,
          projection: {
            thread: {
              worktreePath,
              branch,
            },
            runs: [
              {
                id: RunId.make(`run-${threadCounter}`),
                userMessageId: input.initialMessage?.messageId ?? null,
              },
            ],
          },
        } as unknown as ThreadLaunchService.ThreadLaunchResult;
      }),
  } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]);

  const threadMgmtLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    sendToThread: () =>
      Effect.succeed({
        run: { id: RunId.make(`run-followup-${++threadCounter}`) },
      }),
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed({
        id: threadId,
        worktreePath: isGitRepo ? "/workspace/demo-worktrees/factory" : null,
        branch: isGitRepo ? "workshop/factory-run-simple-1" : null,
        activeRunId: turnStatus === "running" ? RunId.make(`run-${threadCounter}`) : null,
        latestRunId: RunId.make(`run-${threadCounter}`),
        latestRunCompletedAt: turnStatus === "completed" ? "2026-12-17T00:00:00.000Z" : null,
        status: turnStatus,
        lastError: turnStatus === "failed" ? "Simulated provider turn error" : null,
      } as unknown as OrchestrationV2ThreadShellSnapshot),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const gitLayer = Layer.succeed(GitWorkflowService.GitWorkflowService, {
    repositoryRoot: () => Effect.succeed(isGitRepo ? "/workspace/demo" : null),
    currentBranch: () => Effect.succeed(isGitRepo ? "main" : null),
    runStackedAction: (input: GitRunStackedActionInput) =>
      Effect.sync(() => {
        committedCalls.push(input);
        return {
          action: "commit",
          branch: { status: "skipped_not_requested" },
          commit: {
            status: "created",
            commitSha: "abcdef1234567890abcdef1234567890abcdef12",
            subject: input.commitMessage ?? "commit",
          },
          push: { status: "skipped_not_requested" },
          pr: { status: "skipped_not_requested" },
          toast: { title: "Committed", description: "Committed locally" },
        };
      }),
  } as unknown as GitWorkflowService.GitWorkflowService["Service"]);

  const processLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: () =>
      Effect.succeed({
        stdout: verificationExitCode === 0 ? "all checks passed" : "",
        stderr: verificationExitCode === 0 ? "" : "test failed",
        code: ChildProcessSpawner.ExitCode(verificationExitCode),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
  });

  const layer = Layer.mergeAll(
    NodeSqliteClient.layer({ filename: ":memory:" }),
    NodeCrypto.layer,
    projectLayer,
    providerLayer,
    launchLayer,
    threadMgmtLayer,
    gitLayer,
    processLayer,
  );

  return {
    layer,
    launchedCalls,
    committedCalls,
    setVerificationExitCode: (code: number) => {
      verificationExitCode = code;
    },
    setTurnStatus: (status: "running" | "completed" | "failed") => {
      turnStatus = status;
    },
  };
}

it.effect(
  "completes interview, plan approval, same-engine isolated execution, verification, and verified local commit",
  () => {
    const env = makeTestEnv();
    return Effect.gen(function* () {
      yield* runMigrations();
      const socketA = yield* WorkshopFactory.make;
      const socketB = yield* WorkshopFactory.make;

      // Rejects unknown provider
      const badProvider = yield* Effect.exit(
        socketA({
          action: {
            type: "create",
            id: "bad-run",
            projectId: ProjectId.make("proj-1"),
            objective: "Fix a small typo in tooltip",
            providerInstanceId: ProviderInstanceId.make("missing-provider"),
            model: "showcase",
            autonomy: "balanced",
            budget: { maxSessions: 2, maxSteps: 5, maxRetries: 1, maxDurationMinutes: 30 },
          },
        }),
      );
      assert.isTrue(badProvider._tag === "Failure");

      // Create valid run locked to dev-replay / showcase
      const created = yield* socketA({
        action: {
          type: "create",
          id: "run-simple-1",
          projectId: ProjectId.make("proj-1"),
          objective: "Fix a small typo in the settings tooltip label",
          providerInstanceId: ProviderInstanceId.make("dev-replay"),
          model: "showcase",
          autonomy: "balanced",
          budget: { maxSessions: 2, maxSteps: 6, maxRetries: 2, maxDurationMinutes: 30 },
        },
      });
      assert.equal(created.run?.status, "interviewing");
      assert.equal(created.run?.complexity.level, "simple");
      assert.equal(created.run?.questions.length, 1);

      // Answer interview
      const planned = yield* socketA({
        action: {
          type: "answerInterview",
          runId: "run-simple-1",
          answers: [
            { id: "q-scope", answer: "Only fix the tooltip label copy, leave layout untouched." },
          ],
          criteria: [
            { id: "crit-objective", text: "Tooltip typo is corrected.", mandatory: true },
            { id: "crit-verification", text: "Verification command passes.", mandatory: true },
          ],
          verificationCommand: "echo ok",
        },
      });
      assert.equal(planned.run?.status, "awaiting_approval");
      assert.isNotNull(planned.review);
      const planApprovalId = planned.run?.approvals.find((a) => a.kind === "plan")?.id;
      if (!planApprovalId || !planned.review)
        throw new Error("Expected plan approval & review token");

      // Cross-socket approval token must be rejected
      const crossSocket = yield* Effect.exit(
        socketB({
          action: {
            type: "approve",
            runId: "run-simple-1",
            approvalId: planApprovalId,
            review: planned.review,
            decision: "approved",
          },
        }),
      );
      assert.isTrue(crossSocket._tag === "Failure");

      // Approve plan on same socket
      const approved = yield* socketA({
        action: {
          type: "approve",
          runId: "run-simple-1",
          approvalId: planApprovalId,
          review: planned.review,
          decision: "approved",
        },
      });
      assert.equal(approved.run?.status, "running");

      // Execute step 1 -> launches thread on isolated worktree with locked provider/model
      const step1 = yield* socketA({
        action: { type: "executeStep", runId: "run-simple-1", stepId: "step-implement" },
      });
      assert.equal(env.launchedCalls.length, 1);
      assert.equal(
        env.launchedCalls[0]?.modelSelection.instanceId,
        ProviderInstanceId.make("dev-replay"),
      );
      assert.equal(env.launchedCalls[0]?.modelSelection.model, "showcase");
      assert.equal(env.launchedCalls[0]?.workspaceStrategy.type, "worktree");
      assert.equal(step1.run?.delivery.branch, "workshop/factory-run-simple-1");
      assert.equal(step1.run?.steps[0]?.status, "completed");

      // Execute step 2 -> reuses lead role session (no extra thread spawned)
      const step2 = yield* socketA({
        action: { type: "executeStep", runId: "run-simple-1", stepId: "step-verify" },
      });
      assert.equal(env.launchedCalls.length, 1);
      assert.equal(step2.run?.steps[1]?.status, "completed");

      // Delivery must be blocked before mandatory criteria + verification pass
      const blockedDelivery = yield* Effect.exit(
        socketA({
          action: {
            type: "requestDelivery",
            runId: "run-simple-1",
            commitMessage: "fix: tooltip typo",
          },
        }),
      );
      assert.isTrue(blockedDelivery._tag === "Failure");

      // Run deterministic verification + mark objective criterion satisfied
      const verifiedCmd = yield* socketA({
        action: { type: "runVerification", runId: "run-simple-1" },
      });
      assert.isTrue(verifiedCmd.run?.verifications[0]?.passed);

      const allMet = yield* socketA({
        action: {
          type: "updateCriterion",
          runId: "run-simple-1",
          criterionId: "crit-objective",
          status: "satisfied",
          evidence: "Reviewed diff on isolated branch.",
        },
      });
      assert.equal(allMet.run?.status, "verified");

      // Request delivery approval, then execute local commit strictly on isolated branch
      const deliveryProposal = yield* socketA({
        action: {
          type: "requestDelivery",
          runId: "run-simple-1",
          commitMessage: "fix: tooltip typo",
        },
      });
      const deliveryApprovalId = deliveryProposal.run?.approvals.find(
        (a) => a.kind === "delivery" && a.status === "pending",
      )?.id;
      if (!deliveryApprovalId || !deliveryProposal.review) {
        throw new Error("Expected delivery approval and review token");
      }

      const delivered = yield* socketA({
        action: {
          type: "deliver",
          runId: "run-simple-1",
          approvalId: deliveryApprovalId,
          review: deliveryProposal.review,
          commitMessage: "fix: tooltip typo",
        },
      });
      assert.equal(delivered.run?.status, "delivered");
      assert.equal(delivered.run?.delivery.commitSha, "abcdef1234567890abcdef1234567890abcdef12");
      assert.equal(env.committedCalls.length, 1);
      assert.equal(env.committedCalls[0]?.action, "commit");
      assert.equal(env.committedCalls[0]?.expectedBranch, "workshop/factory-run-simple-1");
    }).pipe(Effect.provide(env.layer));
  },
);

it.effect("reconciles running runs to interrupted on startup and enforces retry budgets", () => {
  const env = makeTestEnv({ turnStatus: "failed" });
  return Effect.gen(function* () {
    yield* runMigrations();
    const socketBeforeRestart = yield* WorkshopFactory.make;

    yield* socketBeforeRestart({
      action: {
        type: "create",
        id: "run-recovery-1",
        projectId: ProjectId.make("proj-1"),
        objective: "Fix a small label typo",
        providerInstanceId: ProviderInstanceId.make("dev-replay"),
        model: "showcase",
        autonomy: "balanced",
        budget: { maxSessions: 1, maxSteps: 4, maxRetries: 1, maxDurationMinutes: 30 },
      },
    });
    const planned = yield* socketBeforeRestart({
      action: {
        type: "answerInterview",
        runId: "run-recovery-1",
        answers: [{ id: "q-scope", answer: "Fix label only." }],
        criteria: [{ id: "crit-objective", text: "Label fixed.", mandatory: true }],
        verificationCommand: null,
      },
    });
    const planId = planned.run?.approvals[0]?.id;
    if (!planId || !planned.review) throw new Error("Expected plan approval");
    yield* socketBeforeRestart({
      action: {
        type: "approve",
        runId: "run-recovery-1",
        approvalId: planId,
        review: planned.review,
        decision: "approved",
      },
    });

    // Simulate process restart while run is active
    const reconciled = yield* WorkshopFactory.reconcileInterruptedOnStartup();
    assert.equal(reconciled, 1);

    const socketAfterRestart = yield* WorkshopFactory.make;
    // Resume without fresh inspection review token must fail
    const resumeWithoutToken = yield* Effect.exit(
      socketAfterRestart({ action: { type: "resume", runId: "run-recovery-1" } }),
    );
    assert.isTrue(resumeWithoutToken._tag === "Failure");

    // Inspect to get fresh recovery review token, then confirm resume
    const inspected = yield* socketAfterRestart({
      action: { type: "get", runId: "run-recovery-1" },
    });
    assert.equal(inspected.run?.status, "interrupted");
    if (!inspected.review) throw new Error("Expected recovery review token");

    const resumed = yield* socketAfterRestart({
      action: { type: "resume", runId: "run-recovery-1", review: inspected.review },
    });
    assert.equal(resumed.run?.status, "running");

    // Execute step (fails due to simulated turn failure), retry once (allowed), fail again -> budget exhausted!
    const failed1 = yield* socketAfterRestart({
      action: { type: "executeStep", runId: "run-recovery-1", stepId: "step-implement" },
    });
    assert.equal(failed1.run?.steps[0]?.status, "failed");

    const retried = yield* socketAfterRestart({
      action: { type: "retryStep", runId: "run-recovery-1", stepId: "step-implement" },
    });
    assert.equal(retried.run?.steps[0]?.retries, 1);

    const failed2 = yield* socketAfterRestart({
      action: { type: "executeStep", runId: "run-recovery-1", stepId: "step-implement" },
    });
    assert.equal(failed2.run?.status, "blocked");

    const retryExhausted = yield* Effect.exit(
      socketAfterRestart({
        action: { type: "retryStep", runId: "run-recovery-1", stepId: "step-implement" },
      }),
    );
    assert.isTrue(retryExhausted._tag === "Failure");
  }).pipe(Effect.provide(env.layer));
});
