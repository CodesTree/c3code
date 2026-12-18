import { describe, expect, it } from "vite-plus/test";

import {
  computeEdgeGeometry,
  computeTransferWireGeometry,
  findDropConnectTarget,
  findWireConnectTarget,
  GRAPH_NODE_HEIGHT,
  GRAPH_NODE_WIDTH,
  nodeInputPort,
  nodeOutputPort,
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
        origin: "factory_collab",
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
      bidirectionalPeers: 0,
    });
    expect(summary.get("a")).toEqual({
      incomingCount: 0,
      outgoingCount: 3,
      incomingSources: 0,
      outgoingTargets: 1,
      bidirectionalPeers: 0,
    });
    expect(summary.get("c")).toEqual({
      incomingCount: 0,
      outgoingCount: 1,
      incomingSources: 0,
      outgoingTargets: 1,
      bidirectionalPeers: 0,
    });
  });
});

describe("computeEdgeGeometry", () => {
  it("routes bottom-to-top when target is below source", () => {
    const geom = computeEdgeGeometry({ x: 0, y: 0 }, { x: 0, y: 160 }, 0, 0);
    expect(geom.d).toContain(`M${GRAPH_NODE_WIDTH / 2} ${GRAPH_NODE_HEIGHT}`);
    expect(geom.d).toContain(`V160 m-5 -6 l5 6 5 -6`);
    expect(geom.labelY).toBe((GRAPH_NODE_HEIGHT + 160) / 2);
  });

  it("routes top-to-bottom when target is above source", () => {
    const geom = computeEdgeGeometry({ x: 0, y: 200 }, { x: 0, y: 0 }, 0, 0);
    expect(geom.d).toContain(`M${GRAPH_NODE_WIDTH / 2} 200`);
    expect(geom.d).toContain(`V${GRAPH_NODE_HEIGHT} m-5 6 l5 -6 5 6`);
    expect(geom.labelY).toBe((200 + GRAPH_NODE_HEIGHT) / 2);
  });

  it("routes right-to-left when target is to the right of source", () => {
    const geom = computeEdgeGeometry({ x: 0, y: 0 }, { x: 300, y: 0 }, 0, 0);
    expect(geom.d).toContain(`M${GRAPH_NODE_WIDTH} ${GRAPH_NODE_HEIGHT / 2}`);
    expect(geom.d).toContain(`H300 m-6 -5 l6 5 -6 5`);
    expect(geom.labelX).toBe((GRAPH_NODE_WIDTH + 300) / 2);
  });

  it("routes left-to-right when target is to the left of source", () => {
    const geom = computeEdgeGeometry({ x: 300, y: 0 }, { x: 0, y: 0 }, 0, 0);
    expect(geom.d).toContain(`M300 ${GRAPH_NODE_HEIGHT / 2}`);
    expect(geom.d).toContain(`H${GRAPH_NODE_WIDTH} m6 -5 l-6 5 6 5`);
    expect(geom.labelX).toBe((300 + GRAPH_NODE_WIDTH) / 2);
  });
});

describe("n8n-style wire geometry and port targeting", () => {
  it("separates bidirectional forward and reverse wires cleanly without overlap", () => {
    const left = { x: 56, y: 32 };
    const right = { x: 340, y: 32 };
    const forward = computeTransferWireGeometry(left, right, { isBidirectional: true });
    const reverse = computeTransferWireGeometry(right, left, { isBidirectional: true });

    expect(
      forward.path.startsWith(`M ${left.x + GRAPH_NODE_WIDTH} ${left.y + GRAPH_NODE_HEIGHT / 2}`),
    ).toBe(true);
    expect(
      reverse.path.startsWith(`M ${right.x + GRAPH_NODE_WIDTH} ${right.y + GRAPH_NODE_HEIGHT / 2}`),
    ).toBe(true);
    expect(forward.labelY).toBeLessThan(left.y + GRAPH_NODE_HEIGHT / 2);
    expect(reverse.labelY).toBeGreaterThan(left.y + GRAPH_NODE_HEIGHT);
  });

  it("snaps dragged wires to same-project target ports and ignores cross-project nodes", () => {
    const nodes = [
      { key: "a", projectKey: "p1" },
      { key: "b", projectKey: "p1" },
      { key: "c", projectKey: "p2" },
    ];
    const points = new Map([
      ["a", { x: 56, y: 32 }],
      ["b", { x: 340, y: 32 }],
      ["c", { x: 340, y: 180 }],
    ]);

    const bIn = nodeInputPort(points.get("b")!);
    const cIn = nodeInputPort(points.get("c")!);
    const aOut = nodeOutputPort(points.get("a")!);

    expect(
      findWireConnectTarget("a", "p1", { x: bIn.x - 10, y: bIn.y + 6 }, nodes, points, "output"),
    ).toBe("b");
    expect(
      findWireConnectTarget("a", "p1", { x: cIn.x, y: cIn.y }, nodes, points, "output"),
    ).toBeNull();
    expect(
      findWireConnectTarget("b", "p1", { x: aOut.x + 8, y: aOut.y }, nodes, points, "input"),
    ).toBe("a");
  });

  it("tracks bidirectionalPeers count in summarizeNodeConnections", () => {
    const edges: GraphTransferEdge[] = [
      {
        from: "a",
        to: "b",
        origin: "factory_collab",
        count: 1,
        latestAt: "2026-12-17T01:00:00Z",
        latestSummary: "Forward",
      },
      {
        from: "b",
        to: "a",
        origin: "agent_message",
        count: 2,
        latestAt: "2026-12-17T01:05:00Z",
        latestSummary: "Back",
      },
    ];
    const summary = summarizeNodeConnections(edges);
    expect(summary.get("a")?.bidirectionalPeers).toBe(1);
    expect(summary.get("b")?.bidirectionalPeers).toBe(1);
  });
});
