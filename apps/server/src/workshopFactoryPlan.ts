import type {
  WorkshopFactoryAgentAllocation,
  WorkshopFactoryApproval,
  WorkshopFactoryAutonomy,
  WorkshopFactoryBudget,
  WorkshopFactoryComplexity,
  WorkshopFactoryComplexityAssessment,
  WorkshopFactoryCriterion,
  WorkshopFactoryInterviewQuestion,
  WorkshopFactoryStep,
} from "@t3tools/contracts";

type Dimension = 1 | 2 | 3;

const clampDimension = (value: number): Dimension => {
  if (value <= 1) return 1;
  if (value >= 3) return 3;
  return 2;
};

const HIGH_SCOPE_RE =
  /\b(application|platform|system|full[- ]?stack|end[- ]?to[- ]?end|multi[- ]?(service|tenant|agent|platform)|redesign|architecture|pipeline|dashboard|factory|framework)\b/iu;
const MEDIUM_SCOPE_RE =
  /\b(feature|workflow|endpoint|component|view|panel|page|service|module|integration|refactor|command|api|settings|sync)\b/iu;
const SIMPLE_SCOPE_RE =
  /\b(typo|copy|rename|label|tooltip|button|badge|color|spacing|small|simple|quick|single|minor|fix)\b/iu;

const HIGH_DEPENDENCY_RE =
  /\b(database|sqlite|postgres|migration|oauth|auth|webhook|third[- ]?party|stripe|graphql|websocket|queue|worker|docker|kubernetes|sdk|git worktree)\b/iu;
const MEDIUM_DEPENDENCY_RE =
  /\b(api|http|rpc|schema|contract|state|store|storage|cache|config|cli|package|plugin|provider)\b/iu;

const HIGH_RISK_RE =
  /\b(security|auth|authorization|permission|credential|secret|token|billing|payment|delete|drop|migration|production|autonomous|execution|sandbox|encryption)\b/iu;
const MEDIUM_RISK_RE =
  /\b(persist|checkpoint|recovery|concurrency|parallel|git|branch|commit|merge|deploy|retry|budget)\b/iu;

const PARALLEL_RE =
  /\b(frontend|backend|ui|server|client|mobile|desktop|web|multiple|parallel|both|across|pipeline|ingestion|analytics|ml|model)\b/iu;

const VERIFICATION_HEAVY_RE =
  /\b(e2e|browser|integration|benchmark|evaluation|dataset|contract|regression|security|migration|cross[- ]?platform)\b/iu;

export function assessComplexity(
  objective: string,
  questions: readonly WorkshopFactoryInterviewQuestion[] = [],
): WorkshopFactoryComplexityAssessment {
  const answeredText = questions
    .map((item) => item.answer.trim())
    .filter((answer) => answer.length > 0)
    .join(" ");
  const combined = `${objective.trim()} ${answeredText}`.trim();
  const wordCount = objective.trim().split(/\s+/u).filter(Boolean).length;

  let scope = 1;
  if (HIGH_SCOPE_RE.test(combined)) scope = 3;
  else if (MEDIUM_SCOPE_RE.test(combined) || wordCount >= 12) scope = 2;
  if (SIMPLE_SCOPE_RE.test(objective) && !HIGH_SCOPE_RE.test(combined) && scope > 1) {
    scope -= 1;
  }

  const unansweredRequired = questions.filter((q) => q.required && q.answer.trim().length === 0);
  let uncertainty = 2;
  if (questions.length > 0 && unansweredRequired.length === 0) {
    uncertainty = answeredText.length >= 40 ? 1 : 2;
  } else if (wordCount <= 8 && HIGH_SCOPE_RE.test(objective)) {
    uncertainty = 3;
  } else if (SIMPLE_SCOPE_RE.test(objective) && wordCount >= 5) {
    uncertainty = 1;
  }

  let dependencies = 1;
  if (HIGH_DEPENDENCY_RE.test(combined)) dependencies = 3;
  else if (MEDIUM_DEPENDENCY_RE.test(combined)) dependencies = 2;

  let risk = 1;
  if (HIGH_RISK_RE.test(combined)) risk = 3;
  else if (MEDIUM_RISK_RE.test(combined)) risk = 2;

  let verification = 1;
  if (VERIFICATION_HEAVY_RE.test(combined) || risk === 3) verification = 3;
  else if (scope >= 2 || dependencies >= 2 || risk >= 2) verification = 2;

  let parallelizability = 1;
  if (scope === 3 && PARALLEL_RE.test(combined)) parallelizability = 3;
  else if (scope >= 2 || PARALLEL_RE.test(combined)) parallelizability = 2;

  const dimensions = {
    scope: clampDimension(scope),
    uncertainty: clampDimension(uncertainty),
    dependencies: clampDimension(dependencies),
    risk: clampDimension(risk),
    verification: clampDimension(verification),
    parallelizability: clampDimension(parallelizability),
  };

  const score =
    dimensions.scope +
    dimensions.uncertainty +
    dimensions.dependencies +
    dimensions.risk +
    dimensions.verification +
    dimensions.parallelizability;

  const level: WorkshopFactoryComplexity =
    score <= 9 ? "simple" : score <= 13 ? "moderate" : "complex";

  const rationale =
    level === "simple"
      ? `Score ${score}/18: narrow scope and low risk justify a direct single-session path with deterministic verification.`
      : level === "moderate"
        ? `Score ${score}/18: multi-part changes or integration boundaries justify structured planning and independent verification.`
        : `Score ${score}/18: broad scope, dependencies, or elevated risk justify staged architecture, bounded orchestration, and independent verification.`;

  return { level, score, dimensions, rationale };
}

