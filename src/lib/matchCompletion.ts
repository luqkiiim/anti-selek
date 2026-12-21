import { buildIndividualAdjustments, isIndividualResult, promotedGuests, promotedTeamChanges } from "./individualRatingHistory";
import { IdentityConflictError } from "@/lib/playerIdentity";
import { shouldRequireOpponentApproval } from "@/lib/matchApprovalRules";
import { prisma } from "@/lib/prisma";
import { resolveMatchScoreInput, type GameScore } from "@/lib/matchRules";
import { getLinkedClubUserResolver } from "@/lib/offlineIdentities";
import { assertSessionMutationActor, getSessionParticipantOwners } from "@/lib/sessionProfileIdentity";
import { getAcceptedSessionClubIds, getSessionOperatorMembership } from "@/lib/sessionCollab";
import { getStandingPointsForTeam } from "@/lib/sessionStandings";
import { applyPendingPlayerGroupChangesInTransaction } from "@/lib/playerGroupPreferences";
import {
  MatchStatus,
  SessionBalanceMetric,
  SessionClubStatus,
  SessionStatus,
  SessionType,
} from "@/types/enums";
import type { Prisma } from "@prisma/client";

const K_FACTOR = 32;
const SINGLE_GUEST_MULTIPLIER = 0.75;
const MULTI_GUEST_MULTIPLIER = 0.5;

function calculateEloChange(
  winnerElo: number,
  loserElo: number,
  winnerScore: number,
  loserScore: number
): number {
  const expectedWinner = 1 / (1 + Math.pow(10, (loserElo - winnerElo) / 400));
  const scoreDiff = winnerScore - loserScore;
  const marginMultiplier = 1 + (scoreDiff - 2) * 0.05;

  return Math.round(K_FACTOR * (1 - expectedWinner) * marginMultiplier);
}

function getGuestImpactMultiplier(guestCount: number): number {
  if (guestCount <= 0) return 1;
  if (guestCount === 1) return SINGLE_GUEST_MULTIPLIER;
  return MULTI_GUEST_MULTIPLIER;
}

function applyGuestMultiplierToDelta(delta: number, multiplier: number): number {
  if (delta === 0 || multiplier === 1) return delta;
  const magnitude = Math.max(1, Math.round(Math.abs(delta) * multiplier));
  return delta > 0 ? magnitude : -magnitude;
}

interface MatchUserSnapshot {
  id: string;
  name: string;
  elo: number;
}

export interface FinalizableMatch {
  id: string;
  sessionId: string;
  courtId: string;
  team1Player1Id: string;
  team1Player2Id: string;
  team2Player1Id: string;
  team2Player2Id: string;
  scoringFormat?: string;
  gameScoresJson?: string | null;
  scoreRevision?: number;
  team1Score?: number | null;
  team2Score?: number | null;
  session: {
    clubId: string | null;
    type: string;
    balanceMetric?: string;
    ratingPolicyVersion?: number;
    ratingMode?: string;
    collaborationVersion?: number;
    isTest: boolean;
  };
  team1Player1: MatchUserSnapshot;
  team1Player2: MatchUserSnapshot;
  team2Player1: MatchUserSnapshot;
  team2Player2: MatchUserSnapshot;
}

interface FinalizeMatchResultArgs {
  match: FinalizableMatch;
  expectedStatus: MatchStatus.IN_PROGRESS | MatchStatus.PENDING_APPROVAL;
  finalTeam1Score: number;
  finalTeam2Score: number;
  finalGameScores?: GameScore[];
  expectedScoreRevision?: number;
  scoreSubmittedByUserId?: string | null;
  scoreSubmittedByPlayerId?: string | null;
  completedAt?: Date;
  actorUserId?: string;
  actorIsGlobalAdmin?: boolean;
}

export class UndoCompletedMatchError extends Error {
  constructor(
    public readonly code:
      | "MATCH_NOT_FOUND"
      | "MATCH_NOT_COMPLETED"
      | "SESSION_NOT_ACTIVE"
      | "NOT_LATEST_COMPLETED_MATCH",
    message: string
  ) {
    super(message);
    this.name = "UndoCompletedMatchError";
  }
}

interface UndoCompletedMatchResultArgs {
  actorUserId?: string;
  actorIsGlobalAdmin?: boolean;
  matchId: string;
  undoneAt?: Date;
}

export class CorrectCompletedMatchScoreError extends Error {
  constructor(
    public readonly code:
      | "MATCH_NOT_FOUND"
      | "MATCH_NOT_COMPLETED"
      | "SESSION_NOT_CORRECTABLE"
      | "TEST_SESSION"
      | "INVALID_SCORE"
      | "UNCHANGED_SCORE"
      | "NEWER_OUTSIDE_MATCHES"
      | "LEGACY_COLLAB_REPLAY_UNSUPPORTED",
    message: string
  ) {
    super(message);
    this.name = "CorrectCompletedMatchScoreError";
  }
}

interface CorrectCompletedMatchScoreArgs {
  actorUserId?: string;
  actorIsGlobalAdmin?: boolean;
  matchId: string;
  finalTeam1Score: number;
  finalTeam2Score: number;
  finalGameScores?: GameScore[];
  expectedScoreRevision?: number;
}

async function getUserEloByUserIdInTransaction(
  tx: Prisma.TransactionClient,
  userIds: string[]
): Promise<Map<string, number>> {
  const uniqueUserIds = Array.from(new Set(userIds));
  if (uniqueUserIds.length === 0) {
    return new Map<string, number>();
  }

  const rows = await tx.player.findMany({
    where: { id: { in: uniqueUserIds } },
    select: { id: true, elo: true },
  });

  return new Map(rows.map((row) => [row.id, row.elo]));
}

interface TeamEloDeltas {
  team1Delta: number;
  team2Delta: number;
}

interface EloAdjustmentInput {
  matchId: string;
  clubId: string;
  playerId: string;
  sourceUserId?: string;
  delta: number;
  beforeElo: number;
  afterElo: number;
}

function toPersistedEloAdjustment(adjustment: EloAdjustmentInput) {
  return {
    matchId: adjustment.matchId,
    clubId: adjustment.clubId,
    playerId: adjustment.playerId,
    delta: adjustment.delta,
    beforeElo: adjustment.beforeElo,
    afterElo: adjustment.afterElo,
  };
}

function getMatchEloAdjustmentDelegate(tx: Prisma.TransactionClient) {
  return (
    tx as unknown as {
      matchEloAdjustment?: {
        createMany?: (args: { data: EloAdjustmentInput[] }) => Promise<unknown>;
        deleteMany?: (args: {
          where: { matchId: string | { in: string[] } };
        }) => Promise<unknown>;
        findMany?: (args: {
          where: { matchId: string | { in: string[] } };
          select: {
            matchId?: true;
            clubId: true;
            playerId: true;
            delta: true;
          };
        }) => Promise<
          Array<{
            matchId?: string;
            clubId: string;
            playerId: string;
            delta: number;
          }>
        >;
      };
    }
  ).matchEloAdjustment;
}

function calculateTeamEloDeltas({
  winnerTeam,
  team1AvgElo,
  team2AvgElo,
  team1Points,
  team2Points,
  guestImpactMultiplier,
}: {
  winnerTeam: 1 | 2;
  team1AvgElo: number;
  team2AvgElo: number;
  team1Points: number;
  team2Points: number;
  guestImpactMultiplier: number;
}): TeamEloDeltas {
  let team1EloChange: number;
  let team2EloChange: number;

  if (winnerTeam === 1) {
    const delta = calculateEloChange(
      team1AvgElo,
      team2AvgElo,
      team1Points,
      team2Points
    );
    team1EloChange = delta;
    team2EloChange = -delta;
  } else {
    const delta = calculateEloChange(
      team2AvgElo,
      team1AvgElo,
      team2Points,
      team1Points
    );
    team1EloChange = -delta;
    team2EloChange = delta;
  }

  return {
    team1Delta: applyGuestMultiplierToDelta(
      team1EloChange,
      guestImpactMultiplier
    ),
    team2Delta: applyGuestMultiplierToDelta(
      team2EloChange,
      guestImpactMultiplier
    ),
  };
}

