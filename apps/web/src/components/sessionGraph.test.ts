import { describe, expect, it } from "vite-plus/test";

import {
  findDropConnectTarget,
  GRAPH_NODE_HEIGHT,
  GRAPH_NODE_WIDTH,
  summarizeNodeConnections,
  type GraphTransferEdge,
} from "./sessionGraph";

describe("findDropConnectTarget", () => {
  const nodes = [
    { key: "a", projectKey: "p1" },
    { key: "b", projectKey: "p1" },
    { key: "c", projectKey: "p1" },
    { key: "d", projectKey: "p2" },
  ];
  const points = new Map([
    ["a", { x: 0, y: 0 }],
    ["b", { x: 280, y: 0 }],
    ["c", { x: 400, y: 0 }],
    ["d", { x: 280, y: 120 }],
  ]);

  it("matches the same-project node with the largest overlap", () => {
    expect(findDropConnectTarget("a", "p1", { x: 320, y: 10 }, nodes, points)).toBe("b");
    expect(findDropConnectTarget("a", "p1", { x: 420, y: 10 }, nodes, points)).toBe("c");
  });

  it("ignores cross-project nodes even with full overlap", () => {
    expect(findDropConnectTarget("a", "p1", { x: 280, y: 120 }, nodes, points)).toBeNull();
  });

  it("requires meaningful overlap so grazing a neighbor while repositioning does not connect", () => {
    expect(
      findDropConnectTarget("a", "p1", { x: 280 - GRAPH_NODE_WIDTH + 10, y: 0 }, nodes, points),
    ).toBeNull();
    expect(
      findDropConnectTarget("a", "p1", { x: 280, y: GRAPH_NODE_HEIGHT - 10 }, nodes, points),
    ).toBeNull();
  });
});

describe("summarizeNodeConnections", () => {
  it("counts incoming and outgoing context items and distinct peer sessions", () => {
    const edges: GraphTransferEdge[] = [
      {
        from: "a",
        to: "b",
        origin: "transfer",
        count: 2,
        latestAt: "2026-12-17T01:00:00Z",
        latestSummary: "Auth design",
      },
      {
        from: "a",
        to: "b",
        origin: "dropped",
        count: 1,
        latestAt: "2026-12-17T01:05:00Z",
        latestSummary: "Dropped reference",
      },
      {
        from: "c",
        to: "b",
        origin: "handoff",
        count: 1,
        latestAt: "2026-12-17T01:10:00Z",
        latestSummary: "merge_back",
      },
    ];

    const summary = summarizeNodeConnections(edges);
    expect(summary.get("b")).toEqual({
      incomingCount: 4,
      outgoingCount: 0,
      incomingSources: 2,
      outgoingTargets: 0,
    });
    expect(summary.get("a")).toEqual({
      incomingCount: 0,
      outgoingCount: 3,
      incomingSources: 0,
      outgoingTargets: 1,
    });
    expect(summary.get("c")).toEqual({
      incomingCount: 0,
      outgoingCount: 1,
      incomingSources: 0,
      outgoingTargets: 1,
    });
  });
});