export function buildInterviewQuestions(
  objective: string,
  assessment: WorkshopFactoryComplexityAssessment,
): WorkshopFactoryInterviewQuestion[] {
  if (assessment.level === "simple") {
    return [
      {
        id: "q-scope",
        question: "Confirm the exact change and what must stay untouched.",
        hint: `Keep the scope tight for: ${objective.slice(0, 120)}`,
        answer: "",
        required: true,
      },
    ];
  }

  if (assessment.level === "moderate") {
    return [
      {
        id: "q-scope",
        question: "What are the concrete boundaries and explicit non-goals for this task?",
        hint: "Name the target surface, expected user behavior, and anything out of scope.",
        answer: "",
        required: true,
      },
      {
        id: "q-constraints",
        question: "Are there existing patterns, APIs, or safety constraints to preserve?",
        hint: "List existing modules to extend or dependencies/behaviors not to change.",
        answer: "",
        required: true,
      },
      {
        id: "q-verification",
        question: "Which deterministic checks prove this change works?",
        hint: "Example: test command, typecheck, build, or acceptance walkthrough.",
        answer: "",
        required: false,
      },
    ];
  }

  return [
    {
      id: "q-scope",
      question: "What is the minimal V1 deliverable and what should be deferred?",
      hint: "Define the first shippable slice so execution does not expand scope.",
      answer: "",
      required: true,
    },
    {
      id: "q-architecture",
      question: "Which existing systems, data stores, or interfaces must this integrate with?",
      hint: "Call out schemas, auth boundaries, or upstream compatibility constraints.",
      answer: "",
      required: true,
    },
    {
      id: "q-risks",
      question: "What are the highest-risk failure modes or security boundaries?",
      hint: "Examples: data loss, unauthorized access, migrations, or external side effects.",
      answer: "",
      required: true,
    },
    {
      id: "q-verification",
      question: "What deterministic tests and evidence are required before local delivery?",
      hint: "Include automated commands plus manual/visual checks if applicable.",
      answer: "",
      required: true,
    },
    {
      id: "q-constraints",
      question: "Are there any constraints on libraries, platforms, or parallel work?",
      hint: "Note if zero new dependencies or specific OS compatibility is required.",
      answer: "",
      required: false,
    },
  ];
}

export function buildInitialCriteria(
  objective: string,
  assessment: WorkshopFactoryComplexityAssessment,
): WorkshopFactoryCriterion[] {
  const shortObjective =
    objective.trim().length > 140 ? `${objective.trim().slice(0, 137)}...` : objective.trim();
  const base: WorkshopFactoryCriterion[] = [
    {
      id: "crit-objective",
      text: `Deliver approved scope: ${shortObjective}`,
      mandatory: true,
      status: "pending",
      evidence: "",
    },
    {
      id: "crit-verification",
      text: "Deterministic verification checks pass with recorded evidence.",
      mandatory: true,
      status: "pending",
      evidence: "",
    },
  ];
  if (assessment.level !== "simple") {
    base.push({
      id: "crit-isolation",
      text: "Changes are verified on an isolated branch without modifying the target branch.",
      mandatory: true,
      status: "pending",
      evidence: "",
    });
  }
  return base;
}