function getPlayerSnapshotElo(match: FinalizableMatch, playerId: string) {
  if (match.team1Player1Id === playerId) return match.team1Player1.elo;
  if (match.team1Player2Id === playerId) return match.team1Player2.elo;
  if (match.team2Player1Id === playerId) return match.team2Player1.elo;
  if (match.team2Player2Id === playerId) return match.team2Player2.elo;
  return 1000;
}

function getDisplayPlayerEloChanges({
  adjustments,
  preferredClubId,
}: {
  adjustments: EloAdjustmentInput[];
  preferredClubId?: string | null;
}) {
  const byUserId = new Map<string, EloAdjustmentInput[]>();
  for (const adjustment of adjustments) {
    const displayUserId = adjustment.sourceUserId ?? adjustment.playerId;
    const displayCurrent = byUserId.get(displayUserId) ?? [];
    displayCurrent.push(adjustment);
    byUserId.set(displayUserId, displayCurrent);
  }

  return Array.from(byUserId.entries()).map(([playerId, userAdjustments]) => {
    const preferred = preferredClubId
      ? userAdjustments.find(
          (adjustment) => adjustment.clubId === preferredClubId
        )
      : null;
    const selected = preferred ?? userAdjustments[0];

    return {
      playerId,
      delta: selected.delta,
      clubId: selected.clubId,
    };
  });
}

async function buildClubEloAdjustments({
  tx,
  match,
  playerIds,
  isGuestByUserId,
  winnerTeam,
  team1Points,
  team2Points,
  guestImpactMultiplier,
  userEloByUserId,
}: {
  tx: Prisma.TransactionClient;
  match: FinalizableMatch;
  playerIds: string[];
  isGuestByUserId: Map<string, boolean>;
  winnerTeam: 1 | 2;
  team1Points: number;
  team2Points: number;
  guestImpactMultiplier: number;
  userEloByUserId: Map<string, number>;
}) {
  if (match.session.ratingPolicyVersion === 2) {
    const seats = await tx.sessionPlayer.findMany({ where: { sessionId: match.sessionId, playerId: { in: playerIds } }, select: { playerId: true, profileClubId: true, isGuest: true } });
    const sourceEloByUserId = new Map<string, number>();
    const contexts = new Map<string, string>();
    for (const playerId of playerIds) {
      const seat = seats.find(p => p.playerId === playerId);
      if (!seat) throw new IdentityConflictError("Selected session player is missing; rating completion is blocked.");
      if (seat.isGuest) { sourceEloByUserId.set(playerId, userEloByUserId.get(playerId) ?? getPlayerSnapshotElo(match, playerId)); continue; }
      if (!seat.profileClubId) throw new IdentityConflictError("Selected club profile is missing; rating completion is blocked.");
      const member = await tx.clubMember.findUnique({ where: { clubId_playerId: { clubId: seat.profileClubId, playerId } }, select: { elo: true } });
      if (!member) throw new IdentityConflictError("Selected club rating is missing; rating completion is blocked.");
      contexts.set(playerId, seat.profileClubId);
      sourceEloByUserId.set(playerId, member.elo);
    }
    const deltas = calculateTeamEloDeltas({ winnerTeam, team1AvgElo: (sourceEloByUserId.get(match.team1Player1Id)! + sourceEloByUserId.get(match.team1Player2Id)!) / 2, team2AvgElo: (sourceEloByUserId.get(match.team2Player1Id)! + sourceEloByUserId.get(match.team2Player2Id)!) / 2, team1Points, team2Points, guestImpactMultiplier });
    const adjustments: EloAdjustmentInput[] = [];
    for (const playerId of playerIds) {
      const clubId = contexts.get(playerId);
      if (!clubId) continue;
      const beforeElo = sourceEloByUserId.get(playerId)!;
      const delta = [match.team1Player1Id, match.team1Player2Id].includes(playerId) ? deltas.team1Delta : deltas.team2Delta;
      adjustments.push({ matchId: match.id, playerId, sourceUserId: playerId, clubId, beforeElo, afterElo: beforeElo + delta, delta });
    }
    return { adjustments, sourceEloByUserId, teamDeltasByClubId: new Map([...contexts.values()].map(clubId => [clubId, deltas])) };
  }
  const clubIds = match.session.clubId
    ? await getAcceptedSessionClubIds(tx, {
        id: match.sessionId,
        clubId: match.session.clubId,
      })
    : [];

  if (clubIds.length === 0) {
    return {
      teamDeltasByClubId: new Map<string, TeamEloDeltas>(),
      adjustments: [] as EloAdjustmentInput[],
      sourceEloByUserId: new Map<string, number>(),
    };
  }

  const linkedUserResolver = await getLinkedClubUserResolver(tx, {
    userIds: playerIds,
    clubIds,
  });
  const membershipUserIds = Array.from(
    new Set(
      playerIds.flatMap((playerId) => linkedUserResolver.getLinkedUserIds(playerId))
    )
  );
  const memberships = await tx.clubMember.findMany({
    where: {
      clubId: { in: clubIds },
      playerId: { in: membershipUserIds },
    },
    select: {
      clubId: true,
      playerId: true,
      elo: true,
    },
  });
  const membershipByClubAndUser = new Map<string, number>();
  for (const membership of memberships) {
    membershipByClubAndUser.set(
      `${membership.clubId}:${membership.playerId}`,
      membership.elo
    );
  }

  const hostClubId = match.session.clubId;
  const sourceEloByUserId = new Map<string, number>();
  for (const playerId of playerIds) {
    const playerClubIds = clubIds.filter((clubId) => {
      const linkedUserId = linkedUserResolver.getUserIdForClub(
        playerId,
        clubId
      );
      return membershipByClubAndUser.has(`${clubId}:${linkedUserId}`);
    });
    const sourceClubId =
      (hostClubId && playerClubIds.includes(hostClubId)
        ? hostClubId
        : playerClubIds[0]) ?? null;
    const sourceClubUserId = sourceClubId
      ? linkedUserResolver.getUserIdForClub(playerId, sourceClubId)
      : playerId;
    const sourceElo = sourceClubId
      ? membershipByClubAndUser.get(
          `${sourceClubId}:${sourceClubUserId}`
        )
      : undefined;

    sourceEloByUserId.set(
      playerId,
      sourceElo ??
        userEloByUserId.get(playerId) ??
        getPlayerSnapshotElo(match, playerId)
    );
  }

  const team1Ids = [match.team1Player1Id, match.team1Player2Id];
  const team2Ids = [match.team2Player1Id, match.team2Player2Id];
  const teamDeltasByClubId = new Map<string, TeamEloDeltas>();
  const adjustments: EloAdjustmentInput[] = [];

  for (const clubId of clubIds) {
    const getRating = (playerId: string) => {
      const linkedUserId = linkedUserResolver.getUserIdForClub(
        playerId,
        clubId
      );
      return (
        membershipByClubAndUser.get(`${clubId}:${linkedUserId}`) ??
        sourceEloByUserId.get(playerId) ??
        userEloByUserId.get(playerId) ??
        getPlayerSnapshotElo(match, playerId)
      );
    };

    const team1AvgElo = (getRating(team1Ids[0]) + getRating(team1Ids[1])) / 2;
    const team2AvgElo = (getRating(team2Ids[0]) + getRating(team2Ids[1])) / 2;
    const deltas = calculateTeamEloDeltas({
      winnerTeam,
      team1AvgElo,
      team2AvgElo,
      team1Points,
      team2Points,
      guestImpactMultiplier,
    });
    teamDeltasByClubId.set(clubId, deltas);

    for (const playerId of team1Ids) {
      const linkedUserId = linkedUserResolver.getUserIdForClub(
        playerId,
        clubId
      );
      const beforeElo = membershipByClubAndUser.get(
        `${clubId}:${linkedUserId}`
      );
      if (beforeElo === undefined || isGuestByUserId.get(playerId) === true) {
        continue;
      }

      adjustments.push({
        matchId: match.id,
        clubId,
        playerId: linkedUserId,
        sourceUserId: playerId,
        delta: deltas.team1Delta,
        beforeElo,
        afterElo: beforeElo + deltas.team1Delta,
      });
    }

    for (const playerId of team2Ids) {
      const linkedUserId = linkedUserResolver.getUserIdForClub(
        playerId,
        clubId
      );
      const beforeElo = membershipByClubAndUser.get(
        `${clubId}:${linkedUserId}`
      );
      if (beforeElo === undefined || isGuestByUserId.get(playerId) === true) {
        continue;
      }

      adjustments.push({
        matchId: match.id,
        clubId,
        playerId: linkedUserId,
        sourceUserId: playerId,
        delta: deltas.team2Delta,
        beforeElo,
        afterElo: beforeElo + deltas.team2Delta,
      });
    }
  }

  return { teamDeltasByClubId, adjustments, sourceEloByUserId };
}

