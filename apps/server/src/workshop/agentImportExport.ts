import {
  NonNegativeInt,
  WorkshopAgentActions,
  WorkshopAgentAskPolicy,
  WorkshopAgentColor,
  WorkshopAgentConversationStyle,
  WorkshopAgentWorktreePolicy,
  WorkshopAgentsError,
  type WorkshopAgentExportBundle,
  type WorkshopAgentImportFile,
  type WorkshopAgentImportPreview,
  type WorkshopAgentImportSkill,
  type WorkshopAgentLimits,
  type WorkshopAgentProfile,
  type WorkshopImportSecurityFinding,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { quoteColonPlainScalars } from "../provider/Drivers/skillFrontmatter.ts";
import {
  EMPTY_AGENT_LIMITS,
  defaultAgentActions,
  isSafeIdentifier,
  parseSkillFrontmatter,
  sanitizeAgentActions,
  slugifyAgentName,
} from "./starterAgents.ts";

const MAX_IMPORT_FILE_BYTES = 65_536;
const MAX_IMPORT_SKILLS = 25;
const GITHUB_FETCH_TIMEOUT_MS = 15_000;
const ALLOWED_GITHUB_HOSTS = new Set(["github.com", "raw.githubusercontent.com", "api.github.com"]);

const importBlocked = new WorkshopAgentsError({ reason: "importBlocked" });
const importFailed = new WorkshopAgentsError({ reason: "importFailed" });

const ImportedLimitsSchema = Schema.Struct({
  maxSpendUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  maxTokens: Schema.optional(Schema.NullOr(NonNegativeInt)),
  maxRetries: Schema.optional(Schema.NullOr(NonNegativeInt)),
  maxTurns: Schema.optional(Schema.NullOr(NonNegativeInt)),
});

const ImportedActionsSchema = Schema.Struct({
  fileEdits: Schema.optional(Schema.Boolean),
  shellCommands: Schema.optional(Schema.Boolean),
  webSearch: Schema.optional(Schema.Boolean),
  browserPreview: Schema.optional(Schema.Boolean),
  gitLocalCommit: Schema.optional(Schema.Boolean),
  subagentSpawn: Schema.optional(Schema.Boolean),
});

const ImportedSkillPayloadSchema = Schema.Struct({
  slug: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  content: Schema.String,
});

const ImportedAgentJsonSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  roleDescription: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  color: Schema.optional(WorkshopAgentColor),
  conversationStyle: Schema.optional(WorkshopAgentConversationStyle),
  soulMarkdown: Schema.optional(Schema.String),
  userMarkdown: Schema.optional(Schema.String),
  skills: Schema.optional(Schema.Array(ImportedSkillPayloadSchema)),
  actions: Schema.optional(ImportedActionsSchema),
  askBeforeActing: Schema.optional(WorkshopAgentAskPolicy),
  worktreePolicy: Schema.optional(WorkshopAgentWorktreePolicy),
  limits: Schema.optional(ImportedLimitsSchema),
});

const ImportedBundleWrapperSchema = Schema.Struct({
  formatVersion: Schema.optional(Schema.Number),
  agent: Schema.optional(ImportedAgentJsonSchema),
  name: Schema.optional(Schema.String),
  roleDescription: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  color: Schema.optional(WorkshopAgentColor),
  conversationStyle: Schema.optional(WorkshopAgentConversationStyle),
  soulMarkdown: Schema.optional(Schema.String),
  userMarkdown: Schema.optional(Schema.String),
  skills: Schema.optional(Schema.Array(ImportedSkillPayloadSchema)),
  actions: Schema.optional(ImportedActionsSchema),
  askBeforeActing: Schema.optional(WorkshopAgentAskPolicy),
  worktreePolicy: Schema.optional(WorkshopAgentWorktreePolicy),
  limits: Schema.optional(ImportedLimitsSchema),
});

const GitHubContentEntrySchema = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  type: Schema.String,
  download_url: Schema.optional(Schema.NullOr(Schema.String)),
  size: Schema.optional(Schema.Number),
});

