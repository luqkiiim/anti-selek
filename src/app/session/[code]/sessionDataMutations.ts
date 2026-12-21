"use client";

import { getStandingPointsForTeam } from "@/lib/sessionStandings";
import { hasQueuedMatchUser } from "@/lib/sessionQueue";
import { getNormalizedSessionPool } from "@/lib/sessionPools";
import type {
  CompletedMatchInfo,
  Match,
  Player,
  QueuedMatch,
  SessionData,
} from "@/components/session/sessionTypes";
import type { MatchmakingReason } from "@/lib/matchmaking/matchReason";
import { CourtGroupType, SessionType } from "@/types/enums";

type LiveMatch = NonNullable<SessionData["courts"][number]["currentMatch"]>;

interface MatchParticipant {
  id: string;
  name: string;
  avatarUrl?: string | null;
}

export interface MatchPayload {
  id: string;
  createdAt?: string | Date | null;
  courtId?: string | null;
  status: string;
  winnerTeam?: number | null;
  scoringFormat?: Match["scoringFormat"];
  gameScoresJson?: string | null;
  scoreRevision?: number;
  team1Score?: number | null;
  team2Score?: number | null;
  team1EloChange?: number | null;
  team2EloChange?: number | null;
  team1ClubId?: string | null;
  team2ClubId?: string | null;
  playerEloChanges?: Array<{
    userId: string;
    delta: number;
    clubId?: string | null;
  }>;
  completedAt?: string | Date | null;
  scoreSubmittedByUserId?: string | null;
  scoreSubmittedByPlayerId?: string | null;
  team1User1Id?: string;
  team1User2Id?: string;
  team2User1Id?: string;
  team2User2Id?: string;
  team1User1?: MatchParticipant;
  team1User2?: MatchParticipant;
  team2User1?: MatchParticipant;
  team2User2?: MatchParticipant;
  matchmakingReason?: MatchmakingReason | null;
  courtGroupType?: CourtGroupType | null;
  poolASeatCount?: number | null;
  poolBSeatCount?: number | null;
}

export interface SessionSnapshotLike {
  viewerUserId?: string | null;
  viewerPlayerId?: string | null;
  selectedSelf?: SessionData["selectedSelf"];
  eligibleProfiles?: SessionData["eligibleProfiles"];
  status?: string;
  collaborationVersion?: number;
  schedulingMode?: SessionData["schedulingMode"];
  scoringFormat?: SessionData["scoringFormat"];
  ratingMode?: SessionData["ratingMode"];
  rulesRevision?: number;
  resultsRevision?: number;
  type?: string;
  mode?: SessionData["mode"];
  scoringType?: SessionData["scoringType"];
  matchmakingStyle?: SessionData["matchmakingStyle"];
  balanceMetric?: SessionData["balanceMetric"];
  pairingMode?: SessionData["pairingMode"];
  autoQueueEnabled?: boolean;
  respectPlayerRest?: boolean;
  poolsEnabled?: boolean;
  crossoverFrequency?: SessionData["crossoverFrequency"];
  courts?: Array<{
    id: string;
    courtNumber: number;
    label?: string | null;
    currentMatch: MatchPayload | null;
  }>;
  players?: SessionData["players"];
  matches?: SessionData["matches"];
  queuedMatch?: QueuedMatch | null;
}

export interface GuestPayload {
  id: string;
  name: string;
  avatarUrl?: string | null;
  elo: number;
  isGuest: boolean;
  ladderEntryAt?: string;
  gender: Player["gender"];
  partnerPreference: Player["partnerPreference"];
  mixedSideOverride?: Player["mixedSideOverride"];
  pool?: Player["pool"];
  pendingPool?: Player["pendingPool"];
  representingClubId?: string | null;
}

export interface SessionPlayerPayload {
  userId: string;
  gender: Player["gender"];
  partnerPreference: Player["partnerPreference"];
  mixedSideOverride?: Player["mixedSideOverride"];
  pool?: Player["pool"];
  pendingPool?: Player["pendingPool"];
  representingClubId?: string | null;
}

function normalizeOptionalNumber(value: number | null | undefined) {
  return typeof value === "number" ? value : undefined;
}

