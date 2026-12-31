import { rememberCosts, requireHost } from "@/lib/sessionFeesServer";
import { admissionTransaction } from "@/lib/clubAdmissions";
import { resolveSessionProfilePair, withSessionProfileRatings } from "@/lib/sessionProfileIdentity";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { getClubEloByUserId, withClubElo } from "@/lib/clubElo";
import { isClubOperatorRole } from "@/lib/clubRoles";
import { getOwnedClubPlayer } from "@/lib/playerIdentity";
import { getOfflineIdentityInfoByUserId } from "@/lib/offlineIdentities";
import { sessionDetailsData } from "@/lib/sessionDetails";
import {
  getPlayerClubBadges,
  withPlayerClubBadges,
} from "@/lib/sessionCollab";
import { resolveMixedSideState } from "@/lib/mixedSide";
import {
  PlayerGender,
  SessionCollabFormat,
  SessionMode,
  SessionPool,
  SessionStatus,
  SessionClubRole,
  SessionClubStatus,
} from "@/types/enums";
import {
  mixedModeLabel,
  type ParsedCreateSessionRequest,
  SessionRouteError,
} from "./sessionRouteShared";

function buildMemberSessionConfigs({
  uniquePlayerIds,
  selectedUsers,
  playerConfigMap,
  mode,
  collabFormat,
  interclubClubIds,
  clubBadgesByUserId,
}: {
  uniquePlayerIds: string[];
  selectedUsers: Array<{
    id: string;
    name: string;
    gender: string;
    preferredPool: string;
  }>;
  playerConfigMap: ParsedCreateSessionRequest["playerConfigMap"];
  mode: SessionMode;
  collabFormat: SessionCollabFormat;
  interclubClubIds: string[];
  clubBadgesByUserId: Map<string, Array<{ id: string; name: string; elo: number }>>;
}) {
  const selectedUserById = new Map(selectedUsers.map((user) => [user.id, user]));
  const interclubClubIdSet = new Set(interclubClubIds);

  return uniquePlayerIds.map((playerId) => {
    const selectedUser = selectedUserById.get(playerId);
    const override = playerConfigMap.get(playerId);
    const rawGender =
      override?.gender ?? (selectedUser?.gender as PlayerGender | undefined);
    const sessionGender =
      mode === SessionMode.MIXICANO
        ? [PlayerGender.MALE, PlayerGender.FEMALE].includes(
            rawGender as PlayerGender
          )
          ? (rawGender as PlayerGender)
          : PlayerGender.UNSPECIFIED
        : [PlayerGender.MALE, PlayerGender.FEMALE, PlayerGender.UNSPECIFIED].includes(
              rawGender as PlayerGender
            )
          ? (rawGender as PlayerGender)
          : PlayerGender.UNSPECIFIED;
    const resolvedMixedState = resolveMixedSideState({
      gender: sessionGender,
      mixedSideOverride:
        override?.mixedSideOverride !== undefined
          ? override.mixedSideOverride
          : null,
      partnerPreference: override?.partnerPreference,
    });
    const availableRepresentingClubIds = (clubBadgesByUserId.get(playerId) ?? [])
      .map((badge) => badge.id)
      .filter((clubId) => interclubClubIdSet.has(clubId));
    let representingClubId: string | null = null;
    if (collabFormat === SessionCollabFormat.INTERCLUB) {
      if (override?.representingClubId === null) {
        representingClubId = null;
      } else if (typeof override?.representingClubId === "string") {
        if (!availableRepresentingClubIds.includes(override.representingClubId)) {
          throw new SessionRouteError(
            "Selected player cannot represent that club",
            400
          );
        }
        representingClubId = override.representingClubId;
      } else if (availableRepresentingClubIds.length === 1) {
        representingClubId = availableRepresentingClubIds[0];
      }
    }

    return {
      playerId,
      representingClubId,
      isGuest: false,
      gender: sessionGender,
      partnerPreference: resolvedMixedState.partnerPreference,
      mixedSideOverride: resolvedMixedState.mixedSideOverride,
      pool:
        override?.pool ??
        (selectedUser?.preferredPool === SessionPool.A
          ? SessionPool.A
          : SessionPool.B),
      sessionPoints: 0,
    };
  });
}

function getGuestRepresentingClubId(
  guest: ParsedCreateSessionRequest["normalizedGuests"][number],
  interclubClubIds: string[]
) {
  if (
    typeof guest.representingClubId === "string" &&
    interclubClubIds.includes(guest.representingClubId)
  ) {
    return guest.representingClubId;
  }

  throw new SessionRouteError(
    "Guests in club vs club tournaments must represent a club",
    400
  );
}