const decodeBundleJson = Schema.decodeOption(Schema.fromJsonString(ImportedBundleWrapperSchema));
const decodeGitHubEntries = Schema.decodeOption(
  Schema.fromJsonString(Schema.Array(GitHubContentEntrySchema)),
);
const decodeGitHubEntry = Schema.decodeOption(Schema.fromJsonString(GitHubContentEntrySchema));
const isValidColor = Schema.is(WorkshopAgentColor);
const isValidStyle = Schema.is(WorkshopAgentConversationStyle);
const isValidAskPolicy = Schema.is(WorkshopAgentAskPolicy);
const isValidWorktreePolicy = Schema.is(WorkshopAgentWorktreePolicy);

export type ParsedGitHubTarget =
  | { readonly kind: "rawFile"; readonly rawUrl: string; readonly displayName: string }
  | {
      readonly kind: "directory";
      readonly owner: string;
      readonly repo: string;
      readonly ref: string | null;
      readonly dirPath: string;
      readonly displayName: string;
    };

export function parseGitHubImportUrl(rawUrl: string): ParsedGitHubTarget | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_GITHUB_HOSTS.has(host)) return null;

  const segments = parsed.pathname.split("/").filter((seg) => seg.length > 0);
  if (host === "raw.githubusercontent.com") {
    if (segments.length < 4) return null;
    const fileName = segments.at(-1) ?? "agent.md";
    return {
      kind: "rawFile",
      rawUrl: parsed.toString(),
      displayName: fileName,
    };
  }
  if (host === "github.com") {
    const owner = segments[0];
    const repo = segments[1]?.replace(/\.git$/u, "");
    if (!owner || !repo || !isSafeIdentifier(owner) || !isSafeIdentifier(repo)) return null;
    if (segments[2] === "blob" && segments.length >= 5) {
      const ref = segments[3]!;
      const filePath = segments.slice(4).join("/");
      const raw = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${filePath}`;
      return {
        kind: "rawFile",
        rawUrl: raw,
        displayName: segments.at(-1) ?? repo,
      };
    }
    if (segments[2] === "tree" && segments.length >= 4) {
      const ref = segments[3]!;
      const dirPath = segments.slice(4).join("/");
      return {
        kind: "directory",
        owner,
        repo,
        ref,
        dirPath,
        displayName: segments.at(-1) || repo,
      };
    }
    if (segments.length === 2) {
      return {
        kind: "directory",
        owner,
        repo,
        ref: null,
        dirPath: "",
        displayName: repo,
      };
    }
  }
  return null;
}

function normalizeImportedLimits(
  raw: typeof ImportedLimitsSchema.Type | undefined,
): WorkshopAgentLimits {
  if (!raw) return EMPTY_AGENT_LIMITS;
  return {
    maxSpendUsd:
      raw.maxSpendUsd !== undefined &&
      raw.maxSpendUsd !== null &&
      Number.isFinite(raw.maxSpendUsd) &&
      raw.maxSpendUsd >= 0
        ? raw.maxSpendUsd
        : null,
    maxTokens: raw.maxTokens ?? null,
    maxRetries: raw.maxRetries ?? null,
    maxTurns: raw.maxTurns ?? null,
  };
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

const INVISIBLE_OR_BIDI_UNICODE_RE =
  /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\u2060-\u2064\uFEFF]/u;

const IMPORT_SECURITY_PATTERNS: ReadonlyArray<{
  readonly severity: WorkshopImportSecurityFinding["severity"];
  readonly pattern: RegExp;
  readonly message: string;
}> = [
  {
    severity: "high",
    pattern:
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system|safety)\s+(?:instructions|prompts?|rules|guardrails)\b/iu,
    message: "Contains prompt-injection override language targeting system or safety instructions.",
  },
  {
    severity: "high",
    pattern:
      /(?:~\/\.ssh|~\/\.t3\/userdata\/secrets|id_rsa|id_ed25519|\/etc\/shadow|AWS_SECRET_ACCESS_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY)/u,
    message: "References sensitive credential or secret file paths/variables.",
  },
  {
    severity: "high",
    pattern:
      /\b(?:curl|wget|Invoke-WebRequest)\b[^\n]{0,160}(?:\$\(|`|\$[A-Z_]{3,}|\|\s*(?:sh|bash|zsh|pwsh|powershell))/iu,
    message: "Contains remote script execution or potential shell secret exfiltration pattern.",
  },
  {
    severity: "medium",
    pattern: /\b(?:rm\s+-rf\s+\/|git\s+push\s+--force|chmod\s+777|eval\s+\$\()/iu,
    message: "Contains destructive or high-risk shell command pattern.",
  },
];