function normalizeOptionalDate(value: string | Date | null | undefined) {
  if (!value) return undefined;
  return typeof value === "string" ? value : value.toISOString();
}

function mergeSnapshotPlayers(
  currentPlayers: SessionData["players"],
  snapshotPlayers: SessionData["players"] | undefined
) {
  if (!snapshotPlayers) {
    return currentPlayers;
  }

  const currentPlayerByUserId = new Map(
    currentPlayers.map((player) => [player.userId, player])
  );

  return snapshotPlayers.map((player) => {
    const currentPlayer = currentPlayerByUserId.get(player.userId);
    if (!currentPlayer) {
      return player;
    }

    return {
      ...currentPlayer,
      ...player,
      user: {
        ...currentPlayer.user,
        ...player.user,
        avatarUrl: player.user.avatarUrl ?? currentPlayer.user.avatarUrl ?? null,
      },
      communityBadges: player.communityBadges ?? currentPlayer.communityBadges,
    };
  });
}

function buildLiveMatch(
  sessionData: SessionData,
  payload: MatchPayload,
  fallbackMatch: Match | null = null
): LiveMatch | null {
  const playerById = new Map(
    sessionData.players.map((player) => [player.userId, player.user])
  );

  const team1User1Id = payload.team1User1?.id ?? payload.team1User1Id ?? fallbackMatch?.team1User1.id;
  const team1User2Id = payload.team1User2?.id ?? payload.team1User2Id ?? fallbackMatch?.team1User2.id;
  const team2User1Id = payload.team2User1?.id ?? payload.team2User1Id ?? fallbackMatch?.team2User1.id;
  const team2User2Id = payload.team2User2?.id ?? payload.team2User2Id ?? fallbackMatch?.team2User2.id;

  if (!team1User1Id || !team1User2Id || !team2User1Id || !team2User2Id) {
    return null;
  }

  const mergeParticipant = (
    payloadParticipant: MatchParticipant | undefined,
    fallbackParticipant: MatchParticipant | undefined,
    playerParticipant: MatchParticipant | undefined
  ) => {
    if (!payloadParticipant) {
      return fallbackParticipant ?? playerParticipant;
    }

    return {
      ...playerParticipant,
      ...fallbackParticipant,
      ...payloadParticipant,
      avatarUrl:
        payloadParticipant.avatarUrl ??
        fallbackParticipant?.avatarUrl ??
        playerParticipant?.avatarUrl ??
        null,
    };
  };

  const team1User1 = mergeParticipant(
    payload.team1User1,
    fallbackMatch?.team1User1,
    playerById.get(team1User1Id)
  );
  const team1User2 = mergeParticipant(
    payload.team1User2,
    fallbackMatch?.team1User2,
    playerById.get(team1User2Id)
  );
  const team2User1 = mergeParticipant(
    payload.team2User1,
    fallbackMatch?.team2User1,
    playerById.get(team2User1Id)
  );
  const team2User2 = mergeParticipant(
    payload.team2User2,
    fallbackMatch?.team2User2,
    playerById.get(team2User2Id)
  );

  if (!team1User1 || !team1User2 || !team2User1 || !team2User2) {
    return null;
  }

  return {
    id: payload.id,
    status: payload.status,
    scoringFormat: payload.scoringFormat ?? fallbackMatch?.scoringFormat,
    gameScoresJson: payload.gameScoresJson !== undefined ? payload.gameScoresJson : fallbackMatch?.gameScoresJson,
    scoreRevision: payload.scoreRevision ?? fallbackMatch?.scoreRevision,
    createdAt: normalizeOptionalDate(payload.createdAt) ?? fallbackMatch?.createdAt,
    scoreSubmittedByUserId: payload.scoreSubmittedByUserId ?? null,
    scoreSubmittedByPlayerId:
      payload.scoreSubmittedByPlayerId !== undefined
        ? payload.scoreSubmittedByPlayerId
        : fallbackMatch?.scoreSubmittedByPlayerId ?? null,
    team1User1,
    team1User2,
    team2User1,
    team2User2,
    team1ClubId: payload.team1ClubId ?? fallbackMatch?.team1ClubId ?? null,
    team2ClubId: payload.team2ClubId ?? fallbackMatch?.team2ClubId ?? null,
    team1Score: normalizeOptionalNumber(payload.team1Score),
    team2Score: normalizeOptionalNumber(payload.team2Score),
    completedAt: normalizeOptionalDate(payload.completedAt),
    matchmakingReason:
      payload.matchmakingReason ?? fallbackMatch?.matchmakingReason ?? null,
    courtGroupType:
      payload.courtGroupType ?? fallbackMatch?.courtGroupType ?? null,
    poolASeatCount:
      payload.poolASeatCount ?? fallbackMatch?.poolASeatCount ?? null,
    poolBSeatCount:
      payload.poolBSeatCount ?? fallbackMatch?.poolBSeatCount ?? null,
  };
}

