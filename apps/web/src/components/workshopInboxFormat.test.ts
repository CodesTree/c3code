import { describe, expect, it } from "vite-plus/test";
import {
  buildDefaultTransferReason,
  buildSessionPreviewEntries,
  formatCompactTimestamp,
  formatContextPreview,
  formatParsedPayloadForCopy,
  parseWorkshopPayload,
} from "./workshopInboxFormat";

describe("buildDefaultTransferReason", () => {
  it("creates clean default labels without requiring manual Reason input", () => {
    expect(
      buildDefaultTransferReason({
        sourceTitle: "Auth refactor",
        mode: "history",
        modeLabel: "Session summary",
      }),
    ).toBe("Session summary: Auth refactor");
    expect(
      buildDefaultTransferReason({
        sourceTitle: "Auth refactor",
        mode: "note",
        modeLabel: "Quick note",
        noteText: "Use PKCE for OAuth\nSecond line details",
      }),
    ).toBe("Use PKCE for OAuth");
  });
});

describe("buildSessionPreviewEntries", () => {
  it("returns chronological first user prompt plus latest turns", () => {
    const newestFirst = [
      { id: "4", role: "assistant", preview: "Done with tests." },
      { id: "3", role: "user", preview: "Run tests too" },
      { id: "2", role: "assistant", preview: "Updated route handler" },
      { id: "1", role: "user", preview: "Fix login redirect" },
    ];
    expect(buildSessionPreviewEntries(newestFirst).map((m) => m.id)).toEqual(["1", "3", "4"]);
  });
});

describe("parseWorkshopPayload", () => {
  it("parses message snapshots, notes, handoffs, and artifacts cleanly", () => {
    expect(
      parseWorkshopPayload(
        JSON.stringify({
          kind: "history",
          provenance: "reconstructed",
          messages: [{ id: "m1", role: "user", text: "Hello" }],
        }),
      ),
    ).toEqual({
      kind: "messages",
      messages: [{ id: "m1", role: "user", text: "Hello" }],
    });

    expect(
      parseWorkshopPayload(JSON.stringify({ kind: "note", text: "Keep API backward compatible" })),
    ).toEqual({
      kind: "note",
      text: "Keep API backward compatible",
    });

    expect(
      parseWorkshopPayload(
        JSON.stringify({
          kind: "handoff",
          objective: "Finish migration",
          decisions: "Use SQLite",
          constraints: "",
          findings: "",
          references: "",
        }),
      ),
    ).toEqual({
      kind: "handoff",
      fields: [
        { key: "objective", value: "Finish migration" },
        { key: "decisions", value: "Use SQLite" },
      ],
    });

    expect(
      parseWorkshopPayload(
        JSON.stringify({
          kind: "artifacts",
          artifacts: [{ id: "a1", type: "command_execution", title: "vp test", exitCode: 0 }],
        }),
      ),
    ).toEqual({
      kind: "artifacts",
      artifacts: [
        {
          id: "a1",
          type: "command_execution",
          title: "vp test",
          exitCode: 0,
          snippet: null,
        },
      ],
    });
  });
});

describe("formatContextPreview", () => {
  it("strips noisy markdown fences, headings, backticks, and table pipes for readable previews", () => {
    const raw =
      "3 messages · ## Done I added `clamp` next to `sum`.\n```ts\nclamp(12, 0, 10);\n```\n| Step | Tool |";
    const preview = formatContextPreview(raw, 200);
    expect(preview).not.toContain("##");
    expect(preview).not.toContain("```");
    expect(preview).not.toContain("`");
    expect(preview).not.toContain("|");
    expect(preview).toContain("clamp");
    expect(preview).toContain("Step · Tool");
  });
});

describe("formatCompactTimestamp", () => {
  it("formats same-day timestamps without date and earlier timestamps concisely", () => {
    const now = new Date(2026, 11, 17, 14, 0, 0);
    const sameDay = new Date(2026, 11, 17, 11, 30, 0).toISOString();
    const earlier = new Date(2026, 11, 15, 23, 58, 0).toISOString();
    expect(formatCompactTimestamp(sameDay, now)).not.toContain("2026");
    expect(formatCompactTimestamp(earlier, now)).not.toContain("2026");
    expect(formatCompactTimestamp("not-a-date", now)).toBe("not-a-date");
  });
});

describe("formatParsedPayloadForCopy", () => {
  it("formats handoffs and messages into clean copyable text", () => {
    expect(
      formatParsedPayloadForCopy({
        kind: "handoff",
        fields: [
          { key: "objective", value: "Ship auth" },
          { key: "decisions", value: "Use PKCE" },
        ],
      }),
    ).toBe("OBJECTIVE:\nShip auth\n\nDECISIONS:\nUse PKCE");
  });
});