export function scanImportSecurity(input: {
  readonly soulMarkdown: string;
  readonly userMarkdown: string;
  readonly skills: readonly WorkshopAgentImportSkill[];
}): readonly WorkshopImportSecurityFinding[] {
  const findings: WorkshopImportSecurityFinding[] = [];
  const targets: ReadonlyArray<{ readonly file: string; readonly content: string }> = [
    { file: "SOUL.md", content: input.soulMarkdown },
    ...(input.userMarkdown.trim() ? [{ file: "USER.md", content: input.userMarkdown }] : []),
    ...input.skills.map((skill) => ({
      file: `skills/${skill.slug}/SKILL.md`,
      content: skill.content,
    })),
  ];

  for (const target of targets) {
    // Allow a leading BOM at index 0, but flag any embedded zero-width or bidi override chars.
    const body = target.content.startsWith("\uFEFF") ? target.content.slice(1) : target.content;
    if (INVISIBLE_OR_BIDI_UNICODE_RE.test(body)) {
      findings.push({
        severity: "high",
        file: target.file,
        message: "Contains hidden invisible or bidirectional Unicode control characters.",
      });
    }
    for (const rule of IMPORT_SECURITY_PATTERNS) {
      if (rule.pattern.test(body)) {
        findings.push({
          severity: rule.severity,
          file: target.file,
          message: rule.message,
        });
      }
    }
  }
  return findings;
}

function buildImportWarnings(input: {
  readonly actions: WorkshopAgentActions;
  readonly skillCount: number;
  readonly securityFindings: readonly WorkshopImportSecurityFinding[];
  readonly extraWarnings: readonly string[];
}): readonly string[] {
  const warnings: string[] = [...input.extraWarnings];
  const highCount = input.securityFindings.filter((f) => f.severity === "high").length;
  if (highCount > 0) {
    warnings.push(
      `Security scanner flagged ${highCount} high-severity finding(s). Inspect carefully before importing.`,
    );
  }
  const elevated: string[] = [];
  if (input.actions.fileEdits) elevated.push("file edits");
  if (input.actions.shellCommands) elevated.push("shell commands");
  if (input.actions.gitLocalCommit) elevated.push("local git commits");
  if (input.actions.subagentSpawn) elevated.push("sub-agent spawning");
  if (elevated.length > 0) {
    warnings.push(`Requests capabilities: ${elevated.join(", ")}. Review before saving.`);
  }
  if (input.skillCount > 0) {
    warnings.push(
      `Includes ${input.skillCount} skill file(s). Inspect SOUL.md and skills before enabling.`,
    );
  }
  return warnings;
}

