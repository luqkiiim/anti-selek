import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MatchStatus,
  SessionBalanceMetric,
  SessionClubRole,
  SessionClubStatus,
  SessionPool,
  SessionStatus,
  SessionType,
} from "@/types/enums";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: mocks.transaction,
  },
}));

import {
  correctCompletedMatchScore,
  CorrectCompletedMatchScoreError,
  finalizeMatchResult,
  undoCompletedMatchResult,
  UndoCompletedMatchError,
  type FinalizableMatch,
  assertSelectedProfileLedger,
} from "./matchCompletion";

const finalizableMatch: FinalizableMatch = {
  id: "match-1",
  sessionId: "session-1",
  courtId: "court-1",
  team1Player1Id: "a1",
  team1Player2Id: "a2",
  team2Player1Id: "b1",
  team2Player2Id: "b2",
  session: {
    clubId: null,
    type: SessionType.POINTS,
    isTest: true,
  },
  team1Player1: { id: "a1", name: "A1", elo: 1000 },
  team1Player2: { id: "a2", name: "A2", elo: 1000 },
  team2Player1: { id: "b1", name: "B1", elo: 1000 },
  team2Player2: { id: "b2", name: "B2", elo: 1000 },
};

function createTransactionMock(storedMatch: unknown) {
  return {
    session: { update: vi.fn().mockResolvedValue({}) },
    match: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn().mockResolvedValue(storedMatch),
    },
    sessionPlayer: {
      findMany: vi.fn().mockResolvedValue([
        { playerId: "a1", isGuest: false },
        { playerId: "a2", isGuest: false },
        { playerId: "b1", isGuest: false },
        { playerId: "b2", isGuest: false },
      ]),
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      update: vi.fn().mockResolvedValue({}),
    },
    clubMember: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    offlineIdentityMember: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    player: {
      findMany: vi.fn().mockResolvedValue([
        { id: "a1", elo: 1000 },
        { id: "a2", elo: 1000 },
        { id: "b1", elo: 1000 },
        { id: "b2", elo: 1000 },
      ]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    court: {
      update: vi.fn().mockResolvedValue({}),
    },
  };
}

type TransactionMock = ReturnType<typeof createTransactionMock>;

function createUndoTransactionMock({
  match = {
    id: "match-1",
    sessionId: "session-1",
    courtId: "court-1",
    status: MatchStatus.COMPLETED,
    team1Player1Id: "a1",
    team1Player2Id: "a2",
    team2Player1Id: "b1",
    team2Player2Id: "b2",
    team1Score: 21,
    team2Score: 18,
    winnerTeam: 1,
    team1EloChange: 10,
    team2EloChange: -10,
    completedAt: new Date("2026-05-02T10:30:00.000Z"),
    createdAt: new Date("2026-05-02T10:00:00.000Z"),
    session: {
      clubId: "community-1",
      isTest: false,
      status: SessionStatus.ACTIVE,
      type: SessionType.POINTS,
    },
  },
  latestCompletedMatch = { id: "match-1" },
  previousCompletedMatch = {
    completedAt: new Date("2026-05-02T09:30:00.000Z"),
    createdAt: new Date("2026-05-02T09:00:00.000Z"),
    team1Player1Id: "a1",
    team1Player2Id: "b1",
    team2Player1Id: "a2",
    team2Player2Id: "b2",
  },
} = {}) {
  return {
    session: { update: vi.fn().mockResolvedValue({}) },
    match: {
      findUnique: vi.fn().mockResolvedValue(match),
      findFirst: vi
        .fn()
        .mockResolvedValueOnce(latestCompletedMatch)
        .mockResolvedValue(previousCompletedMatch),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    sessionPlayer: {
      findMany: vi.fn().mockResolvedValue([
        { playerId: "a1", isGuest: false },
        { playerId: "a2", isGuest: true },
        { playerId: "b1", isGuest: false },
        { playerId: "b2", isGuest: false },
      ]),
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
    },
    clubMember: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    player: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

type UndoTransactionMock = ReturnType<typeof createUndoTransactionMock>;

function createReplayMatch({
  id,
  completedAt,
  team1Score = 21,
  team2Score = 18,
  winnerTeam = 1,
  sessionStatus = SessionStatus.COMPLETED,
}: {
  id: string;
  completedAt: Date;
  team1Score?: number;
  team2Score?: number;
  winnerTeam?: 1 | 2;
  sessionStatus?: SessionStatus;
}) {
  return {
    id,
    sessionId: "session-1",
    courtId: "court-1",
    status: MatchStatus.COMPLETED,
    team1Player1Id: "a1",
    team1Player2Id: "a2",
    team2Player1Id: "b1",
    team2Player2Id: "b2",
    team1Score,
    team2Score,
    winnerTeam,
    team1EloChange: winnerTeam === 1 ? 10 : -10,
    team2EloChange: winnerTeam === 1 ? -10 : 10,
    createdAt: new Date(completedAt.getTime() - 60_000),
    completedAt,
    session: {
      clubId: "community-1",
      isTest: false,
      status: sessionStatus,
      type: SessionType.POINTS,
    },
    team1Player1: { id: "a1", name: "A1", elo: 1000 },
    team1Player2: { id: "a2", name: "A2", elo: 1000 },
    team2Player1: { id: "b1", name: "B1", elo: 1000 },
    team2Player2: { id: "b2", name: "B2", elo: 1000 },
  };
}

function createCorrectionTransactionMock({
  targetMatch = createReplayMatch({
    id: "match-1",
    completedAt: new Date("2026-05-02T10:00:00.000Z"),
  }),
  laterMatch = createReplayMatch({
    id: "match-2",
    completedAt: new Date("2026-05-02T10:30:00.000Z"),
    team1Score: 18,
    team2Score: 21,
    winnerTeam: 2,
  }),
  newerOutsideMatch = null,
}: {
  targetMatch?: ReturnType<typeof createReplayMatch>;
  laterMatch?: ReturnType<typeof createReplayMatch>;
  newerOutsideMatch?: { id: string } | null;
} = {}) {
  return {
    session: { update: vi.fn().mockResolvedValue({}) },
    match: {
      findUnique: vi.fn().mockResolvedValue(targetMatch),
      findMany: vi.fn().mockResolvedValue([targetMatch, laterMatch]),
      findFirst: vi.fn().mockResolvedValue(newerOutsideMatch),
      update: vi.fn(async ({ where, data }) => ({
        id: where.id,
        ...data,
      })),
    },
    sessionPlayer: {
      findMany: vi.fn().mockResolvedValue([
        { playerId: "a1", isGuest: false },
        { playerId: "a2", isGuest: false },
        { playerId: "b1", isGuest: false },
        { playerId: "b2", isGuest: false },
      ]),
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
    },
    clubMember: {
      findMany: vi.fn().mockResolvedValue([
        { clubId: "community-1", playerId: "a1", elo: 1000 },
        { clubId: "community-1", playerId: "a2", elo: 1000 },
        { clubId: "community-1", playerId: "b1", elo: 1000 },
        { clubId: "community-1", playerId: "b2", elo: 1000 },
      ]),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
    },
    matchEloAdjustment: {
      findMany: vi.fn().mockResolvedValue([
        { matchId: "match-1", clubId: "community-1", playerId: "a1", delta: 10 },
        { matchId: "match-1", clubId: "community-1", playerId: "a2", delta: 10 },
        { matchId: "match-1", clubId: "community-1", playerId: "b1", delta: -10 },
        { matchId: "match-1", clubId: "community-1", playerId: "b2", delta: -10 },
        { matchId: "match-2", clubId: "community-1", playerId: "a1", delta: -10 },
        { matchId: "match-2", clubId: "community-1", playerId: "a2", delta: -10 },
        { matchId: "match-2", clubId: "community-1", playerId: "b1", delta: 10 },
        { matchId: "match-2", clubId: "community-1", playerId: "b2", delta: 10 },
      ]),
      deleteMany: vi.fn().mockResolvedValue({ count: 8 }),
      createMany: vi.fn().mockResolvedValue({ count: 4 }),
    },
    offlineIdentityMember: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    player: {
      findMany: vi.fn().mockResolvedValue([
        { id: "a1", elo: 1000 },
        { id: "a2", elo: 1000 },
        { id: "b1", elo: 1000 },
        { id: "b2", elo: 1000 },
      ]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

type CorrectionTransactionMock = ReturnType<typeof createCorrectionTransactionMock>;

describe("finalizeMatchResult", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
  });

  it("derives winnerTeam from the higher final score", async () => {
    const storedMatch = {
      id: "match-1",
      team1Score: 14,
      team2Score: 15,
      winnerTeam: 2,
      status: MatchStatus.COMPLETED,
    };
    const tx: TransactionMock = createTransactionMock(storedMatch);
    mocks.transaction.mockImplementation((callback: (tx: TransactionMock) => unknown) =>
      callback(tx)
    );

    const result = await finalizeMatchResult({
      match: finalizableMatch,
      expectedStatus: MatchStatus.IN_PROGRESS,
      finalTeam1Score: 14,
      finalTeam2Score: 15,
      scoreSubmittedByUserId: "a1",
    });

    expect(tx.match.updateMany).toHaveBeenCalledWith({
      where: { id: "match-1", status: MatchStatus.IN_PROGRESS },
      data: expect.objectContaining({
        team1Score: 14,
        team2Score: 15,
        winnerTeam: 2,
        status: MatchStatus.COMPLETED,
        scoreSubmittedByUserId: "a1",
      }),
    });
    expect(result).toBe(storedMatch);
  });

  it("uses a supplied completion time for replayed results", async () => {
    const completedAt = new Date("2026-05-02T10:30:00.000Z");
    const storedMatch = {
      id: "match-1",
      team1Score: 11,
      team2Score: 9,
      winnerTeam: 1,
      status: MatchStatus.COMPLETED,
      completedAt,
    };
    const tx: TransactionMock = createTransactionMock(storedMatch);
    mocks.transaction.mockImplementation((callback: (tx: TransactionMock) => unknown) =>
      callback(tx)
    );

    await finalizeMatchResult({
      match: finalizableMatch,
      expectedStatus: MatchStatus.IN_PROGRESS,
      finalTeam1Score: 11,
      finalTeam2Score: 9,
      completedAt,
    });

    expect(tx.match.updateMany).toHaveBeenCalledWith({
      where: { id: "match-1", status: MatchStatus.IN_PROGRESS },
      data: expect.objectContaining({
        team1Score: 11,
        team2Score: 9,
        winnerTeam: 1,
        completedAt,
      }),
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.any(Object)
    );
    expect(tx.sessionPlayer.updateMany.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        lastPlayedAt: completedAt,
        availableSince: completedAt,
      })
    );
  });

  it("writes a per-community Elo ledger for accepted collab sessions", async () => {
    const storedMatch = {
      id: "match-1",
      team1Score: 21,
      team2Score: 15,
      winnerTeam: 1,
      status: MatchStatus.COMPLETED,
    };
    const baseTx = createTransactionMock(storedMatch);
    const clubMemberUpdate = vi.fn().mockResolvedValue({});
    const matchEloAdjustmentCreateMany = vi
      .fn()
      .mockResolvedValue({ count: 5 });
    const tx = {
      ...baseTx,
      sessionClub: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "link-host",
            sessionId: "session-1",
            clubId: "community-a",
            role: SessionClubRole.HOST,
            status: SessionClubStatus.ACCEPTED,
            createdAt: new Date("2026-05-14T09:00:00.000Z"),
            club: { id: "community-a", name: "Host Club" },
          },
          {
            id: "link-partner",
            sessionId: "session-1",
            clubId: "community-b",
            role: SessionClubRole.PARTNER,
            status: SessionClubStatus.ACCEPTED,
            createdAt: new Date("2026-05-14T09:01:00.000Z"),
            club: { id: "community-b", name: "Partner Club" },
          },
        ]),
      },
      clubMember: {
        ...baseTx.clubMember,
        findMany: vi.fn().mockResolvedValue([
          { clubId: "community-a", playerId: "a1", elo: 1000 },
          { clubId: "community-a", playerId: "a2", elo: 1000 },
          { clubId: "community-b", playerId: "a1", elo: 1100 },
          { clubId: "community-b", playerId: "b1", elo: 1200 },
          { clubId: "community-b", playerId: "b2", elo: 1200 },
        ]),
        update: clubMemberUpdate,
      },
      matchEloAdjustment: {
        createMany: matchEloAdjustmentCreateMany,
      },
    };
    mocks.transaction.mockImplementation((callback: (tx: unknown) => unknown) =>
      callback(tx)
    );

    const result = await finalizeMatchResult({
      match: {
        ...finalizableMatch,
        session: {
          clubId: "community-a",
          type: SessionType.ELO,
          isTest: false,
        },
        team1Player1: { id: "a1", name: "A1", elo: 1000 },
        team1Player2: { id: "a2", name: "A2", elo: 1000 },
        team2Player1: { id: "b1", name: "B1", elo: 1200 },
        team2Player2: { id: "b2", name: "B2", elo: 1200 },
      },
      expectedStatus: MatchStatus.IN_PROGRESS,
      finalTeam1Score: 21,
      finalTeam2Score: 15,
    });

    expect(clubMemberUpdate).toHaveBeenCalledTimes(5);
    expect(matchEloAdjustmentCreateMany).toHaveBeenCalledTimes(1);
    const ledgerRows = matchEloAdjustmentCreateMany.mock.calls[0][0].data;
    expect(
      ledgerRows.map((row: { clubId: string; playerId: string }) => [
        row.clubId,
        row.playerId,
      ])
    ).toEqual([
      ["community-a", "a1"],
      ["community-a", "a2"],
      ["community-b", "a1"],
      ["community-b", "b1"],
      ["community-b", "b2"],
    ]);
    expect(
      ledgerRows.find(
        (row: { clubId: string; playerId: string }) =>
          row.clubId === "community-a" && row.playerId === "a1"
      )?.delta
    ).toBeGreaterThan(0);
    expect(
      ledgerRows.find(
        (row: { clubId: string; playerId: string }) =>
          row.clubId === "community-b" && row.playerId === "b1"
      )?.delta
    ).toBeLessThan(0);
    expect(result).toMatchObject({
      playerEloChanges: expect.arrayContaining([
        expect.objectContaining({ playerId: "a1", clubId: "community-a" }),
        expect.objectContaining({ playerId: "a2", clubId: "community-a" }),
        expect.objectContaining({ playerId: "b1", clubId: "community-b" }),
        expect.objectContaining({ playerId: "b2", clubId: "community-b" }),
      ]),
    });
  });

  it("awards session points and persistent ratings for social mix sessions", async () => {
    const storedMatch = {
      id: "match-1",
      team1Score: 21,
      team2Score: 18,
      winnerTeam: 1,
      status: MatchStatus.COMPLETED,
    };
    const tx: TransactionMock = createTransactionMock(storedMatch);
    mocks.transaction.mockImplementation(
      (callback: (tx: TransactionMock) => unknown) => callback(tx)
    );

    await finalizeMatchResult({
      match: {
        ...finalizableMatch,
        session: {
          clubId: null,
          type: SessionType.SOCIAL_MIX,
          isTest: false,
        },
      },
      expectedStatus: MatchStatus.IN_PROGRESS,
      finalTeam1Score: 21,
      finalTeam2Score: 18,
    });

    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          sessionPoints: { increment: 3 },
        }),
      })
    );
    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          sessionPoints: { increment: 0 },
        }),
      })
    );
    expect(tx.player.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: { in: ["a1", "a2"] } },
      data: { elo: { increment: expect.any(Number) } },
    });
    expect(tx.player.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: { in: ["b1", "b2"] } },
      data: { elo: { increment: expect.any(Number) } },
    });
  });

  it("applies a finished player’s deferred group and keeps the waiting teams", async () => {
    const storedMatch = {
      id: "match-1",
      team1Score: 21,
      team2Score: 18,
      winnerTeam: 1,
      status: MatchStatus.COMPLETED,
    };
    const baseTx = createTransactionMock(storedMatch);
    baseTx.sessionPlayer.findMany
      .mockResolvedValueOnce([
        { playerId: "a1", isGuest: false },
        { playerId: "a2", isGuest: false },
        { playerId: "b1", isGuest: false },
        { playerId: "b2", isGuest: false },
      ])
      .mockResolvedValueOnce([
        { playerId: "a1", pendingPool: SessionPool.B },
      ]);
    const tx = {
      ...baseTx,
      queuedMatch: {
        findUnique: vi.fn().mockResolvedValue({
          id: "queue-1",
          isAutomatic: true,
          team1Player1Id: "waiting-1",
          team1Player2Id: "waiting-2",
          team2Player1Id: "waiting-3",
          team2Player2Id: "waiting-4",
        }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mocks.transaction.mockImplementation((callback: (tx: unknown) => unknown) =>
      callback(tx)
    );

    const result = await finalizeMatchResult({
      match: finalizableMatch,
      expectedStatus: MatchStatus.IN_PROGRESS,
      finalTeam1Score: 21,
      finalTeam2Score: 18,
    });

    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith({
      where: {
        sessionId: "session-1",
        playerId: { in: ["a1"] },
      },
      data: { pool: SessionPool.B, pendingPool: null },
    });
    expect(tx.queuedMatch.deleteMany).not.toHaveBeenCalled();
    expect(result).toEqual(storedMatch);
  });
});

describe("legacy team ratings by balancing metric", () => {
  it.each([
    [SessionBalanceMetric.RATING, 0, 17],
    [SessionBalanceMetric.RATING, 1, 17],
    [SessionBalanceMetric.RATING, 2, 17],
    [SessionBalanceMetric.RATING, 4, 17],
    [SessionBalanceMetric.SESSION_POINTS, 0, 17],
    [SessionBalanceMetric.SESSION_POINTS, 1, 13],
    [SessionBalanceMetric.SESSION_POINTS, 2, 9],
  ])("%s with %i guests persists a rating change of %i", async (balanceMetric, guestCount, delta) => {
    for (const expectedStatus of [MatchStatus.IN_PROGRESS, MatchStatus.PENDING_APPROVAL] as const) {
      const tx = createTransactionMock({ id: "match-1" });
      tx.sessionPlayer.findMany.mockResolvedValue(["a1", "a2", "b1", "b2"].map((playerId, index) => ({ playerId, isGuest: index < guestCount })));
      mocks.transaction.mockImplementation((callback: (tx: unknown) => unknown) => callback(tx));
      await finalizeMatchResult({ match: { ...finalizableMatch, session: { clubId: null, type: SessionType.POINTS, isTest: false, balanceMetric } }, expectedStatus, finalTeam1Score: 21, finalTeam2Score: 18 });
      expect(tx.match.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ team1EloChange: delta, team2EloChange: -delta }) }));
    }
  });
});

