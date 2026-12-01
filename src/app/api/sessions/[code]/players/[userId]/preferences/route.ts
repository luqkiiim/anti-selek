import { assertScopedSessionMutation } from "../../collaborationPermissions";
import { IdentityConflictError } from "@/lib/playerIdentity";
import { admissionTransaction, ClubAdmissionError } from "@/lib/clubAdmissions";
import { sportingJson } from "@/lib/sportingResponse";
import { auth } from "@/lib/auth";
import {
  isValidMixedSide,
  isValidPartnerPreference,
  isValidPlayerGender,
  resolveMixedSideState,
} from "@/lib/mixedSide";
import { isValidSessionPool } from "@/lib/sessionPools";
import { prisma } from "@/lib/prisma";
import { markTypedQueuesForRefresh } from "@/lib/queuedMatchInvalidation";
import {
  getPlayerClubBadges,
  getSessionOperatorMembership,
} from "@/lib/sessionCollab";
import {
  getAcceptedInterclubClubIds,
  isInterclubSession,
} from "@/lib/sessionCollabFormat";
import { getSessionModeLabel } from "@/lib/sessionModeLabels";
import { PlayerGender, SessionMode, SessionPool, SessionStatus } from "@/types/enums";
import { logError, safeErrorResponse } from "@/lib/errors";
import { rateLimit, checkInvalidTargetRateLimit, invalidTargetResponse } from "@/lib/rateLimit";
import { hasQueuedMatchUser } from "@/lib/sessionQueue";
import { tryRebuildAutomaticQueuedMatchForSessionId } from "../../../queue-match/shared";

export const dynamic = "force-dynamic";