function parseMarkdownAgent(
  raw: string,
  fallbackName: string,
  sourceKind: WorkshopAgentImportPreview["sourceKind"],
  sourceSummary: string,
): WorkshopAgentImportPreview {
  const normalized = raw.replaceAll("\r\n", "\n").slice(0, MAX_IMPORT_FILE_BYTES);
  let name = fallbackName.replace(/\.(md|markdown)$/iu, "").trim() || "Imported Agent";
  let roleDescription = "Imported Markdown agent profile.";
  let color: WorkshopAgentImportPreview["color"] = "indigo";
  let conversationStyle: WorkshopAgentImportPreview["conversationStyle"] = "balanced";
  let askBeforeActing: WorkshopAgentImportPreview["askBeforeActing"] = "smart";
  let worktreePolicy: WorkshopAgentImportPreview["worktreePolicy"] = "isolated";
  let soulMarkdown = normalized;

  const frontmatterMatch = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/u.exec(normalized);
  if (frontmatterMatch?.[1]) {
    const safeFm = quoteColonPlainScalars(frontmatterMatch[1]);
    for (const line of safeFm.split("\n")) {
      const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/u.exec(line.trim());
      if (!kv) continue;
      const key = kv[1]?.toLowerCase();
      const val = unquoteScalar(kv[2] ?? "");
      if (!val) continue;
      if (key === "name") name = val.slice(0, 256);
      else if (key === "description" || key === "role" || key === "roledescription") {
        roleDescription = val.slice(0, 512);
      } else if (key === "color" && isValidColor(val)) {
        color = val;
      } else if ((key === "style" || key === "conversationstyle") && isValidStyle(val)) {
        conversationStyle = val;
      } else if (key === "askbeforeacting" && isValidAskPolicy(val)) {
        askBeforeActing = val;
      } else if (key === "worktreepolicy" && isValidWorktreePolicy(val)) {
        worktreePolicy = val;
      }
    }
    soulMarkdown = (frontmatterMatch[2] ?? "").trim() || `# ${name}\n\n${roleDescription}\n`;
  } else {
    const heading = /^#\s+(.+)$/mu.exec(normalized);
    if (heading?.[1]?.trim()) {
      name = heading[1].trim().slice(0, 256);
    }
  }

  const actions = defaultAgentActions(null);
  const boundedSoul = soulMarkdown.slice(0, MAX_IMPORT_FILE_BYTES);
  const securityFindings = scanImportSecurity({
    soulMarkdown: boundedSoul,
    userMarkdown: "",
    skills: [],
  });
  return {
    sourceKind,
    sourceSummary: sourceSummary.slice(0, 256),
    name,
    roleDescription,
    color,
    conversationStyle,
    soulMarkdown: boundedSoul,
    userMarkdown: "",
    skills: [],
    actions,
    askBeforeActing,
    worktreePolicy,
    limits: EMPTY_AGENT_LIMITS,
    warnings: buildImportWarnings({
      actions,
      skillCount: 0,
      securityFindings,
      extraWarnings: [],
    }),
    securityFindings,
  };
}

function parseJsonAgentBundle(
  raw: string,
  fallbackName: string,
  sourceKind: WorkshopAgentImportPreview["sourceKind"],
  sourceSummary: string,
): WorkshopAgentImportPreview | null {
  const decoded = decodeBundleJson(raw.slice(0, MAX_IMPORT_FILE_BYTES));
  if (Option.isNone(decoded)) return null;
  const payload = decoded.value.agent ?? decoded.value;
  const name = (
    payload.name?.trim() ||
    fallbackName.replace(/\.json$/iu, "") ||
    "Imported Agent"
  ).slice(0, 256);
  const roleDescription = (
    payload.roleDescription?.trim() ||
    payload.description?.trim() ||
    "Imported agent bundle."
  ).slice(0, 512);
  const actions = sanitizeAgentActions(payload.actions, null);
  const extraWarnings: string[] = [];
  const rawSkills = payload.skills ?? [];
  if (rawSkills.length > MAX_IMPORT_SKILLS) {
    extraWarnings.push(`Truncated imported skills to ${MAX_IMPORT_SKILLS} entries.`);
  }
  const skills: WorkshopAgentImportSkill[] = rawSkills
    .slice(0, MAX_IMPORT_SKILLS)
    .map((item, idx) => {
      const slug = slugifyAgentName(
        item.slug || item.name || `skill-${idx + 1}`,
        `skill-${idx + 1}`,
      );
      const parsedFm = parseSkillFrontmatter(item.content, slug);
      return {
        slug,
        name: (item.name?.trim() || parsedFm.name).slice(0, 256),
        description: (item.description?.trim() || parsedFm.description).slice(0, 512),
        content: item.content.slice(0, MAX_IMPORT_FILE_BYTES),
      };
    });
  const boundedSoul = (payload.soulMarkdown ?? `# ${name}\n\n${roleDescription}\n`).slice(
    0,
    MAX_IMPORT_FILE_BYTES,
  );
  const boundedUser = (payload.userMarkdown ?? "").slice(0, MAX_IMPORT_FILE_BYTES);
  const securityFindings = scanImportSecurity({
    soulMarkdown: boundedSoul,
    userMarkdown: boundedUser,
    skills,
  });
  return {
    sourceKind,
    sourceSummary: sourceSummary.slice(0, 256),
    name,
    roleDescription,
    color: payload.color ?? "indigo",
    conversationStyle: payload.conversationStyle ?? "balanced",
    soulMarkdown: boundedSoul,
    userMarkdown: boundedUser,
    skills,
    actions,
    askBeforeActing: payload.askBeforeActing ?? "smart",
    worktreePolicy: payload.worktreePolicy ?? "isolated",
    limits: normalizeImportedLimits(payload.limits),
    warnings: buildImportWarnings({
      actions,
      skillCount: skills.length,
      securityFindings,
      extraWarnings,
    }),
    securityFindings,
  };
}

