import { recordMatchUndo } from "@/lib/matchmaking/clubPlayPersistence";
import { assertCollaborationPermission, isUpgradedCollaboration } from "@/lib/sessionCollaboration";
import { sessionMatchMutationTransaction, type SessionMutationActor } from "@/lib/sessionProfileIdentity";
import { reconcileSessionQueueAfterCourtChange } from "@/app/api/matches/_lib/reconcileSessionQueue";
import { applyPendingPlayerGroupChangesInTransaction } from "@/lib/playerGroupPreferences";
import { prisma } from "@/lib/prisma";
import { getSessionOperatorMembership } from "@/lib/sessionCollab";
import { MatchStatus, SessionStatus } from "@/types/enums";
import {
  GenerateMatchError,
  type GenerateMatchContext,
  type GenerateMatchCourt,
  type GenerateMatchSession,
  loadCourtRecords,
  loadSessionRecord,
} from "./shared";

async function ensureManagePermission(
  sessionId: string,
  clubId: string | null | undefined,
  accountUserId: string,
  requesterIsAdmin: boolean
) {
  if (requesterIsAdmin) return;

  const membership = await getSessionOperatorMembership(prisma, {
    session: { id: sessionId, clubId },
    userId: accountUserId,
    acceptedOnly: true,
  });

  if (!membership) {
    throw new GenerateMatchError(403, "Unauthorized");
  }
}

export async function loadGenerateMatchContext({
  code,
  requesterAccountId,
  requesterIsAdmin,
  requestedCourtIds,
  forceReshuffle,
}: {
  code: string;
  requesterAccountId: string;
  requesterIsAdmin: boolean;
  requestedCourtIds: string[];
  forceReshuffle: boolean;
}): Promise<GenerateMatchContext> {
  const sessionData = await loadSessionRecord(code);

  if (!sessionData) {
    throw new GenerateMatchError(404, "Tournament not found");
  }
  if (sessionData.status !== SessionStatus.ACTIVE) {
    throw new GenerateMatchError(400, "Tournament not active");
  }

  await ensureManagePermission(
    sessionData.id,
    sessionData.clubId,
    requesterAccountId,
    requesterIsAdmin
  );

  if (isUpgradedCollaboration(sessionData)) {
    await assertCollaborationPermission(prisma, { sessionId: sessionData.id, userId: requesterAccountId, isGlobalAdmin: requesterIsAdmin, kind: "host" });
  }

  const targetCourts = await loadCourtRecords(
    sessionData.id,
    requestedCourtIds
  );
  if (targetCourts.length !== requestedCourtIds.length) {
    throw new GenerateMatchError(404, "Court not found in this tournament");
  }

  const targetCourtById = new Map(targetCourts.map((court) => [court.id, court]));
  const orderedTargetCourts = requestedCourtIds.map(
    (id) => targetCourtById.get(id)!
  );
  const targetCourt = orderedTargetCourts[0];
  const reshuffleSource =
    forceReshuffle && targetCourt.currentMatch
      ? {
          ids: [
            targetCourt.currentMatch.team1Player1Id,
            targetCourt.currentMatch.team1Player2Id,
            targetCourt.currentMatch.team2Player1Id,
            targetCourt.currentMatch.team2Player2Id,
          ] as [string, string, string, string],
          partition: {
            team1: [
              targetCourt.currentMatch.team1Player1Id,
              targetCourt.currentMatch.team1Player2Id,
            ] as [string, string],
            team2: [
              targetCourt.currentMatch.team2Player1Id,
              targetCourt.currentMatch.team2Player2Id,
            ] as [string, string],
          },
        }
      : null;

  return {
    sessionData: { ...sessionData, mutationActor: { userId: requesterAccountId, isGlobalAdmin: requesterIsAdmin } },
    orderedTargetCourts,
    targetCourt,
    freedCourtIds: new Set<string>(),
    reshuffleSource,
  };
}