interface MatchRatingOutcome {
  awardsStandingPoints: boolean;
  clubEloResult: Awaited<ReturnType<typeof buildClubEloAdjustments>>;
  isGuestByUserId: Map<string, boolean>;
  persistedTeam1EloChange: number | null;
  persistedTeam2EloChange: number | null;
  team1StandingPoints: number;
  team2StandingPoints: number;
  winnerTeam: 1 | 2;
}

async function buildMatchRatingOutcomeInTransaction(
  tx: Prisma.TransactionClient,
  {
    match,
    finalTeam1Score,
    finalTeam2Score,
    finalGameScores,
    at, replay,
  }: {
    at: Date;
    replay?: { individual: boolean; excluded: string[] };
    match: FinalizableMatch;
    finalTeam1Score: number;
    finalTeam2Score: number;
    finalGameScores?: GameScore[];
  }
): Promise<MatchRatingOutcome> {
  const result = resolveMatchScoreInput({ ...match, team1Score: finalTeam1Score, team2Score: finalTeam2Score, ...(finalGameScores ? { gameScores: finalGameScores } : {}) }, { historical: !!replay });
  if (!result?.winnerTeam) throw new Error("INVALID_SCORE");
  // A series is rated once, with the existing neutral two-point margin.
  const team1Points = match.scoringFormat === "BEST_OF_THREE" ? (result.winnerTeam === 1 ? 2 : 0) : result.team1Score;
  const team2Points = match.scoringFormat === "BEST_OF_THREE" ? (result.winnerTeam === 2 ? 2 : 0) : result.team2Score;
  const winnerTeam = result.winnerTeam;
  const team1StandingPoints = getStandingPointsForTeam(winnerTeam, 1);
  const team2StandingPoints = getStandingPointsForTeam(winnerTeam, 2);
  const awardsStandingPoints = match.session.type !== SessionType.LADDER;

  const playerIds = [
    match.team1Player1Id,
    match.team1Player2Id,
    match.team2Player1Id,
    match.team2Player2Id,
  ];
  const sessionPlayerRows = await tx.sessionPlayer.findMany({
    where: {
      sessionId: match.sessionId,
      playerId: { in: playerIds },
    },
    select: {
      playerId: true,
      isGuest: true,
      profileClubId: true, representingClubId: true,
    },
  });
  const isGuestByUserId = new Map<string, boolean>(
    sessionPlayerRows.map((player) => [player.playerId, player.isGuest])
  );
  if (match.session.ratingMode === "UNRATED") {
    return { awardsStandingPoints, clubEloResult: { adjustments: [], sourceEloByUserId: new Map(), teamDeltasByClubId: new Map() }, isGuestByUserId, persistedTeam1EloChange: null, persistedTeam2EloChange: null, team1StandingPoints, team2StandingPoints, winnerTeam };
  }
  const userEloByUserId = await getUserEloByUserIdInTransaction(tx, playerIds);
  if (match.session.ratingPolicyVersion === 2 && !match.session.isTest && (!replay || replay.individual)) {
    const adjustments = await buildIndividualAdjustments(
      tx, match.id, match.session.clubId, playerIds, sessionPlayerRows,
      userEloByUserId, result, at, replay?.excluded ?? []
    );
    return {
      awardsStandingPoints, isGuestByUserId, team1StandingPoints, team2StandingPoints, winnerTeam,
      clubEloResult: { adjustments, sourceEloByUserId: new Map(), teamDeltasByClubId: new Map() },
      persistedTeam1EloChange: null, persistedTeam2EloChange: null,
    };
  }

  // Historical team-rated results must replay with their original inputs.
  const guestCount = playerIds.filter(
    (playerId) => isGuestByUserId.get(playerId) === true
  ).length;
  const guestImpactMultiplier = match.session.balanceMetric === SessionBalanceMetric.RATING
    ? 1
    : getGuestImpactMultiplier(guestCount);
  const clubEloResult = await buildClubEloAdjustments({
    tx,
    match,
    playerIds,
    isGuestByUserId,
    winnerTeam,
    team1Points,
    team2Points,
    guestImpactMultiplier,
    userEloByUserId,
  });
  const hostClubDeltas = match.session.clubId
    ? clubEloResult.teamDeltasByClubId.get(match.session.clubId)
    : undefined;
  const firstClubDeltas = Array.from(
    clubEloResult.teamDeltasByClubId.values()
  )[0];
  const fallbackDeltas = calculateTeamEloDeltas({
    winnerTeam,
    team1AvgElo:
      ((clubEloResult.sourceEloByUserId.get(match.team1Player1Id) ??
        userEloByUserId.get(match.team1Player1Id) ??
        match.team1Player1.elo) +
        (clubEloResult.sourceEloByUserId.get(match.team1Player2Id) ??
          userEloByUserId.get(match.team1Player2Id) ??
          match.team1Player2.elo)) /
      2,
    team2AvgElo:
      ((clubEloResult.sourceEloByUserId.get(match.team2Player1Id) ??
        userEloByUserId.get(match.team2Player1Id) ??
        match.team2Player1.elo) +
        (clubEloResult.sourceEloByUserId.get(match.team2Player2Id) ??
          userEloByUserId.get(match.team2Player2Id) ??
          match.team2Player2.elo)) /
      2,
    team1Points,
    team2Points,
    guestImpactMultiplier,
  });
  const persistedTeam1EloChange =
    hostClubDeltas?.team1Delta ??
    firstClubDeltas?.team1Delta ??
    fallbackDeltas.team1Delta;
  const persistedTeam2EloChange =
    hostClubDeltas?.team2Delta ??
    firstClubDeltas?.team2Delta ??
    fallbackDeltas.team2Delta;

  return {
    awardsStandingPoints,
    clubEloResult,
    isGuestByUserId,
    persistedTeam1EloChange,
    persistedTeam2EloChange,
    team1StandingPoints,
    team2StandingPoints,
    winnerTeam,
  };
}

