import {
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkshopFactoryV2Error,
  type WorkshopAgentColor,
  type WorkshopAgentProfile,
  type WorkshopGroupRoom,
  type WorkshopGroupRoomEvent,
  type WorkshopGroupRoomEventKind,
  type WorkshopGroupRoomMember,
  type WorkshopGroupRoomRoutingMode,
  type WorkshopGroupRoomStatus,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorkshopAgentsService from "./WorkshopAgentsService.ts";
import * as WorkshopExecutionPolicy from "./WorkshopExecutionPolicy.ts";
import * as WorkshopGroupTurnRunner from "./WorkshopGroupTurnRunner.ts";
import {
  GROUP_ADDRESSED_NUDGE_SUFFIX,
  MAX_DISCUSSION_MESSAGES,
  MAX_DISCUSSION_ROUNDS,
  MAX_GROUP_ROOM_MEMBERS,
  MAX_PEER_HOPS,
  MIN_GROUP_ROOM_MEMBERS,
  buildGroupDeltaLines,
  buildGroupSessionBootstrap,
  buildGroupTurnDelta,
  computeBootstrapFingerprint,
  defaultGroupRoomName,
  findUnaddressedPeerMentions,
  isPassReply,
  normalizeAskBodyHash,
  resolveMentionedMembers,
  rotateMembers,
} from "./groupDiscussion.ts";

interface RoomRow {
  readonly id: string;
  readonly project_id: string;
  readonly name: string;
  readonly purpose: string;
  readonly notes: string;
  readonly routing_mode: WorkshopGroupRoomRoutingMode;
  readonly lead_agent_id: string | null;
  readonly status: WorkshopGroupRoomStatus;
  readonly active_agent_id: string | null;
  readonly active_round: number;
  readonly active_discussion_id: string | null;
  readonly continue_grants: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface RoomMemberRow {
  readonly room_id: string;
  readonly agent_id: string;
  readonly position: number;
  readonly seen_through_seq: number;
  readonly added_at: string;
}

interface RoomEventRow {
  readonly id: string;
  readonly room_id: string;
  readonly seq: number;
  readonly kind: WorkshopGroupRoomEventKind;
  readonly agent_id: string | null;
  readonly agent_name: string | null;
  readonly agent_slug: string | null;
  readonly agent_color: WorkshopAgentColor | null;
  readonly round_index: number | null;
  readonly discussion_id: string | null;
  readonly content: string;
  readonly metadata_json: string;
  readonly created_at: string;
}

interface RoomEventMetadata {
  readonly askedSlugs?: readonly string[];
  readonly askedNames?: readonly string[];
  readonly reason?: string | null;
  readonly relatedThreadId?: string | null;
}

const EventMetadataSchema = Schema.fromJsonString(
  Schema.Struct({
    askedSlugs: Schema.optional(Schema.Array(Schema.String)),
    askedNames: Schema.optional(Schema.Array(Schema.String)),
    reason: Schema.optional(Schema.NullOr(Schema.String)),
    relatedThreadId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeEventMetadata = Schema.decodeUnknownOption(EventMetadataSchema);
const encodeEventMetadata = Schema.encodeEffect(EventMetadataSchema);

const isFactoryError = Schema.is(WorkshopFactoryV2Error);
const unavailable = new WorkshopFactoryV2Error({ reason: "unavailable" });
const invalidState = new WorkshopFactoryV2Error({ reason: "invalidState" });
const roomNotFound = new WorkshopFactoryV2Error({ reason: "roomNotFound" });
const roomBusy = new WorkshopFactoryV2Error({ reason: "roomBusy" });
const invalidRoomMembers = new WorkshopFactoryV2Error({ reason: "invalidRoomMembers" });
const agentModelUnassigned = new WorkshopFactoryV2Error({ reason: "agentModelUnassigned" });

const mapError = Effect.mapError((error: unknown) => {
  if (isFactoryError(error)) return error;
  if (
    error &&
    typeof error === "object" &&
    "_tag" in error &&
    error._tag === "WorkshopAgentsError" &&
    "reason" in error
  ) {
    if (error.reason === "agentModelUnassigned") return agentModelUnassigned;
    if (error.reason === "providerUnavailable") {
      return new WorkshopFactoryV2Error({ reason: "providerUnavailable" });
    }
    if (error.reason === "denied") {
      return new WorkshopFactoryV2Error({ reason: "denied" });
    }
  }
  return unavailable;
});

export class WorkshopGroupRoomsService extends Context.Service<
  WorkshopGroupRoomsService,
  {
    readonly listRooms: (
      projectId: ProjectId,
      availableAgents?: readonly WorkshopAgentProfile[],
    ) => Effect.Effect<readonly WorkshopGroupRoom[], WorkshopFactoryV2Error>;
    readonly getRoom: (
      projectId: ProjectId,
      roomId: string,
    ) => Effect.Effect<WorkshopGroupRoom, WorkshopFactoryV2Error>;
    readonly appendWorkflowUpdate: (input: {
      readonly roomId: string;
      readonly content: string;
      readonly relatedThreadId?: ThreadId | null;
      readonly reason?: string | null;
    }) => Effect.Effect<void, WorkshopFactoryV2Error>;
    readonly createRoom: (input: {
      readonly projectId: ProjectId;
      readonly name?: string;
      readonly memberAgentIds: readonly string[];
      readonly purpose?: string;
      readonly notes?: string;
      readonly routingMode?: WorkshopGroupRoomRoutingMode;
      readonly leadAgentId?: string | null;
    }) => Effect.Effect<WorkshopGroupRoom, WorkshopFactoryV2Error>;
    readonly updateMembers: (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly memberAgentIds: readonly string[];
    }) => Effect.Effect<WorkshopGroupRoom, WorkshopFactoryV2Error>;
    readonly updateSettings: (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly name?: string;
      readonly purpose?: string;
      readonly notes?: string;
      readonly routingMode?: WorkshopGroupRoomRoutingMode;
      readonly leadAgentId?: string | null;
    }) => Effect.Effect<WorkshopGroupRoom, WorkshopFactoryV2Error>;
    readonly deleteRoom: (
      projectId: ProjectId,
      roomId: string,
    ) => Effect.Effect<void, WorkshopFactoryV2Error>;
    readonly sendMessage: (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly content: string;
    }) => Effect.Effect<void, WorkshopFactoryV2Error>;
    readonly stopDiscussion: (
      projectId: ProjectId,
      roomId: string,
    ) => Effect.Effect<void, WorkshopFactoryV2Error>;
    readonly continueDiscussion: (
      projectId: ProjectId,
      roomId: string,
    ) => Effect.Effect<void, WorkshopFactoryV2Error>;
    readonly awaitRoomIdle: (roomId: string) => Effect.Effect<void>;
    readonly reconcileRunningRoomsOnStartup: Effect.Effect<number, WorkshopFactoryV2Error>;
  }
>()("t3/workshop/WorkshopGroupRoomsService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectService.ProjectService;
  const agentsService = yield* WorkshopAgentsService.WorkshopAgentsService;
  const executionPolicy = yield* WorkshopExecutionPolicy.WorkshopExecutionPolicy;
  const turnRunner = yield* WorkshopGroupTurnRunner.WorkshopGroupTurnRunner;
  const serviceScope = yield* Scope.Scope;
  const activeFibersRef = yield* Ref.make<Map<string, Fiber.Fiber<void, never>>>(new Map());

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const fibers = yield* Ref.getAndSet(activeFibersRef, new Map());
      yield* Effect.forEach(
        Array.from(fibers.values()),
        (fiber) => Fiber.interrupt(fiber).pipe(Effect.ignore),
        { concurrency: "unbounded" },
      );
    }),
  );

  const appendRoomEvent = Effect.fn("WorkshopGroupRoomsService.appendRoomEvent")(function* (input: {
    readonly roomId: string;
    readonly kind: WorkshopGroupRoomEventKind;
    readonly agentId?: string | null;
    readonly agentName?: string | null;
    readonly agentSlug?: string | null;
    readonly agentColor?: WorkshopAgentColor | null;
    readonly roundIndex?: number | null;
    readonly discussionId?: string | null;
    readonly content: string;
    readonly metadata?: RoomEventMetadata;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = `wgr-ev-${(yield* random.uuidV4()).slice(0, 12)}`;
    const [maxRow] = yield* sql<{ readonly max_seq: number | null }>`
      SELECT MAX(seq) AS max_seq FROM workshop_group_room_events WHERE room_id = ${input.roomId}
    `;
    const seq = (maxRow?.max_seq ?? 0) + 1;
    const metadataJson = input.metadata
      ? yield* encodeEventMetadata({
          ...(input.metadata.askedSlugs ? { askedSlugs: [...input.metadata.askedSlugs] } : {}),
          ...(input.metadata.askedNames ? { askedNames: [...input.metadata.askedNames] } : {}),
          ...(input.metadata.reason !== undefined ? { reason: input.metadata.reason } : {}),
          ...(input.metadata.relatedThreadId !== undefined
            ? { relatedThreadId: input.metadata.relatedThreadId }
            : {}),
        }).pipe(Effect.orElseSucceed(() => "{}"))
      : "{}";

    yield* sql`
      INSERT INTO workshop_group_room_events(
        id, room_id, seq, kind, agent_id, agent_name, agent_slug, agent_color,
        round_index, discussion_id, content, metadata_json, created_at
      )
      VALUES(
        ${id}, ${input.roomId}, ${seq}, ${input.kind},
        ${input.agentId ?? null}, ${input.agentName ?? null}, ${input.agentSlug ?? null},
        ${input.agentColor ?? null}, ${input.roundIndex ?? null}, ${input.discussionId ?? null},
        ${input.content.slice(0, 8192)}, ${metadataJson}, ${now}
      )
    `;
    yield* sql`
      UPDATE workshop_group_rooms SET updated_at = ${now} WHERE id = ${input.roomId}
    `;
    return { id, seq, createdAt: now };
  });

  const hydrateRoom = Effect.fn("WorkshopGroupRoomsService.hydrateRoom")(function* (
    row: RoomRow,
    agentsById: ReadonlyMap<string, WorkshopAgentProfile>,
  ) {
    const memberRows = yield* sql<RoomMemberRow>`
      SELECT room_id, agent_id, position, seen_through_seq, added_at
      FROM workshop_group_room_members
      WHERE room_id = ${row.id}
      ORDER BY position ASC, added_at ASC
    `;
    const members: WorkshopGroupRoomMember[] = [];
    for (const m of memberRows) {
      const profile = agentsById.get(m.agent_id);
      if (!profile) continue;
      members.push({
        agentId: profile.id,
        slug: profile.slug,
        name: profile.name,
        roleDescription: profile.roleDescription,
        color: profile.color,
        providerInstanceId: profile.providerInstanceId
          ? ProviderInstanceId.make(profile.providerInstanceId)
          : null,
        model: profile.model,
        position: NonNegativeInt.make(Math.max(0, m.position)),
        seenThroughSeq: NonNegativeInt.make(Math.max(0, m.seen_through_seq)),
        addedAt: m.added_at,
      });
    }

    const newestEventRows = yield* sql<RoomEventRow>`
      SELECT id, room_id, seq, kind, agent_id, agent_name, agent_slug, agent_color,
        round_index, discussion_id, content, metadata_json, created_at
      FROM workshop_group_room_events
      WHERE room_id = ${row.id}
      ORDER BY seq DESC
      LIMIT 250
    `;
    const eventRows = [...newestEventRows].reverse();
    const events: WorkshopGroupRoomEvent[] = eventRows.map((ev) => {
      const meta = Option.getOrUndefined(decodeEventMetadata(ev.metadata_json));
      const fallbackAgent = ev.agent_id ? agentsById.get(ev.agent_id) : undefined;
      return {
        id: ev.id,
        roomId: ev.room_id,
        seq: NonNegativeInt.make(Math.max(0, ev.seq)),
        kind: ev.kind,
        agentId: ev.agent_id,
        agentName: ev.agent_name ?? fallbackAgent?.name ?? null,
        agentSlug: ev.agent_slug ?? fallbackAgent?.slug ?? null,
        agentColor: ev.agent_color ?? fallbackAgent?.color ?? null,
        roundIndex:
          ev.round_index !== null ? NonNegativeInt.make(Math.max(0, ev.round_index)) : null,
        discussionId: ev.discussion_id,
        content: ev.content,
        askedSlugs: meta?.askedSlugs ?? [],
        askedNames: meta?.askedNames ?? [],
        reason: meta?.reason ?? null,
        relatedThreadId: meta?.relatedThreadId ? ThreadId.make(meta.relatedThreadId) : null,
        createdAt: ev.created_at,
      };
    });

    const activeAgent = row.active_agent_id ? agentsById.get(row.active_agent_id) : undefined;
    return {
      id: row.id,
      projectId: ProjectId.make(row.project_id),
      name: row.name,
      purpose: row.purpose,
      notes: row.notes,
      routingMode: row.routing_mode,
      leadAgentId: row.lead_agent_id,
      status: row.status,
      activeAgentId: row.active_agent_id,
      activeAgentName: activeAgent?.name ?? null,
      activeRound: NonNegativeInt.make(Math.max(0, row.active_round)),
      activeDiscussionId: row.active_discussion_id,
      continueGrants: NonNegativeInt.make(Math.max(0, row.continue_grants)),
      members,
      events,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } satisfies WorkshopGroupRoom;
  });

  const loadRoomOrFail = Effect.fn("WorkshopGroupRoomsService.loadRoomOrFail")(function* (
    projectId: ProjectId,
    roomId: string,
  ) {
    const [row] = yield* sql<RoomRow>`
      SELECT id, project_id, name, purpose, notes, routing_mode, lead_agent_id, status,
        active_agent_id, active_round, active_discussion_id, continue_grants, created_at, updated_at
      FROM workshop_group_rooms
      WHERE id = ${roomId} AND project_id = ${projectId}
    `;
    if (!row) return yield* roomNotFound;
    const allAgents = yield* agentsService.listAgents(projectId);
    const byId = new Map(allAgents.map((agent) => [agent.id, agent]));
    return yield* hydrateRoom(row, byId);
  });

  const listRooms = Effect.fn("WorkshopGroupRoomsService.listRooms")(function* (
    projectId: ProjectId,
    availableAgents?: readonly WorkshopAgentProfile[],
  ) {
    const allAgents = availableAgents ?? (yield* agentsService.listAgents(projectId));
    const byId = new Map(allAgents.map((agent) => [agent.id, agent]));
    const rows = yield* sql<RoomRow>`
      SELECT id, project_id, name, purpose, notes, routing_mode, lead_agent_id, status,
        active_agent_id, active_round, active_discussion_id, continue_grants, created_at, updated_at
      FROM workshop_group_rooms
      WHERE project_id = ${projectId}
      ORDER BY updated_at DESC, created_at DESC
    `;
    return yield* Effect.forEach(rows, (row) => hydrateRoom(row, byId));
  }, mapError);

  const checkSpendCapUsd = Effect.fn("WorkshopGroupRoomsService.checkSpendCapUsd")(function* (
    projectId: ProjectId,
    capUsd: number,
  ) {
    const summary = yield* executionPolicy.computeProjectSpendSummary(projectId, capUsd);
    return summary.measuredCostUsd + summary.estimatedCostUsd;
  });

  const driveDiscussion = Effect.fn("WorkshopGroupRoomsService.driveDiscussion")(function* (input: {
    readonly projectId: ProjectId;
    readonly roomId: string;
    readonly discussionId: string;
    readonly userMessageSeq: number;
    readonly userContent: string;
    readonly startRound: number;
    readonly maxRounds: number;
    readonly maxMessages: number;
    readonly maxPeerHops: number;
  }) {
    const projectOption = yield* projects.getById(input.projectId);
    if (Option.isNone(projectOption)) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE workshop_group_rooms
        SET status = 'idle', active_agent_id = NULL, updated_at = ${now}
        WHERE id = ${input.roomId}
      `;
      return;
    }
    const workspaceRoot = projectOption.value.workspaceRoot;

    const initialRoom = yield* loadRoomOrFail(input.projectId, input.roomId);
    const members = initialRoom.members;
    const watermarks = new Map<string, number>(
      members.map((member) => [member.agentId, member.seenThroughSeq]),
    );
    const lastTurnSeqByAgent = new Map<string, number>();

    // Seed lastTurnSeqByAgent for resumed discussions (Continue after bounded).
    for (const ev of initialRoom.events) {
      if (ev.discussionId === input.discussionId && ev.kind === "member" && ev.agentId) {
        lastTurnSeqByAgent.set(
          ev.agentId,
          Math.max(lastTurnSeqByAgent.get(ev.agentId) ?? 0, ev.seq),
        );
      }
    }

    let totalDiscussionMessages = initialRoom.events.filter(
      (ev) => ev.discussionId === input.discussionId && ev.kind === "member",
    ).length;
    let peerHopCount = initialRoom.events.filter(
      (ev) =>
        ev.discussionId === input.discussionId &&
        (ev.kind === "handoff" || ev.kind === "assignment"),
    ).length;
    const seenAskHashes = new Set<string>();
    let leadAssignedAgentIds = new Set<string>();

    const userAddress = resolveMentionedMembers({
      text: input.userContent,
      members,
      allowAtPrefix: false,
      defaultAll: true,
    });
    const leadMember =
      initialRoom.routingMode === "lead" && initialRoom.leadAgentId
        ? (members.find((member) => member.agentId === initialRoom.leadAgentId) ?? null)
        : null;

    let finishedCleanly = false;

    for (let roundIndex = input.startRound; roundIndex < input.maxRounds; roundIndex += 1) {
      const latestRoom = yield* loadRoomOrFail(input.projectId, input.roomId);
      const discussionEvents = latestRoom.events.filter(
        (ev) => ev.discussionId === input.discussionId,
      );

      let roundSpeakers: readonly WorkshopGroupRoomMember[];
      let replyRequired = false;

      if (roundIndex === 0) {
        if (leadMember && !userAddress.explicitlyAddressed) {
          roundSpeakers = [leadMember];
          replyRequired = true;
        } else {
          roundSpeakers = userAddress.members;
          replyRequired = userAddress.explicitlyAddressed;
        }
      } else {
        const cited = findUnaddressedPeerMentions({
          members,
          discussionEvents,
          lastTurnSeqByAgent,
        });
        if (cited.length > 0) {
          roundSpeakers = cited;
        } else if (roundIndex === input.startRound && input.startRound > 0) {
          // User explicitly pressed Continue: let the room pick the discussion back up.
          roundSpeakers = members;
        } else {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "settled",
            roundIndex,
            discussionId: input.discussionId,
            content: "Settled: nobody had more to say",
            metadata: { reason: "silent_round" },
          });
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'settled', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
            WHERE id = ${input.roomId}
          `;
          finishedCleanly = true;
          break;
        }
      }

      const orderedSpeakers = rotateMembers(roundSpeakers, roundIndex);
      let roundVisibleMessages = 0;
      let stoppedEarly = false;

      for (const speaker of orderedSpeakers) {
        // Check project & agent turn/spend caps before each speaker turn.
        const [settingsRow] = yield* sql<{
          readonly max_spend_usd: number;
          readonly max_agent_turns: number;
          readonly agent_turns_used: number;
          readonly active_execution_status: string;
        }>`
          SELECT max_spend_usd, max_agent_turns, agent_turns_used, active_execution_status
          FROM workshop_project_settings
          WHERE project_id = ${input.projectId}
        `;
        if (settingsRow && settingsRow.active_execution_status === "paused") {
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'paused', active_agent_id = NULL, updated_at = ${now}
            WHERE id = ${input.roomId}
          `;
          finishedCleanly = true;
          stoppedEarly = true;
          break;
        }
        if (settingsRow && settingsRow.agent_turns_used >= settingsRow.max_agent_turns) {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "bounded",
            roundIndex,
            discussionId: input.discussionId,
            content: `Paused: project turn limit reached (${settingsRow.max_agent_turns}).`,
            metadata: { reason: "project_turn_limit" },
          });
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'paused', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
            WHERE id = ${input.roomId}
          `;
          finishedCleanly = true;
          stoppedEarly = true;
          break;
        }
        const totalSpendUsd = yield* checkSpendCapUsd(
          input.projectId,
          settingsRow?.max_spend_usd ?? 0,
        );
        if (
          settingsRow &&
          settingsRow.max_spend_usd > 0 &&
          totalSpendUsd >= settingsRow.max_spend_usd
        ) {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "bounded",
            roundIndex,
            discussionId: input.discussionId,
            content: `Paused: project spend cap reached ($${settingsRow.max_spend_usd.toFixed(2)}).`,
            metadata: { reason: "budget_limit" },
          });
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'paused', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
            WHERE id = ${input.roomId}
          `;
          finishedCleanly = true;
          stoppedEarly = true;
          break;
        }

        // Enforce per-agent limits before running this speaker's turn.
        const speakerProfileOption = yield* agentsService
          .getAgentProfile(speaker.agentId, input.projectId)
          .pipe(Effect.option);
        if (Option.isSome(speakerProfileOption)) {
          const agentLimitCheck = yield* executionPolicy.checkAgentLimits({
            projectId: input.projectId,
            agent: speakerProfileOption.value,
          });
          if (!agentLimitCheck.ok) {
            yield* appendRoomEvent({
              roomId: input.roomId,
              kind: "bounded",
              agentId: speaker.agentId,
              agentName: speaker.name,
              agentSlug: speaker.slug,
              agentColor: speaker.color,
              roundIndex,
              discussionId: input.discussionId,
              content: `Paused: ${agentLimitCheck.title}`,
              metadata: { reason: agentLimitCheck.reason },
            });
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE workshop_group_rooms
              SET status = 'paused', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
              WHERE id = ${input.roomId}
            `;
            finishedCleanly = true;
            stoppedEarly = true;
            break;
          }
        }

        const roomSnapshot = yield* loadRoomOrFail(input.projectId, input.roomId);
        const watermark = watermarks.get(speaker.agentId) ?? 0;
        const delta = buildGroupDeltaLines({
          events: roomSnapshot.events,
          watermarkSeq: watermark,
          viewerAgentId: speaker.agentId,
        });
        if (delta.lines.length === 0) {
          continue;
        }
        // Cold sessions (after restart/eviction) replay recent room history from seq 0 so zero context is lost.
        const coldDelta =
          watermark > 0
            ? buildGroupDeltaLines({
                events: roomSnapshot.events,
                watermarkSeq: 0,
                viewerAgentId: speaker.agentId,
              })
            : delta;

        const modelSelectionEither = yield* agentsService
          .resolveAgentModelSelection(speaker.agentId)
          .pipe(Effect.result);
        if (modelSelectionEither._tag === "Failure") {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "error",
            agentId: speaker.agentId,
            agentName: speaker.name,
            agentSlug: speaker.slug,
            agentColor: speaker.color,
            roundIndex,
            discussionId: input.discussionId,
            content: `${speaker.name} has no available provider/model assigned. Assign a model to include them.`,
            metadata: { reason: "agentModelUnassigned" },
          });
          continue;
        }
        const resolvedModelSelection = modelSelectionEither.success;

        const agentPreamble = yield* agentsService.buildTurnContext(
          speaker.agentId,
          input.projectId,
        );

        const activeNow = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE workshop_group_rooms
          SET status = 'running', active_agent_id = ${speaker.agentId}, active_round = ${roundIndex}, updated_at = ${activeNow}
          WHERE id = ${input.roomId}
        `;

        const assignedByLead =
          leadMember && leadAssignedAgentIds.has(speaker.agentId) ? leadMember : null;
        if (assignedByLead !== null) {
          leadAssignedAgentIds.delete(speaker.agentId);
        }
        const speakerReplyRequired = replyRequired || assignedByLead !== null;
        const bootstrap = buildGroupSessionBootstrap({
          roomName: roomSnapshot.name,
          purpose: roomSnapshot.purpose,
          notes: roomSnapshot.notes,
          viewer: speaker,
          members,
          agentPreamble,
        });
        const bootstrapFingerprint = computeBootstrapFingerprint(bootstrap);
        const coldDeltaText = buildGroupTurnDelta({
          viewer: speaker,
          members,
          deltaLines: coldDelta.lines,
          replyRequired: speakerReplyRequired,
          assignedByLead,
        });
        const warmDeltaText = buildGroupTurnDelta({
          viewer: speaker,
          members,
          deltaLines: delta.lines,
          replyRequired: speakerReplyRequired,
          assignedByLead,
        });
        const coldPrompt = `${bootstrap}\n\n${coldDeltaText}`;

        let turnResult = yield* turnRunner
          .runTurn({
            roomId: input.roomId,
            projectId: input.projectId,
            agentId: speaker.agentId,
            agentName: speaker.name,
            cwd: workspaceRoot,
            modelSelection: resolvedModelSelection,
            prompt: coldPrompt,
            warmPrompt: warmDeltaText,
            bootstrapFingerprint,
          })
          .pipe(Effect.result);

        if (turnResult._tag === "Success" && turnResult.success.turnTokenUsage) {
          yield* executionPolicy.recordRoomTurnUsage({
            projectId: input.projectId,
            roomId: input.roomId,
            agentId: speaker.agentId,
            providerInstanceId: resolvedModelSelection.instanceId,
            model: turnResult.success.model ?? resolvedModelSelection.model,
            usage: turnResult.success.turnTokenUsage,
          });
        }

        // Hermes direct-address invariant: if the user or lead explicitly addressed this member and it answered "(pass)", nudge once.
        if (
          turnResult._tag === "Success" &&
          !turnResult.success.interrupted &&
          speakerReplyRequired &&
          isPassReply(turnResult.success.text)
        ) {
          const nudgeColdPrompt = `${coldPrompt}\n${GROUP_ADDRESSED_NUDGE_SUFFIX}`;
          turnResult = yield* turnRunner
            .runTurn({
              roomId: input.roomId,
              projectId: input.projectId,
              agentId: speaker.agentId,
              agentName: speaker.name,
              cwd: workspaceRoot,
              modelSelection: resolvedModelSelection,
              prompt: nudgeColdPrompt,
              warmPrompt: GROUP_ADDRESSED_NUDGE_SUFFIX.trim(),
              bootstrapFingerprint,
            })
            .pipe(Effect.result);
          if (turnResult._tag === "Success" && turnResult.success.turnTokenUsage) {
            yield* executionPolicy.recordRoomTurnUsage({
              projectId: input.projectId,
              roomId: input.roomId,
              agentId: speaker.agentId,
              providerInstanceId: resolvedModelSelection.instanceId,
              model: turnResult.success.model ?? resolvedModelSelection.model,
              usage: turnResult.success.turnTokenUsage,
            });
          }
        }

        if (turnResult._tag === "Failure") {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "error",
            agentId: speaker.agentId,
            agentName: speaker.name,
            agentSlug: speaker.slug,
            agentColor: speaker.color,
            roundIndex,
            discussionId: input.discussionId,
            content: `${speaker.name} could not reply: ${turnResult.failure.detail}`,
            metadata: { reason: turnResult.failure.reason },
          });
          continue;
        }

        if (turnResult.success.interrupted) {
          stoppedEarly = true;
          finishedCleanly = true;
          break;
        }

        // Advance this speaker's durable watermark through the delta they just observed.
        const observedSeq = Math.max(watermark, delta.seenThroughSeq);
        watermarks.set(speaker.agentId, observedSeq);
        lastTurnSeqByAgent.set(speaker.agentId, observedSeq);
        yield* sql`
          UPDATE workshop_group_room_members
          SET seen_through_seq = ${observedSeq}
          WHERE room_id = ${input.roomId} AND agent_id = ${speaker.agentId}
        `;

        const replyText = turnResult.success.text.trim();
        if (isPassReply(replyText)) {
          continue;
        }

        const posted = yield* appendRoomEvent({
          roomId: input.roomId,
          kind: "member",
          agentId: speaker.agentId,
          agentName: speaker.name,
          agentSlug: speaker.slug,
          agentColor: speaker.color,
          roundIndex,
          discussionId: input.discussionId,
          content: replyText,
        });

        watermarks.set(speaker.agentId, posted.seq);
        lastTurnSeqByAgent.set(speaker.agentId, posted.seq);
        yield* sql`
          UPDATE workshop_group_room_members
          SET seen_through_seq = ${posted.seq}
          WHERE room_id = ${input.roomId} AND agent_id = ${speaker.agentId}
        `;
        yield* sql`
          UPDATE workshop_project_settings
          SET agent_turns_used = agent_turns_used + 1, updated_at = ${posted.createdAt}
          WHERE project_id = ${input.projectId}
        `;

        roundVisibleMessages += 1;
        totalDiscussionMessages += 1;

        // Detect peer mentions to emit inline handoff or lead assignment notice with hop & SHA-256 dedup guards.
        const mentionedPeers = resolveMentionedMembers({
          text: replyText,
          members,
          excludeAgentId: speaker.agentId,
          allowAtPrefix: true,
          defaultAll: false,
        });
        if (mentionedPeers.members.length > 0 && !mentionedPeers.addressedEveryone) {
          const askHash = normalizeAskBodyHash(
            `${speaker.slug}->${mentionedPeers.members.map((p) => p.slug).join(",")}:${replyText}`,
          );
          if (seenAskHashes.has(askHash)) {
            yield* appendRoomEvent({
              roomId: input.roomId,
              kind: "bounded",
              roundIndex,
              discussionId: input.discussionId,
              content: "Paused: duplicate peer handoff detected.",
              metadata: { reason: "duplicate_handoff" },
            });
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE workshop_group_rooms
              SET status = 'bounded', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
              WHERE id = ${input.roomId}
            `;
            finishedCleanly = true;
            stoppedEarly = true;
            break;
          }
          seenAskHashes.add(askHash);
          peerHopCount += 1;

          const askedSlugs = mentionedPeers.members.map((peer) => peer.slug);
          const askedNames = mentionedPeers.members.map((peer) => peer.name);
          const isLeadAssignment = leadMember !== null && speaker.agentId === leadMember.agentId;
          if (isLeadAssignment) {
            leadAssignedAgentIds = new Set(mentionedPeers.members.map((peer) => peer.agentId));
          }
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: isLeadAssignment ? "assignment" : "handoff",
            agentId: speaker.agentId,
            agentName: speaker.name,
            agentSlug: speaker.slug,
            agentColor: speaker.color,
            roundIndex,
            discussionId: input.discussionId,
            content: isLeadAssignment
              ? `${speaker.slug} assigned ${askedSlugs.join(", ")}`
              : `${speaker.slug} asked ${askedSlugs.join(", ")}`,
            metadata: { askedSlugs, askedNames },
          });

          if (peerHopCount >= input.maxPeerHops) {
            yield* appendRoomEvent({
              roomId: input.roomId,
              kind: "bounded",
              roundIndex,
              discussionId: input.discussionId,
              content: `Paused after reaching the peer handoff hop limit (${input.maxPeerHops}). Click Continue to keep going.`,
              metadata: { reason: "max_hops" },
            });
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE workshop_group_rooms
              SET status = 'bounded', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
              WHERE id = ${input.roomId}
            `;
            finishedCleanly = true;
            stoppedEarly = true;
            break;
          }
        }

        if (totalDiscussionMessages >= input.maxMessages) {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "bounded",
            roundIndex,
            discussionId: input.discussionId,
            content: `Paused after ${input.maxMessages} messages in this discussion. Click Continue to keep going.`,
            metadata: { reason: "max_messages" },
          });
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'bounded', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
            WHERE id = ${input.roomId}
          `;
          finishedCleanly = true;
          stoppedEarly = true;
          break;
        }
      }

      if (stoppedEarly) break;

      if (roundVisibleMessages === 0) {
        yield* appendRoomEvent({
          roomId: input.roomId,
          kind: "settled",
          roundIndex,
          discussionId: input.discussionId,
          content: "Settled: nobody had more to say",
          metadata: { reason: "silent_round" },
        });
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE workshop_group_rooms
          SET status = 'settled', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
          WHERE id = ${input.roomId}
        `;
        finishedCleanly = true;
        break;
      }

      if (roundIndex === input.maxRounds - 1) {
        const afterRoom = yield* loadRoomOrFail(input.projectId, input.roomId);
        const remainingCited = findUnaddressedPeerMentions({
          members,
          discussionEvents: afterRoom.events.filter((ev) => ev.discussionId === input.discussionId),
          lastTurnSeqByAgent,
        });
        const now = DateTime.formatIso(yield* DateTime.now);
        if (remainingCited.length === 0) {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "settled",
            roundIndex,
            discussionId: input.discussionId,
            content: "Settled: nobody had more to say",
            metadata: { reason: "all_addressed" },
          });
          yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'settled', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
            WHERE id = ${input.roomId}
          `;
        } else {
          yield* appendRoomEvent({
            roomId: input.roomId,
            kind: "bounded",
            roundIndex,
            discussionId: input.discussionId,
            content: "Paused after reaching the round limit. Click Continue to keep talking.",
            metadata: { reason: "max_rounds" },
          });
          yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'bounded', active_agent_id = NULL, active_round = ${roundIndex}, updated_at = ${now}
            WHERE id = ${input.roomId}
          `;
        }
        finishedCleanly = true;
      }
    }

    if (!finishedCleanly) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE workshop_group_rooms
        SET status = 'settled', active_agent_id = NULL, updated_at = ${now}
        WHERE id = ${input.roomId}
      `;
    }
  });

  const forkRoomDiscussion = Effect.fn("WorkshopGroupRoomsService.forkRoomDiscussion")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly roomId: string;
      readonly discussionId: string;
      readonly userMessageSeq: number;
      readonly userContent: string;
      readonly startRound: number;
      readonly maxRounds: number;
      readonly maxMessages: number;
      readonly maxPeerHops: number;
    }) {
      const wrapped = driveDiscussion(input).pipe(
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'idle', active_agent_id = NULL, updated_at = ${now}
            WHERE id = ${input.roomId}
          `.pipe(Effect.ignore);
            yield* appendRoomEvent({
              roomId: input.roomId,
              kind: "stopped",
              discussionId: input.discussionId,
              content: "Stopped by user.",
              metadata: { reason: "user_stop" },
            }).pipe(Effect.ignore);
          }),
        ),
        Effect.catchCause(() =>
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
            UPDATE workshop_group_rooms
            SET status = 'idle', active_agent_id = NULL, updated_at = ${now}
            WHERE id = ${input.roomId}
          `.pipe(Effect.ignore);
          }),
        ),
        Effect.ensuring(
          Ref.update(activeFibersRef, (current) => {
            const next = new Map(current);
            next.delete(input.roomId);
            return next;
          }),
        ),
      );

      const fiber = yield* Effect.forkIn(wrapped, serviceScope);
      yield* Ref.update(activeFibersRef, (current) => {
        const next = new Map(current);
        next.set(input.roomId, fiber);
        return next;
      });
    },
  );

  const createRoom = Effect.fn("WorkshopGroupRoomsService.createRoom")(function* (input: {
    readonly projectId: ProjectId;
    readonly name?: string;
    readonly memberAgentIds: readonly string[];
    readonly purpose?: string;
    readonly notes?: string;
    readonly routingMode?: WorkshopGroupRoomRoutingMode;
    readonly leadAgentId?: string | null;
  }) {
    const uniqueIds = Array.from(new Set(input.memberAgentIds));
    if (uniqueIds.length < MIN_GROUP_ROOM_MEMBERS || uniqueIds.length > MAX_GROUP_ROOM_MEMBERS) {
      return yield* invalidRoomMembers;
    }

    const allAgents = yield* agentsService.listAgents(input.projectId);
    const byId = new Map(allAgents.map((agent) => [agent.id, agent]));
    const selected: WorkshopAgentProfile[] = [];
    for (const id of uniqueIds) {
      const found = byId.get(id);
      if (!found) return yield* invalidRoomMembers;
      selected.push(found);
    }

    const routingMode: WorkshopGroupRoomRoutingMode = input.routingMode ?? "everyone";
    const leadAgentId =
      routingMode === "lead"
        ? input.leadAgentId && uniqueIds.includes(input.leadAgentId)
          ? input.leadAgentId
          : (selected[0]?.id ?? null)
        : null;

    const now = DateTime.formatIso(yield* DateTime.now);
    const roomId = `wgr-${(yield* random.uuidV4()).slice(0, 12)}`;
    const roomName = input.name?.trim() || defaultGroupRoomName(selected);

    yield* sql`
      INSERT INTO workshop_group_rooms(
        id, project_id, name, purpose, notes, routing_mode, lead_agent_id,
        status, active_agent_id, active_round, active_discussion_id, continue_grants,
        created_at, updated_at
      )
      VALUES(
        ${roomId}, ${input.projectId}, ${roomName.slice(0, 256)},
        ${(input.purpose ?? "").trim().slice(0, 512)}, ${(input.notes ?? "").trim().slice(0, 2048)},
        ${routingMode}, ${leadAgentId},
        'idle', NULL, 0, NULL, 0,
        ${now}, ${now}
      )
    `;

    for (let position = 0; position < selected.length; position += 1) {
      const member = selected[position];
      if (!member) continue;
      yield* sql`
        INSERT INTO workshop_group_room_members(room_id, agent_id, position, seen_through_seq, added_at)
        VALUES(${roomId}, ${member.id}, ${position}, 0, ${now})
      `;
    }

    return yield* loadRoomOrFail(input.projectId, roomId);
  }, mapError);

  const updateMembers = Effect.fn("WorkshopGroupRoomsService.updateMembers")(function* (input: {
    readonly projectId: ProjectId;
    readonly roomId: string;
    readonly memberAgentIds: readonly string[];
  }) {
    const room = yield* loadRoomOrFail(input.projectId, input.roomId);
    if (room.status === "running") {
      return yield* roomBusy;
    }

    const uniqueIds = Array.from(new Set(input.memberAgentIds));
    if (uniqueIds.length < MIN_GROUP_ROOM_MEMBERS || uniqueIds.length > MAX_GROUP_ROOM_MEMBERS) {
      return yield* invalidRoomMembers;
    }

    const allAgents = yield* agentsService.listAgents(input.projectId);
    const byId = new Map(allAgents.map((agent) => [agent.id, agent]));
    for (const id of uniqueIds) {
      if (!byId.has(id)) return yield* invalidRoomMembers;
    }

    const previousById = new Map(room.members.map((member) => [member.agentId, member]));
    const nextSet = new Set(uniqueIds);
    const removed = room.members.filter((member) => !nextSet.has(member.agentId));
    const added = uniqueIds
      .filter((id) => !previousById.has(id))
      .map((id) => byId.get(id))
      .filter((agent): agent is WorkshopAgentProfile => agent !== undefined);

    for (const member of removed) {
      yield* turnRunner.evictMember(input.roomId, member.agentId);
      yield* sql`
        DELETE FROM workshop_group_room_members
        WHERE room_id = ${input.roomId} AND agent_id = ${member.agentId}
      `;
    }

    const now = DateTime.formatIso(yield* DateTime.now);
    for (let position = 0; position < uniqueIds.length; position += 1) {
      const agentId = uniqueIds[position];
      if (!agentId) continue;
      const prev = previousById.get(agentId);
      if (prev) {
        yield* sql`
          UPDATE workshop_group_room_members
          SET position = ${position}
          WHERE room_id = ${input.roomId} AND agent_id = ${agentId}
        `;
      } else {
        yield* sql`
          INSERT INTO workshop_group_room_members(room_id, agent_id, position, seen_through_seq, added_at)
          VALUES(${input.roomId}, ${agentId}, ${position}, 0, ${now})
        `;
      }
    }

    if (room.leadAgentId && !nextSet.has(room.leadAgentId)) {
      const nextLead = uniqueIds[0] ?? null;
      yield* sql`
        UPDATE workshop_group_rooms
        SET lead_agent_id = ${nextLead}, updated_at = ${now}
        WHERE id = ${input.roomId}
      `;
    }

    const changeNotes: string[] = [];
    if (added.length > 0) {
      changeNotes.push(`Added ${added.map((a) => a.name).join(", ")}`);
    }
    if (removed.length > 0) {
      changeNotes.push(`Removed ${removed.map((a) => a.name).join(", ")}`);
    }
    if (changeNotes.length > 0) {
      yield* appendRoomEvent({
        roomId: input.roomId,
        kind: "system",
        content: `${changeNotes.join("; ")}.`,
      });
    }

    return yield* loadRoomOrFail(input.projectId, input.roomId);
  }, mapError);

  const updateSettings = Effect.fn("WorkshopGroupRoomsService.updateSettings")(function* (input: {
    readonly projectId: ProjectId;
    readonly roomId: string;
    readonly name?: string;
    readonly purpose?: string;
    readonly notes?: string;
    readonly routingMode?: WorkshopGroupRoomRoutingMode;
    readonly leadAgentId?: string | null;
  }) {
    const room = yield* loadRoomOrFail(input.projectId, input.roomId);
    const nextName = input.name !== undefined ? input.name.trim() || room.name : room.name;
    const nextPurpose = input.purpose !== undefined ? input.purpose.trim() : room.purpose;
    const nextNotes = input.notes !== undefined ? input.notes.trim() : room.notes;
    const nextRoutingMode = input.routingMode ?? room.routingMode;
    let nextLeadAgentId = input.leadAgentId !== undefined ? input.leadAgentId : room.leadAgentId;
    if (nextRoutingMode === "lead") {
      if (!nextLeadAgentId || !room.members.some((m) => m.agentId === nextLeadAgentId)) {
        nextLeadAgentId = room.members[0]?.agentId ?? null;
      }
    } else {
      nextLeadAgentId = null;
    }

    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE workshop_group_rooms
      SET name = ${nextName.slice(0, 256)},
          purpose = ${nextPurpose.slice(0, 512)},
          notes = ${nextNotes.slice(0, 2048)},
          routing_mode = ${nextRoutingMode},
          lead_agent_id = ${nextLeadAgentId},
          updated_at = ${now}
      WHERE id = ${input.roomId} AND project_id = ${input.projectId}
    `;
    return yield* loadRoomOrFail(input.projectId, input.roomId);
  }, mapError);

  const deleteRoom = Effect.fn("WorkshopGroupRoomsService.deleteRoom")(function* (
    projectId: ProjectId,
    roomId: string,
  ) {
    yield* loadRoomOrFail(projectId, roomId);
    const activeFiber = (yield* Ref.get(activeFibersRef)).get(roomId);
    if (activeFiber) {
      yield* Fiber.interrupt(activeFiber).pipe(Effect.ignore);
    }
    yield* turnRunner.evictRoom(roomId);
    yield* sql`
      DELETE FROM workshop_group_rooms
      WHERE id = ${roomId} AND project_id = ${projectId}
    `;
  }, mapError);

  const sendMessage = Effect.fn("WorkshopGroupRoomsService.sendMessage")(function* (input: {
    readonly projectId: ProjectId;
    readonly roomId: string;
    readonly content: string;
  }) {
    const trimmed = input.content.trim();
    if (!trimmed) return yield* invalidState;
    const room = yield* loadRoomOrFail(input.projectId, input.roomId);
    if (room.status === "running") {
      return yield* roomBusy;
    }
    if (room.members.length < MIN_GROUP_ROOM_MEMBERS) {
      return yield* invalidRoomMembers;
    }

    // Validate that the initial round speakers have assigned providers/models (strict ADR-002 contract).
    const addressed = resolveMentionedMembers({
      text: trimmed,
      members: room.members,
      allowAtPrefix: false,
      defaultAll: true,
    });
    const roundZeroCandidates =
      room.routingMode === "lead" && !addressed.explicitlyAddressed && room.leadAgentId
        ? room.members.filter((m) => m.agentId === room.leadAgentId)
        : addressed.members;
    const anyReady = roundZeroCandidates.some(
      (member) => member.providerInstanceId !== null && member.model !== null,
    );
    if (!anyReady) {
      return yield* agentModelUnassigned;
    }
    for (const member of roundZeroCandidates) {
      if (member.providerInstanceId !== null && member.model !== null) {
        yield* agentsService.resolveAgentModelSelection(member.agentId);
      }
    }

    const discussionId = `disc-${(yield* random.uuidV4()).slice(0, 12)}`;
    const userEvent = yield* appendRoomEvent({
      roomId: input.roomId,
      kind: "user",
      discussionId,
      content: trimmed,
    });

    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE workshop_group_rooms
      SET status = 'running',
          active_agent_id = ${roundZeroCandidates[0]?.agentId ?? null},
          active_round = 0,
          active_discussion_id = ${discussionId},
          continue_grants = 0,
          updated_at = ${now}
      WHERE id = ${input.roomId}
    `;

    yield* forkRoomDiscussion({
      projectId: input.projectId,
      roomId: input.roomId,
      discussionId,
      userMessageSeq: userEvent.seq,
      userContent: trimmed,
      startRound: 0,
      maxRounds: MAX_DISCUSSION_ROUNDS,
      maxMessages: MAX_DISCUSSION_MESSAGES,
      maxPeerHops: MAX_PEER_HOPS,
    });
  }, mapError);

  const stopDiscussion = Effect.fn("WorkshopGroupRoomsService.stopDiscussion")(function* (
    projectId: ProjectId,
    roomId: string,
  ) {
    yield* loadRoomOrFail(projectId, roomId);
    const activeFiber = (yield* Ref.get(activeFibersRef)).get(roomId);
    if (activeFiber) {
      yield* Fiber.interrupt(activeFiber).pipe(Effect.ignore);
    } else {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE workshop_group_rooms
        SET status = 'idle', active_agent_id = NULL, updated_at = ${now}
        WHERE id = ${roomId} AND status = 'running'
      `;
    }
  }, mapError);

  const continueDiscussion = Effect.fn("WorkshopGroupRoomsService.continueDiscussion")(function* (
    projectId: ProjectId,
    roomId: string,
  ) {
    const room = yield* loadRoomOrFail(projectId, roomId);
    if (room.status === "running") return yield* roomBusy;
    if (room.status !== "bounded" || !room.activeDiscussionId) return yield* invalidState;

    const userEvent = [...room.events]
      .reverse()
      .find((ev) => ev.kind === "user" && ev.discussionId === room.activeDiscussionId);
    if (!userEvent) return yield* invalidState;

    const nextGrants = room.continueGrants + 1;
    const nextStartRound = room.activeRound + 1;
    const maxRounds = MAX_DISCUSSION_ROUNDS * (nextGrants + 1);
    const maxMessages = MAX_DISCUSSION_MESSAGES * (nextGrants + 1);
    const maxPeerHops = MAX_PEER_HOPS * (nextGrants + 1);
    const now = DateTime.formatIso(yield* DateTime.now);

    yield* sql`
      UPDATE workshop_group_rooms
      SET status = 'running',
          continue_grants = ${nextGrants},
          active_round = ${nextStartRound},
          updated_at = ${now}
      WHERE id = ${roomId}
    `;

    yield* forkRoomDiscussion({
      projectId,
      roomId,
      discussionId: room.activeDiscussionId,
      userMessageSeq: userEvent.seq,
      userContent: userEvent.content,
      startRound: nextStartRound,
      maxRounds,
      maxMessages,
      maxPeerHops,
    });
  }, mapError);

  const reconcileRunningRoomsOnStartup = Effect.fn(
    "WorkshopGroupRoomsService.reconcileRunningRoomsOnStartup",
  )(function* () {
    const rows = yield* sql<{ readonly id: string }>`
      SELECT id FROM workshop_group_rooms WHERE status = 'running'
    `;
    if (rows.length === 0) return 0;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE workshop_group_rooms
      SET status = 'idle', active_agent_id = NULL, updated_at = ${now}
      WHERE status = 'running'
    `;
    return rows.length;
  }, mapError);

  const awaitRoomIdle = Effect.fn("WorkshopGroupRoomsService.awaitRoomIdle")(function* (
    roomId: string,
  ) {
    const activeFiber = (yield* Ref.get(activeFibersRef)).get(roomId);
    if (activeFiber) {
      yield* Fiber.await(activeFiber);
    }
  });

  const getRoom = Effect.fn("WorkshopGroupRoomsService.getRoom")(function* (
    projectId: ProjectId,
    roomId: string,
  ) {
    return yield* loadRoomOrFail(projectId, roomId);
  }, mapError);

  const appendWorkflowUpdate = Effect.fn("WorkshopGroupRoomsService.appendWorkflowUpdate")(
    function* (input: {
      readonly roomId: string;
      readonly content: string;
      readonly relatedThreadId?: ThreadId | null;
      readonly reason?: string | null;
    }) {
      yield* appendRoomEvent({
        roomId: input.roomId,
        kind: "workflow_update",
        content: input.content,
        metadata: {
          ...(input.relatedThreadId !== undefined
            ? { relatedThreadId: input.relatedThreadId }
            : {}),
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        },
      });
    },
    mapError,
  );

  return WorkshopGroupRoomsService.of({
    listRooms,
    getRoom,
    appendWorkflowUpdate,
    createRoom,
    updateMembers,
    updateSettings,
    deleteRoom,
    sendMessage,
    stopDiscussion,
    continueDiscussion,
    awaitRoomIdle,
    reconcileRunningRoomsOnStartup: reconcileRunningRoomsOnStartup(),
  });
});

export const layer = Layer.effect(WorkshopGroupRoomsService, make).pipe(
  Layer.provide(WorkshopExecutionPolicy.layer),
);