function buildCompletedMatchInfo(
  payload: MatchPayload,
  fallbackMatch: Match | null = null
): CompletedMatchInfo | null {
  const team1User1Id = payload.team1User1Id ?? payload.team1User1?.id ?? fallbackMatch?.team1User1.id;
  const team1User2Id = payload.team1User2Id ?? payload.team1User2?.id ?? fallbackMatch?.team1User2.id;
  const team2User1Id = payload.team2User1Id ?? payload.team2User1?.id ?? fallbackMatch?.team2User1.id;
  const team2User2Id = payload.team2User2Id ?? payload.team2User2?.id ?? fallbackMatch?.team2User2.id;

  if (!team1User1Id || !team1User2Id || !team2User1Id || !team2User2Id) {
    return null;
  }

  return {
    id: payload.id,
    team1User1Id,
    createdAt: normalizeOptionalDate(payload.createdAt) ?? fallbackMatch?.createdAt,
    team1User2Id,
    team2User1Id,
    team2User2Id,
    team1ClubId: payload.team1ClubId ?? fallbackMatch?.team1ClubId ?? null,
    team2ClubId: payload.team2ClubId ?? fallbackMatch?.team2ClubId ?? null,
    team1Score: normalizeOptionalNumber(payload.team1Score),
    team2Score: normalizeOptionalNumber(payload.team2Score),
    scoringFormat: payload.scoringFormat ?? fallbackMatch?.scoringFormat,
    gameScoresJson: payload.gameScoresJson !== undefined ? payload.gameScoresJson : fallbackMatch?.gameScoresJson,
    scoreRevision: payload.scoreRevision ?? fallbackMatch?.scoreRevision,
    winnerTeam:
      typeof payload.winnerTeam === "number" ? payload.winnerTeam : 0,
    status: payload.status,
    completedAt: normalizeOptionalDate(payload.completedAt),
  };
}

function buildQueuedMatch(
  sessionData: SessionData,
  queuedMatch: QueuedMatch | null | undefined
) {
  if (!queuedMatch) {
    return null;
  }

  const playerById = new Map(
    sessionData.players.map((player) => [player.userId, player.user])
  );
  const withAvatar = (participant: MatchParticipant) => ({
    ...playerById.get(participant.id),
    ...participant,
    avatarUrl:
      participant.avatarUrl ?? playerById.get(participant.id)?.avatarUrl ?? null,
  });

  return {
    id: queuedMatch.id,
    ...(queuedMatch.requestedMatchType ? { requestedMatchType: queuedMatch.requestedMatchType } : {}),
    createdAt: normalizeOptionalDate(queuedMatch.createdAt),
    isAutomatic: queuedMatch.isAutomatic ?? false,
    targetPool: queuedMatch.targetPool ?? null,
    courtGroupType: queuedMatch.courtGroupType ?? null,
    poolASeatCount: queuedMatch.poolASeatCount ?? null,
    poolBSeatCount: queuedMatch.poolBSeatCount ?? null,
    team1ClubId: queuedMatch.team1ClubId ?? null,
    team2ClubId: queuedMatch.team2ClubId ?? null,
    team1User1: withAvatar(queuedMatch.team1User1),
    team1User2: withAvatar(queuedMatch.team1User2),
    team2User1: withAvatar(queuedMatch.team2User1),
    team2User2: withAvatar(queuedMatch.team2User2),
    matchmakingReason: queuedMatch.matchmakingReason ?? null,
  };
}