async function applyRatingOutcomeInTransaction(
  tx: Prisma.TransactionClient,
  {
    match,
    outcome,
    promoted,
  }: {
    promoted?: Map<string, string>;
    match: FinalizableMatch;
    outcome: MatchRatingOutcome;
  }
) {
  if (match.session.isTest || match.session.ratingMode === "UNRATED") return;

  const team1Ids = [match.team1Player1Id, match.team1Player2Id];
  const team2Ids = [match.team2Player1Id, match.team2Player2Id];

  if (outcome.clubEloResult.adjustments.length > 0) {
    for (const adjustment of outcome.clubEloResult.adjustments) {
      if (outcome.isGuestByUserId.get(adjustment.playerId) &&
          promoted?.get(adjustment.playerId) !== adjustment.clubId) continue;
      await tx.clubMember.update({
        where: {
          clubId_playerId: {
            clubId: adjustment.clubId,
            playerId: adjustment.playerId,
          },
        },
        data: {
          elo: { increment: adjustment.delta },
        },
      });
    }

    const ledger = getMatchEloAdjustmentDelegate(tx);
    if (match.session.ratingPolicyVersion === 2 && !ledger?.createMany) throw new IdentityConflictError("Selected club rating ledger is unavailable; completion is blocked.");
    await ledger?.createMany?.({
      data: outcome.clubEloResult.adjustments.map(toPersistedEloAdjustment),
    });
    return;
  }

  if (match.session.ratingPolicyVersion === 2) return;

  if (match.session.clubId) {
    const team1ClubMemberIds = team1Ids.filter(
      (playerId) => outcome.isGuestByUserId.get(playerId) !== true
    );
    const team2ClubMemberIds = team2Ids.filter(
      (playerId) => outcome.isGuestByUserId.get(playerId) !== true
    );

    if (team1ClubMemberIds.length > 0) {
      await tx.clubMember.updateMany({
        where: {
          clubId: match.session.clubId,
          playerId: { in: team1ClubMemberIds },
        },
        data: { elo: { increment: outcome.persistedTeam1EloChange ?? 0 } },
      });
    }
    if (team2ClubMemberIds.length > 0) {
      await tx.clubMember.updateMany({
        where: {
          clubId: match.session.clubId,
          playerId: { in: team2ClubMemberIds },
        },
        data: { elo: { increment: outcome.persistedTeam2EloChange ?? 0 } },
      });
    }
    return;
  }

  const team1CoreIds = team1Ids.filter(
    (playerId) => outcome.isGuestByUserId.get(playerId) !== true
  );
  const team2CoreIds = team2Ids.filter(
    (playerId) => outcome.isGuestByUserId.get(playerId) !== true
  );

  if (team1CoreIds.length > 0) {
    await tx.player.updateMany({
      where: { id: { in: team1CoreIds } },
      data: { elo: { increment: outcome.persistedTeam1EloChange ?? 0 } },
    });
  }
  if (team2CoreIds.length > 0) {
    await tx.player.updateMany({
      where: { id: { in: team2CoreIds } },
      data: { elo: { increment: outcome.persistedTeam2EloChange ?? 0 } },
    });
  }
}

/** Results and reset approvals share this transactionally incremented revision. */
export async function bumpSessionResultsRevision(tx: Prisma.TransactionClient, sessionId: string) {
  await tx.session.update({ where: { id: sessionId }, data: { resultsRevision: { increment: 1 } } });
}

export async function finalizeMatchResultInTransaction(
  tx: Prisma.TransactionClient,
  {
    match,
    expectedStatus,
    finalTeam1Score,
    finalTeam2Score,
    finalGameScores,
    expectedScoreRevision,
    scoreSubmittedByUserId,
    scoreSubmittedByPlayerId,
    completedAt,
    actorUserId,
    actorIsGlobalAdmin,
  }: FinalizeMatchResultArgs
) {
  if (actorUserId) {
    await tx.$executeRaw`UPDATE "ClubJoinRequest" SET "revision"="revision" WHERE 0`;
    const operator = actorIsGlobalAdmin || await getSessionOperatorMembership(tx, { session: { id: match.sessionId, clubId: match.session.clubId }, userId: actorUserId, acceptedOnly: true });
    if (!operator) {
      const owners = await getSessionParticipantOwners(tx, { id: match.sessionId, clubId: match.session.clubId }, [match.team1Player1Id, match.team1Player2Id, match.team2Player1Id, match.team2Player2Id]);
      const participantIds = [...owners].filter(([, owner]) => owner === actorUserId).map(([id]) => id);
      if (participantIds.length !== 1) throw new IdentityConflictError("Your ownership or access to this club profile changed. Refresh before recording the score.");
      if (expectedStatus === MatchStatus.IN_PROGRESS && shouldRequireOpponentApproval({ match, submitterUserId: actorUserId, submitterPlayerId: participantIds[0], submitterIsAdmin: false, claimedByUserId: new Map([...owners].map(([id, owner]) => [id, !!owner])) })) throw new IdentityConflictError("Opponent ownership changed. Refresh and submit this score for confirmation.");
      if (expectedStatus === MatchStatus.PENDING_APPROVAL) {
        const pending = await tx.match.findUnique({ where: { id: match.id }, select: { scoreSubmittedByUserId: true, scoreSubmittedByPlayerId: true } });
        if (pending?.scoreSubmittedByUserId) {
          const team1 = [match.team1Player1Id, match.team1Player2Id];
          if (pending.scoreSubmittedByUserId === actorUserId || !pending.scoreSubmittedByPlayerId || team1.includes(participantIds[0]) === team1.includes(pending.scoreSubmittedByPlayerId)) throw new IdentityConflictError("Only a current claimed opponent can confirm this result.");
        }
      }
    }
  }
  const finalizedAt = completedAt ?? new Date();
  const outcome = await buildMatchRatingOutcomeInTransaction(tx, {
    at: finalizedAt,
    match,
    finalTeam1Score,
    finalTeam2Score,
    finalGameScores,
  });
  const result = resolveMatchScoreInput({ ...match, team1Score: finalTeam1Score, team2Score: finalTeam2Score, ...(finalGameScores ? { gameScores: finalGameScores } : {}) })!;

  const updatedMatchResult = await tx.match.updateMany({
    where: { id: match.id, status: expectedStatus, ...(expectedScoreRevision !== undefined ? { scoreRevision: expectedScoreRevision } : {}) },
    data: {
      team1Score: result.team1Score,
      team2Score: result.team2Score,
      ...(match.scoringFormat === "BEST_OF_THREE" ? { gameScoresJson: JSON.stringify(result.gameScores) } : {}),
      scoreRevision: { increment: 1 },
      winnerTeam: outcome.winnerTeam,
      team1EloChange: outcome.persistedTeam1EloChange,
      team2EloChange: outcome.persistedTeam2EloChange,
      status: MatchStatus.COMPLETED,
      completedAt: finalizedAt,
      ...(scoreSubmittedByUserId !== undefined ? { scoreSubmittedByUserId } : {}),
      ...(scoreSubmittedByPlayerId !== undefined ? { scoreSubmittedByPlayerId } : {}),
    },
  });

  if (updatedMatchResult.count === 0) {
    throw new Error("ALREADY_PROCESSED");
  }

  await bumpSessionResultsRevision(tx, match.sessionId);
  const updatedMatch = await tx.match.findUnique({
    where: { id: match.id },
  });

  await tx.sessionPlayer.updateMany({
    where: {
      sessionId: match.sessionId,
      playerId: { in: [match.team1Player1Id, match.team1Player2Id] },
    },
    data: {
      ...(outcome.awardsStandingPoints
        ? { sessionPoints: { increment: outcome.team1StandingPoints } }
        : {}),
      matchesPlayed: { increment: 1 },
      lastPlayedAt: finalizedAt,
      availableSince: finalizedAt,
    },
  });

  await tx.sessionPlayer.updateMany({
    where: {
      sessionId: match.sessionId,
      playerId: { in: [match.team2Player1Id, match.team2Player2Id] },
    },
    data: {
      ...(outcome.awardsStandingPoints
        ? { sessionPoints: { increment: outcome.team2StandingPoints } }
        : {}),
      matchesPlayed: { increment: 1 },
      lastPlayedAt: finalizedAt,
      availableSince: finalizedAt,
    },
  });

  await tx.sessionPlayer.update({
    where: {
      sessionId_playerId: {
        sessionId: match.sessionId,
        playerId: match.team1Player1Id,
      },
    },
    data: { lastPartnerPlayerId: match.team1Player2Id },
  });
  await tx.sessionPlayer.update({
    where: {
      sessionId_playerId: {
        sessionId: match.sessionId,
        playerId: match.team1Player2Id,
      },
    },
    data: { lastPartnerPlayerId: match.team1Player1Id },
  });
  await tx.sessionPlayer.update({
    where: {
      sessionId_playerId: {
        sessionId: match.sessionId,
        playerId: match.team2Player1Id,
      },
    },
    data: { lastPartnerPlayerId: match.team2Player2Id },
  });
  await tx.sessionPlayer.update({
    where: {
      sessionId_playerId: {
        sessionId: match.sessionId,
        playerId: match.team2Player2Id,
      },
    },
    data: { lastPartnerPlayerId: match.team2Player1Id },
  });

  await applyRatingOutcomeInTransaction(tx, { match, outcome });

  await tx.court.update({
    where: { id: match.courtId },
    data: { currentMatchId: null },
  });

  const pendingPlayerGroupChanges =
    await applyPendingPlayerGroupChangesInTransaction(tx, {
    sessionId: match.sessionId,
    userIds: [
      match.team1Player1Id,
      match.team1Player2Id,
      match.team2Player1Id,
      match.team2Player2Id,
    ],
    });

  if (!updatedMatch) {
    return updatedMatch;
  }

  if (
    match.session.isTest ||
    outcome.clubEloResult.adjustments.length === 0
  ) {
    return pendingPlayerGroupChanges.automaticQueueInvalidated
      ? { ...updatedMatch, automaticQueueInvalidated: true as const }
      : updatedMatch;
  }

  return {
    ...updatedMatch,
    playerEloChanges: getDisplayPlayerEloChanges({
      adjustments: outcome.clubEloResult.adjustments,
      preferredClubId: match.session.clubId,
    }),
    eloAdjustments: outcome.clubEloResult.adjustments,
    ...(pendingPlayerGroupChanges.automaticQueueInvalidated
      ? { automaticQueueInvalidated: true as const }
      : {}),
  };
}

