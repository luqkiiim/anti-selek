import { assertSessionMutationActor } from "@/lib/sessionProfileIdentity";
import { admissionTransaction, ClubAdmissionError } from "@/lib/clubAdmissions";
import { assertSessionProfileContextsUnambiguous, resolveSessionProfilePair, withSessionProfileRatings } from "@/lib/sessionProfileIdentity";
import { sportingJson } from "@/lib/sportingResponse";
import { randomUUID } from "crypto";
import { auth } from "@/lib/auth";
import { getClubEloByUserId, withClubElo } from "@/lib/clubElo";
import {
  finalizeMatchResultInTransaction,
  type FinalizableMatch,
} from "@/lib/matchCompletion";
import { isValidMatchScore } from "@/lib/matchRules";
import { prisma } from "@/lib/prisma";
import { getAccountClubContext, IdentityConflictError } from "@/lib/playerIdentity";
import {
  DEFAULT_SESSION_POOL_A_NAME,
  DEFAULT_SESSION_POOL_B_NAME,
} from "@/lib/sessionPools";
import { CLUB_PLAY_BREAK, clubPlayBreakEvents, clubPlayBreaksByPlayer } from "@/lib/matchmaking/clubPlayBreaks";
import { collaborationEvent } from "@/lib/sessionCollaboration";
import { getEffectiveSessionType } from "@/lib/sessionSettings";
import { MatchStatus, SessionPool, SessionStatus, SessionType } from "@/types/enums";
import { logError, safeErrorResponse } from "@/lib/errors";
import { rateLimit, checkInvalidTargetRateLimit, invalidTargetResponse } from "@/lib/rateLimit";
import { RETIRED_LEVEL_MATCH_MESSAGE } from "../../sessionRouteShared";

export const dynamic = "force-dynamic";