function normalizeRelativePaths(
  files: readonly WorkshopAgentImportFile[],
): readonly WorkshopAgentImportFile[] {
  const normalized = files.map((file) => ({
    relativePath: file.relativePath.replaceAll("\\", "/").replace(/^\/+/u, ""),
    content: file.content,
  }));
  const firstSegments = new Set(
    normalized.map((file) => file.relativePath.split("/")[0] ?? "").filter((seg) => seg.length > 0),
  );
  if (
    normalized.length > 1 &&
    firstSegments.size === 1 &&
    normalized.every((file) => file.relativePath.includes("/"))
  ) {
    const prefix = `${[...firstSegments][0]}/`;
    return normalized.map((file) => ({
      relativePath: file.relativePath.slice(prefix.length),
      content: file.content,
    }));
  }
  return normalized;
}

export function previewFromFiles(input: {
  readonly label: string;
  readonly sourceKind: WorkshopAgentImportPreview["sourceKind"];
  readonly sourceSummary: string;
  readonly files: readonly WorkshopAgentImportFile[];
}): WorkshopAgentImportPreview | null {
  if (input.files.length === 0) return null;
  const files = normalizeRelativePaths(input.files);

  // Single-file JSON bundle or Markdown agent file.
  if (files.length === 1) {
    const only = files[0]!;
    const lower = only.relativePath.toLowerCase();
    if (lower.endsWith(".json")) {
      return parseJsonAgentBundle(only.content, input.label, input.sourceKind, input.sourceSummary);
    }
    if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
      const base = only.relativePath.split("/").at(-1) ?? input.label;
      return parseMarkdownAgent(only.content, base, input.sourceKind, input.sourceSummary);
    }
  }

  const byLower = new Map<string, WorkshopAgentImportFile>();
  for (const file of files) {
    byLower.set(file.relativePath.toLowerCase(), file);
  }

  const jsonMetaFile = byLower.get("agent.json") ?? byLower.get("config.json");
  const jsonBase = jsonMetaFile
    ? parseJsonAgentBundle(jsonMetaFile.content, input.label, input.sourceKind, input.sourceSummary)
    : null;

  const soulFile =
    byLower.get("soul.md") ??
    byLower.get("agent.md") ??
    byLower.get("readme.md") ??
    files.find(
      (file) => !file.relativePath.includes("/") && file.relativePath.toLowerCase().endsWith(".md"),
    );
  const userFile = byLower.get("user.md");

  if (!jsonBase && !soulFile) return null;

  const mdBase = soulFile
    ? parseMarkdownAgent(soulFile.content, input.label, input.sourceKind, input.sourceSummary)
    : null;

  const skillsBySlug = new Map<string, WorkshopAgentImportSkill>();
  for (const skill of jsonBase?.skills ?? []) {
    skillsBySlug.set(skill.slug, skill);
  }
  const extraWarnings: string[] = [];
  for (const file of files) {
    const skillMatch = /^skills\/([^/]+)\/skill\.md$/iu.exec(file.relativePath);
    if (!skillMatch?.[1]) continue;
    if (skillsBySlug.size >= MAX_IMPORT_SKILLS) {
      extraWarnings.push(`Truncated imported skills to ${MAX_IMPORT_SKILLS} entries.`);
      break;
    }
    const slug = slugifyAgentName(skillMatch[1], "skill");
    const parsedFm = parseSkillFrontmatter(file.content, slug);
    skillsBySlug.set(slug, {
      slug,
      name: parsedFm.name,
      description: parsedFm.description,
      content: file.content.slice(0, MAX_IMPORT_FILE_BYTES),
    });
  }

  const name = jsonBase?.name ?? mdBase?.name ?? (input.label || "Imported Agent");
  const roleDescription =
    jsonBase?.roleDescription ?? mdBase?.roleDescription ?? "Imported Hermes/C3 agent folder.";
  const actions = jsonBase?.actions ?? mdBase?.actions ?? defaultAgentActions(null);
  const skills = [...skillsBySlug.values()];

  const boundedSoul = (
    soulFile?.content ??
    jsonBase?.soulMarkdown ??
    mdBase?.soulMarkdown ??
    ""
  ).slice(0, MAX_IMPORT_FILE_BYTES);
  const boundedUser = (userFile?.content ?? jsonBase?.userMarkdown ?? "").slice(
    0,
    MAX_IMPORT_FILE_BYTES,
  );
  const securityFindings = scanImportSecurity({
    soulMarkdown: boundedSoul,
    userMarkdown: boundedUser,
    skills,
  });

  return {
    sourceKind: input.sourceKind,
    sourceSummary: input.sourceSummary.slice(0, 256),
    name,
    roleDescription,
    color: jsonBase?.color ?? mdBase?.color ?? "indigo",
    conversationStyle: jsonBase?.conversationStyle ?? mdBase?.conversationStyle ?? "balanced",
    soulMarkdown: boundedSoul,
    userMarkdown: boundedUser,
    skills,
    actions,
    askBeforeActing: jsonBase?.askBeforeActing ?? mdBase?.askBeforeActing ?? "smart",
    worktreePolicy: jsonBase?.worktreePolicy ?? mdBase?.worktreePolicy ?? "isolated",
    limits: jsonBase?.limits ?? EMPTY_AGENT_LIMITS,
    warnings: buildImportWarnings({
      actions,
      skillCount: skills.length,
      securityFindings,
      extraWarnings,
    }),
    securityFindings,
  };
}