function getMatchPartnerIdForUser(
  match: {
    team1Player1Id: string;
    team1Player2Id: string;
    team2Player1Id: string;
    team2Player2Id: string;
  },
  playerId: string
) {
  if (match.team1Player1Id === playerId) return match.team1Player2Id;
  if (match.team1Player2Id === playerId) return match.team1Player1Id;
  if (match.team2Player1Id === playerId) return match.team2Player2Id;
  if (match.team2Player2Id === playerId) return match.team2Player1Id;
  return null;
}

async function restoreSessionPlayerRotationState(
  tx: Prisma.TransactionClient,
  {
    sessionId,
    userIds,
    availableSince,
  }: {
    sessionId: string;
    userIds: string[];
    availableSince: Date;
  }
) {
  for (const playerId of userIds) {
    const previousCompletedMatch = await tx.match.findFirst({
      where: {
        sessionId,
        status: MatchStatus.COMPLETED,
        OR: [
          { team1Player1Id: playerId },
          { team1Player2Id: playerId },
          { team2Player1Id: playerId },
          { team2Player2Id: playerId },
        ],
      },
      orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: {
        completedAt: true,
        createdAt: true,
        team1Player1Id: true,
        team1Player2Id: true,
        team2Player1Id: true,
        team2Player2Id: true,
      },
    });

    await tx.sessionPlayer.updateMany({
      where: { sessionId, playerId },
      data: {
        availableSince,
        lastPlayedAt: previousCompletedMatch?.completedAt ?? null,
        lastPartnerPlayerId: previousCompletedMatch
          ? getMatchPartnerIdForUser(previousCompletedMatch, playerId)
          : null,
      },
    });
  }
}

type CompletedReplayMatch = FinalizableMatch & {
  status: string;
  winnerTeam: number | null;
  team1EloChange: number | null;
  team2EloChange: number | null;
  createdAt: Date;
  completedAt: Date | null;
  session: FinalizableMatch["session"] & {
    status: string;
  };
};

function getMatchOrderTime(match: Pick<CompletedReplayMatch, "completedAt" | "createdAt">) {
  return match.completedAt ?? match.createdAt;
}

function compareCompletedMatchOrder(
  left: Pick<CompletedReplayMatch, "id" | "completedAt" | "createdAt">,
  right: Pick<CompletedReplayMatch, "id" | "completedAt" | "createdAt">
) {
  return (
    getMatchOrderTime(left).getTime() - getMatchOrderTime(right).getTime() ||
    left.createdAt.getTime() - right.createdAt.getTime() ||
    left.id.localeCompare(right.id)
  );
}

function getMatchUserIds(match: {
  team1Player1Id: string;
  team1Player2Id: string;
  team2Player1Id: string;
  team2Player2Id: string;
}) {
  return [
    match.team1Player1Id,
    match.team1Player2Id,
    match.team2Player1Id,
    match.team2Player2Id,
  ];
}

function getTeamUserIds(
  match: CompletedReplayMatch,
  team: 1 | 2
): [string, string] {
  return team === 1
    ? [match.team1Player1Id, match.team1Player2Id]
    : [match.team2Player1Id, match.team2Player2Id];
}

async function assertNoNewerOutsideRatingMatches(
  tx: Prisma.TransactionClient,
  {
    sessionId,
    clubIds,
    completedAfter,
    userIds,
  }: {
    sessionId: string;
    clubIds: string[];
    completedAfter: Date;
    userIds: string[];
  }
) {
  const newerCompletedMatchTimeFilter = [
    { completedAt: { gt: completedAfter } },
    { completedAt: null, createdAt: { gt: completedAfter } },
  ];

  const newerOutsideMatch =
    clubIds.length > 0
      ? await tx.match.findFirst({
          where: {
            sessionId: { not: sessionId },
            status: MatchStatus.COMPLETED,
            OR: newerCompletedMatchTimeFilter,
            session: {
              isTest: false,
              ratingMode: "RATED",
              OR: [
                { clubId: { in: clubIds } },
                {
                  sessionClubs: {
                    some: {
                      clubId: { in: clubIds },
                      status: SessionClubStatus.ACCEPTED,
                    },
                  },
                },
              ],
            },
          },
          select: { id: true },
        })
      : await tx.match.findFirst({
          where: {
            sessionId: { not: sessionId },
            status: MatchStatus.COMPLETED,
            session: {
              isTest: false,
              ratingMode: "RATED",
            },
            AND: [
              { OR: newerCompletedMatchTimeFilter },
              {
                OR: [
                  { team1Player1Id: { in: userIds } },
                  { team1Player2Id: { in: userIds } },
                  { team2Player1Id: { in: userIds } },
                  { team2Player2Id: { in: userIds } },
                ],
              },
            ],
          },
          select: { id: true },
        });

  if (newerOutsideMatch) {
    throw new CorrectCompletedMatchScoreError(
      "NEWER_OUTSIDE_MATCHES",
      "Newer completed matches exist outside this tournament, so exact ELO replay is blocked."
    );
  }
}

async function reverseLegacyMatchRatingInTransaction(
  tx: Prisma.TransactionClient,
  {
    match,
    isGuestByUserId,
  }: {
    match: CompletedReplayMatch;
    isGuestByUserId: Map<string, boolean>;
  }
) {
  if (match.session.isTest || match.session.ratingMode === "UNRATED") return;

  const team1ReverseEloDelta = -(match.team1EloChange ?? 0);
  const team2ReverseEloDelta = -(match.team2EloChange ?? 0);
  const team1CoreIds = getTeamUserIds(match, 1).filter(
    (playerId) => isGuestByUserId.get(playerId) !== true
  );
  const team2CoreIds = getTeamUserIds(match, 2).filter(
    (playerId) => isGuestByUserId.get(playerId) !== true
  );

  if (match.session.clubId) {
    if (team1CoreIds.length > 0 && team1ReverseEloDelta !== 0) {
      await tx.clubMember.updateMany({
        where: {
          clubId: match.session.clubId,
          playerId: { in: team1CoreIds },
        },
        data: { elo: { increment: team1ReverseEloDelta } },
      });
    }
    if (team2CoreIds.length > 0 && team2ReverseEloDelta !== 0) {
      await tx.clubMember.updateMany({
        where: {
          clubId: match.session.clubId,
          playerId: { in: team2CoreIds },
        },
        data: { elo: { increment: team2ReverseEloDelta } },
      });
    }
    return;
  }

  if (team1CoreIds.length > 0 && team1ReverseEloDelta !== 0) {
    await tx.player.updateMany({
      where: { id: { in: team1CoreIds } },
      data: { elo: { increment: team1ReverseEloDelta } },
    });
  }
  if (team2CoreIds.length > 0 && team2ReverseEloDelta !== 0) {
    await tx.player.updateMany({
      where: { id: { in: team2CoreIds } },
      data: { elo: { increment: team2ReverseEloDelta } },
    });
  }
}