describe("undoCompletedMatchResult", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
  });

  it("reverses the latest completed result without touching live courts", async () => {
    const undoneAt = new Date("2026-05-02T11:00:00.000Z");
    const tx: UndoTransactionMock = createUndoTransactionMock();
    mocks.transaction.mockImplementation(
      (callback: (tx: UndoTransactionMock) => unknown) => callback(tx)
    );

    const result = await undoCompletedMatchResult({
      matchId: "match-1",
      undoneAt,
    });

    expect(result).toEqual({
      ok: true,
      undoneMatchId: "match-1",
      affectedUserIds: ["a1", "a2", "b1", "b2"],
    });
    expect(tx.clubMember.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        clubId: "community-1",
        playerId: { in: ["a1"] },
      },
      data: { elo: { increment: -10 } },
    });
    expect(tx.clubMember.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        clubId: "community-1",
        playerId: { in: ["b1", "b2"] },
      },
      data: { elo: { increment: 10 } },
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        sessionId: "session-1",
        playerId: { in: ["a1", "a2"] },
      },
      data: {
        sessionPoints: { decrement: 3 },
        matchesPlayed: { decrement: 1 },
      },
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        sessionId: "session-1",
        playerId: { in: ["b1", "b2"] },
      },
      data: {
        matchesPlayed: { decrement: 1 },
      },
    });
    expect(tx.match.deleteMany).toHaveBeenCalledWith({
      where: {
        id: "match-1",
        status: MatchStatus.COMPLETED,
      },
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith({
      where: { sessionId: "session-1", playerId: "a1" },
      data: {
        availableSince: undoneAt,
        lastPlayedAt: new Date("2026-05-02T09:30:00.000Z"),
        lastPartnerPlayerId: "b1",
      },
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith({
      where: { sessionId: "session-1", playerId: "a2" },
      data: {
        availableSince: undoneAt,
        lastPlayedAt: new Date("2026-05-02T09:30:00.000Z"),
        lastPartnerPlayerId: "b2",
      },
    });
  });

  it("does not reverse Elo or session points for test ladder sessions", async () => {
    const tx: UndoTransactionMock = createUndoTransactionMock({
      match: {
        id: "match-1",
        sessionId: "session-1",
        courtId: "court-1",
        status: MatchStatus.COMPLETED,
        team1Player1Id: "a1",
        team1Player2Id: "a2",
        team2Player1Id: "b1",
        team2Player2Id: "b2",
        team1Score: 21,
        team2Score: 18,
        winnerTeam: 1,
        team1EloChange: 10,
        team2EloChange: -10,
        completedAt: new Date("2026-05-02T10:30:00.000Z"),
        createdAt: new Date("2026-05-02T10:00:00.000Z"),
        session: {
          clubId: "community-1",
          isTest: true,
          status: SessionStatus.ACTIVE,
          type: SessionType.LADDER,
        },
      },
    });
    mocks.transaction.mockImplementation(
      (callback: (tx: UndoTransactionMock) => unknown) => callback(tx)
    );

    await undoCompletedMatchResult({ matchId: "match-1" });

    expect(tx.clubMember.updateMany).not.toHaveBeenCalled();
    expect(tx.player.updateMany).not.toHaveBeenCalled();
    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        sessionId: "session-1",
        playerId: { in: ["a1", "a2"] },
      },
      data: {
        matchesPlayed: { decrement: 1 },
      },
    });
  });

  it("reverses collab Elo from the stored ledger", async () => {
    const baseTx = createUndoTransactionMock();
    const matchEloAdjustmentFindMany = vi.fn().mockResolvedValue([
      { clubId: "community-a", playerId: "a1", delta: 14 },
      { clubId: "community-b", playerId: "b1", delta: -16 },
    ]);
    const tx = {
      ...baseTx,
      matchEloAdjustment: {
        findMany: matchEloAdjustmentFindMany,
      },
    };
    mocks.transaction.mockImplementation((callback: (tx: unknown) => unknown) =>
      callback(tx)
    );

    await undoCompletedMatchResult({ matchId: "match-1" });

    expect(matchEloAdjustmentFindMany).toHaveBeenCalledWith({
      where: { matchId: "match-1" },
      select: {
        clubId: true,
        playerId: true,
        delta: true,
      },
    });
    expect(tx.clubMember.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.clubMember.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        clubId: "community-a",
        playerId: "a1",
      },
      data: { elo: { increment: -14 } },
    });
    expect(tx.clubMember.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        clubId: "community-b",
        playerId: "b1",
      },
      data: { elo: { increment: 16 } },
    });
  });

  it("rejects undoing an older completed match", async () => {
    const tx: UndoTransactionMock = createUndoTransactionMock({
      latestCompletedMatch: { id: "newer-match" },
    });
    mocks.transaction.mockImplementation(
      (callback: (tx: UndoTransactionMock) => unknown) => callback(tx)
    );

    await expect(
      undoCompletedMatchResult({ matchId: "match-1" })
    ).rejects.toMatchObject({
      code: "NOT_LATEST_COMPLETED_MATCH",
    } satisfies Partial<UndoCompletedMatchError>);
    expect(tx.match.deleteMany).not.toHaveBeenCalled();
    expect(tx.sessionPlayer.updateMany).not.toHaveBeenCalled();
  });
});

