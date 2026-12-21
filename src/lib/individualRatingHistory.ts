import type { Prisma } from "@prisma/client";
import { guestRatingFromMatches } from "./guestRating";
import { individualRatingChanges, type RatingEvidence } from "./individualRating";
import type { ResolvedMatchResult } from "./matchRules";
import { IdentityConflictError } from "./playerIdentity";
import { withLegacySportingAliases } from "./sportingIdentity";

type Seat = {
  playerId: string;
  profileClubId: string | null;
  representingClubId: string | null;
  isGuest: boolean;
};

// Only completed, rated, non-test selected-profile results use this
// representation. Earlier team results always wrote both numeric deltas.
export function isIndividualResult(match: { team1EloChange: number | null; team2EloChange: number | null }) {
  return match.team1EloChange === null && match.team2EloChange === null;
}

type HistoryMatch = {
  team1Player1Id: string; team1Player2Id: string; team2Player1Id: string; team2Player2Id: string;
  team1EloChange: number | null; team2EloChange: number | null;
  completedAt: Date | null; createdAt: Date;
  eloAdjustments?: { playerId: string; clubId: string; delta: number }[];
  session: { clubId: string | null; isTest?: boolean; ratingMode?: string; players: Seat[] };
};

export function ratingHistoryForPlayer<T extends HistoryMatch>(
  history: T[], playerId: string, clubId: string | null, isGuest: boolean, at: Date
) {
  const partners = new Set<string>();
  const opponents = new Set<string>();
  let latest = 0;
  const prior = history.filter(m => {
    if (m.session.isTest || m.session.ratingMode === "UNRATED") return false;
    const teams = [[m.team1Player1Id, m.team1Player2Id], [m.team2Player1Id, m.team2Player2Id]];
    const side = teams.findIndex(team => team.includes(playerId));
    if (side < 0) return false;
    const seat = m.session.players.find(p => p.playerId === playerId);
    if (isGuest && !seat?.isGuest) return false;
    const ledger = m.eloAdjustments?.filter(a => a.playerId === playerId) ?? [];
    const local = seat?.isGuest ? seat.representingClubId ?? m.session.clubId : seat?.profileClubId ?? m.session.clubId;
    if (ledger.length) {
      if (clubId && !ledger.some(a => a.clubId === clubId)) return false;
    } else if ((clubId && local !== clubId) || isIndividualResult(m)) {
      return false;
    }
    for (const id of teams[side]) if (id !== playerId) partners.add(id);
    for (const id of teams[1 - side]) opponents.add(id);
    latest = Math.max(latest, (m.completedAt ?? m.createdAt)?.getTime() ?? 0);
    return true;
  });
  const evidence: RatingEvidence = {
    matches: prior.length, partners: partners.size, opponents: opponents.size,
    daysInactive: latest ? Math.max(0, at.getTime() - latest) / 86_400_000 : 0,
  };
  return { prior, evidence };
}

export async function buildIndividualAdjustments(
  tx: Prisma.TransactionClient,
  matchId: string,
  hostId: string | null,
  playerIds: string[],
  seats: Seat[],
  seeds: Map<string, number>,
  result: ResolvedMatchResult,
  at: Date,
  excluded: string[]
) {
  const contexts = playerIds.map(playerId => {
    const seat = seats.find(p => p.playerId === playerId);
    const clubId = seat?.isGuest ? seat.representingClubId ?? hostId : seat?.profileClubId;
    if (!seat || !clubId) throw new IdentityConflictError("Missing rating context for this player.");
    return { playerId, clubId, isGuest: seat.isGuest };
  });
  const members = await tx.clubMember.findMany({
    where: { OR: contexts.filter(p => !p.isGuest).map(({ clubId, playerId }) => ({ clubId, playerId })) },
    select: { clubId: true, playerId: true, elo: true },
  });
  // Load once for the four seats. During correction the original suffix is
  // still marked completed. Only previously replayed results may count.
  const ids = { in: playerIds };
  const history = await tx.match.findMany({
    where: {
      status: "COMPLETED",
      session: { isTest: false, ratingMode: "RATED" },
      ...(excluded.length ? { id: { notIn: excluded } } : {}),
      OR: [{ team1Player1Id: ids }, { team1Player2Id: ids }, { team2Player1Id: ids }, { team2Player2Id: ids }],
    },
    select: {
      completedAt: true, createdAt: true,
      team1Player1Id: true, team1Player2Id: true, team2Player1Id: true, team2Player2Id: true,
      team1EloChange: true, team2EloChange: true,
      eloAdjustments: { where: { playerId: ids }, select: { playerId: true, clubId: true, delta: true } },
      session: { select: { clubId: true, players: {
        where: { playerId: ids }, select: { playerId: true, isGuest: true, representingClubId: true, profileClubId: true },
      } } },
    },
  });
  const players = contexts.map(({ playerId, clubId, isGuest }) => {
    const { prior, evidence } = ratingHistoryForPlayer(history, playerId, clubId, isGuest, at);
    const rating = isGuest
      ? guestRatingFromMatches(playerId, seeds.get(playerId) ?? 1000, withLegacySportingAliases(prior))
      : members.find(m => m.playerId === playerId && m.clubId === clubId)?.elo;
    if (rating === undefined) throw new IdentityConflictError("The selected club rating is missing.");
    return { playerId, clubId, rating, evidence };
  });
  const deltas = individualRatingChanges(players, result);
  return players.map(({ playerId, clubId, rating }, i) => ({
    matchId, playerId, clubId, beforeElo: rating, delta: deltas[i], afterElo: rating + deltas[i],
  }));
}

// Guests have a ledger but no membership balance until saved to the club.
// Never reverse a guest result into a membership that predates the session.
export async function promotedGuests(tx: Prisma.TransactionClient, sessionId: string, guestIds: string[]) {
  const promoted = new Map<string, string>();
  if (!guestIds.length) return promoted;
  const session = await tx.session.findUniqueOrThrow({
    where: { id: sessionId },
    select: {
      endedAt: true, status: true, clubId: true,
      players: { where: { isGuest: true, playerId: { in: guestIds } }, select: { playerId: true, representingClubId: true } },
    },
  });
  if (!session.endedAt || session.status !== "COMPLETED") return promoted;
  const members = await tx.clubMember.findMany({
    where: { playerId: { in: guestIds }, createdAt: { gte: session.endedAt } },
    select: { playerId: true, clubId: true },
  });
  for (const seat of session.players) {
    const clubId = seat.representingClubId ?? session.clubId;
    if (clubId && members.some(m => m.playerId === seat.playerId && m.clubId === clubId)) {
      promoted.set(seat.playerId, clubId);
    }
  }
  return promoted;
}

// Before individual ratings, promotion included the team's changes even
// though the guest had no ledger row. Reverse that part of the balance too.
export function promotedTeamChanges(
  match: Pick<HistoryMatch, "team1Player1Id" | "team1Player2Id" | "team2Player1Id" | "team2Player2Id" | "team1EloChange" | "team2EloChange">,
  promoted: Map<string, string>
) {
  if (!promoted.size || isIndividualResult(match)) return [];
  return [match.team1Player1Id, match.team1Player2Id, match.team2Player1Id, match.team2Player2Id].flatMap((playerId, i) => {
    const clubId = promoted.get(playerId);
    const delta = i < 2 ? match.team1EloChange : match.team2EloChange;
    return clubId && delta ? [{ clubId, playerId, delta }] : [];
  });
}