export async function assertSelectedProfileLedger(tx: Prisma.TransactionClient, sessionId: string, playerIds: string[], adjustments: Array<{ clubId: string; playerId: string }>, individual?: { clubId: string | null }) {
  const seats = await tx.sessionPlayer.findMany({ where: { sessionId, playerId: { in: playerIds } }, select: { playerId: true, profileClubId: true, representingClubId: true, isGuest: true } });
  for (const playerId of playerIds) {
    const seat = seats.find(p => p.playerId === playerId);
    if (!seat) throw new IdentityConflictError("Session player context is missing; exact rating reversal is blocked.");
    const rows = adjustments.filter(a => a.playerId === playerId);
    const expectedClub = seat.isGuest ? seat.representingClubId ?? individual?.clubId : seat.profileClubId;
    if (seat.isGuest && !individual ? rows.length !== 0 : !expectedClub || rows.length !== 1 || rows[0].clubId !== expectedClub) throw new IdentityConflictError("Selected club rating ledger is missing or inconsistent; exact rating reversal is blocked.");
  }
  for (const adjustment of adjustments) {
    if (seats.some(s => s.playerId === adjustment.playerId && s.isGuest)) continue;
    const member = await tx.clubMember.findUnique({ where: { clubId_playerId: { clubId: adjustment.clubId, playerId: adjustment.playerId } }, select: { id: true } });
    if (!member) throw new IdentityConflictError("The selected club rating is missing; exact reversal is blocked.");
  }
  if (adjustments.some(a => !playerIds.includes(a.playerId))) throw new IdentityConflictError("Unexpected selected profile rating ledger; reversal is blocked.");
}

async function reverseReplayRatingEffectsInTransaction(
  tx: Prisma.TransactionClient,
  {
    replayMatches,
    clubIds,
  }: {
    replayMatches: CompletedReplayMatch[];
    clubIds: string[];
  }
) {
  const replayMatchIds = replayMatches.map((match) => match.id);
  const replayUserIds = Array.from(
    new Set(replayMatches.flatMap((match) => getMatchUserIds(match)))
  );
  const sessionPlayerRows = await tx.sessionPlayer.findMany({
    where: {
      sessionId: replayMatches[0]?.sessionId,
      playerId: { in: replayUserIds },
    },
    select: {
      playerId: true,
      isGuest: true,
    },
  });
  const isGuestByUserId = new Map<string, boolean>(
    sessionPlayerRows.map((player) => [player.playerId, player.isGuest])
  );

  const matchEloAdjustmentDelegate = getMatchEloAdjustmentDelegate(tx);
  const ledgerAdjustments =
    (await matchEloAdjustmentDelegate?.findMany?.({
      where: { matchId: { in: replayMatchIds } },
      select: {
        matchId: true,
        clubId: true,
        playerId: true,
        delta: true,
      },
    })) ?? [];
  const ledgerRowsByMatchId = new Map<string, typeof ledgerAdjustments>();
  for (const adjustment of ledgerAdjustments) {
    if (!adjustment.matchId) continue;
    ledgerRowsByMatchId.set(adjustment.matchId, [
      ...(ledgerRowsByMatchId.get(adjustment.matchId) ?? []),
      adjustment,
    ]);
  }

  const reverseDeltaByClubAndUserId = new Map<
    string,
    { clubId: string; playerId: string; delta: number }
  >();
  for (const match of replayMatches) {
    if (match.session.ratingMode === "UNRATED" && ledgerRowsByMatchId.has(match.id)) throw new IdentityConflictError("Unrated result unexpectedly contains rating ledger rows; reversal is blocked.");
    if (match.session.ratingPolicyVersion === 2 && !match.session.isTest && match.session.ratingMode !== "UNRATED") await assertSelectedProfileLedger(tx, match.sessionId, getMatchUserIds(match), ledgerRowsByMatchId.get(match.id) ?? [], isIndividualResult(match) ? match.session : undefined);
  }
  const first = replayMatches[0];
  const promoted = first.session.ratingPolicyVersion === 2 && first.session.ratingMode !== "UNRATED"
    ? await promotedGuests(tx, first.sessionId, sessionPlayerRows.filter(p => p.isGuest).map(p => p.playerId))
    : new Map<string, string>();
  const promotedChanges = replayMatches.flatMap(match => promotedTeamChanges(match, promoted));
  for (const adjustment of [...ledgerAdjustments, ...promotedChanges]) {
    if (isGuestByUserId.get(adjustment.playerId) && promoted.get(adjustment.playerId) !== adjustment.clubId) continue;
    const key = `${adjustment.clubId}:${adjustment.playerId}`;
    const current = reverseDeltaByClubAndUserId.get(key) ?? {
      clubId: adjustment.clubId,
      playerId: adjustment.playerId,
      delta: 0,
    };
    current.delta -= adjustment.delta;
    reverseDeltaByClubAndUserId.set(key, current);
  }

  for (const item of reverseDeltaByClubAndUserId.values()) {
    if (item.delta === 0) continue;
    await tx.clubMember.updateMany({
      where: {
        clubId: item.clubId,
        playerId: item.playerId,
      },
      data: { elo: { increment: item.delta } },
    });
  }

  for (const match of replayMatches) {
    if (ledgerRowsByMatchId.has(match.id) || match.session.ratingPolicyVersion === 2 || match.session.isTest || match.session.ratingMode === "UNRATED") continue;
    if (clubIds.length > 1) {
      throw new CorrectCompletedMatchScoreError(
        "LEGACY_COLLAB_REPLAY_UNSUPPORTED",
        "This completed match is missing rating ledger rows for a multi-club tournament, so exact ELO replay is blocked."
      );
    }
    await reverseLegacyMatchRatingInTransaction(tx, {
      match,
      isGuestByUserId,
    });
  }

  await matchEloAdjustmentDelegate?.deleteMany?.({
    where: { matchId: { in: replayMatchIds } },
  });
  return promoted;
}

async function applySessionPointCorrectionInTransaction(
  tx: Prisma.TransactionClient,
  {
    targetMatch,
    newWinnerTeam,
  }: {
    targetMatch: CompletedReplayMatch;
    newWinnerTeam: 1 | 2;
  }
) {
  if (targetMatch.session.type === SessionType.LADDER) {
    return;
  }

  const oldWinnerTeam =
    targetMatch.winnerTeam === 1 || targetMatch.winnerTeam === 2
      ? targetMatch.winnerTeam
      : null;
  const oldTeam1Points =
    oldWinnerTeam === null ? 0 : getStandingPointsForTeam(oldWinnerTeam, 1);
  const oldTeam2Points =
    oldWinnerTeam === null ? 0 : getStandingPointsForTeam(oldWinnerTeam, 2);
  const newTeam1Points = getStandingPointsForTeam(newWinnerTeam, 1);
  const newTeam2Points = getStandingPointsForTeam(newWinnerTeam, 2);
  const team1Delta = newTeam1Points - oldTeam1Points;
  const team2Delta = newTeam2Points - oldTeam2Points;

  if (team1Delta !== 0) {
    await tx.sessionPlayer.updateMany({
      where: {
        sessionId: targetMatch.sessionId,
        playerId: { in: getTeamUserIds(targetMatch, 1) },
      },
      data: { sessionPoints: { increment: team1Delta } },
    });
  }
  if (team2Delta !== 0) {
    await tx.sessionPlayer.updateMany({
      where: {
        sessionId: targetMatch.sessionId,
        playerId: { in: getTeamUserIds(targetMatch, 2) },
      },
      data: { sessionPoints: { increment: team2Delta } },
    });
  }
}