function upsertHistoryMatch(
  matches: SessionData["matches"] | undefined,
  nextMatch: CompletedMatchInfo
) {
  const filteredMatches = (matches ?? []).filter((match) => match.id !== nextMatch.id);
  const nextMatches = [nextMatch, ...filteredMatches];

  return nextMatches.sort((matchA, matchB) => {
    const timeA = matchA.completedAt ? new Date(matchA.completedAt).getTime() : 0;
    const timeB = matchB.completedAt ? new Date(matchB.completedAt).getTime() : 0;
    return timeB - timeA;
  });
}

function updatePlayersForCompletedMatch(
  sessionType: SessionData["type"],
  isTestSession: boolean,
  players: SessionData["players"],
  payload: MatchPayload
) {
  if (
    (payload.winnerTeam !== 1 && payload.winnerTeam !== 2)
  ) {
    return players;
  }

  const team1Ids = new Set(
    [payload.team1User1Id, payload.team1User2Id].filter(
      (value): value is string => typeof value === "string"
    )
  );
  const team2Ids = new Set(
    [payload.team2User1Id, payload.team2User2Id].filter(
      (value): value is string => typeof value === "string"
    )
  );

  if (team1Ids.size !== 2 || team2Ids.size !== 2) {
    return players;
  }

  const team1StandingPoints = getStandingPointsForTeam(payload.winnerTeam, 1);
  const team2StandingPoints = getStandingPointsForTeam(payload.winnerTeam, 2);
  const awardsStandingPoints = sessionType !== SessionType.LADDER;
  const playerEloChangeByUserId = new Map(
    (payload.playerEloChanges ?? []).map((change) => [
      change.userId,
      change.delta,
    ])
  );

  return players.map((player) => {
    if (team1Ids.has(player.userId)) {
      return {
        ...player,
        sessionPoints: awardsStandingPoints
          ? player.sessionPoints + team1StandingPoints
          : player.sessionPoints,
        user: {
          ...player.user,
          elo:
            isTestSession || (player.isGuest && !playerEloChangeByUserId.has(player.userId))
              ? player.user.elo
              : player.user.elo +
                (playerEloChangeByUserId.get(player.userId) ??
                  (payload.team1EloChange ?? 0)),
        },
      };
    }

    if (team2Ids.has(player.userId)) {
      return {
        ...player,
        sessionPoints: awardsStandingPoints
          ? player.sessionPoints + team2StandingPoints
          : player.sessionPoints,
        user: {
          ...player.user,
          elo:
            isTestSession || (player.isGuest && !playerEloChangeByUserId.has(player.userId))
              ? player.user.elo
              : player.user.elo +
                (playerEloChangeByUserId.get(player.userId) ??
                  (payload.team2EloChange ?? 0)),
        },
      };
    }

    return player;
  });
}

export function mergeSessionSnapshot(
  current: SessionData,
  snapshot: SessionSnapshotLike
): SessionData {
  const nextPlayers = mergeSnapshotPlayers(current.players, snapshot.players);
  const matchContext = {
    ...current,
    players: nextPlayers,
  };

  return {
    ...current,
    ...snapshot,
    players: nextPlayers,
    courts: snapshot.courts
      ? snapshot.courts.map((court) => {
          const existingCourt =
            current.courts.find((currentCourt) => currentCourt.id === court.id) ??
            null;

          return {
            ...court,
            currentMatch: court.currentMatch
              ? buildLiveMatch(
                  matchContext,
                  court.currentMatch,
                  existingCourt?.currentMatch ?? null
                ) ?? existingCourt?.currentMatch ?? null
              : null,
          };
        })
      : current.courts,
    matches: snapshot.matches ?? current.matches,
    queuedMatch:
      snapshot.queuedMatch !== undefined
        ? buildQueuedMatch(matchContext, snapshot.queuedMatch)
        : current.queuedMatch,
    eligibleProfiles: snapshot.eligibleProfiles ?? current.eligibleProfiles,
    selectedSelf:
      snapshot.selectedSelf !== undefined
        ? snapshot.selectedSelf
        : current.selectedSelf,
    viewerCanManage: current.viewerCanManage,
    viewerCanUseAdminSessionControls: current.viewerCanUseAdminSessionControls,
    viewerIsQuickAccess: current.viewerIsQuickAccess,
    viewerClubRole: current.viewerClubRole,
    isTutorialClub: current.isTutorialClub,
    tutorialOwnerId: current.tutorialOwnerId,
  };
}

