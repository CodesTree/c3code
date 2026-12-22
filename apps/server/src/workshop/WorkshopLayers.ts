import * as Layer from "effect/Layer";
import * as WorkshopAgentCatalog from "./WorkshopAgentCatalog.ts";
import * as WorkshopAgentsService from "./WorkshopAgentsService.ts";
import * as WorkshopExecutionPolicy from "./WorkshopExecutionPolicy.ts";
import * as WorkshopFactoryService from "./WorkshopFactoryService.ts";
import * as WorkshopGroupRoomsService from "./WorkshopGroupRoomsService.ts";
import * as WorkshopGroupTurnRunner from "./WorkshopGroupTurnRunner.ts";
import * as WorkshopSessionGraph from "./WorkshopSessionGraph.ts";
import * as WorkshopWorkflowService from "./WorkshopWorkflowService.ts";

// Shared Workshop service graph hoisted once in server.ts so WebSocket RPCs and
// MCP tool callers operate on the exact same live rooms, workflows, and sessions.
const catalogLayer = WorkshopAgentCatalog.layer;
const executionPolicyLayer = WorkshopExecutionPolicy.layer;
const agentsLayer = WorkshopAgentsService.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(catalogLayer, executionPolicyLayer)),
);
const groupRoomsLayer = WorkshopGroupRoomsService.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(agentsLayer, WorkshopGroupTurnRunner.layer)),
);
const workflowsLayer = WorkshopWorkflowService.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(agentsLayer, groupRoomsLayer)),
);
const factoryLayer = WorkshopFactoryService.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(agentsLayer, groupRoomsLayer, workflowsLayer)),
);

export const layer = Layer.mergeAll(factoryLayer, WorkshopSessionGraph.layer);
