import { assert, it } from "@effect/vitest";
import {
  allocateAgents,
  assessComplexity,
  buildInitialCriteria,
  buildInterviewQuestions,
  buildWorkflowPlan,
} from "./workshopFactoryPlan.ts";

it("keeps simple tasks on a direct single-session workflow path", () => {
  const assessment = assessComplexity("Fix a small typo in the settings tooltip label");
  assert.equal(assessment.level, "simple");

  const questions = buildInterviewQuestions(
    "Fix a small typo in the settings tooltip label",
    assessment,
  );
  assert.equal(questions.length, 1);

  const plan = buildWorkflowPlan({
    objective: "Fix a small typo in the settings tooltip label",
    assessment,
    autonomy: "balanced",
    questions,
    criteria: buildInitialCriteria("Fix a small typo in the settings tooltip label", assessment),
    verificationCommand: "vp test run",
    budget: { maxSessions: 4, maxSteps: 8, maxRetries: 2, maxDurationMinutes: 30 },
    now: "2026-12-17T00:00:00.000Z",
  });

  assert.equal(plan.agents.length, 1);
  assert.equal(plan.agents[0]?.role, "lead");
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.approval.kind, "plan");
  assert.equal(plan.approval.status, "pending");
});

it("adapts complexity, interview depth, and agent allocation for complex multi-system objectives", () => {
  const objective =
    "Build a full-stack social media sentiment analysis platform with database migrations, OAuth security, parallel ingestion pipeline, and e2e verification";
  const assessment = assessComplexity(objective);
  assert.equal(assessment.level, "complex");
  assert.isAtLeast(assessment.score, 14);

  const questions = buildInterviewQuestions(objective, assessment);
  assert.equal(questions.length, 5);

  const agents = allocateAgents(assessment, {
    maxSessions: 3,
    maxSteps: 10,
    maxRetries: 2,
    maxDurationMinutes: 60,
  });
  assert.deepEqual(
    agents.map((a) => a.role),
    ["architect", "implementer", "verifier"],
  );

  // Respects tighter session budget
  const singleSession = allocateAgents(assessment, {
    maxSessions: 1,
    maxSteps: 10,
    maxRetries: 2,
    maxDurationMinutes: 60,
  });
  assert.equal(singleSession.length, 1);
});

it("reassesses complexity when interview answers clarify uncertainty or add risk", () => {
  const initial = assessComplexity("Add a settings view for export preferences");
  const questions = buildInterviewQuestions("Add a settings view for export preferences", initial);
  const answered = questions.map((q) => ({
    ...q,
    answer:
      "Add database sqlite migration and OAuth token security validation plus integration tests across client and server.",
  }));
  const reassessed = assessComplexity("Add a settings view for export preferences", answered);
  assert.isAbove(reassessed.dimensions.risk, initial.dimensions.risk);
  assert.isAbove(reassessed.dimensions.dependencies, initial.dimensions.dependencies);
});

it("marks every step consequential in supervised autonomy while keeping budgets enforced", () => {
  const objective = "Add a new export command and API endpoint";
  const assessment = assessComplexity(objective);
  const questions = buildInterviewQuestions(objective, assessment);
  const plan = buildWorkflowPlan({
    objective,
    assessment,
    autonomy: "supervised",
    questions,
    criteria: buildInitialCriteria(objective, assessment),
    verificationCommand: null,
    budget: { maxSessions: 3, maxSteps: 2, maxRetries: 1, maxDurationMinutes: 20 },
    now: "2026-12-17T00:00:00.000Z",
  });

  assert.equal(plan.steps.length, 2);
  assert.isTrue(plan.steps.every((step) => step.consequential));
  assert.isTrue(plan.steps.every((step) => step.maxRetries === 1));
});