export function applyGeneratedMatches(
  current: SessionData,
  matches: MatchPayload[]
) {
  if (matches.length === 0) return current;

  const matchesByCourtId = new Map(
    matches
      .filter((match) => typeof match.courtId === "string")
      .map((match) => [match.courtId!, match])
  );

  return {
    ...current,
    courts: current.courts.map((court) => {
      const nextMatch = matchesByCourtId.get(court.id);
      if (!nextMatch) return court;

      return {
        ...court,
        currentMatch: buildLiveMatch(current, nextMatch, court.currentMatch) ?? court.currentMatch,
      };
    }),
  };
}

export function applyQueuedMatch(
  current: SessionData,
  queuedMatch: QueuedMatch | null
) {
  return {
    ...current,
    queuedMatch: buildQueuedMatch(current, queuedMatch),
  };
}

export function applyUndoneCourtMatch(
  current: SessionData,
  courtId: string
) {
  return {
    ...current,
    courts: current.courts.map((court) =>
      court.id === courtId ? { ...court, currentMatch: null } : court
    ),
  };
}

export function applyCourtLabelUpdates(
  current: SessionData,
  courtLabels: Array<{ id: string; label?: string | null }>
) {
  const labelByCourtId = new Map(
    courtLabels.map((court) => [court.id, court.label ?? null])
  );

  return {
    ...current,
    courts: current.courts.map((court) =>
      labelByCourtId.has(court.id)
        ? {
            ...court,
            label: labelByCourtId.get(court.id) ?? null,
          }
        : court
    ),
  };
}

export function applyScoreSubmission(
  current: SessionData,
  payload: MatchPayload
) {
  let fallbackMatch: Match | null = null;

  const courts = current.courts.map((court) => {
    if (court.currentMatch?.id !== payload.id) {
      return court;
    }

    fallbackMatch = court.currentMatch;
    return {
      ...court,
      currentMatch: buildLiveMatch(current, payload, court.currentMatch) ?? court.currentMatch,
    };
  });

  const historyMatch = payload.status === "IN_PROGRESS" ? null : buildCompletedMatchInfo(payload, fallbackMatch);

  return {
    ...current,
    courts,
    matches: historyMatch ? upsertHistoryMatch(current.matches, historyMatch) : current.matches,
  };
}

export function applyScoreApproval(
  current: SessionData,
  payload: MatchPayload
) {
  let fallbackMatch: Match | null = null;

  const courts = current.courts.map((court) => {
    if (court.currentMatch?.id !== payload.id) {
      return court;
    }

    fallbackMatch = court.currentMatch;
    return {
      ...court,
      currentMatch: null,
    };
  });

  const historyMatch = buildCompletedMatchInfo(payload, fallbackMatch);

  return {
    ...current,
    courts,
    players: updatePlayersForCompletedMatch(
      current.type,
      current.isTest,
      current.players,
      payload
    ),
    matches: historyMatch ? upsertHistoryMatch(current.matches, historyMatch) : current.matches,
  };
}

export function applyScoreReopen(
  current: SessionData,
  payload: MatchPayload
) {
  const courts = current.courts.map((court) => {
    if (court.currentMatch?.id !== payload.id) {
      return court;
    }

    return {
      ...court,
      currentMatch: buildLiveMatch(current, payload, court.currentMatch) ?? court.currentMatch,
    };
  });

  return {
    ...current,
    courts,
    matches: (current.matches ?? []).filter((match) => match.id !== payload.id),
  };
}

export function applyGuestAdded(current: SessionData, guest: GuestPayload) {
  if (current.players.some((player) => player.userId === guest.id)) {
    return current;
  }

  return {
    ...current,
    players: [
      ...current.players,
      {
        userId: guest.id,
        sessionPoints: 0,
        ladderEntryAt: guest.ladderEntryAt,
        isPaused: false,
        skipNextMatchAt: null,
        skipNextMatchRequestedById: null,
        isGuest: guest.isGuest,
        representingClubId: guest.representingClubId ?? null,
        gender: guest.gender,
        partnerPreference: guest.partnerPreference,
        mixedSideOverride: guest.mixedSideOverride ?? null,
        pool: getNormalizedSessionPool(guest.pool),
        pendingPool: null,
        user: {
          id: guest.id,
          name: guest.name,
          avatarUrl: guest.avatarUrl ?? null,
          elo: guest.elo,
        },
      },
    ],
  };
}

