import { createHash } from "node:crypto";
import type { Match, Prisma } from "@prisma/client";
import { collaborationEvent } from "@/lib/sessionCollaboration";
import { getExactPartitionKey } from "./v3/rematch";
import { getGuestRatingsByUserId } from "@/lib/guestRating";
import { consumeSkipNextMatches } from "@/lib/sessionSkipNext";
import { getEffectiveMixedSide } from "@/lib/mixedSide";
import { withSessionProfileRatings } from "@/lib/sessionProfileIdentity";
import { getEffectiveSessionType, getSessionSettings } from "@/lib/sessionSettings";
import { withLegacySportingAliases } from "@/lib/sportingIdentity";
import { MatchStatus, SessionType } from "@/types/enums";
import {
  buildClubPlayDistributionTargets,
  parseClubPlayDistributionSnapshot,
} from "./ladder/clubPlayDistribution";
import type { V3DoublesPartition } from "./v3/types";

type RatingSeat = { playerId: string; isGuest?: boolean; player: { elo: number } };
type RatingSource = { clubId?: string | null; ratingPolicyVersion?: number; players: readonly RatingSeat[] };

export async function getClubPlayRatings(db: Prisma.TransactionClient, session: RatingSource) {
  const members = session.ratingPolicyVersion !== 2 && session.clubId
    ? await db.clubMember.findMany({
        where: { clubId: session.clubId, playerId: { in: session.players.map((seat) => seat.playerId) } },
        select: { playerId: true, elo: true },
      })
    : [];
  const memberRatings = new Map(members.map((member) => [member.playerId, member.elo]));
  const guests = await getGuestRatingsByUserId(db, session.players.filter((seat) => seat.isGuest)
    .map((seat) => ({ userId: seat.playerId, startingRating: seat.player.elo })));
  return new Map(session.players.map((seat) => {
    const rating = guests.get(seat.playerId) ?? memberRatings.get(seat.playerId) ?? seat.player.elo;
    return [seat.playerId, Number.isFinite(rating) ? rating : 1000];
  }));
}

const commitmentStatuses = [MatchStatus.PENDING, MatchStatus.IN_PROGRESS, MatchStatus.PENDING_APPROVAL, MatchStatus.COMPLETED];
type Commitment = {
  id: string;
  team1Player1Id: string;
  team1Player2Id: string;
  team2Player1Id: string;
  team2Player2Id: string;
  createdAt: Date;
  updatedAt?: Date;
  completedAt?: Date | null;
  status?: string;
  courtId?: string;
  matchmakingReasonJson: string | null;
  isAutomatic?: boolean;
  scoreRevision?: number;
};

// Only the play-up preference uses these ratings. Read the first result per
// player, including manual games, without loading the entire rating ledger.
export async function getClubPlayEntryRatings(
  db: Prisma.TransactionClient,
  session: {
    clubId?: string | null;
    ratingPolicyVersion?: number;
    matches: readonly Commitment[];
    players: readonly { playerId: string; profileClubId?: string | null; isGuest?: boolean }[];
  },
) {
  const first = new Map<string, string>();
  const completed = session.matches.filter(m => m.status === MatchStatus.COMPLETED)
    .sort((a, b) => (a.completedAt ?? a.createdAt).getTime() - (b.completedAt ?? b.createdAt).getTime()
      || a.id.localeCompare(b.id));
  for (const m of completed) {
    for (const id of [m.team1Player1Id, m.team1Player2Id, m.team2Player1Id, m.team2Player2Id]) {
      if (!first.has(id)) first.set(id, m.id);
    }
  }
  const entry = new Map<string, number>();
  if (!first.size) return entry;
  const clubs = new Map(session.players.map(p => [p.playerId,
    p.isGuest ? null : session.ratingPolicyVersion === 2 ? p.profileClubId : session.clubId]));
  const rows = await db.matchEloAdjustment.findMany({
    where: { matchId: { in: [...new Set(first.values())] } },
    select: { matchId: true, playerId: true, clubId: true, beforeElo: true },
  });
  for (const row of rows) {
    const club = clubs.get(row.playerId);
    if (first.get(row.playerId) === row.matchId && (!club || club === row.clubId)) {
      entry.set(row.playerId, row.beforeElo);
    }
  }
  return entry;
}

type DecisionSource = Parameters<typeof getSessionSettings>[0] & {
  clubPlayClears?: readonly string[];
  respectPlayerRest?: boolean;
  autoQueueEnabled?: boolean;
  courts: readonly { id: string }[];
  players: readonly ((Parameters<typeof getEffectiveMixedSide>[0]) & {
    playerId: string;
    isPaused: boolean;
    matchesPlayed: number;
    matchmakingMatchesCredit?: number;
    arrivalPriorityAt?: Date | null;
    availableSince?: Date | null;
    joinedAt?: Date | null;
    ladderEntryAt?: Date | null;
    skipNextMatchAt?: Date | null;
  })[];
  matches: readonly Commitment[];
  queuedMatch?: Commitment | null;
};

function commitmentKey(match: Commitment) {
  return [match.id, match.team1Player1Id, match.team1Player2Id, match.team2Player1Id, match.team2Player2Id,
    match.createdAt, match.updatedAt ?? null, match.completedAt ?? null, match.status ?? null, match.courtId ?? null,
    match.matchmakingReasonJson, match.isAutomatic ?? null, match.scoreRevision ?? null];
}