describe("correctCompletedMatchScore", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
  });

  it("replays the corrected match and later same-session ELO changes", async () => {
    const tx: CorrectionTransactionMock = createCorrectionTransactionMock();
    mocks.transaction.mockImplementation(
      (callback: (tx: CorrectionTransactionMock) => unknown) => callback(tx)
    );

    const result = await correctCompletedMatchScore({
      matchId: "match-1",
      finalTeam1Score: 21,
      finalTeam2Score: 16,
    });

    expect(result).toMatchObject({
      success: true,
      replayedMatchIds: ["match-1", "match-2"],
      oldScore: { team1Score: 21, team2Score: 18 },
      newScore: { team1Score: 21, team2Score: 16 },
    });
    expect(tx.matchEloAdjustment.deleteMany).toHaveBeenCalledWith({
      where: { matchId: { in: ["match-1", "match-2"] } },
    });
    expect(tx.match.update).toHaveBeenNthCalledWith(1, {
      where: { id: "match-1" },
      data: expect.objectContaining({
        team1Score: 21,
        team2Score: 16,
        winnerTeam: 1,
        team1EloChange: expect.any(Number),
        team2EloChange: expect.any(Number),
      }),
    });
    expect(tx.match.update).toHaveBeenNthCalledWith(2, {
      where: { id: "match-2" },
      data: expect.objectContaining({
        team1Score: 18,
        team2Score: 21,
        winnerTeam: 2,
        team1EloChange: expect.any(Number),
        team2EloChange: expect.any(Number),
      }),
    });
    expect(tx.matchEloAdjustment.createMany).toHaveBeenCalledTimes(2);
  });

  it("replays active-session corrections and updates session points", async () => {
    const tx: CorrectionTransactionMock = createCorrectionTransactionMock({
      targetMatch: createReplayMatch({
        id: "match-1",
        completedAt: new Date("2026-05-02T10:00:00.000Z"),
        sessionStatus: SessionStatus.ACTIVE,
      }),
      laterMatch: createReplayMatch({
        id: "match-2",
        completedAt: new Date("2026-05-02T10:30:00.000Z"),
        team1Score: 18,
        team2Score: 21,
        winnerTeam: 2,
        sessionStatus: SessionStatus.ACTIVE,
      }),
    });
    mocks.transaction.mockImplementation(
      (callback: (tx: CorrectionTransactionMock) => unknown) => callback(tx)
    );

    const result = await correctCompletedMatchScore({
      matchId: "match-1",
      finalTeam1Score: 17,
      finalTeam2Score: 21,
    });

    expect(result.replayedMatchIds).toEqual(["match-1", "match-2"]);
    expect(tx.match.update).toHaveBeenNthCalledWith(1, {
      where: { id: "match-1" },
      data: expect.objectContaining({
        team1Score: 17,
        team2Score: 21,
        winnerTeam: 2,
      }),
    });
    expect(tx.match.update).toHaveBeenNthCalledWith(2, {
      where: { id: "match-2" },
      data: expect.objectContaining({
        team1Score: 18,
        team2Score: 21,
        winnerTeam: 2,
      }),
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith({
      where: {
        sessionId: "session-1",
        playerId: { in: ["a1", "a2"] },
      },
      data: { sessionPoints: { increment: -3 } },
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith({
      where: {
        sessionId: "session-1",
        playerId: { in: ["b1", "b2"] },
      },
      data: { sessionPoints: { increment: 3 } },
    });
  });

  it("moves session points when the corrected winner changes", async () => {
    const tx: CorrectionTransactionMock = createCorrectionTransactionMock();
    mocks.transaction.mockImplementation(
      (callback: (tx: CorrectionTransactionMock) => unknown) => callback(tx)
    );

    await correctCompletedMatchScore({
      matchId: "match-1",
      finalTeam1Score: 17,
      finalTeam2Score: 21,
    });

    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith({
      where: {
        sessionId: "session-1",
        playerId: { in: ["a1", "a2"] },
      },
      data: { sessionPoints: { increment: -3 } },
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith({
      where: {
        sessionId: "session-1",
        playerId: { in: ["b1", "b2"] },
      },
      data: { sessionPoints: { increment: 3 } },
    });
  });

  it("blocks correction when newer outside matches would require cross-session replay", async () => {
    const tx: CorrectionTransactionMock = createCorrectionTransactionMock({
      newerOutsideMatch: { id: "outside-match" },
    });
    mocks.transaction.mockImplementation(
      (callback: (tx: CorrectionTransactionMock) => unknown) => callback(tx)
    );

    await expect(
      correctCompletedMatchScore({
        matchId: "match-1",
        finalTeam1Score: 21,
        finalTeam2Score: 16,
      })
    ).rejects.toMatchObject({
      code: "NEWER_OUTSIDE_MATCHES",
    } satisfies Partial<CorrectCompletedMatchScoreError>);
    expect(tx.match.update).not.toHaveBeenCalled();
    expect(tx.matchEloAdjustment.deleteMany).not.toHaveBeenCalled();
  });
});


describe("selected club rating policy", () => {
  it("writes one selected local ledger and never expands into another club or offline profile", async () => {
    const tx = createTransactionMock({ id: "match-1", status: MatchStatus.COMPLETED });
    const seats = [
      { playerId: "a1", profileClubId: "club-b", isGuest: false },
      { playerId: "a2", profileClubId: "club-a", isGuest: false },
      { playerId: "b1", profileClubId: "club-b", isGuest: false },
      { playerId: "b2", profileClubId: null, isGuest: true },
    ];
    tx.sessionPlayer.findMany.mockResolvedValue(seats);
    tx.clubMember.findMany.mockResolvedValue([
      { clubId: "club-b", playerId: "a1", elo: 800 },
      { clubId: "club-a", playerId: "a2", elo: 1400 },
      { clubId: "club-b", playerId: "b1", elo: 800 },
    ]);
    const update = vi.fn();
    const createMany = vi.fn();
    const fullTx = { ...tx, match: { ...tx.match, findMany: vi.fn().mockResolvedValue([]) },
      clubMember: { ...tx.clubMember, update }, matchEloAdjustment: { createMany } };
    mocks.transaction.mockImplementation(callback => callback(fullTx));
    await finalizeMatchResult({ match: { ...finalizableMatch, session: { ...finalizableMatch.session, clubId: "club-a", isTest: false, ratingPolicyVersion: 2 } }, expectedStatus: MatchStatus.IN_PROGRESS, finalTeam1Score: 21, finalTeam2Score: 15 });
    expect(createMany.mock.calls[0][0].data.map((a: { clubId: string; playerId: string }) => [a.clubId, a.playerId])).toEqual([["club-b", "a1"], ["club-a", "a2"], ["club-b", "b1"], ["club-a", "b2"]]);
    expect(tx.offlineIdentityMember.findMany).not.toHaveBeenCalled();
    expect(tx.player.updateMany).not.toHaveBeenCalled();
    expect(tx.clubMember.updateMany).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(3);
    expect(createMany.mock.calls[0][0].data).toEqual([
      { matchId: "match-1", clubId: "club-b", playerId: "a1", delta: 11, beforeElo: 800, afterElo: 811 },
      { matchId: "match-1", clubId: "club-a", playerId: "a2", delta: 11, beforeElo: 1400, afterElo: 1411 },
      { matchId: "match-1", clubId: "club-b", playerId: "b1", delta: -11, beforeElo: 800, afterElo: 789 },
      { matchId: "match-1", clubId: "club-a", playerId: "b2", delta: -11, beforeElo: 1000, afterElo: 989 },
    ]);
  });
  it("rejects a missing selected ledger instead of falling back to the host or global rating", async () => {
    const tx = { clubMember: { findUnique: vi.fn().mockResolvedValue({ id: "member" }) }, sessionPlayer: { findMany: vi.fn().mockResolvedValue([{ playerId: "p", profileClubId: "club-b", isGuest: false }]) } };
    await expect(assertSelectedProfileLedger(tx as never, "s", ["p"], [])).rejects.toThrow("ledger is missing");
    await expect(assertSelectedProfileLedger(tx as never, "s", ["p"], [{ playerId: "p", clubId: "club-a" }])).rejects.toThrow("ledger is missing");
    await expect(assertSelectedProfileLedger(tx as never, "s", ["p"], [{ playerId: "p", clubId: "club-b" }])).resolves.toBeUndefined();
  });
});

describe("series and unrated completion", () => {
  const games = [{ team1Score: 21, team2Score: 19 }, { team1Score: 1, team2Score: 21 }, { team1Score: 21, team2Score: 19 }];
  it("rates a series once with neutral margin and awards one standing result", async () => {
    const match = { ...finalizableMatch, scoringFormat: "BEST_OF_THREE", session: { ...finalizableMatch.session, isTest: false } };
    const tx = createTransactionMock({ id: match.id, status: MatchStatus.COMPLETED });
    mocks.transaction.mockImplementation((callback) => callback(tx));
    await finalizeMatchResult({ match, expectedStatus: MatchStatus.IN_PROGRESS, finalTeam1Score: 43, finalTeam2Score: 59, finalGameScores: games });
    expect(tx.match.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ winnerTeam: 1, team1Score: 43, team2Score: 59, team1EloChange: 16, team2EloChange: -16, gameScoresJson: JSON.stringify(games), scoreRevision: { increment: 1 } }) }));
    expect(tx.sessionPlayer.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ playerId: { in: ["a1", "a2"] } }), data: expect.objectContaining({ matchesPlayed: { increment: 1 }, sessionPoints: { increment: 3 } }) }));
    expect(tx.session.update).toHaveBeenCalledWith({ where: { id: match.sessionId }, data: { resultsRevision: { increment: 1 } } });
  });
  it("completes an unrated selected-profile fixture without reading or writing any ratings", async () => {
    const match = { ...finalizableMatch, scoringFormat: "BEST_OF_THREE", session: { ...finalizableMatch.session, isTest: false, ratingPolicyVersion: 2, ratingMode: "UNRATED" } };
    const tx = createTransactionMock({ id: match.id, status: MatchStatus.COMPLETED });
    mocks.transaction.mockImplementation((callback) => callback(tx));
    await finalizeMatchResult({ match, expectedStatus: MatchStatus.IN_PROGRESS, finalTeam1Score: 43, finalTeam2Score: 59, finalGameScores: games });
    expect(tx.match.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ winnerTeam: 1, team1EloChange: null, team2EloChange: null }) }));
    expect(tx.player.findMany).not.toHaveBeenCalled();
    expect(tx.player.updateMany).not.toHaveBeenCalled();
    expect(tx.clubMember.findMany).not.toHaveBeenCalled();
    expect(tx.clubMember.updateMany).not.toHaveBeenCalled();
  });
  it("corrects unrated results with no ledger and no outside-rating replay dependency", async () => {
    const original = createReplayMatch({ id: "match-1", completedAt: new Date("2026-05-02T10:00:00Z") });
    const target = { ...original, team1EloChange: null, team2EloChange: null, session: { ...original.session, ratingMode: "UNRATED", ratingPolicyVersion: 2 } };
    const tx = createCorrectionTransactionMock({ targetMatch: target as never, laterMatch: target as never, newerOutsideMatch: { id: "outside" } });
    tx.match.findMany.mockResolvedValue([target] as never);
    tx.matchEloAdjustment.findMany.mockResolvedValue([]);
    mocks.transaction.mockImplementation((callback) => callback(tx));
    await correctCompletedMatchScore({ matchId: target.id, finalTeam1Score: 18, finalTeam2Score: 21 });
    expect(tx.match.findFirst).not.toHaveBeenCalled();
    expect(tx.matchEloAdjustment.createMany).not.toHaveBeenCalled();
    expect(tx.clubMember.updateMany).not.toHaveBeenCalled();
    expect(tx.match.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ winnerTeam: 2, team1EloChange: null, team2EloChange: null }) }));
  });
});