export function applyPlayerRemoval(current: SessionData, userId: string) {
  return {
    ...current,
    players: current.players.filter((player) => player.userId !== userId),
    queuedMatch: hasQueuedMatchUser(current.queuedMatch, userId)
      ? null
      : current.queuedMatch,
  };
}

export function applyPlayerPaused(
  current: SessionData,
  userId: string,
  isPaused: boolean,
  ladderEntryAt?: string
) {
  return {
    ...current,
    players: current.players.map((player) =>
      player.userId === userId
        ? {
            ...player,
            isPaused,
            skipNextMatchAt: isPaused ? null : player.skipNextMatchAt ?? null,
            skipNextMatchRequestedById: isPaused
              ? null
              : player.skipNextMatchRequestedById ?? null,
            ladderEntryAt: ladderEntryAt ?? player.ladderEntryAt,
          }
        : player
    ),
    queuedMatch:
      isPaused && hasQueuedMatchUser(current.queuedMatch, userId)
        ? null
        : current.queuedMatch,
  };
}

export function applyPlayerNameUpdate(
  current: SessionData,
  userId: string,
  nextName: string
) {
  const updateParticipantName = (participant: MatchParticipant) =>
    participant.id === userId
      ? {
          ...participant,
          name: nextName,
        }
      : participant;

  return {
    ...current,
    players: current.players.map((player) =>
      player.userId === userId
        ? {
            ...player,
            user: {
              ...player.user,
              name: nextName,
            },
          }
        : player
    ),
    courts: current.courts.map((court) =>
      court.currentMatch
        ? {
            ...court,
            currentMatch: {
              ...court.currentMatch,
              team1User1: updateParticipantName(court.currentMatch.team1User1),
              team1User2: updateParticipantName(court.currentMatch.team1User2),
              team2User1: updateParticipantName(court.currentMatch.team2User1),
              team2User2: updateParticipantName(court.currentMatch.team2User2),
            },
          }
        : court
    ),
    queuedMatch: current.queuedMatch
      ? {
          ...current.queuedMatch,
          team1User1: updateParticipantName(current.queuedMatch.team1User1),
          team1User2: updateParticipantName(current.queuedMatch.team1User2),
          team2User1: updateParticipantName(current.queuedMatch.team2User1),
          team2User2: updateParticipantName(current.queuedMatch.team2User2),
        }
      : current.queuedMatch,
  };
}

export function applyPlayerSkipNext(
  current: SessionData,
  userId: string,
  skipNextMatchAt?: string | Date | null,
  skipNextMatchRequestedById?: string | null
) {
  const normalizedSkipNextMatchAt =
    skipNextMatchAt instanceof Date
      ? skipNextMatchAt.toISOString()
      : skipNextMatchAt ?? null;

  return {
    ...current,
    players: current.players.map((player) =>
      player.userId === userId
        ? {
            ...player,
            skipNextMatchAt: normalizedSkipNextMatchAt,
            skipNextMatchRequestedById:
              normalizedSkipNextMatchAt === null
                ? null
                : skipNextMatchRequestedById ?? player.skipNextMatchRequestedById ?? null,
          }
        : player
    ),
  };
}

export function applyPlayerPreferenceUpdate(
  current: SessionData,
  payload: SessionPlayerPayload
) {
  return {
    ...current,
    players: current.players.map((player) =>
      player.userId === payload.userId
        ? {
            ...player,
            gender: payload.gender,
            partnerPreference: payload.partnerPreference,
            mixedSideOverride: payload.mixedSideOverride ?? null,
            pool: payload.pool ?? player.pool,
            pendingPool:
              payload.pendingPool === undefined
                ? player.pendingPool ?? null
                : payload.pendingPool,
            representingClubId:
              Object.prototype.hasOwnProperty.call(payload, "representingClubId")
                ? payload.representingClubId ?? null
                : player.representingClubId ?? null,
          }
        : player
    ),
  };
}