const mixedModeLabel = getSessionModeLabel(SessionMode.MIXICANO);

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ code: string; userId: string }> }
) {
  try {
    const rateLimitResponse = await rateLimit(request, "api:sessions:code:players:playerId:preferences:patch", { limit: 15, windowMs: 60_000 });
    if (rateLimitResponse) return rateLimitResponse;

    const session = await auth();
    if (!session?.user?.id) {
      return sportingJson({ error: "Not authenticated" }, { status: 401 });
    }

    const { code, userId: playerId } = await params;

    if (typeof code !== "string" || code.length === 0 || typeof playerId !== "string" || playerId.length === 0) {
      return sportingJson({ error: "Invalid request parameters" }, { status: 400 });
    }

    const invalidTargetLimitResponse = await checkInvalidTargetRateLimit(request, "api:sessions:code:players:playerId:preferences");

    if (invalidTargetLimitResponse) return invalidTargetLimitResponse;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return sportingJson({ error: "Invalid request body" }, { status: 400 });
    }

    const {
      gender,
      partnerPreference,
      mixedSideOverride,
      pool,
      representingClubId,
    } = body as {
      gender?: unknown;
      partnerPreference?: unknown;
      mixedSideOverride?: unknown;
      pool?: unknown;
      representingClubId?: unknown;
    };
    const hasRepresentingClubInput = Object.prototype.hasOwnProperty.call(
      body,
      "representingClubId"
    );

    if (gender !== undefined && !isValidPlayerGender(gender)) {
      return sportingJson({ error: "Invalid gender" }, { status: 400 });
    }
    if (
      partnerPreference !== undefined &&
      !isValidPartnerPreference(partnerPreference)
    ) {
      return sportingJson({ error: "Invalid partner preference" }, { status: 400 });
    }
    if (
      mixedSideOverride !== undefined &&
      mixedSideOverride !== null &&
      !isValidMixedSide(mixedSideOverride)
    ) {
      return sportingJson({ error: "Invalid mixed side override" }, { status: 400 });
    }
    if (pool !== undefined && !isValidSessionPool(pool)) {
      return sportingJson({ error: "Invalid pool" }, { status: 400 });
    }
    if (
      hasRepresentingClubInput &&
      representingClubId !== null &&
      typeof representingClubId !== "string"
    ) {
      return sportingJson(
        { error: "Invalid representing club" },
        { status: 400 }
      );
    }

    const sessionData = await prisma.session.findUnique({
      where: { code },
      select: {
        id: true,
        clubId: true,
        collabFormat: true,
        ratingPolicyVersion: true,
        mode: true,
        status: true,
        poolsEnabled: true,
        sessionClubs: true,
        queuedMatch: {
          select: {
            id: true,
            createdAt: true,
            isAutomatic: true,
            team1Player1Id: true,
            team1Player2Id: true,
            team2Player1Id: true,
            team2Player2Id: true,
          },
        },
        courts: {
          select: {
            currentMatch: {
              select: {
                team1Player1Id: true,
                team1Player2Id: true,
                team2Player1Id: true,
                team2Player2Id: true,
              },
            },
          },
        },
        _count: { select: { matches: true } },
      },
    });
    if (!sessionData) {
      return invalidTargetResponse(request, "api:sessions:code:players:playerId:preferences");
    }
    if (sessionData.status === SessionStatus.COMPLETED) {
      return sportingJson(
        { error: "Tournament already completed" },
        { status: 400 }
      );
    }

    const operatorMembership = await getSessionOperatorMembership(prisma, {
      session: sessionData,
      userId: session.user.id,
      acceptedOnly: true,
    });

    if (!session.user.isAdmin && !operatorMembership) {
      return sportingJson({ error: "Only admins or staff can update preferences" }, { status: 403 });
    }

    const existing = await prisma.sessionPlayer.findUnique({
      where: {
        sessionId_playerId: {
          sessionId: sessionData.id,
          playerId,
        },
      },
      select: {
        gender: true,
        partnerPreference: true,
        mixedSideOverride: true,
        pool: true,
        pendingPool: true,
        representingClubId: true,
        profileClubId: true,
        isGuest: true,
      },
    });
    if (!existing) {
      return invalidTargetResponse(request, "api:sessions:code:players:playerId:preferences");
    }

    const hasPoolInput = isValidSessionPool(pool);

    const nextGender =
      typeof gender === "string"
        ? (gender as PlayerGender)
        : (existing.gender as PlayerGender | undefined) ?? PlayerGender.UNSPECIFIED;

    if (
      sessionData.mode === SessionMode.MIXICANO &&
      ![PlayerGender.MALE, PlayerGender.FEMALE].includes(nextGender)
    ) {
      return sportingJson(
        { error: `${mixedModeLabel} requires MALE/FEMALE gender for all players` },
        { status: 400 }
      );
    }
    let nextRepresentingClubId: string | null | undefined;

    if (hasRepresentingClubInput) {
      if (!isInterclubSession(sessionData)) {
        if (representingClubId !== null && representingClubId !== "") {
          return sportingJson(
            {
              error:
                "Representing club only applies to club vs club tournaments",
            },
            { status: 400 }
          );
        }

        nextRepresentingClubId = null;
      } else {
        const requestedRepresentingClubId =
          representingClubId === "" || representingClubId === null
            ? null
            : (representingClubId as string);
        const locked =
          sessionData._count.matches > 0 || Boolean(sessionData.queuedMatch);

        if (
          locked &&
          requestedRepresentingClubId !== existing.representingClubId
        ) {
          return sportingJson(
            {
              error:
                "Club side assignments are locked after the first club vs club match is created.",
            },
            { status: 409 }
          );
        }

        if (requestedRepresentingClubId === null) {
          nextRepresentingClubId = null;
        } else {
          const acceptedClubIds = getAcceptedInterclubClubIds(sessionData);
          const validClubIds = new Set(acceptedClubIds);

          if (!validClubIds.has(requestedRepresentingClubId)) {
            return sportingJson(
              { error: "Player must represent one of the two clubs" },
              { status: 400 }
            );
          }

          if (!existing.isGuest) {
            const clubBadges = await getPlayerClubBadges(
              prisma,
              acceptedClubIds,
              [playerId]
            );
            const eligibleClubIds = new Set(
              (clubBadges.get(playerId) ?? []).map((badge) => badge.id)
            );

            if (!eligibleClubIds.has(requestedRepresentingClubId)) {
              return sportingJson(
                { error: "Player can only represent a club they belong to" },
                { status: 400 }
              );
            }
          }

          nextRepresentingClubId = requestedRepresentingClubId;
        }
      }
    }

    const mutation = await admissionTransaction(prisma, async (tx) => {
      const [freshSession, freshPlayer] = await Promise.all([
        tx.session.findUnique({
          where: { id: sessionData.id },
          select: {
            status: true,
            poolsEnabled: true,
            queuedMatch: {
              select: {
                id: true,
                createdAt: true,
                isAutomatic: true,
                requestedMatchType: true,
                team1Player1Id: true,
                team1Player2Id: true,
                team2Player1Id: true,
                team2Player2Id: true,
              },
            },
            courts: {
              select: {
                currentMatch: {
                  select: {
                    team1Player1Id: true,
                    team1Player2Id: true,
                    team2Player1Id: true,
                    team2Player2Id: true,
                  },
                },
              },
            },
          },
        }),
        tx.sessionPlayer.findUnique({
          where: {
            sessionId_playerId: {
              sessionId: sessionData.id,
              playerId,
            },
          },
          select: { pool: true, pendingPool: true, gender: true, mixedSideOverride: true, partnerPreference: true },
        }),
      ]);

      if (!freshSession || !freshPlayer) {
        return { kind: "missing" } as const;
      }
      if (freshSession.status === SessionStatus.COMPLETED) {
        return { kind: "completed" } as const;
      }

      await assertScopedSessionMutation(tx, { session: sessionData, userId: session.user.id, isGlobalAdmin: !!session.user.isAdmin, playerId });

      // Resolve from the reserved writer's snapshot so a group-only save cannot
      // restore pairing values read before a concurrent club preference update.
      const resolvedMixedState = resolveMixedSideState({
        gender: (typeof gender === "string" ? gender : freshPlayer.gender) as PlayerGender,
        mixedSideOverride:
          isValidMixedSide(mixedSideOverride) || mixedSideOverride === null
            ? mixedSideOverride
            : partnerPreference !== undefined || gender !== undefined ? null : freshPlayer.mixedSideOverride,
        partnerPreference:
          mixedSideOverride !== undefined ? undefined
            : isValidPartnerPreference(partnerPreference) ? partnerPreference
              : gender !== undefined ? undefined : freshPlayer.partnerPreference,
      });

      const changesCurrentPool =
        freshSession.poolsEnabled &&
        hasPoolInput &&
        pool !== freshPlayer.pool;
      const changesGroupState =
        freshSession.poolsEnabled &&
        hasPoolInput &&
        (changesCurrentPool || freshPlayer.pendingPool !== null);

      if (changesGroupState) {
        const isPlaying = freshSession.courts.some((court) => {
          const match = court.currentMatch;
          return (
            !!match &&
            [
              match.team1Player1Id,
              match.team1Player2Id,
              match.team2Player1Id,
              match.team2Player2Id,
            ].includes(playerId)
          );
        });
        if (isPlaying) {
          return { kind: "live-match-conflict" } as const;
        }
        if (
          freshSession.queuedMatch &&
          !freshSession.queuedMatch.isAutomatic &&
          hasQueuedMatchUser(freshSession.queuedMatch, playerId)
        ) {
          return { kind: "manual-queue-conflict" } as const;
        }
      }

      if (hasRepresentingClubInput && nextRepresentingClubId !== existing.representingClubId) {
        throw new IdentityConflictError("Remove this player and join again to choose another club profile before any match is recorded.");
      }

      const updated = await tx.sessionPlayer.update({
        where: {
          sessionId_playerId: {
            sessionId: sessionData.id,
            playerId,
          },
        },
        data: {
          gender: typeof gender === "string" ? gender : undefined,
          partnerPreference: resolvedMixedState.partnerPreference,
          mixedSideOverride: resolvedMixedState.mixedSideOverride,
          pool: freshSession.poolsEnabled
            ? hasPoolInput
              ? pool
              : undefined
            : SessionPool.A,
          pendingPool:
            freshSession.poolsEnabled && hasPoolInput ? null : undefined,
          representingClubId: hasRepresentingClubInput
            ? nextRepresentingClubId ?? null
            : undefined,
        },
        include: {
          player: { select: { id: true, name: true } },
        },
      });

      let automaticQueueInvalidated = false;
      const changesPairing =
        (gender !== undefined || mixedSideOverride !== undefined || partnerPreference !== undefined) &&
        ((typeof gender === "string" && gender !== freshPlayer.gender) ||
          resolvedMixedState.mixedSideOverride !== freshPlayer.mixedSideOverride ||
          resolvedMixedState.partnerPreference !== freshPlayer.partnerPreference);
      if ((changesCurrentPool || changesPairing) && freshSession.queuedMatch?.isAutomatic && hasQueuedMatchUser(freshSession.queuedMatch, playerId)) {
        const where = { id: freshSession.queuedMatch.id, sessionId: sessionData.id, isAutomatic: true };
        const invalidated = freshSession.queuedMatch.requestedMatchType
          ? await markTypedQueuesForRefresh(tx, where)
          : await tx.queuedMatch.deleteMany({ where });
        automaticQueueInvalidated = invalidated.count > 0;
      }

      return {
        kind: "updated",
        updated,
        automaticQueueInvalidated,
      } as const;
    });

    if (mutation.kind === "missing") {
      return invalidTargetResponse(
        request,
        "api:sessions:code:players:playerId:preferences"
      );
    }
    if (mutation.kind === "completed") {
      return sportingJson(
        { error: "Tournament already completed" },
        { status: 400 }
      );
    }
    if (mutation.kind === "live-match-conflict") {
      return sportingJson(
        { error: "Player group cannot be changed during a live match" },
        { status: 409 }
      );
    }
    if (mutation.kind === "manual-queue-conflict") {
      return sportingJson(
        { error: "Player group cannot be changed while manually queued" },
        { status: 409 }
      );
    }

    const {
      needsMoreRest: legacyMoreRestValue,
      ...updated
    } = mutation.updated;
    void legacyMoreRestValue;
    let queuedMatch: unknown = undefined;
    if (mutation.automaticQueueInvalidated) {
      queuedMatch = await tryRebuildAutomaticQueuedMatchForSessionId(
        sessionData.id
      );
    }

    return sportingJson({
      ...updated,
      ...(queuedMatch !== undefined ? { queuedMatch } : {}),
    });
  } catch (error) {
    if (error instanceof IdentityConflictError || error instanceof ClubAdmissionError) return sportingJson({ error: error.message }, { status: 409 });
    logError("Update session preference error", error);
    return safeErrorResponse();
  }
}
