import type { WorkshopSummary } from "@t3tools/contracts";

export interface ParsedMessageEntry {
  readonly id: string;
  readonly role: string;
  readonly text: string;
}

export interface ParsedArtifactEntry {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly exitCode: number | null;
  readonly snippet: string | null;
}

export interface ParsedHandoffField {
  readonly key: "objective" | "decisions" | "constraints" | "findings" | "references";
  readonly value: string;
}

export type ParsedWorkshopPayload =
  | { readonly kind: "note"; readonly text: string }
  | { readonly kind: "handoff"; readonly fields: readonly ParsedHandoffField[] }
  | { readonly kind: "messages"; readonly messages: readonly ParsedMessageEntry[] }
  | { readonly kind: "artifacts"; readonly artifacts: readonly ParsedArtifactEntry[] }
  | { readonly kind: "raw"; readonly text: string };

function compactText(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

export function buildDefaultTransferReason(input: {
  readonly sourceTitle: string;
  readonly mode: WorkshopSummary["kind"];
  readonly modeLabel: string;
  readonly noteText?: string;
}): string {
  const source = compactText(input.sourceTitle, 80);
  if (input.mode === "note" || input.mode === "handoff") {
    const firstLine = (input.noteText ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (firstLine) return compactText(firstLine, 120);
  }
  return source ? compactText(`${input.modeLabel}: ${source}`, 120) : input.modeLabel;
}

export function buildSessionPreviewEntries(
  messages: ReadonlyArray<{ readonly id: string; readonly role: string; readonly preview: string }>,
): readonly { readonly id: string; readonly role: string; readonly text: string }[] {
  // Server returns newest-first; show chronological excerpt (first user ask + latest reply/message).
  const chronological = [...messages]
    .toReversed()
    .map((message) => ({
      id: message.id,
      role: message.role,
      text: compactText(message.preview, 180),
    }))
    .filter((message) => message.text.length > 0);
  if (chronological.length <= 3) return chronological;
  const firstUser = chronological.find((message) => message.role === "user");
  const tail = chronological.slice(-2);
  if (!firstUser || tail.some((item) => item.id === firstUser.id)) {
    return tail;
  }
  return [firstUser, ...tail];
}

export function parseWorkshopPayload(
  payloadJson: string,
  fallbackKind?: WorkshopSummary["kind"],
): ParsedWorkshopPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return { kind: "raw", text: payloadJson };
  }
  if (!parsed || typeof parsed !== "object") {
    return { kind: "raw", text: payloadJson };
  }
  const record = parsed as Record<string, unknown>;
  const kind = typeof record.kind === "string" ? record.kind : fallbackKind;

  if (kind === "note" && typeof record.text === "string") {
    return { kind: "note", text: record.text.trim() };
  }

  if (kind === "handoff") {
    const keys = ["objective", "decisions", "constraints", "findings", "references"] as const;
    const fields: ParsedHandoffField[] = [];
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim().length > 0) {
        fields.push({ key, value: value.trim() });
      }
    }
    if (fields.length > 0) {
      return { kind: "handoff", fields };
    }
  }

  if (kind === "artifacts" && Array.isArray(record.artifacts)) {
    const artifacts: ParsedArtifactEntry[] = record.artifacts
      .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
      .map((item, index) => {
        const type = typeof item.type === "string" ? item.type : "artifact";
        const title =
          (typeof item.title === "string" && item.title.trim()) ||
          (typeof item.toolName === "string" && item.toolName.trim()) ||
          (typeof item.fileName === "string" && item.fileName.trim()) ||
          type;
        const rawSnippet =
          (typeof item.output === "string" && item.output.trim()) ||
          (typeof item.diffStr === "string" && item.diffStr.trim()) ||
          (typeof item.input === "string" && item.input.trim()) ||
          null;
        return {
          id: typeof item.id === "string" ? item.id : `artifact-${index}`,
          type,
          title,
          exitCode: typeof item.exitCode === "number" ? item.exitCode : null,
          snippet: rawSnippet ? compactText(rawSnippet, 220) : null,
        };
      });
    if (artifacts.length > 0) {
      return { kind: "artifacts", artifacts };
    }
  }

  if (Array.isArray(record.messages)) {
    const messages: ParsedMessageEntry[] = record.messages
      .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
      .map((item, index) => ({
        id: typeof item.id === "string" ? item.id : `msg-${index}`,
        role: typeof item.role === "string" ? item.role : "message",
        text: typeof item.text === "string" ? item.text.trim() : "",
      }))
      .filter((item) => item.text.length > 0);
    if (messages.length > 0) {
      return { kind: "messages", messages };
    }
  }

  return { kind: "raw", text: payloadJson };
}
