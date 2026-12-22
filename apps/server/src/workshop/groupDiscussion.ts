// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 hashing inside pure discussion prompt/dedup helpers.
import * as NodeCrypto from "node:crypto";
import type { WorkshopGroupRoomEvent, WorkshopGroupRoomMember } from "@t3tools/contracts";

export const MIN_GROUP_ROOM_MEMBERS = 2;
export const MAX_GROUP_ROOM_MEMBERS = 6;
export const MAX_DISCUSSION_ROUNDS = 3;
export const MAX_DISCUSSION_MESSAGES = 10;
export const MAX_PEER_HOPS = 6;
export const MAX_DELTA_LINES = 24;
export const MAX_DELTA_CHARS = 24_000;
export const MAX_LINE_CHARS = 3_000;

export const PASS_TOKEN = "(pass)";

// Openers of harness control frames that peer replies could try to spoof when republished in a user-role delta.
const MEMBER_CONTROL_FRAME_RE =
  /\[(?=\/?OUT-OF-BAND USER MESSAGE|CONTEXT COMPACTION|CONTEXT SUMMARY\]|PRIOR CONTEXT|Runtime note:|System note:|System:|SYSTEM\]|IMPORTANT:|Planning state preserved|ASYNC DELEGATION|Workshop Agent:|Group chat:)/giu;

const MEMBER_CONTROL_FRAME_RELABEL = "[member-quoted ";