export async function undoCurrentCourtMatch(targetCourt: GenerateMatchCourt, actor?: SessionMutationActor) {
  if (!targetCourt.currentMatch) {
    throw new GenerateMatchError(400, "No active match to undo.");
  }

  const undoableStatuses: string[] = [MatchStatus.PENDING, MatchStatus.IN_PROGRESS];
  if (!undoableStatuses.includes(targetCourt.currentMatch.status)) {
    throw new GenerateMatchError(400, "Only unscored matches can be undone.");
  }

  let skipQueueReconcile = false;
  const pendingPlayerGroupChanges = await sessionMatchMutationTransaction(prisma, targetCourt.sessionId, actor, async (tx) => {
    const freshSession = await tx.session.findUnique({ where: { id: targetCourt.sessionId }, select: { collaborationVersion: true, schedulingMode: true } });
    const upgraded = !!freshSession && isUpgradedCollaboration(freshSession);
    if (upgraded) {
      const freshMatch = await tx.match.findFirst({ where: { id: targetCourt.currentMatch!.id, sessionId: targetCourt.sessionId, courtId: targetCourt.id, status: { in: undoableStatuses } }, select: { id: true } });
      if (!freshMatch) throw new GenerateMatchError(409, "This match has changed. Refresh and try again.");
      await tx.sessionLineupRow.updateMany({ where: { sessionId: targetCourt.sessionId, matchId: freshMatch.id }, data: { matchId: null, revision: { increment: 1 }, hostConfirmedRevision: null, partnerConfirmedRevision: null } });
      await tx.session.update({ where: { id: targetCourt.sessionId }, data: { resultsRevision: { increment: 1 } } });
      skipQueueReconcile = freshSession.schedulingMode === "LINEUP";
      const clearedCourt = await tx.court.updateMany({ where: { id: targetCourt.id, sessionId: targetCourt.sessionId, currentMatchId: freshMatch.id }, data: { currentMatchId: null } });
      if (clearedCourt.count !== 1) throw new GenerateMatchError(409, "This court has changed. Refresh and try again.");
    }
    const deleted = await tx.match.delete({ where: { id: targetCourt.currentMatch!.id } });
    if (actor) await recordMatchUndo(tx, deleted, actor.userId, upgraded);
    if (!upgraded) await tx.court.update({
      where: { id: targetCourt.id },
      data: { currentMatchId: null },
    });
    return applyPendingPlayerGroupChangesInTransaction(tx, {
      sessionId: targetCourt.sessionId,
      userIds: [
        targetCourt.currentMatch!.team1Player1Id,
        targetCourt.currentMatch!.team1Player2Id,
        targetCourt.currentMatch!.team2Player1Id,
        targetCourt.currentMatch!.team2Player2Id,
      ],
    });
  }, { operation: "undo" });

  const { autoAssignedMatch, queuedMatchCleared, queuedMatch } = skipQueueReconcile
    ? { autoAssignedMatch: null, queuedMatchCleared: false, queuedMatch: null }
    : await (pendingPlayerGroupChanges.automaticQueueInvalidated
      ? reconcileSessionQueueAfterCourtChange(targetCourt.sessionId, {
          generateAutomaticIfMissing: true,
        })
      : reconcileSessionQueueAfterCourtChange(targetCourt.sessionId));

  return {
    ok: true,
    undoneMatchId: targetCourt.currentMatch.id,
    autoAssignedMatch,
    queuedMatchCleared,
    queuedMatch,
  };
}

export async function reshuffleCurrentCourtMatch(
  sessionData: GenerateMatchSession,
  targetCourt: GenerateMatchCourt,
  freedCourtIds: Set<string>
) {
  if (!targetCourt.currentMatch) return;

  const allowedStatuses: string[] = [MatchStatus.PENDING, MatchStatus.IN_PROGRESS];
  if (!allowedStatuses.includes(targetCourt.currentMatch.status)) {
    throw new GenerateMatchError(
      400,
      "Cannot reshuffle a match that is already scored or completed."
    );
  }

  await sessionMatchMutationTransaction(prisma, sessionData.id, sessionData.mutationActor, async tx => {
    await tx.match.delete({ where: { id: targetCourt.currentMatch!.id } });
    await tx.court.update({ where: { id: targetCourt.id }, data: { currentMatchId: null } });
  });

  sessionData.matches = sessionData.matches.filter(
    (match) => match.id !== targetCourt.currentMatch!.id
  );
  freedCourtIds.add(targetCourt.id);
}