export function allocateAgents(
  assessment: WorkshopFactoryComplexityAssessment,
  budget: WorkshopFactoryBudget,
): WorkshopFactoryAgentAllocation[] {
  if (assessment.level === "simple" || budget.maxSessions <= 1) {
    return [
      {
        role: "lead",
        title: "Lead engineer",
        isolatedSession: true,
        rationale:
          budget.maxSessions <= 1
            ? "Session budget allows one session; all workflow stages reuse this lead session."
            : "Simple complexity uses a single direct session without unnecessary role proliferation.",
        threadId: null,
      },
    ];
  }

  if (assessment.level === "moderate" || budget.maxSessions === 2) {
    return [
      {
        role: "implementer",
        title: "Implementation engineer",
        isolatedSession: true,
        rationale: "Plans and implements the approved scope within a dedicated session.",
        threadId: null,
      },
      {
        role: "verifier",
        title: "Independent verifier",
        isolatedSession: true,
        rationale:
          "Runs in a separate session from the implementer to review diffs and verify acceptance criteria independently.",
        threadId: null,
      },
    ];
  }

  const agents: WorkshopFactoryAgentAllocation[] = [
    {
      role: "architect",
      title: "Architect & planner",
      isolatedSession: true,
      rationale:
        "Establishes boundaries, contracts, and phased implementation steps before code edits.",
      threadId: null,
    },
    {
      role: "implementer",
      title: "Implementation engineer",
      isolatedSession: true,
      rationale: "Executes the approved implementation plan in the isolated workspace.",
      threadId: null,
    },
    {
      role: "verifier",
      title: "Independent verifier",
      isolatedSession: true,
      rationale:
        "Verifies behavior, regressions, and acceptance criteria in an isolated session separate from the implementer.",
      threadId: null,
    },
  ];
  return agents.slice(0, budget.maxSessions);
}