export function getClubPlayDecisionBasis(session: DecisionSource, ratings: ReadonlyMap<string, number>) {
  const roster = session.players.map((seat) => JSON.stringify([
    seat.playerId, seat.gender, getEffectiveMixedSide(seat), seat.isPaused, seat.matchesPlayed, seat.matchmakingMatchesCredit ?? 0,
    seat.joinedAt ?? null, seat.ladderEntryAt ?? null, seat.arrivalPriorityAt ?? null, seat.availableSince ?? null, seat.skipNextMatchAt ?? null, ratings.get(seat.playerId),
  ])).sort();
  const matches = session.matches.filter((match) => commitmentStatuses.some((status) => status === match.status))
    .map((match) => JSON.stringify(commitmentKey(match))).sort();
  const settings = [getSessionSettings(session), session.respectPlayerRest !== false, Boolean(session.autoQueueEnabled)];
  return createHash("sha256").update(JSON.stringify([
    settings, session.courts.map((court) => court.id).sort(), roster, matches,
    session.queuedMatch ? commitmentKey(session.queuedMatch) : null,
    ...(session.clubPlayClears?.length ? [session.clubPlayClears] : []),
  ])).digest("hex");
}

function parseReason(reason?: string | null): Record<string, unknown> | null {
  try {
    const value: unknown = reason ? JSON.parse(reason) : null;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function isAutomaticClubPlayReason(reason?: string | null) {
  return parseReason(reason)?.source === "club-play";
}

// Clearing a court advances the draw without creating a played match.
export async function recordMatchUndo(
  tx: Prisma.TransactionClient, match: Match, actorUserId: string, upgraded: boolean,
) {
  const clubPlay = isAutomaticClubPlayReason(match.matchmakingReasonJson);
  if (!upgraded && !clubPlay) return;
  const clubPlayPartitionKey = clubPlay ? getExactPartitionKey({
    team1: [match.team1Player1Id, match.team1Player2Id],
    team2: [match.team2Player1Id, match.team2Player2Id],
  }) : undefined;
  await collaborationEvent(tx, match.sessionId, actorUserId, "undoMatch", { matchId: match.id, clubPlayPartitionKey });
}

export const clubPlayUndoEvents = {
  where: { action: "undoMatch" },
  orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
  select: { detailsJson: true },
};

export function clearedClubPlayPartitions(events: { detailsJson: string }[] = []) {
  return events.flatMap(({ detailsJson }) => {
    const key = parseReason(detailsJson)?.clubPlayPartitionKey;
    return typeof key === "string" ? [key] : [];
  });
}

/** A skip counts only when the game it was skipped for actually starts. */
export async function recordClubPlayQueueSkips(
  tx: Prisma.TransactionClient, sessionId: string, reason: string | null, skippedIds: string[],
) {
  const parsed = skippedIds.length ? parseReason(reason) : null;
  if (parsed?.source !== "club-play") return reason;
  const queuedSkips = await tx.sessionPlayer.findMany({
    where: { sessionId, playerId: { in: skippedIds }, skipNextMatchAt: { not: null } },
    select: { playerId: true, skipNextMatchAt: true },
  });
  return JSON.stringify({ ...parsed, queuedSkips });
}

export async function consumeClubPlayQueueSkips(tx: Prisma.TransactionClient, sessionId: string, reason?: string | null) {
  const parsed = parseReason(reason);
  if (parsed?.source !== "club-play" || !Array.isArray(parsed.queuedSkips)) return;
  for (const skip of parsed.queuedSkips) {
    if (typeof skip?.playerId !== "string" || typeof skip.skipNextMatchAt !== "string") continue;
    const requestedAt = new Date(skip.skipNextMatchAt);
    if (Number.isNaN(requestedAt.getTime())) continue;
    await consumeSkipNextMatches(tx, { sessionId, userIds: [skip.playerId], requestedAt });
  }
}

/** Re-read the inputs after the shared transaction has acquired the database writer. */
export async function isClubPlayDecisionCurrent(
  tx: Prisma.TransactionClient, sessionId: string, assignments: readonly { matchmakingReasonJson?: string | null }[],
  excludeQueue = false,
) {
  const reasons = assignments.map((assignment) => parseReason(assignment.matchmakingReasonJson))
    .filter((reason) => reason?.source === "club-play");
  if (!reasons.length) return true;
  const session = await tx.session.findUnique({
    where: { id: sessionId },
    include: {
      players: { include: { player: { select: { elo: true } } } },
      matches: { where: { status: { in: commitmentStatuses } } },
      courts: { where: { isActive: true }, select: { id: true } },
      queuedMatch: !excludeQueue,
      collaborationEvents: clubPlayUndoEvents,
    },
  });
  if (!session || getEffectiveSessionType(session) !== SessionType.CLUB_PLAY) return false;
  const players = await withSessionProfileRatings(tx, session, session.players);
  const ratings = await getClubPlayRatings(tx, { ...session, players });
  const basis = getClubPlayDecisionBasis({
    ...session, queuedMatch: excludeQueue ? null : session.queuedMatch,
    clubPlayClears: clearedClubPlayPartitions(session.collaborationEvents),
  }, ratings);
  return reasons.every((reason) => reason?.clubPlayBasis === basis);
}

export async function appendManualClubPlayMatchType(
  tx: Prisma.TransactionClient, sessionId: string, partition: V3DoublesPartition, reason?: string | null,
) {
  const parsed = parseReason(reason);
  if (parseClubPlayDistributionSnapshot(parsed?.clubPlayMatchType, partition)) return reason ?? null;
  const players = await tx.sessionPlayer.findMany({
    where: { sessionId },
    select: { playerId: true, gender: true, partnerPreference: true, mixedSideOverride: true, isPaused: true },
  });
  const snapshot = buildClubPlayDistributionTargets(withLegacySportingAliases(players))(partition);
  return snapshot ? JSON.stringify({ ...parsed, clubPlayMatchType: snapshot }) : reason ?? null;
}