const STRIP_CODE_BLOCKS_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`/gu;
const AMP_MENTION_RE = /(?:^|[\s([{"'.,:;!?])&([a-zA-Z][a-zA-Z0-9_-]{0,63})(?=$|[\s)\]}"'.,:!?])/gu;
const AT_MENTION_RE = /(?:^|[\s([{"'.,:;!?])@([a-zA-Z][a-zA-Z0-9_-]{0,63})(?=$|[\s)\]}"'.,:!?])/gu;

export const GROUP_ADDRESSED_NUDGE_SUFFIX = [
  "",
  'You just replied "(pass)", but the user explicitly addressed YOU in this turn (&you or &everyone).',
  "A direct address cannot be passed on. Reply now with ONE message: your answer, your result, or an explicit statement that you cannot answer and why.",
].join("\n");

export function relabelMemberControlFrames(text: string): string {
  return text.replaceAll(MEMBER_CONTROL_FRAME_RE, MEMBER_CONTROL_FRAME_RELABEL);
}

/**
 * Recognizes an explicit pass response from an agent (exact `(pass)`, `pass`, or `[pass]`, case-insensitive).
 * Any substantive reply containing "(pass)" inside a longer sentence is NOT a pass.
 */
export function isPassReply(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return true;
  const normalized = trimmed.toLowerCase();
  return (
    normalized === "(pass)" ||
    normalized === "pass" ||
    normalized === "[pass]" ||
    normalized === "(pass)." ||
    normalized === "no_reply" ||
    normalized === "[no_reply]"
  );
}

export function extractMentionTokens(
  text: string,
  options?: { readonly allowAtPrefix?: boolean },
): readonly string[] {
  const cleaned = text.replaceAll(STRIP_CODE_BLOCKS_RE, " ");
  const seen = new Set<string>();
  const tokens: string[] = [];
  const collect = (pattern: RegExp) => {
    pattern.lastIndex = 0;
    let match = pattern.exec(cleaned);
    while (match !== null) {
      const slug = match[1]?.toLowerCase();
      if (slug && !seen.has(slug)) {
        seen.add(slug);
        tokens.push(slug);
      }
      match = pattern.exec(cleaned);
    }
  };
  collect(AMP_MENTION_RE);
  if (options?.allowAtPrefix) {
    collect(AT_MENTION_RE);
  }
  return tokens;
}

export function resolveMentionedMembers(input: {
  readonly text: string;
  readonly members: readonly WorkshopGroupRoomMember[];
  readonly excludeAgentId?: string | null;
  readonly allowAtPrefix?: boolean;
  readonly defaultAll?: boolean;
}): {
  readonly members: readonly WorkshopGroupRoomMember[];
  readonly addressedEveryone: boolean;
  readonly explicitlyAddressed: boolean;
} {
  const tokens = extractMentionTokens(
    input.text,
    input.allowAtPrefix ? { allowAtPrefix: true } : undefined,
  );
  const eligible = input.members.filter((member) => member.agentId !== input.excludeAgentId);

  if (tokens.some((token) => token === "everyone" || token === "all")) {
    return {
      members: eligible,
      addressedEveryone: true,
      explicitlyAddressed: true,
    };
  }

  const bySlug = new Map<string, WorkshopGroupRoomMember>();
  const byCompactName = new Map<string, WorkshopGroupRoomMember>();
  for (const member of eligible) {
    bySlug.set(member.slug.toLowerCase(), member);
    const compact = member.name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "");
    if (compact) byCompactName.set(compact, member);
  }

  const matched: WorkshopGroupRoomMember[] = [];
  const seenIds = new Set<string>();
  for (const token of tokens) {
    const found = bySlug.get(token) ?? byCompactName.get(token.replaceAll(/[^a-z0-9]+/gu, ""));
    if (found && !seenIds.has(found.agentId)) {
      seenIds.add(found.agentId);
      matched.push(found);
    }
  }

  if (matched.length > 0) {
    return {
      members: matched,
      addressedEveryone: false,
      explicitlyAddressed: true,
    };
  }

  if (input.defaultAll) {
    return {
      members: eligible,
      addressedEveryone: false,
      explicitlyAddressed: false,
    };
  }

  return {
    members: [],
    addressedEveryone: false,
    explicitlyAddressed: false,
  };
}

export function rotateMembers<T>(members: readonly T[], roundIndex: number): readonly T[] {
  if (members.length <= 1) return members;
  const shift = ((roundIndex % members.length) + members.length) % members.length;
  if (shift === 0) return members;
  return [...members.slice(shift), ...members.slice(0, shift)];
}

/**
 * Finds room members that were explicitly mentioned by another agent AFTER that peer's last
 * message or settled turn in the current discussion (Hermes `_unaddressed_member_mentions`).
 */
export function findUnaddressedPeerMentions(input: {
  readonly members: readonly WorkshopGroupRoomMember[];
  readonly discussionEvents: readonly WorkshopGroupRoomEvent[];
  readonly lastTurnSeqByAgent: ReadonlyMap<string, number>;
}): readonly WorkshopGroupRoomMember[] {
  const memberMessages = input.discussionEvents.filter((event) => event.kind === "member");
  const citedAfterLastTurn: WorkshopGroupRoomMember[] = [];
  const seen = new Set<string>();

  for (const event of memberMessages) {
    const resolved = resolveMentionedMembers({
      text: event.content,
      members: input.members,
      excludeAgentId: event.agentId,
      allowAtPrefix: true,
      defaultAll: false,
    });
    for (const target of resolved.members) {
      const lastSeq = input.lastTurnSeqByAgent.get(target.agentId) ?? 0;
      if (event.seq > lastSeq && !seen.has(target.agentId)) {
        seen.add(target.agentId);
        citedAfterLastTurn.push(target);
      }
    }
  }
  return citedAfterLastTurn;
}

function compactText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function formatGroupTranscriptLine(
  event: WorkshopGroupRoomEvent,
  viewerAgentId: string,
): string | null {
  if (event.kind === "user") {
    return `You (user): ${compactText(event.content, MAX_LINE_CHARS)}`;
  }
  if (event.kind === "member") {
    const label = event.agentSlug ? `&${event.agentSlug}` : (event.agentName ?? "agent");
    const suffix = event.agentId === viewerAgentId ? " (you)" : "";
    const safeContent = relabelMemberControlFrames(compactText(event.content, MAX_LINE_CHARS));
    return `${label}${suffix}: ${safeContent}`;
  }
  return null;
}

export function buildGroupDeltaLines(input: {
  readonly events: readonly WorkshopGroupRoomEvent[];
  readonly watermarkSeq: number;
  readonly viewerAgentId: string;
}): { readonly lines: readonly string[]; readonly seenThroughSeq: number } {
  const conversational = input.events.filter(
    (event) => (event.kind === "user" || event.kind === "member") && event.seq > input.watermarkSeq,
  );
  if (conversational.length === 0) {
    return { lines: [], seenThroughSeq: input.watermarkSeq };
  }

  const seenThroughSeq = conversational[conversational.length - 1]?.seq ?? input.watermarkSeq;
  const lines: string[] = [];
  let chars = 0;

  for (let i = conversational.length - 1; i >= 0 && lines.length < MAX_DELTA_LINES; i -= 1) {
    const entry = conversational[i];
    if (!entry) continue;
    const formatted = formatGroupTranscriptLine(entry, input.viewerAgentId);
    if (!formatted) continue;
    if (lines.length > 0 && chars + formatted.length + 1 > MAX_DELTA_CHARS) {
      break;
    }
    lines.push(formatted);
    chars += formatted.length + 1;
  }

  lines.reverse();
  const omitted = conversational.length - lines.length;
  if (omitted > 0) {
    lines.unshift(
      `… ${omitted} earlier room message${omitted === 1 ? "" : "s"} omitted since your last turn`,
    );
  }
  return { lines, seenThroughSeq };
}

export function normalizeAskBodyHash(text: string): string {
  const normalized = text.toLowerCase().replaceAll(/\s+/gu, " ").trim();
  return NodeCrypto.createHash("sha256").update(normalized).digest("hex");
}

export function computeBootstrapFingerprint(bootstrap: string): string {
  return NodeCrypto.createHash("sha256").update(bootstrap).digest("hex").slice(0, 16);
}

export function buildGroupSessionBootstrap(input: {
  readonly roomName: string;
  readonly purpose: string;
  readonly notes: string;
  readonly viewer: WorkshopGroupRoomMember;
  readonly members: readonly WorkshopGroupRoomMember[];
  readonly agentPreamble: string;
}): string {
  const peers = input.members.filter((member) => member.agentId !== input.viewer.agentId);
  const peerList = peers.map((peer) => {
    const role = peer.roleDescription.trim();
    return role ? `- &${peer.slug} (${peer.name}): ${role}` : `- &${peer.slug} (${peer.name})`;
  });

  const sections: string[] = [
    input.agentPreamble.trim(),
    "",
    `[Group chat: "${input.roomName}"] You are &${input.viewer.slug} (${input.viewer.name}), participating in a shared read-only group chat with the user and your teammates.`,
  ];

  if (peerList.length > 0) {
    sections.push("", "Other agents in this group chat:", ...peerList);
  }
  if (input.purpose.trim()) {
    sections.push("", `Room purpose: ${input.purpose.trim()}`);
  }
  if (input.notes.trim()) {
    sections.push("", "Shared room notes:", input.notes.trim());
  }
  return sections.join("\n");
}

export function buildGroupTurnDelta(input: {
  readonly viewer: WorkshopGroupRoomMember;
  readonly members: readonly WorkshopGroupRoomMember[];
  readonly deltaLines: readonly string[];
  readonly replyRequired: boolean;
  readonly assignedByLead?: WorkshopGroupRoomMember | null;
  readonly isNudgeRetry?: boolean;
}): string {
  const peers = input.members.filter((member) => member.agentId !== input.viewer.agentId);
  const sections: string[] = [
    "New messages in this group chat since your last turn (oldest first):",
    ...input.deltaLines.map((line) => `  ${line}`),
  ];

  const participationRules = input.replyRequired
    ? [
        input.assignedByLead
          ? `- Room lead &${input.assignedByLead.slug} assigned this turn to you. Reply with your answer, result, or concrete blocker.`
          : "- The user directly addressed you. Reply with your answer, result, or concrete blocker.",
        '- Do not return "(pass)". If you cannot answer, explain why concisely.',
      ]
    : [
        "- Reply with ONE conversational message ONLY if you have something new worth adding: build on what was just said, coordinate or hand off to a teammate, answer a question aimed at you, or deliver a real result. Keep casual chatter short (1–3 sentences), but deliver full quality when giving a substantive answer.",
        '- If you have nothing new to add, reply with exactly "(pass)". Passing is good: it lets the conversation settle cleanly.',
      ];

  sections.push(
    "",
    "Rules for this group chat:",
    ...participationRules,
    "- Mention a teammate using &slug (e.g. " +
      (peers[0] ? `&${peers[0].slug}` : "&teammate") +
      ") to address them and pull them into the next round; do not repeat points already made.",
    "- This group chat is read-only: inspect files within the project only when needed, never modify workspace files or run shell commands.",
    "- Your reply is posted verbatim to the group chat: no meta-commentary and no prefix like your own name.",
  );

  if (input.isNudgeRetry) {
    sections.push(GROUP_ADDRESSED_NUDGE_SUFFIX);
  }

  return sections.join("\n");
}

export function buildGroupTurnPrompt(input: {
  readonly roomName: string;
  readonly purpose: string;
  readonly notes: string;
  readonly viewer: WorkshopGroupRoomMember;
  readonly members: readonly WorkshopGroupRoomMember[];
  readonly deltaLines: readonly string[];
  readonly agentPreamble: string;
  readonly replyRequired: boolean;
  readonly assignedByLead?: WorkshopGroupRoomMember | null;
  readonly isNudgeRetry?: boolean;
}): string {
  const bootstrap = buildGroupSessionBootstrap({
    roomName: input.roomName,
    purpose: input.purpose,
    notes: input.notes,
    viewer: input.viewer,
    members: input.members,
    agentPreamble: input.agentPreamble,
  });
  const delta = buildGroupTurnDelta({
    viewer: input.viewer,
    members: input.members,
    deltaLines: input.deltaLines,
    replyRequired: input.replyRequired,
    ...(input.assignedByLead !== undefined ? { assignedByLead: input.assignedByLead } : {}),
    ...(input.isNudgeRetry !== undefined ? { isNudgeRetry: input.isNudgeRetry } : {}),
  });
  return `${bootstrap}\n\n${delta}`;
}

export function defaultGroupRoomName(members: readonly { readonly name: string }[]): string {
  const names = members.map((member) => member.name.trim()).filter(Boolean);
  if (names.length === 0) return "Group chat";
  if (names.length <= 3) return names.join(", ").slice(0, 120);
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`.slice(0, 120);
}