function buildContextBlock(
  objective: string,
  questions: readonly WorkshopFactoryInterviewQuestion[],
  criteria: readonly WorkshopFactoryCriterion[],
  verificationCommand: string | null,
): string {
  const answers = questions
    .filter((q) => q.answer.trim().length > 0)
    .map((q) => `- ${q.question}\n  Answer: ${q.answer.trim()}`)
    .join("\n");
  const criteriaLines = criteria
    .map((c) => `- [${c.mandatory ? "mandatory" : "optional"}] ${c.text}`)
    .join("\n");
  return [
    `Objective: ${objective}`,
    answers ? `Approved requirements interview:\n${answers}` : "",
    criteriaLines ? `Acceptance criteria:\n${criteriaLines}` : "",
    verificationCommand ? `Deterministic verification command: ${verificationCommand}` : "",
    "Guardrails: stay strictly within approved scope, do not push or merge branches, and report concrete evidence.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function isStepConsequential(
  stage: WorkshopFactoryStep["stage"],
  autonomy: WorkshopFactoryAutonomy,
  risk: number,
): boolean {
  if (autonomy === "supervised") return true;
  if (stage === "architecture") return risk >= 2;
  if (stage === "implementation") return autonomy === "balanced" && risk === 3;
  return false;
}

export function buildWorkflowPlan(input: {
  readonly objective: string;
  readonly assessment: WorkshopFactoryComplexityAssessment;
  readonly autonomy: WorkshopFactoryAutonomy;
  readonly questions: readonly WorkshopFactoryInterviewQuestion[];
  readonly criteria: readonly WorkshopFactoryCriterion[];
  readonly verificationCommand: string | null;
  readonly budget: WorkshopFactoryBudget;
  readonly now: string;
}): {
  readonly agents: WorkshopFactoryAgentAllocation[];
  readonly steps: WorkshopFactoryStep[];
  readonly approval: WorkshopFactoryApproval;
} {
  const agents = allocateAgents(input.assessment, input.budget);
  const hasRole = (role: WorkshopFactoryAgentAllocation["role"]) =>
    agents.some((agent) => agent.role === role);
  const context = buildContextBlock(
    input.objective,
    input.questions,
    input.criteria,
    input.verificationCommand,
  );
  const roleFor = (preferred: WorkshopFactoryAgentAllocation["role"]) =>
    hasRole(preferred) ? preferred : (agents[0]?.role ?? "lead");

  const makeStep = (spec: {
    id: string;
    title: string;
    stage: WorkshopFactoryStep["stage"];
    role: WorkshopFactoryAgentAllocation["role"];
    dependsOn: string[];
    instruction: string;
  }): WorkshopFactoryStep => ({
    id: spec.id,
    title: spec.title,
    stage: spec.stage,
    role: roleFor(spec.role),
    prompt: `${spec.instruction}\n\n${context}`.slice(0, 8192),
    dependsOn: spec.dependsOn,
    consequential: isStepConsequential(
      spec.stage,
      input.autonomy,
      input.assessment.dimensions.risk,
    ),
    status: "planned",
    threadId: null,
    runId: null,
    retries: 0,
    maxRetries: input.budget.maxRetries,
    summary: "",
    error: null,
    updatedAt: input.now,
  });

  let steps: WorkshopFactoryStep[];
  if (input.assessment.level === "simple") {
    steps = [
      makeStep({
        id: "step-implement",
        title: "Implement approved change",
        stage: "implementation",
        role: "lead",
        dependsOn: [],
        instruction:
          "Implement the minimal, clean change for the approved objective directly in this workspace and summarize files changed.",
      }),
      makeStep({
        id: "step-verify",
        title: "Verify behavior and checks",
        stage: "verification",
        role: "lead",
        dependsOn: ["step-implement"],
        instruction:
          "Run the applicable deterministic checks, verify every acceptance criterion, and report exact commands and results.",
      }),
    ];
  } else if (input.assessment.level === "moderate") {
    steps = [
      makeStep({
        id: "step-plan",
        title: "Inspect codebase and produce slice plan",
        stage: "planning",
        role: "implementer",
        dependsOn: [],
        instruction:
          "Inspect the relevant repository files and produce a concise, minimal implementation plan covering exact files, edge cases, and verification steps.",
      }),
      makeStep({
        id: "step-implement",
        title: "Implement planned changes",
        stage: "implementation",
        role: "implementer",
        dependsOn: ["step-plan"],
        instruction:
          "Implement the planned changes incrementally while preserving existing conventions and avoiding unrelated refactors.",
      }),
      makeStep({
        id: "step-verify",
        title: "Independent verification and review",
        stage: "verification",
        role: "verifier",
        dependsOn: ["step-implement"],
        instruction:
          "Independently inspect the diff, run deterministic verification checks, check every mandatory acceptance criterion, and report any defects with evidence.",
      }),
    ];
  } else {
    steps = [
      makeStep({
        id: "step-architecture",
        title: "Design architecture and boundaries",
        stage: "architecture",
        role: "architect",
        dependsOn: [],
        instruction:
          "Analyze existing architecture, define minimal additive boundaries, list trade-offs and risks, and outline the ordered implementation slices.",
      }),
      makeStep({
        id: "step-implement",
        title: "Implement slices in isolated workspace",
        stage: "implementation",
        role: "implementer",
        dependsOn: ["step-architecture"],
        instruction:
          "Implement the approved architecture in clean, verifiable slices inside the isolated workspace without expanding scope.",
      }),
      makeStep({
        id: "step-verify",
        title: "Independent deterministic verification",
        stage: "verification",
        role: "verifier",
        dependsOn: ["step-implement"],
        instruction:
          "Independently execute verification commands, validate every mandatory acceptance criterion, and document concrete pass/fail evidence.",
      }),
      makeStep({
        id: "step-review",
        title: "Final readiness and risk review",
        stage: "review",
        role: "verifier",
        dependsOn: ["step-verify"],
        instruction:
          "Review the full branch diff for security, regressions, and scope fidelity before local delivery approval.",
      }),
    ];
  }

  if (steps.length > input.budget.maxSteps) {
    steps = steps.slice(0, input.budget.maxSteps);
  }

  const approval: WorkshopFactoryApproval = {
    id: "approval-plan",
    kind: "plan",
    stepId: null,
    title: `Approve ${input.assessment.level} workflow plan (${steps.length} steps, ${agents.length} ${agents.length === 1 ? "session" : "sessions"})`,
    rationale: input.assessment.rationale,
    alternatives: [
      "Revise interview answers or acceptance criteria to narrow scope before execution.",
      "Switch autonomy level or tighten resource budgets before approving.",
    ],
    risks: [
      input.assessment.dimensions.risk >= 3
        ? "Elevated risk detected (security, persistence, or boundary changes); review step outputs carefully."
        : "Agent sessions will modify files in the isolated workspace using the locked coding engine.",
      input.verificationCommand
        ? `Verification relies on command: ${input.verificationCommand}`
        : "No automated verification command configured yet; mandatory criteria will require recorded verification before delivery.",
    ],
    consequences: `Approving enables execution of up to ${steps.length} workflow steps across at most ${agents.length} same-engine session(s), capped at ${input.budget.maxRetries} retries per step and ${input.budget.maxDurationMinutes} minutes.`,
    status: "pending",
    createdAt: input.now,
    decidedAt: null,
  };

  return { agents, steps, approval };
}
