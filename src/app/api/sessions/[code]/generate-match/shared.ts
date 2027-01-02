import { isUpgradedCollaboration } from "@/lib/sessionCollaboration";
import { type SessionMutationActor, withSessionProfileRatings } from "@/lib/sessionProfileIdentity";
import { prisma } from "@/lib/prisma";
import { withLegacySportingAliases } from "@/lib/sportingIdentity";
import { getSessionModeLabel } from "@/lib/sessionModeLabels";
import type { SideSpecificCourtCreateType } from "@/lib/courtCreate";
import { clearedClubPlayPartitions, clubPlayUndoEvents, getClubPlayEntryRatings } from "@/lib/matchmaking/clubPlayPersistence";
import { CLUB_PLAY_BREAK, clubPlayBreaksByPlayer, type ClubPlayBreak } from "@/lib/matchmaking/clubPlayBreaks";
import { getEffectiveSessionType } from "@/lib/sessionSettings";
import { SessionMode, SessionType } from "@/types/enums";
import type { ManualMatchTeams } from "@/lib/matchmaking/manualMatch";

export const mixedModeLabel = getSessionModeLabel(SessionMode.MIXICANO);

export class GenerateMatchError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ParsedGenerateMatchRequest {
  requestedCourtIds: string[];
  forceReshuffle: boolean;
  undoCurrentMatch: boolean;
  manualTeams?: unknown;
  excludedUserId?: string;
  restUserId?: string;
  expectedMatchId?: string;
  expectedScoreRevision?: number;
  replaceUserId?: string;
  matchType?: SideSpecificCourtCreateType;
}

const sessionRecordInclude = {
  players: {
    include: { player: { select: { id: true, name: true, elo: true } } },
  },
  courts: { where: { isActive: true } },
  matches: true,
  collaborationEvents: {
    orderBy: clubPlayUndoEvents.orderBy,
    where: { action: { in: [CLUB_PLAY_BREAK, clubPlayUndoEvents.where.action] } },
    select: { detailsJson: true },
  },
  sessionClubs: {
    include: {
      club: { select: { id: true, name: true } },
    },
  },
  queuedMatch: true,
};

async function loadMatchmakingSession(where: { code: string } | { id: string }) {
  const session = await prisma.session.findUnique({ where, include: sessionRecordInclude });
  if (!session) return null;
  const { collaborationEvents, ...record } = session;
  const clubPlay = getEffectiveSessionType(session) === SessionType.CLUB_PLAY;
  const [players, entryRatings] = await Promise.all([
    withSessionProfileRatings(prisma, session, session.players),
    clubPlay ? getClubPlayEntryRatings(prisma, session) : undefined,
  ]);
  const seats: (typeof players[number] & { restBreaks?: ClubPlayBreak[] })[] = players;
  let clubPlayClears: string[] = [];
  if (clubPlay && collaborationEvents?.length) {
    clubPlayClears = clearedClubPlayPartitions(collaborationEvents);
    const breaks = clubPlayBreaksByPlayer(collaborationEvents);
    for (const seat of seats) seat.restBreaks = breaks.get(seat.playerId);
  }
  return {
    ...withLegacySportingAliases({ ...record, players: seats, ...(clubPlayClears.length ? { clubPlayClears } : {}) }),
    ...(entryRatings ? { clubPlayEntryRatings: entryRatings } : {}),
  };
}

export function loadSessionRecord(code: string) {
  return loadMatchmakingSession({ code });
}

export function loadSessionRecordById(id: string) {
  return loadMatchmakingSession({ id });
}

export async function loadCourtRecords(
  sessionId: string,
  requestedCourtIds: string[]
) {
  return prisma.court.findMany({
    where: {
      id: { in: requestedCourtIds },
      sessionId,
      isActive: true,
    },
    include: { currentMatch: true },
  });
}

export type GenerateMatchSession = NonNullable<
  Awaited<ReturnType<typeof loadSessionRecordById>>
> & { mutationActor?: SessionMutationActor };

export type GenerateMatchCourt = Awaited<
  ReturnType<typeof loadCourtRecords>
>[number];

export interface ReshuffleSource {
  ids: [string, string, string, string];
  partition: ManualMatchTeams;
}

export interface GenerateMatchContext {
  sessionData: GenerateMatchSession;
  orderedTargetCourts: GenerateMatchCourt[];
  targetCourt: GenerateMatchCourt;
  freedCourtIds: Set<string>;
  reshuffleSource: ReshuffleSource | null;
}

/** Preflight only; the shared match writer rechecks after reserving SQLite. */
export function assertFreePlayScheduling(session: { collaborationVersion?: number; schedulingMode?: string }) {
  if (isUpgradedCollaboration(session) && session.schedulingMode === "LINEUP") {
    throw new GenerateMatchError(409, "Start matches from the agreed lineup.");
  }
}