interface CreateRealSessionBody {
  includeResults?: unknown;
  allowDuplicateResults?: unknown;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  try {
    const rateLimitResponse = await rateLimit(request, "api:sessions:code:create-real:post", { limit: 15, windowMs: 60_000 });
    if (rateLimitResponse) return rateLimitResponse;

    const session = await auth();
    if (!session?.user?.id) {
      return sportingJson({ error: "Not authenticated" }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as
      | CreateRealSessionBody
      | null;
    const includeResults = body?.includeResults === true;
    const allowDuplicateResults = body?.allowDuplicateResults === true;

    const { code } = await params;

    if (typeof code !== "string" || code.length === 0) {
      return sportingJson({ error: "Invalid request parameters" }, { status: 400 });
    }

    const invalidTargetLimitResponse = await checkInvalidTargetRateLimit(request, "api:sessions:code:create-real");

    if (invalidTargetLimitResponse) return invalidTargetLimitResponse;
    const sourceSession = await prisma.session.findUnique({
      where: { code },
      include: {
        sessionClubs: true,
        collaborationEvents: clubPlayBreakEvents,
        courts: {
          select: {
            id: true,
            courtNumber: true,
            label: true,
            isActive: true,
          },
          orderBy: { courtNumber: "asc" },
        },
        players: {
          include: {
            player: {
              select: {
                id: true,
                name: true,
                elo: true,
              },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
        matches: {
          select: {
            id: true,
            courtId: true,
            status: true,
            scoreSubmittedByUserId: true,
            scoreSubmittedByPlayerId: true,
            team1Player1Id: true,
            team1Player2Id: true,
            team2Player1Id: true,
            team2Player2Id: true,
            team1Score: true,
            team2Score: true,
            courtGroupType: true,
            poolASeatCount: true,
            poolBSeatCount: true,
            createdAt: true,
            completedAt: true,
          },
          orderBy: [{ completedAt: "asc" }, { createdAt: "asc" }],
        },
        club: {
          select: {
            isTutorial: true,
          },
        },
      },
    });

    if (!sourceSession) {
      return invalidTargetResponse(request, "api:sessions:code:create-real");
    }

    const hostClubContext = sourceSession.clubId
      ? await getAccountClubContext(prisma, {
          userId: session.user.id,
          clubId: sourceSession.clubId,
          isGlobalAdmin: !!session.user.isAdmin,
        })
      : null;

    if (!hostClubContext?.canAdmin) {
      return sportingJson({ error: "Admin only" }, { status: 403 });
    }

    if (!sourceSession.isTest) {
      return sportingJson(
        { error: "Only test tournaments can create a real tournament copy" },
        { status: 400 }
      );
    }

    if (sourceSession.club?.isTutorial) {
      return sportingJson(
        {
          error:
            "Tutorial playground tournaments cannot create real tournaments",
        },
        { status: 400 }
      );
    }

    if (sourceSession.players.length < 2) {
      return sportingJson(
        { error: "Need at least 2 players to create a real tournament" },
        { status: 400 }
      );
    }

    if (
      getEffectiveSessionType(sourceSession) === SessionType.RACE &&
      (!includeResults || sourceSession.status !== SessionStatus.COMPLETED)
    ) {
      return sportingJson({ error: RETIRED_LEVEL_MATCH_MESSAGE }, { status: 400 });
    }

    type SourceMatch = (typeof sourceSession.matches)[number];
    type ScoredSourceMatch = SourceMatch & {
      team1Score: number;
      team2Score: number;
    };

    const completedScoredMatches = sourceSession.matches
      .filter(
        (match): match is ScoredSourceMatch =>
          match.status === MatchStatus.COMPLETED &&
          typeof match.team1Score === "number" &&
          typeof match.team2Score === "number"
      )
      .sort((a, b) => {
        const aCompletedAt = a.completedAt ?? a.createdAt;
        const bCompletedAt = b.completedAt ?? b.createdAt;
        return (
          aCompletedAt.getTime() - bCompletedAt.getTime() ||
          a.createdAt.getTime() - b.createdAt.getTime()
        );
      });

    if (includeResults) {
      const invalidMatch = completedScoredMatches.find(
        (match) => !isValidMatchScore(match.team1Score, match.team2Score)
      );
      if (invalidMatch) {
        return sportingJson(
          {
            error:
              "Cannot copy results because the test tournament contains an invalid completed score.",
          },
          { status: 400 }
        );
      }

      const sourcePlayerIds = new Set(
        sourceSession.players.map((player) => player.playerId)
      );
      const sourceCourtIds = new Set(sourceSession.courts.map((court) => court.id));
      const orphanedMatch = completedScoredMatches.find((match) =>
        [
          match.team1Player1Id,
          match.team1Player2Id,
          match.team2Player1Id,
          match.team2Player2Id,
        ].some((playerId) => !sourcePlayerIds.has(playerId))
      );
      if (orphanedMatch) {
        return sportingJson(
          {
            error:
              "Cannot copy results because a completed match includes a player who is no longer in the test roster.",
          },
          { status: 400 }
        );
      }

      const missingCourtMatch = completedScoredMatches.find(
        (match) => !sourceCourtIds.has(match.courtId)
      );
      if (missingCourtMatch) {
        return sportingJson(
          {
            error:
              "Cannot copy results because a completed match references a court that is no longer in the test tournament.",
          },
          { status: 400 }
        );
      }

      if (!allowDuplicateResults) {
        const existingResultCopy = await prisma.session.findFirst({
          where: {
            sourceSessionId: sourceSession.id,
            isTest: false,
            matches: {
              some: {
                status: MatchStatus.COMPLETED,
              },
            },
          },
          select: {
            code: true,
          },
        });

        if (existingResultCopy) {
          return sportingJson(
            {
              error:
                "This test tournament already has a real copy with results. Use that tournament to avoid double-counting standings or ratings.",
              code: existingResultCopy.code,
            },
            { status: 409 }
          );
        }
      }
    }

    const createdAt = new Date();
    const nextSessionId = randomUUID();
    const createdSession = await admissionTransaction(prisma, async (tx) => {
      await assertSessionMutationActor(tx, { session: sourceSession, userId: session.user.id, isGlobalAdmin: !!session.user.isAdmin, hostOnly: true, adminOnly: true });
      if (includeResults) {
        await assertSessionProfileContextsUnambiguous(tx, sourceSession, undefined, { historical: true });
        if (!allowDuplicateResults && await tx.session.findFirst({ where: { sourceSessionId: sourceSession.id, isTest: false, matches: { some: { status: MatchStatus.COMPLETED } } }, select: { id: true } })) throw new IdentityConflictError("This test tournament already has a real copy with results. Use that tournament to avoid double-counting standings or ratings.");
      }
      const profileByPlayerId = new Map<string, { profileClubId: string | null; participantAccountId: string | null }>();
      const copiedAccountIds = new Set<string>();
      for (const player of sourceSession.players.filter(p => !p.isGuest)) {
        if (includeResults) {
          if (sourceSession.ratingPolicyVersion === 2 && !player.profileClubId) throw new IdentityConflictError("Source tournament has ambiguous club profile context; results cannot be copied.");
          profileByPlayerId.set(player.playerId, { profileClubId: player.profileClubId, participantAccountId: player.participantAccountId });
        } else {
          const pair = await resolveSessionProfilePair(tx, { userId: session.user.id, clubIds: [...new Set([...(sourceSession.clubId ? [sourceSession.clubId] : []), ...sourceSession.sessionClubs.filter(c => c.status === "ACCEPTED").map(c => c.clubId)])], playerId: player.playerId, profileClubId: player.profileClubId ?? player.representingClubId, isGlobalAdmin: !!session.user.isAdmin });
          if (pair.ownerUserId && copiedAccountIds.has(pair.ownerUserId)) throw new IdentityConflictError("This account appears more than once in the source tournament; select one club profile before copying.");
          if (pair.ownerUserId) copiedAccountIds.add(pair.ownerUserId);
          profileByPlayerId.set(player.playerId, { profileClubId: pair.profileClubId, participantAccountId: pair.ownerUserId });
        }
      }
      const courtIdBySourceCourtId = new Map(
        sourceSession.courts.map((court) => [court.id, randomUUID()])
      );
      const userIdBySourceUserId = new Map<string, string>();
      sourceSession.players
        .filter((player) => !player.isGuest)
        .forEach((player) => {
          userIdBySourceUserId.set(player.playerId, player.playerId);
        });

      const nextSession = await tx.session.create({
        data: {
          id: nextSessionId,
          code: nextSessionId,
          ratingPolicyVersion: includeResults ? sourceSession.ratingPolicyVersion : 2,
          collabFormat: sourceSession.collabFormat,
          sessionClubs: { create: sourceSession.sessionClubs.map(link => ({ clubId: link.clubId, role: link.role, status: link.status, requestedById: link.requestedById, reviewedById: link.reviewedById, reviewedAt: link.reviewedAt })) },

          clubId: sourceSession.clubId,
          name: sourceSession.name,
          type: sourceSession.type,
          mode: sourceSession.mode,
          scoringType: sourceSession.scoringType,
          matchmakingStyle: sourceSession.matchmakingStyle,
          balanceMetric: sourceSession.balanceMetric,
          pairingMode: sourceSession.pairingMode,
          status: includeResults ? sourceSession.status : SessionStatus.WAITING,
          isTest: false,
          sourceSessionId: sourceSession.id,
          autoQueueEnabled: sourceSession.autoQueueEnabled,
          poolsEnabled: sourceSession.poolsEnabled,
          poolAssignmentsInitialized: true,
          poolAName: DEFAULT_SESSION_POOL_A_NAME,
          poolBName: DEFAULT_SESSION_POOL_B_NAME,
          poolACourtAssignments: includeResults
            ? sourceSession.poolACourtAssignments
            : 0,
          poolBCourtAssignments: includeResults
            ? sourceSession.poolBCourtAssignments
            : 0,
          poolAMissedTurns: includeResults ? sourceSession.poolAMissedTurns : 0,
          poolBMissedTurns: includeResults ? sourceSession.poolBMissedTurns : 0,
          crossoverMissThreshold: sourceSession.crossoverMissThreshold,
          crossoverFrequency: sourceSession.crossoverFrequency,
          endedAt: includeResults ? sourceSession.endedAt : null,
          courts: {
            create: sourceSession.courts.filter(court => includeResults || court.isActive).map((court) => ({
              id: courtIdBySourceCourtId.get(court.id),
              courtNumber: court.courtNumber,
              label: court.label ?? null,
              isActive: court.isActive,
            })),
          },
        },
      });

      const guestPlayers = sourceSession.players.filter((player) => player.isGuest);
      if (guestPlayers.length > 0) {
        for (const guestPlayer of guestPlayers) {
          const guest = await tx.player.create({
            data: {
              name: guestPlayer.player.name,
              ownerUserId: null,
              elo: guestPlayer.player.elo,
              gender: guestPlayer.gender,
              partnerPreference: guestPlayer.partnerPreference,
              mixedSideOverride: guestPlayer.mixedSideOverride,
            },
            select: {
              id: true,
            },
          });
          userIdBySourceUserId.set(guestPlayer.playerId, guest.id);
        }
      }

      await tx.sessionPlayer.createMany({
        data: sourceSession.players.map((player) => ({
          sessionId: nextSession.id,
          playerId: userIdBySourceUserId.get(player.playerId) ?? player.playerId,
          isGuest: player.isGuest,
          representingClubId: player.representingClubId,
          profileClubId: player.isGuest ? null : profileByPlayerId.get(player.playerId)?.profileClubId,
          participantAccountId: player.isGuest ? null : profileByPlayerId.get(player.playerId)?.participantAccountId,
          gender: player.gender,
          partnerPreference: player.partnerPreference,
          mixedSideOverride: player.mixedSideOverride,
          pool: sourceSession.poolsEnabled ? player.pool : SessionPool.A,
          sessionPoints: 0,
          lastPartnerPlayerId: null,
          isPaused: includeResults ? player.isPaused : false,
          matchesPlayed: 0,
          matchmakingMatchesCredit: includeResults
            ? player.matchmakingMatchesCredit
            : 0,
          availableSince: includeResults ? player.availableSince : createdAt,
          lastPlayedAt: null,
          pausedAt: includeResults ? player.pausedAt : null,
          joinedAt: includeResults ? player.joinedAt : createdAt,
          ladderEntryAt: includeResults ? player.ladderEntryAt : createdAt,
          arrivalPriorityAt: includeResults ? player.arrivalPriorityAt : null,
          skipNextMatchAt: includeResults ? player.skipNextMatchAt : null,
          skipNextMatchRequestedById: includeResults
            ? player.skipNextMatchRequestedById
            : null,
          inactiveSeconds: includeResults ? player.inactiveSeconds : 0,
        })),
      });

      if (includeResults) {
        // A copy that continues the same results must also exclude missed finishes.
        for (const [sourceId, intervals] of clubPlayBreaksByPlayer(sourceSession.collaborationEvents)) {
          const playerId = userIdBySourceUserId.get(sourceId);
          if (!playerId) continue;
          for (const interval of intervals) {
            await collaborationEvent(tx, nextSession.id, session.user.id, CLUB_PLAY_BREAK, { playerId, ...interval });
          }
        }
        for (const sourceMatch of completedScoredMatches) {
          const mappedCourtId = courtIdBySourceCourtId.get(sourceMatch.courtId);
          const mappedTeam1User1Id = userIdBySourceUserId.get(
            sourceMatch.team1Player1Id
          );
          const mappedTeam1User2Id = userIdBySourceUserId.get(
            sourceMatch.team1Player2Id
          );
          const mappedTeam2User1Id = userIdBySourceUserId.get(
            sourceMatch.team2Player1Id
          );
          const mappedTeam2User2Id = userIdBySourceUserId.get(
            sourceMatch.team2Player2Id
          );

          if (
            !mappedCourtId ||
            !mappedTeam1User1Id ||
            !mappedTeam1User2Id ||
            !mappedTeam2User1Id ||
            !mappedTeam2User2Id
          ) {
            throw new Error("RESULT_COPY_MAPPING_FAILED");
          }

          const copiedMatch = await tx.match.create({
            data: {
              id: randomUUID(),
              sessionId: nextSession.id,
              courtId: mappedCourtId,
              status: MatchStatus.IN_PROGRESS,
              team1Player1Id: mappedTeam1User1Id,
              team1Player2Id: mappedTeam1User2Id,
              team2Player1Id: mappedTeam2User1Id,
              team2Player2Id: mappedTeam2User2Id,
              courtGroupType: sourceMatch.courtGroupType,
              poolASeatCount: sourceMatch.poolASeatCount,
              poolBSeatCount: sourceMatch.poolBSeatCount,
              createdAt: sourceMatch.createdAt,
            },
            include: {
              team1Player1: { select: { id: true, name: true, elo: true } },
              team1Player2: { select: { id: true, name: true, elo: true } },
              team2Player1: { select: { id: true, name: true, elo: true } },
              team2Player2: { select: { id: true, name: true, elo: true } },
            },
          });

          const copiedFinalizableMatch: FinalizableMatch = {
            ...copiedMatch,
            session: {
              clubId: nextSession.clubId,
              type: nextSession.type,
              balanceMetric: nextSession.balanceMetric,
              ratingPolicyVersion: nextSession.ratingPolicyVersion,
              isTest: false,
            },
          };

          const scoreSubmittedByPlayerId =
            sourceMatch.scoreSubmittedByPlayerId === null
              ? undefined
              : userIdBySourceUserId.get(sourceMatch.scoreSubmittedByPlayerId) ??
                sourceMatch.scoreSubmittedByPlayerId;

          await finalizeMatchResultInTransaction(tx, {
            match: copiedFinalizableMatch,
            expectedStatus: MatchStatus.IN_PROGRESS,
            finalTeam1Score: sourceMatch.team1Score,
            finalTeam2Score: sourceMatch.team2Score,
            scoreSubmittedByUserId:
              sourceMatch.scoreSubmittedByUserId ?? undefined,
            scoreSubmittedByPlayerId,
            completedAt: sourceMatch.completedAt ?? sourceMatch.createdAt,
          });
        }
      }

      return tx.session.findUnique({
        where: { id: nextSession.id },
        include: {
          courts: { where: { isActive: true } },
          players: {
            include: {
              player: {
                select: {
                  id: true,
                  name: true,
                  elo: true,
                  gender: true,
                  partnerPreference: true,
                  mixedSideOverride: true,
                },
              },
            },
          },
        },
      });
    });

    if (!createdSession) {
      logError(
        "Create real tournament returned no tournament",
        new Error(
          "Tournament transaction completed without a created tournament"
        )
      );
      return safeErrorResponse();
    }

    const legacyPlayers =
      createdSession.ratingPolicyVersion === 2 ? createdSession.players :
      createdSession.clubId && createdSession.players.length > 0
        ? withClubElo(
            createdSession.players,
            await getClubEloByUserId(
              createdSession.clubId,
              createdSession.players.map((player) => player.playerId)
            )
          )
        : createdSession.players;

    const players = await withSessionProfileRatings(prisma, createdSession, legacyPlayers, { displayGuestRatings: true });

    return sportingJson({
      ...createdSession,
      players,
    });
  } catch (error) {
    if (error instanceof IdentityConflictError || error instanceof ClubAdmissionError) return sportingJson({ error: error.message }, { status: 409 });
    logError("Create real session from test error", error);
    return safeErrorResponse();
  }
}