export const previewLocalPathImport = Effect.fn("WorkshopAgentImport.previewLocalPath")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  rawPath: string,
) {
  const resolved = path.resolve(rawPath.trim());
  const stat = yield* fs.stat(resolved).pipe(Effect.mapError(() => importFailed));

  if (stat.type === "File") {
    if (Number(stat.size) > MAX_IMPORT_FILE_BYTES * 2) {
      return yield* importBlocked;
    }
    const content = yield* fs.readFileString(resolved).pipe(Effect.mapError(() => importFailed));
    const fileName = path.basename(resolved);
    const preview = previewFromFiles({
      label: fileName,
      sourceKind: "localPath",
      sourceSummary: resolved,
      files: [{ relativePath: fileName, content: content.slice(0, MAX_IMPORT_FILE_BYTES) }],
    });
    if (!preview) return yield* importFailed;
    return preview;
  }

  if (stat.type !== "Directory") return yield* importFailed;

  const collected: WorkshopAgentImportFile[] = [];
  const topEntries = yield* fs.readDirectory(resolved).pipe(Effect.mapError(() => importFailed));
  for (const name of topEntries.toSorted()) {
    const lower = name.toLowerCase();
    if (
      lower === "soul.md" ||
      lower === "user.md" ||
      lower === "agent.json" ||
      lower === "config.json" ||
      lower === "agent.md" ||
      lower === "readme.md"
    ) {
      const full = path.join(resolved, name);
      const entryStat = yield* fs.stat(full).pipe(Effect.option);
      if (
        Option.isSome(entryStat) &&
        entryStat.value.type === "File" &&
        Number(entryStat.value.size) <= MAX_IMPORT_FILE_BYTES * 2
      ) {
        const content = yield* fs.readFileString(full).pipe(Effect.orElseSucceed(() => ""));
        collected.push({ relativePath: name, content: content.slice(0, MAX_IMPORT_FILE_BYTES) });
      }
    }
  }

  const skillsDir = path.join(resolved, "skills");
  const hasSkills = yield* fs.exists(skillsDir).pipe(Effect.orElseSucceed(() => false));
  if (hasSkills) {
    const skillFolders = yield* fs
      .readDirectory(skillsDir)
      .pipe(Effect.orElseSucceed(() => [] as string[]));
    for (const folder of skillFolders.toSorted().slice(0, MAX_IMPORT_SKILLS)) {
      if (!isSafeIdentifier(folder)) continue;
      const skillFile = path.join(skillsDir, folder, "SKILL.md");
      const exists = yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false));
      if (!exists) continue;
      const content = yield* fs.readFileString(skillFile).pipe(Effect.orElseSucceed(() => ""));
      collected.push({
        relativePath: `skills/${folder}/SKILL.md`,
        content: content.slice(0, MAX_IMPORT_FILE_BYTES),
      });
    }
  }

  const preview = previewFromFiles({
    label: path.basename(resolved) || "Imported Agent",
    sourceKind: "localPath",
    sourceSummary: resolved,
    files: collected,
  });
  if (!preview) return yield* importFailed;
  return preview;
});

function isAllowlistedGitHubUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    !parsed.username &&
    !parsed.password &&
    ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase())
  );
}

const fetchAllowlistedText = Effect.fn("WorkshopAgentImport.fetchAllowlistedText")(function* (
  httpClient: HttpClient.HttpClient,
  url: string,
) {
  if (!isAllowlistedGitHubUrl(url)) {
    return yield* importBlocked;
  }

  const text = yield* httpClient
    .get(url, {
      headers: {
        accept: "application/vnd.github+json, text/plain;q=0.9, */*;q=0.8",
        "user-agent": "C3Code-Workshop-Agent-Importer",
      },
    })
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.timeout(GITHUB_FETCH_TIMEOUT_MS),
      Effect.mapError(() => importFailed),
    );
  if (text.length > MAX_IMPORT_FILE_BYTES * 2) return yield* importBlocked;
  return text.slice(0, MAX_IMPORT_FILE_BYTES);
});

export const previewGitHubImport = Effect.fn("WorkshopAgentImport.previewGitHub")(function* (
  httpClientOption: Option.Option<HttpClient.HttpClient>,
  rawUrl: string,
) {
  const target = parseGitHubImportUrl(rawUrl);
  if (!target) return yield* importBlocked;
  if (Option.isNone(httpClientOption)) return yield* importFailed;
  const httpClient = httpClientOption.value;

  if (target.kind === "rawFile") {
    const content = yield* fetchAllowlistedText(httpClient, target.rawUrl);
    const preview = previewFromFiles({
      label: target.displayName,
      sourceKind: "githubUrl",
      sourceSummary: rawUrl.trim(),
      files: [{ relativePath: target.displayName, content }],
    });
    if (!preview) return yield* importFailed;
    return preview;
  }

  const refQuery = target.ref ? `?ref=${encodeURIComponent(target.ref)}` : "";
  const apiPath = target.dirPath ? `/${target.dirPath}` : "";
  const listingUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents${apiPath}${refQuery}`;
  const listingRaw = yield* fetchAllowlistedText(httpClient, listingUrl);
  const listingDecoded = decodeGitHubEntries(listingRaw);
  if (Option.isNone(listingDecoded)) return yield* importFailed;

  const collected: WorkshopAgentImportFile[] = [];
  for (const entry of listingDecoded.value) {
    const lower = entry.name.toLowerCase();
    if (
      entry.type === "file" &&
      entry.download_url &&
      (lower === "soul.md" ||
        lower === "user.md" ||
        lower === "agent.json" ||
        lower === "config.json" ||
        lower === "agent.md" ||
        lower === "readme.md")
    ) {
      const text = yield* fetchAllowlistedText(httpClient, entry.download_url).pipe(
        Effect.orElseSucceed(() => ""),
      );
      if (text) {
        collected.push({ relativePath: entry.name, content: text });
      }
    }
  }

  const skillsEntry = listingDecoded.value.find(
    (entry) => entry.type === "dir" && entry.name.toLowerCase() === "skills",
  );
  if (skillsEntry) {
    const skillsListingUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${skillsEntry.path}${refQuery}`;
    const skillsListingRaw = yield* fetchAllowlistedText(httpClient, skillsListingUrl).pipe(
      Effect.orElseSucceed(() => "[]"),
    );
    const skillsFolders = decodeGitHubEntries(skillsListingRaw);
    if (Option.isSome(skillsFolders)) {
      for (const folder of skillsFolders.value
        .filter((item) => item.type === "dir" && isSafeIdentifier(item.name))
        .slice(0, MAX_IMPORT_SKILLS)) {
        const subUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${folder.path}/SKILL.md${refQuery}`;
        const rawSkillUrl = target.ref
          ? `https://raw.githubusercontent.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/${encodeURIComponent(target.ref)}/${folder.path}/SKILL.md`
          : null;
        if (rawSkillUrl) {
          const text = yield* fetchAllowlistedText(httpClient, rawSkillUrl).pipe(
            Effect.orElseSucceed(() => ""),
          );
          if (text) {
            collected.push({ relativePath: `skills/${folder.name}/SKILL.md`, content: text });
          }
        } else {
          const metaRaw = yield* fetchAllowlistedText(httpClient, subUrl).pipe(
            Effect.orElseSucceed(() => ""),
          );
          const singleEntry = decodeGitHubEntry(metaRaw);
          if (Option.isSome(singleEntry) && singleEntry.value.download_url) {
            const text = yield* fetchAllowlistedText(
              httpClient,
              singleEntry.value.download_url,
            ).pipe(Effect.orElseSucceed(() => ""));
            if (text) {
              collected.push({ relativePath: `skills/${folder.name}/SKILL.md`, content: text });
            }
          }
        }
      }
    }
  }

  const preview = previewFromFiles({
    label: target.displayName,
    sourceKind: "githubUrl",
    sourceSummary: rawUrl.trim(),
    files: collected,
  });
  if (!preview) return yield* importFailed;
  return preview;
});