export async function createSessionForUser({
  requesterId,
  requesterIsAdmin,
  input,
}: {
  requesterId: string;
  requesterIsAdmin: boolean;
  input: ParsedCreateSessionRequest;
}) {
  const requesterMembership = await prisma.clubAccess.findUnique({
    where: {
      clubId_userId: {
        clubId: input.clubId,
        userId: requesterId,
      },
    },
    include: {
      club: {
        select: { isTutorial: true, tutorialOwnerId: true },
      },
    },
  });

  if (requesterMembership?.status !== "ACTIVE" && !requesterIsAdmin) {
    throw new SessionRouteError("Not a club member", 403);
  }
  if (
    !requesterIsAdmin &&
    !isClubOperatorRole(requesterMembership?.role)
  ) {
    throw new SessionRouteError(
      "Only club admins or staff can create tournaments",
      403
    );
  }
  const hostClub =
    requesterMembership?.club ??
    (await prisma.club.findUnique({
      where: { id: input.clubId },
      select: { isTutorial: true, tutorialOwnerId: true },
    }));
  if (hostClub?.isTutorial && hostClub.tutorialOwnerId !== requesterId) {
    throw new SessionRouteError("Tutorial playground not found", 404);
  }
  if (hostClub?.isTutorial && input.partnerClubId) {
    throw new SessionRouteError(
      "Tutorial playground tournaments cannot invite partner clubs",
      400
    );
  }

  const involvedClubIds = input.partnerClubId
    ? [input.clubId, input.partnerClubId]
    : [input.clubId];
  const interclubClubIds =
    input.collabFormat === SessionCollabFormat.INTERCLUB && input.partnerClubId
      ? [input.clubId, input.partnerClubId]
      : [];
  if (input.partnerClubId) {
    const partnerClub = await prisma.club.findUnique({
      where: { id: input.partnerClubId },
      select: { id: true, isTutorial: true },
    });

    if (!partnerClub) {
      throw new SessionRouteError("Partner club not found", 404);
    }
    if (partnerClub.isTutorial) {
      throw new SessionRouteError(
        "Tutorial playgrounds cannot be used for collab tournaments",
        400
      );
    }
  }

  const memberRows = await prisma.clubMember.findMany({
    where: {
      clubId: { in: input.collaborationVersion === 2 ? [input.clubId] : involvedClubIds },
      retiredByAdmissionEventId: null,
    },
    select: {
      clubId: true,
      playerId: true,
      preferredPool: true,
    },
  });
  const requesterClubPlayer = await getOwnedClubPlayer(prisma, {
    userId: requesterId,
    clubId: input.clubId,
  });
  const memberSet = new Set(memberRows.map((member) => member.playerId));
  const preferredPoolByUserId = new Map<string, SessionPool>();
  for (const member of memberRows) {
    if (
      member.clubId === input.clubId ||
      !preferredPoolByUserId.has(member.playerId)
    ) {
      preferredPoolByUserId.set(
        member.playerId,
        member.preferredPool === SessionPool.A
          ? SessionPool.A
          : SessionPool.B
      );
    }
  }
  if (input.collaborationVersion === 2) {
    const hostPlayerIds = new Set(memberRows.filter(m => m.clubId === input.clubId).map(m => m.playerId));
    if (input.requestedPlayerIds.some(id => !hostPlayerIds.has(id)) || [...input.playerConfigMap.values()].some(c => (c.profileClubId && c.profileClubId !== input.clubId) || (c.representingClubId && c.representingClubId !== input.clubId)) || input.normalizedGuests.some(g => g.representingClubId && g.representingClubId !== input.clubId)) throw new SessionRouteError("Each club adds its own players after accepting the invitation", 403);
    for (const id of input.requestedPlayerIds) input.playerConfigMap.set(id, { ...input.playerConfigMap.get(id), profileClubId: input.clubId, representingClubId: input.clubId });
    for (const guest of input.normalizedGuests) guest.representingClubId = input.clubId;
  }
  const uniquePlayerIds = Array.from(new Set(input.requestedPlayerIds)).filter(
    (id) => memberSet.has(id)
  );
  const offlineIdentityInfoByUserId = await getOfflineIdentityInfoByUserId(
    prisma,
    uniquePlayerIds
  );
  const selectedOfflineIdentityIds = uniquePlayerIds
    .map((playerId) => offlineIdentityInfoByUserId.get(playerId)?.offlineIdentityId)
    .filter((id): id is string => typeof id === "string");
  if (new Set(selectedOfflineIdentityIds).size !== selectedOfflineIdentityIds.length) {
    throw new SessionRouteError(
      "A linked offline player was selected more than once",
      400
    );
  }

  if (input.collaborationVersion !== 2 && uniquePlayerIds.length + input.normalizedGuests.length < 2) {
    throw new SessionRouteError(
      "At least 2 total players (members and/or guests) are required to create a tournament",
      400
    );
  }

  const selectedUsers = await prisma.player.findMany({
    where: { id: { in: uniquePlayerIds } },
    select: {
      id: true,
      name: true,
      gender: true,
    },
  });
  const selectedUsersWithPools = selectedUsers.map((user) => ({
    ...user,
    preferredPool:
      preferredPoolByUserId.get(user.id) ?? SessionPool.B,
  }));
  const clubBadgesByUserId =
    input.collabFormat === SessionCollabFormat.INTERCLUB &&
    interclubClubIds.length === 2 &&
    uniquePlayerIds.length > 0
      ? await getPlayerClubBadges(prisma, interclubClubIds, uniquePlayerIds)
      : new Map<string, Array<{ id: string; name: string; elo: number }>>();
  const memberSessionConfigs = buildMemberSessionConfigs({
    uniquePlayerIds,
    selectedUsers: selectedUsersWithPools,
    playerConfigMap: input.playerConfigMap,
    mode: input.mode,
    collabFormat: input.collabFormat,
    interclubClubIds,
    clubBadgesByUserId,
  });

  if (input.poolsEnabled && input.collaborationVersion !== 2) {
    const allPools = [
      ...memberSessionConfigs.map((player) => player.pool),
      ...input.normalizedGuests.map((guest) => guest.pool),
    ];
    const competitiveCount = allPools.filter(
      (pool) => pool === SessionPool.A
    ).length;
    const socialCount = allPools.filter(
      (pool) => pool === SessionPool.B
    ).length;
    if (competitiveCount < 2 || socialCount < 2) {
      throw new SessionRouteError(
        "Player groups require at least 2 Competitive and 2 Social players",
        400
      );
    }
  }

  if (input.mode === SessionMode.MIXICANO) {
    const invalidMember = memberSessionConfigs.find(
      (player) =>
        ![PlayerGender.MALE, PlayerGender.FEMALE].includes(player.gender)
    );
    if (invalidMember) {
      const playerName =
        selectedUsers.find((user) => user.id === invalidMember.playerId)?.name ??
        "a selected player";
      throw new SessionRouteError(
        `${mixedModeLabel} requires player gender for ${playerName}`,
        400
      );
    }

    const invalidGuest = input.normalizedGuests.find(
      (guest) => ![PlayerGender.MALE, PlayerGender.FEMALE].includes(guest.gender)
    );
    if (invalidGuest) {
      throw new SessionRouteError(
        `${mixedModeLabel} requires guest gender for ${invalidGuest.name}`,
        400
      );
    }
  }

  const sessionId = randomUUID();
  const newSession = await admissionTransaction(prisma, async (tx) => {
    if (input.collaborationVersion === 2 && !requesterIsAdmin) {
      const currentAccess = await tx.clubAccess.findUnique({ where: { clubId_userId: { clubId: input.clubId, userId: requesterId } } });
      if (currentAccess?.status !== "ACTIVE" || !isClubOperatorRole(currentAccess.role)) throw new SessionRouteError("Club access changed. Refresh before creating a session.", 403);
    }
    const profileConfigs = [];
    const accountIds = new Set<string>();
    for (const config of memberSessionConfigs) {
      const override = input.playerConfigMap.get(config.playerId);
      const pair = await resolveSessionProfilePair(tx, { userId: requesterId, clubIds: involvedClubIds, playerId: config.playerId, profileClubId: override?.profileClubId ?? config.representingClubId, isGlobalAdmin: requesterIsAdmin });
      if (pair.ownerUserId && accountIds.has(pair.ownerUserId)) throw new SessionRouteError("An account can participate only once in this tournament", 409);
      if (pair.ownerUserId) accountIds.add(pair.ownerUserId);
      const pairing = override?.mixedSideOverride !== undefined || override?.partnerPreference !== undefined || override?.gender !== undefined
        ? { mixedSideOverride: config.mixedSideOverride, partnerPreference: config.partnerPreference }
        : resolveMixedSideState({ gender: config.gender, mixedSideOverride: pair.mixedSideOverride });
      profileConfigs.push({ ...config, ...pairing, representingClubId: input.collaborationVersion === 2 ? input.clubId : config.representingClubId, profileClubId: pair.profileClubId, participantAccountId: pair.ownerUserId });
    }
    const createdSession = await tx.session.create({
      data: {
        id: sessionId,
        code: sessionId,
        clubId: input.clubId,
        name: input.name,
        ...(input.details ? sessionDetailsData(input.details) : {}),
        type: input.type,
        mode: input.mode,
        collabFormat: input.collabFormat,
        collaborationVersion: input.collaborationVersion,
        schedulingMode: input.schedulingMode,
        scoringFormat: input.scoringFormat,
        ratingMode: input.ratingMode,
        scoringType: input.scoringType,
        matchmakingStyle: input.matchmakingStyle,
        balanceMetric: input.balanceMetric,
        pairingMode: input.pairingMode,
        status: SessionStatus.WAITING,
        // Guided practice stays isolated; ordinary clubs cannot create legacy test sessions.
        isTest: Boolean(hostClub?.isTutorial),
        ratingPolicyVersion: 2,
        autoQueueEnabled: input.autoQueueEnabled,
        respectPlayerRest: input.respectPlayerRest,
        poolsEnabled: input.poolsEnabled,
        poolAssignmentsInitialized: true,
        poolAName: "Competitive",
        poolBName: "Social",
        crossoverMissThreshold: input.crossoverMissThreshold,
        crossoverFrequency: input.crossoverFrequency,
        courts: {
          create: Array.from({ length: input.courtCount }, (_, index) => ({
            courtNumber: index + 1,
            label: input.details?.courtLabels?.find(court => court.courtNumber === index + 1)?.label ?? null,
            bookingStartAt: input.details?.courtBookings.find(court => court.courtNumber === index + 1)?.startsAt ?? null,
            bookingEndAt: input.details?.courtBookings.find(court => court.courtNumber === index + 1)?.endsAt ?? null,
          })),
        },
        sessionClubs: {
          create: [
            {
              clubId: input.clubId,
              role: SessionClubRole.HOST,
              status: SessionClubStatus.ACCEPTED,
              requestedById: requesterId,
              reviewedById: requesterId,
              creditedHostPlayerId: requesterClubPlayer?.playerId ?? null,
              reviewedAt: new Date(),
            },
            ...(input.partnerClubId
              ? [
                  {
                    clubId: input.partnerClubId,
                    role: SessionClubRole.PARTNER,
                    status: SessionClubStatus.PENDING,
                    requestedById: requesterId,
                  },
                ]
              : []),
          ],
        },

      },
    });

    await tx.sessionPlayer.createMany({ data: profileConfigs.map(config => ({ ...config, sessionId: createdSession.id })) });

    if (input.normalizedGuests.length > 0) {
      const createdGuests = await Promise.all(
        input.normalizedGuests.map((guest) =>
          tx.player.create({
            data: {
              name: guest.name,
              ownerUserId: null,
              elo: guest.initialElo,
              gender: guest.gender,
              partnerPreference: guest.partnerPreference,
              mixedSideOverride: guest.mixedSideOverride,
            },
            select: {
              id: true,
              gender: true,
              partnerPreference: true,
              mixedSideOverride: true,
            },
          })
        )
      );

      await tx.sessionPlayer.createMany({
        data: createdGuests.map((guest, index) => ({
          sessionId: createdSession.id,
          playerId: guest.id,
          representingClubId:
            input.collaborationVersion === 2 ? input.clubId : input.collabFormat === SessionCollabFormat.INTERCLUB
              ? getGuestRepresentingClubId(
                  input.normalizedGuests[index],
                  interclubClubIds
                )
              : null,
          isGuest: true,
          gender: guest.gender,
          partnerPreference:
            guest.partnerPreference ??
            input.normalizedGuests[index].partnerPreference,
          mixedSideOverride:
            guest.mixedSideOverride ??
            input.normalizedGuests[index].mixedSideOverride,
          pool: input.poolsEnabled
            ? input.normalizedGuests[index].pool
            : SessionPool.A,
          sessionPoints: 0,
          joinedAt: new Date(),
          availableSince: new Date(),
        })),
      });
    }

    if (input.fees) {
      await requireHost(tx, requesterId, input.clubId);
      await tx.sessionFees.create({
        data: {
          sessionId: createdSession.id,
          billJson: JSON.stringify({ costs: input.fees, players: [], hostId: null, finalised: false }),
        },
      });
      await rememberCosts(tx, requesterId, input.fees);
    }

    return tx.session.findUnique({
      where: { id: createdSession.id },
      include: {
        sessionClubs: {
          include: {
            club: { select: { id: true, name: true } },
          },
        },
        courts: true,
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

  if (!newSession) {
    throw new SessionRouteError("Failed to load created tournament", 500);
  }

  const playerIds = newSession.players.map((player) => player.playerId);
  const legacyPlayers =
      newSession.ratingPolicyVersion === 2 ? newSession.players :
    input.partnerClubId && newSession.players.length > 0
      ? withPlayerClubBadges(
          newSession.players,
          await getPlayerClubBadges(prisma, involvedClubIds, playerIds),
          newSession.clubId
        )
      : newSession.clubId && newSession.players.length > 0
        ? withClubElo(
            newSession.players,
            await getClubEloByUserId(newSession.clubId, playerIds)
          )
        : newSession.players;

  const players = await withSessionProfileRatings(prisma, newSession, legacyPlayers);
  return { ...newSession, players };
}
