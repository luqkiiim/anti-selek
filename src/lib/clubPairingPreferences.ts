import type { Prisma } from "@prisma/client";
import { SessionStatus, type MixedSide, type PlayerGender } from "@/types/enums";
import { resolveMixedSideState } from "./mixedSide";
import { hasQueuedMatchUser } from "./sessionQueue";
import { markTypedQueuesForRefresh } from "./queuedMatchInvalidation";

/** Never fall back to deprecated shared Player or Account pairing fields. */
export function deriveClubPairingPreferences(member: { player: { gender: string }; mixedSideOverride?: string | null }) {
  return resolveMixedSideState({ gender: member.player.gender as PlayerGender, mixedSideOverride: member.mixedSideOverride ?? null });
}

/** Update the selected club's unfinished seats without rewriting recorded matches. */
export async function propagateClubPairingPreferencesToSessionsInTransaction(
  tx: Prisma.TransactionClient,
  { clubId, playerId, mixedSideOverride }: { clubId: string; playerId: string; mixedSideOverride: MixedSide | null }
) {
  const seats = await tx.sessionPlayer.findMany({
    where: {
      playerId,
      profileClubId: clubId,
      isGuest: false,
      session: { status: { in: [SessionStatus.WAITING, SessionStatus.ACTIVE] } },
    },
    select: {
      id: true, sessionId: true, gender: true, mixedSideOverride: true, partnerPreference: true,
      session: { select: {
        autoQueueEnabled: true,
        queuedMatch: { select: {
          id: true, isAutomatic: true, requestedMatchType: true,
          team1Player1Id: true, team1Player2Id: true, team2Player1Id: true, team2Player2Id: true,
        } },
      } },
    },
  });
  const automaticQueueSessionIds: string[] = [];
  const typedQueueSessionIds: string[] = [];
  for (const seat of seats) {
    const state = resolveMixedSideState({ gender: seat.gender as PlayerGender, mixedSideOverride });
    const changed = state.mixedSideOverride !== seat.mixedSideOverride || state.partnerPreference !== seat.partnerPreference;
    if (changed) await tx.sessionPlayer.update({ where: { id: seat.id }, data: state });
    const queue = seat.session.queuedMatch;
    if ((changed && queue?.isAutomatic && hasQueuedMatchUser(queue, playerId)) || (seat.session.autoQueueEnabled && !queue)) {
      if (seat.session.queuedMatch?.requestedMatchType) typedQueueSessionIds.push(seat.sessionId);
      else automaticQueueSessionIds.push(seat.sessionId);
    }
  }
  if (automaticQueueSessionIds.length) {
    await tx.queuedMatch.deleteMany({ where: { sessionId: { in: automaticQueueSessionIds }, isAutomatic: true } });
  }
  if (typedQueueSessionIds.length) {
    await markTypedQueuesForRefresh(tx, { sessionId: { in: typedQueueSessionIds }, isAutomatic: true });
  }
  return { automaticQueueSessionIds: [...automaticQueueSessionIds, ...typedQueueSessionIds] };
}

/** Gender is identity-wide; each membership keeps and normalizes its own choice. */
export async function normalizeClubMembershipPreferencesForGender(tx: Prisma.TransactionClient, playerIds: string[], gender: PlayerGender) {
  if (!playerIds.length) return;
  const members = await tx.clubMember.findMany({ where: { playerId: { in: playerIds } }, select: { id: true, mixedSideOverride: true } });
  for (const member of members) {
    const state = resolveMixedSideState({ gender, mixedSideOverride: member.mixedSideOverride });
    if (state.mixedSideOverride !== member.mixedSideOverride) await tx.clubMember.update({ where: { id: member.id }, data: { mixedSideOverride: state.mixedSideOverride } });
  }
}