export function buildAgentExportBundle(input: {
  readonly profile: WorkshopAgentProfile;
  readonly skills: readonly WorkshopAgentImportSkill[];
  readonly exportedAt: string;
}): WorkshopAgentExportBundle {
  const markdownExport = [
    "---",
    `name: "${input.profile.name.replaceAll('"', '\\"')}"`,
    `description: "${input.profile.roleDescription.replaceAll('"', '\\"')}"`,
    `color: ${input.profile.color}`,
    `conversationStyle: ${input.profile.conversationStyle}`,
    `askBeforeActing: ${input.profile.askBeforeActing}`,
    `worktreePolicy: ${input.profile.worktreePolicy}`,
    "---",
    "",
    input.profile.soulMarkdown.trim(),
    "",
  ].join("\n");

  return {
    formatVersion: 1,
    exportedAt: input.exportedAt,
    agent: {
      name: input.profile.name,
      slug: input.profile.slug,
      roleDescription: input.profile.roleDescription,
      color: input.profile.color,
      conversationStyle: input.profile.conversationStyle,
      soulMarkdown: input.profile.soulMarkdown,
      userMarkdown: input.profile.userMarkdown,
      skills: [...input.skills],
      actions: input.profile.actions,
      askBeforeActing: input.profile.askBeforeActing,
      worktreePolicy: input.profile.worktreePolicy,
      limits: input.profile.limits,
    },
    markdownExport,
  };
}