export async function correctCompletedMatchScoreInTransaction(
  tx: Prisma.TransactionClient,
  {
    matchId,
    finalTeam1Score,
    finalTeam2Score,
    finalGameScores,
    expectedScoreRevision,
    actorUserId,
    actorIsGlobalAdmin,
  }: CorrectCompletedMatchScoreArgs
) {
  if (actorUserId) await tx.$executeRaw`UPDATE "ClubJoinRequest" SET "revision" = "revision" WHERE 0`;
  const targetMatch = await tx.match.findUnique({
    where: { id: matchId },
    include: {
      session: {
        select: {
          clubId: true,
          isTest: true,
          status: true,
          type: true,
          balanceMetric: true,
          ratingPolicyVersion: true,
          ratingMode: true,
          collaborationVersion: true,
        },
      },
      team1Player1: { select: { id: true, name: true, elo: true } },
      team1Player2: { select: { id: true, name: true, elo: true } },
      team2Player1: { select: { id: true, name: true, elo: true } },
      team2Player2: { select: { id: true, name: true, elo: true } },
    },
  });

  if (!targetMatch) {
    throw new CorrectCompletedMatchScoreError(
      "MATCH_NOT_FOUND",
      "Match not found"
    );
  }
  if (actorUserId) {
    await assertSessionMutationActor(tx, { session: { id: targetMatch.sessionId, clubId: targetMatch.session.clubId }, userId: actorUserId, isGlobalAdmin: actorIsGlobalAdmin, adminOnly: true });
  }
  if (targetMatch.status !== MatchStatus.COMPLETED) {
    throw new CorrectCompletedMatchScoreError(
      "MATCH_NOT_COMPLETED",
      "Only completed matches can be corrected."
    );
  }
  if (
    targetMatch.session.status !== SessionStatus.ACTIVE &&
    targetMatch.session.status !== SessionStatus.COMPLETED
  ) {
    throw new CorrectCompletedMatchScoreError(
      "SESSION_NOT_CORRECTABLE",
      "Only active or ended tournaments can correct completed scores."
    );
  }
  if (targetMatch.session.isTest) {
    throw new CorrectCompletedMatchScoreError(
      "TEST_SESSION",
      "Test tournaments do not support completed score correction."
    );
  }
  const correctedResult = resolveMatchScoreInput({ ...targetMatch, team1Score: finalTeam1Score, team2Score: finalTeam2Score, ...(finalGameScores ? { gameScores: finalGameScores } : {}) });
  if (!correctedResult?.winnerTeam) throw new CorrectCompletedMatchScoreError("INVALID_SCORE", "Invalid match result");
  if (expectedScoreRevision !== undefined && targetMatch.scoreRevision !== expectedScoreRevision) throw new IdentityConflictError("This score changed. Refresh before correcting it.");
  if (
    targetMatch.team1Score === finalTeam1Score &&
    targetMatch.team2Score === finalTeam2Score &&
    (targetMatch.scoringFormat !== "BEST_OF_THREE" || targetMatch.gameScoresJson === JSON.stringify(correctedResult.gameScores))
  ) {
    throw new CorrectCompletedMatchScoreError(
      "UNCHANGED_SCORE",
      "Enter a different score to correct this match."
    );
  }

  const completedMatches = (await tx.match.findMany({
    where: {
      sessionId: targetMatch.sessionId,
      status: MatchStatus.COMPLETED,
    },
    include: {
      session: {
        select: {
          clubId: true,
          isTest: true,
          status: true,
          type: true,
          balanceMetric: true,
          ratingPolicyVersion: true,
          ratingMode: true,
          collaborationVersion: true,
        },
      },
      team1Player1: { select: { id: true, name: true, elo: true } },
      team1Player2: { select: { id: true, name: true, elo: true } },
      team2Player1: { select: { id: true, name: true, elo: true } },
      team2Player2: { select: { id: true, name: true, elo: true } },
    },
    orderBy: [{ completedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  })) as CompletedReplayMatch[];

  const orderedCompletedMatches = completedMatches
    .slice()
    .sort(compareCompletedMatchOrder);
  const replayStartIndex = orderedCompletedMatches.findIndex(
    (match) => match.id === targetMatch.id
  );
  if (replayStartIndex < 0) {
    throw new CorrectCompletedMatchScoreError(
      "MATCH_NOT_FOUND",
      "Match not found"
    );
  }

  const replayMatches = orderedCompletedMatches.slice(replayStartIndex);
  const replayUserIds = Array.from(
    new Set(replayMatches.flatMap((match) => getMatchUserIds(match)))
  );
  const clubIds = targetMatch.session.clubId
    ? await getAcceptedSessionClubIds(tx, {
        id: targetMatch.sessionId,
        clubId: targetMatch.session.clubId,
      })
    : [];

  if (targetMatch.session.ratingMode !== "UNRATED") await assertNoNewerOutsideRatingMatches(tx, {
    sessionId: targetMatch.sessionId,
    clubIds,
    completedAfter: getMatchOrderTime(targetMatch as CompletedReplayMatch),
    userIds: replayUserIds,
  });

  const promoted = await reverseReplayRatingEffectsInTransaction(tx, {
    replayMatches,
    clubIds,
  });

  let correctedMatch = null;
  const suffix = replayMatches.map(m => m.id);
  for (const [index, match] of replayMatches.entries()) {
    const isTargetMatch = match.id === targetMatch.id;
    const replayTeam1Score = isTargetMatch
      ? finalTeam1Score
      : match.team1Score;
    const replayTeam2Score = isTargetMatch
      ? finalTeam2Score
      : match.team2Score;
    if (
      typeof replayTeam1Score !== "number" ||
      typeof replayTeam2Score !== "number"
    ) {
      throw new CorrectCompletedMatchScoreError(
        "INVALID_SCORE",
        "Completed replay matches must have scores."
      );
    }

    const outcome = await buildMatchRatingOutcomeInTransaction(tx, {
      match,
      at: getMatchOrderTime(match),
      replay: { individual: isIndividualResult(match), excluded: suffix.slice(index) },
      finalTeam1Score: replayTeam1Score,
      finalTeam2Score: replayTeam2Score,
      finalGameScores: isTargetMatch ? finalGameScores : undefined,
    });
    const updatedMatch = await tx.match.update({
      where: { id: match.id },
      data: {
        team1Score: isTargetMatch ? correctedResult.team1Score : replayTeam1Score,
        team2Score: isTargetMatch ? correctedResult.team2Score : replayTeam2Score,
        ...(isTargetMatch ? { scoreRevision: { increment: 1 }, ...(match.scoringFormat === "BEST_OF_THREE" ? { gameScoresJson: JSON.stringify(correctedResult.gameScores) } : {}) } : {}),
        winnerTeam: outcome.winnerTeam,
        team1EloChange: outcome.persistedTeam1EloChange,
        team2EloChange: outcome.persistedTeam2EloChange,
      },
    });

    await applyRatingOutcomeInTransaction(tx, { match, outcome, promoted });
    for (const { clubId, playerId, delta } of promotedTeamChanges(updatedMatch, promoted)) {
      await tx.clubMember.update({
        where: { clubId_playerId: { clubId, playerId } },
        data: { elo: { increment: delta } },
      });
    }
    if (isTargetMatch) {
      await applySessionPointCorrectionInTransaction(tx, {
        targetMatch: match,
        newWinnerTeam: outcome.winnerTeam,
      });
      correctedMatch = updatedMatch;
    }
  }

  await bumpSessionResultsRevision(tx, targetMatch.sessionId);
  return {
    success: true,
    correctedMatch,
    replayedMatchIds: replayMatches.map((match) => match.id),
    oldScore: {
      team1Score: targetMatch.team1Score,
      team2Score: targetMatch.team2Score,
      ...(targetMatch.scoringFormat === "BEST_OF_THREE" ? { gameScoresJson: targetMatch.gameScoresJson } : {}),
    },
    newScore: {
      team1Score: correctedResult.team1Score,
      team2Score: correctedResult.team2Score,
      ...(targetMatch.scoringFormat === "BEST_OF_THREE" ? { gameScoresJson: JSON.stringify(correctedResult.gameScores) } : {}),
    },
  };
}

export async function correctCompletedMatchScore(
  args: CorrectCompletedMatchScoreArgs
) {
  return prisma.$transaction(
    (tx) => correctCompletedMatchScoreInTransaction(tx, args),
    {
      maxWait: 10_000,
      timeout: 25_000,
    }
  );
}

export async function undoCompletedMatchResultInTransaction(
  tx: Prisma.TransactionClient,
  { matchId, undoneAt, actorUserId, actorIsGlobalAdmin }: UndoCompletedMatchResultArgs
) {
  if (actorUserId) await tx.$executeRaw`UPDATE "ClubJoinRequest" SET "revision" = "revision" WHERE 0`;
  const undoneAtDate = undoneAt ?? new Date();
  const match = await tx.match.findUnique({
    where: { id: matchId },
    include: {
      session: {
        select: {
          clubId: true,
          isTest: true,
          status: true,
          type: true,
          balanceMetric: true,
          ratingPolicyVersion: true,
          ratingMode: true,
          collaborationVersion: true,
        },
      },
    },
  });

  if (!match) {
    throw new UndoCompletedMatchError("MATCH_NOT_FOUND", "Match not found");
  }

  if (actorUserId) {
    await assertSessionMutationActor(tx, { session: { id: match.sessionId, clubId: match.session.clubId }, userId: actorUserId, isGlobalAdmin: actorIsGlobalAdmin, hostOnly: (match.session.collaborationVersion ?? 1) >= 2 });
  }
  if (match.status !== MatchStatus.COMPLETED) {
    throw new UndoCompletedMatchError(
      "MATCH_NOT_COMPLETED",
      "Only completed matches can be undone."
    );
  }

  if (match.session.status !== SessionStatus.ACTIVE) {
    throw new UndoCompletedMatchError(
      "SESSION_NOT_ACTIVE",
      "Only active tournaments can undo completed matches."
    );
  }

  const latestCompletedMatch = await tx.match.findFirst({
    where: {
      sessionId: match.sessionId,
      status: MatchStatus.COMPLETED,
    },
    orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });

  if (latestCompletedMatch?.id !== match.id) {
    throw new UndoCompletedMatchError(
      "NOT_LATEST_COMPLETED_MATCH",
      "Only the latest completed match can be undone."
    );
  }

  const team1Ids = [match.team1Player1Id, match.team1Player2Id];
  const team2Ids = [match.team2Player1Id, match.team2Player2Id];
  const affectedUserIds = [...team1Ids, ...team2Ids];
  const sessionPlayerRows = await tx.sessionPlayer.findMany({
    where: {
      sessionId: match.sessionId,
      playerId: { in: affectedUserIds },
    },
    select: {
      playerId: true,
      isGuest: true,
    },
  });
  const isGuestByUserId = new Map(
    sessionPlayerRows.map((player) => [player.playerId, player.isGuest])
  );

  const ledgerAdjustments =
    (await getMatchEloAdjustmentDelegate(tx)?.findMany?.({
      where: { matchId: match.id },
      select: {
        clubId: true,
        playerId: true,
        delta: true,
      },
    })) ?? [];
  const team1ReverseEloDelta = -(match.team1EloChange ?? 0);
  const team2ReverseEloDelta = -(match.team2EloChange ?? 0);
  if (match.session.ratingMode === "UNRATED" && ledgerAdjustments.length > 0) throw new IdentityConflictError("Unrated result unexpectedly contains rating ledger rows; reversal is blocked.");

  if (!match.session.isTest && match.session.ratingMode !== "UNRATED" && match.session.ratingPolicyVersion === 2) await assertSelectedProfileLedger(tx, match.sessionId, affectedUserIds, ledgerAdjustments, isIndividualResult(match) ? match.session : undefined);

  if (!match.session.isTest && match.session.ratingMode !== "UNRATED" && ledgerAdjustments.length > 0) {
    for (const adjustment of ledgerAdjustments) {
      if (adjustment.delta === 0 || isGuestByUserId.get(adjustment.playerId)) continue;

      await tx.clubMember.updateMany({
        where: {
          clubId: adjustment.clubId,
          playerId: adjustment.playerId,
        },
        data: {
          elo: { increment: -adjustment.delta },
        },
      });
    }
  } else if (!match.session.isTest && match.session.ratingMode !== "UNRATED" && match.session.ratingPolicyVersion !== 2) {
    const team1CoreIds = team1Ids.filter(
      (playerId) => isGuestByUserId.get(playerId) !== true
    );
    const team2CoreIds = team2Ids.filter(
      (playerId) => isGuestByUserId.get(playerId) !== true
    );

    if (match.session.clubId) {
      if (team1CoreIds.length > 0 && team1ReverseEloDelta !== 0) {
        await tx.clubMember.updateMany({
          where: {
            clubId: match.session.clubId,
            playerId: { in: team1CoreIds },
          },
          data: { elo: { increment: team1ReverseEloDelta } },
        });
      }
      if (team2CoreIds.length > 0 && team2ReverseEloDelta !== 0) {
        await tx.clubMember.updateMany({
          where: {
            clubId: match.session.clubId,
            playerId: { in: team2CoreIds },
          },
          data: { elo: { increment: team2ReverseEloDelta } },
        });
      }
    } else {
      if (team1CoreIds.length > 0 && team1ReverseEloDelta !== 0) {
        await tx.player.updateMany({
          where: { id: { in: team1CoreIds } },
          data: { elo: { increment: team1ReverseEloDelta } },
        });
      }
      if (team2CoreIds.length > 0 && team2ReverseEloDelta !== 0) {
        await tx.player.updateMany({
          where: { id: { in: team2CoreIds } },
          data: { elo: { increment: team2ReverseEloDelta } },
        });
      }
    }
  }

  const winnerTeam = match.winnerTeam === 1 || match.winnerTeam === 2
    ? match.winnerTeam
    : null;
  const awardsStandingPoints =
    winnerTeam !== null &&
    match.session.type !== SessionType.LADDER;
  const team1StandingPoints = awardsStandingPoints
    ? getStandingPointsForTeam(winnerTeam, 1)
    : 0;
  const team2StandingPoints = awardsStandingPoints
    ? getStandingPointsForTeam(winnerTeam, 2)
    : 0;

  await tx.sessionPlayer.updateMany({
    where: {
      sessionId: match.sessionId,
      playerId: { in: team1Ids },
    },
    data: {
      ...(team1StandingPoints > 0
        ? { sessionPoints: { decrement: team1StandingPoints } }
        : {}),
      matchesPlayed: { decrement: 1 },
    },
  });
  await tx.sessionPlayer.updateMany({
    where: {
      sessionId: match.sessionId,
      playerId: { in: team2Ids },
    },
    data: {
      ...(team2StandingPoints > 0
        ? { sessionPoints: { decrement: team2StandingPoints } }
        : {}),
      matchesPlayed: { decrement: 1 },
    },
  });

  const deleteResult = await tx.match.deleteMany({
    where: {
      id: match.id,
      status: MatchStatus.COMPLETED,
    },
  });

  if (deleteResult.count === 0) {
    throw new UndoCompletedMatchError(
      "MATCH_NOT_COMPLETED",
      "Match was already updated by someone else."
    );
  }

  await bumpSessionResultsRevision(tx, match.sessionId);
  await restoreSessionPlayerRotationState(tx, {
    sessionId: match.sessionId,
    userIds: affectedUserIds,
    availableSince: undoneAtDate,
  });

  return {
    ok: true,
    undoneMatchId: match.id,
    affectedUserIds,
  };
}

export async function finalizeMatchResult(args: FinalizeMatchResultArgs) {
  return prisma.$transaction((tx) => finalizeMatchResultInTransaction(tx, args));
}

export async function undoCompletedMatchResult(
  args: UndoCompletedMatchResultArgs
) {
  return prisma.$transaction((tx) =>
    undoCompletedMatchResultInTransaction(tx, args)
  );
}