describe("collaboration scoring authorization under the writer lock", () => {
  it("reserves upgraded completed undo for the host and preserves legacy visiting operators", async () => {
    const original = createReplayMatch({ id: "match-1", completedAt: new Date("2026-05-02T10:00:00Z"), sessionStatus: SessionStatus.ACTIVE });
    const match = { ...original, team1EloChange: null, team2EloChange: null, session: { ...original.session, ratingMode: "UNRATED", collaborationVersion: 2 } };
    const tx = Object.assign(createUndoTransactionMock({ match: match as never }), {
      $executeRaw: vi.fn(),
      clubAccess: { findFirst: vi.fn(async ({ where }) => where.clubId === "community-1" ? null : { clubId: "visiting-club", role: "STAFF" }) },
      sessionClub: { findMany: vi.fn().mockResolvedValue([{ clubId: "community-1", role: "HOST", status: "ACCEPTED" }, { clubId: "visiting-club", role: "PARTNER", status: "ACCEPTED" }]) },
    });
    mocks.transaction.mockImplementation(callback => callback(tx));
    await expect(undoCompletedMatchResult({ matchId: match.id, actorUserId: "visiting-operator" })).rejects.toThrow("Your ownership or club access changed");
    expect(tx.clubAccess.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ clubId: "community-1" }) }));
    expect(tx.match.deleteMany).not.toHaveBeenCalled();
    tx.match.findUnique.mockResolvedValue({ ...match, session: { ...match.session, collaborationVersion: 1 } } as never);
    await expect(undoCompletedMatchResult({ matchId: match.id, actorUserId: "visiting-operator" })).resolves.toMatchObject({ ok: true });
    expect(tx.match.deleteMany).toHaveBeenCalledOnce();
  });
  it("rechecks the correcting actor as an admin instead of accepting a downgraded staff grant", async () => {
    const tx = Object.assign(createCorrectionTransactionMock(), {
      $executeRaw: vi.fn(),
      clubAccess: { findFirst: vi.fn(async ({ where }) => where.role.in.includes("STAFF") ? { clubId: "visiting-club", role: "STAFF" } : null) },
      sessionClub: { findMany: vi.fn().mockResolvedValue([{ clubId: "community-1", role: "HOST", status: "ACCEPTED" }, { clubId: "visiting-club", role: "PARTNER", status: "ACCEPTED" }]) },
    });
    mocks.transaction.mockImplementation(callback => callback(tx));
    await expect(correctCompletedMatchScore({ matchId: "match-1", actorUserId: "downgraded-visiting-admin", finalTeam1Score: 18, finalTeam2Score: 21 })).rejects.toThrow("Your ownership or club access changed");
    expect(tx.clubAccess.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ role: { in: ["OWNER", "ADMIN"] } }) }));
    expect(tx.match.update).not.toHaveBeenCalled();
    expect(tx.clubMember.updateMany).not.toHaveBeenCalled();
  });
});
