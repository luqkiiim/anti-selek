import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SessionBalanceMetric,
  SessionCollabFormat,
  SessionCrossoverFrequency,
  SessionMatchmakingStyle,
  SessionMode,
  SessionPairingMode,
  SessionScoringType,
  SessionStatus,
  SessionType,
} from "@/types/enums";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/playerIdentity", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/playerIdentity")>(),
  getAccountClubContext: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    session: { findUnique: vi.fn() },
    clubMember: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/playerGroupPreferences", () => ({
  applyPendingPlayerGroupChangesInTransaction: vi.fn(),
}));
vi.mock("@/lib/sessionCollab", () => ({
  getAcceptedSessionClubIds: vi.fn(async () => []),
  getPlayerClubBadges: vi.fn(async () => new Map()),
  getSessionAdminMembership: vi.fn(async () => null),
  getSessionMembership: vi.fn(async () => null),
  getSessionOperatorMembership: vi.fn(async () => null),
  isAccountSessionPlayer: vi.fn(async () => true),
  withPlayerClubBadges: vi.fn((players) => players),
}));
vi.mock("@/lib/clubElo", () => ({
  getClubEloByUserId: vi.fn(async () => new Map()),
  withClubElo: vi.fn((players) => players),
}));
vi.mock("./queue-match/shared", () => ({
  tryRebuildQueuedMatchForSessionId: vi.fn(),
}));

import { auth } from "@/lib/auth";
import { applyPendingPlayerGroupChangesInTransaction } from "@/lib/playerGroupPreferences";
import { prisma } from "@/lib/prisma";
import { getAccountClubContext } from "@/lib/playerIdentity";
import { getSessionOperatorMembership } from "@/lib/sessionCollab";
import { GET, PATCH } from "./route";

const baseSession = {
  id: "session-1",
  clubId: "club-1",
  status: SessionStatus.WAITING,
  collabFormat: SessionCollabFormat.FREE_PLAY,
  poolAssignmentsInitialized: true,
  courts: [
    {
      id: "court-1",
      courtNumber: 1,
      currentMatchId: null,
      _count: { matches: 0 },
    },
  ],
};

function updatedSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "session-1",
    name: "Friday games",
    type: SessionType.POINTS,
    mode: SessionMode.MEXICANO,
    scoringType: SessionScoringType.POINTS,
    matchmakingStyle: SessionMatchmakingStyle.BALANCED,
    balanceMetric: SessionBalanceMetric.SESSION_POINTS,
    pairingMode: SessionPairingMode.OPEN,
    autoQueueEnabled: true,
    respectPlayerRest: true,
    poolsEnabled: false,
    crossoverFrequency: SessionCrossoverFrequency.BALANCED,
    courts: [{ id: "court-1", courtNumber: 1, label: null }],
    players: [],
    ...overrides,
  };
}

function transactionDouble(queuedMatch: unknown = null) {
  return {
    session: {
      findUnique: vi.fn().mockResolvedValue({ ...baseSession, courts: baseSession.courts.map(court => ({ ...court, matches: [] })) }),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    sessionPlayer: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    clubMember: { findMany: vi.fn().mockResolvedValue([]) },
    court: {
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    queuedMatch: {
      findUnique: vi.fn().mockResolvedValue(queuedMatch),
      deleteMany: vi.fn().mockResolvedValue({ count: queuedMatch ? 1 : 0 }),
    },
  };
}

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/sessions/session-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("session settings route", () => {
  it("returns the viewer Account ID and owned Player ID without exposing owner IDs", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "account-1", isAdmin: false } } as never);
    const player = { id: "player-1", ownerUserId: "account-1", name: "Alex", avatarKey: null, elo: 1200, gender: "MALE", partnerPreference: "OPEN", mixedSideOverride: null };
    const currentMatch = {
      id: "match-live", createdAt: new Date("2026-05-01T10:00:00Z"), status: "IN_PROGRESS",
      team1ClubId: null, team2ClubId: null, team1Score: null, team2Score: null, completedAt: null,
      scoreSubmittedByUserId: "account-1", scoreSubmittedByPlayerId: "player-1",
      matchmakingReasonJson: null, courtGroupType: null, poolASeatCount: null, poolBSeatCount: null,
      team1Player1: { id: "player-1", name: "Alex", avatarKey: null },
      team1Player2: { id: "player-2", name: "Bea", avatarKey: null },
      team2Player1: { id: "player-3", name: "Casey", avatarKey: null },
      team2Player2: { id: "player-4", name: "Dev", avatarKey: null },
    };
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1", code: "ABC123", name: "Session", clubId: null,
      status: SessionStatus.ACTIVE, isTest: false, type: SessionType.POINTS,
      collabFormat: SessionCollabFormat.FREE_PLAY, sessionClubs: [],
      club: null, courts: [{ id: "court-1", courtNumber: 1, currentMatch: currentMatch as never }],
      players: [{ id: "appearance-1", sessionId: "session-1", playerId: "player-1", player }],
      matches: [{ id: "match-history", createdAt: new Date("2026-05-01T10:00:00Z"), team1Player1Id: "player-1", team1Player2Id: "player-2", team2Player1Id: "player-3", team2Player2Id: "player-4", team1ClubId: null, team2ClubId: null, team1Score: 15, team2Score: 14, winnerTeam: 1, status: "COMPLETED", completedAt: new Date("2026-05-01T10:30:00Z"), scoreSubmittedByUserId: "account-1", scoreSubmittedByPlayerId: "player-1", courtGroupType: null, poolASeatCount: null, poolBSeatCount: null }],
      queuedMatch: null,
    } as never);

    const response = await GET(new Request("http://localhost/api/sessions/ABC123"), { params: Promise.resolve({ code: "ABC123" }) });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.viewerUserId).toBe("account-1");
    expect(body.viewerPlayerId).toBe("player-1");
    expect(body.players[0].player).not.toHaveProperty("ownerUserId");
    expect(body.courts[0].currentMatch).toMatchObject({ scoreSubmittedByUserId: "account-1", scoreSubmittedByPlayerId: "player-1" });
    expect(body.matches[0]).toMatchObject({ scoreSubmittedByUserId: "account-1", scoreSubmittedByPlayerId: "player-1" });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAccountClubContext).mockResolvedValue({ canOperate: false } as never);
    vi.mocked(getSessionOperatorMembership).mockResolvedValue(null);
    vi.mocked(auth).mockResolvedValue({
      user: { id: "admin-1", isAdmin: true },
    } as never);
    vi.mocked(applyPendingPlayerGroupChangesInTransaction).mockResolvedValue({
      appliedCount: 0,
      appliedUserIds: [],
      automaticQueueInvalidated: false,
    });
  });

  it("allows a host operator to rename a waiting session and returns the trimmed name", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "host-1", isAdmin: false } } as never);
    vi.mocked(getSessionOperatorMembership).mockResolvedValue({ clubId: "club-1", role: "STAFF" } as never);
    vi.mocked(getAccountClubContext).mockResolvedValue({ canOperate: true } as never);
    vi.mocked(prisma.session.findUnique)
      .mockResolvedValueOnce(baseSession as never)
      .mockResolvedValueOnce(updatedSession({ name: "Saturday games" }) as never);
    const tx = transactionDouble();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));

    const response = await PATCH(request({ name: "  Saturday games  ", autoQueueEnabled: true, respectPlayerRest: true }), {
      params: Promise.resolve({ code: "session-1" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ name: "Saturday games" });
    expect(getAccountClubContext).toHaveBeenCalledWith(prisma, { userId: "host-1", clubId: "club-1" });
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { id: "session-1", status: SessionStatus.WAITING },
      data: { name: "Saturday games" },
    });
  });

  it.each(["", "   ", null, 42, {}, []])("rejects an invalid session name %j", async (name) => {
    const response = await PATCH(request({ name, autoQueueEnabled: true, respectPlayerRest: true }), {
      params: Promise.resolve({ code: "session-1" }),
    });
    expect(response.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([SessionStatus.ACTIVE, SessionStatus.COMPLETED])("rejects renaming a %s session", async (status) => {
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce({ ...baseSession, status } as never);
    const response = await PATCH(request({ name: "New name", autoQueueEnabled: true, respectPlayerRest: true }), {
      params: Promise.resolve({ code: "session-1" }),
    });
    expect(response.status).toBe(409);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("blocks a partner operator from renaming the host session", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "partner-1", isAdmin: false } } as never);
    vi.mocked(getSessionOperatorMembership).mockResolvedValue({ clubId: "partner-club", role: "ADMIN" } as never);
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce(baseSession as never);
    const response = await PATCH(request({ name: "New name", autoQueueEnabled: true, respectPlayerRest: true }), {
      params: Promise.resolve({ code: "session-1" }),
    });
    expect(response.status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("blocks an ordinary member from renaming", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "member-1", isAdmin: false } } as never);
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce(baseSession as never);
    const response = await PATCH(request({ name: "New name", autoQueueEnabled: true, respectPlayerRest: true }), {
      params: Promise.resolve({ code: "session-1" }),
    });
    expect(response.status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("blocks quick access from renaming even with operator access", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "quick-1", isQuickAccess: true, isAdmin: false } } as never);
    const response = await PATCH(request({ name: "New name", autoQueueEnabled: true, respectPlayerRest: true }), {
      params: Promise.resolve({ code: "session-1" }),
    });
    expect(response.status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects renaming if the session starts during the save", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce(baseSession as never);
    const tx = transactionDouble();
    tx.session.updateMany.mockResolvedValue({ count: 0 });
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    const response = await PATCH(request({
      name: "New name",
      autoQueueEnabled: true, respectPlayerRest: true,
    }), { params: Promise.resolve({ code: "session-1" }) });
    expect(response.status).toBe(409);
    expect(tx.session.update).not.toHaveBeenCalled();
    expect(tx.court.createMany).not.toHaveBeenCalled();
    expect(tx.court.deleteMany).not.toHaveBeenCalled();
  });

  it("updates operational settings and clears the queue atomically", async () => {
    vi.mocked(prisma.session.findUnique)
      .mockResolvedValueOnce(baseSession as never)
      .mockResolvedValueOnce(
        updatedSession({
          autoQueueEnabled: false,
          respectPlayerRest: false,
        }) as never
      );
    const tx = transactionDouble();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
      callback(tx as never)
    );

    const response = await PATCH(
      request({
        autoQueueEnabled: false,
        respectPlayerRest: false,
        courtLabels: [],
      }),
      { params: Promise.resolve({ code: "session-1" }) }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      autoQueueEnabled: false,
      respectPlayerRest: false,
      queuedMatch: null,
    });
    expect(tx.queuedMatch.deleteMany).toHaveBeenCalledWith({
      where: { sessionId: "session-1" },
    });
  });

  it("releases pending players when disabling auto queue cancels a manual queue", async () => {
    const manualQueue = {
      id: "queue-1",
      isAutomatic: false,
      team1Player1Id: "p1",
      team1Player2Id: "p2",
      team2Player1Id: "p3",
      team2Player2Id: "p4",
    };
    vi.mocked(prisma.session.findUnique)
      .mockResolvedValueOnce(baseSession as never)
      .mockResolvedValueOnce(updatedSession({ autoQueueEnabled: false }) as never);
    const tx = transactionDouble(manualQueue);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
      callback(tx as never)
    );

    const response = await PATCH(
      request({
        autoQueueEnabled: false,
        respectPlayerRest: true,
        courtLabels: [],
      }),
      { params: Promise.resolve({ code: "session-1" }) }
    );

    expect(response.status).toBe(200);
    expect(applyPendingPlayerGroupChangesInTransaction).toHaveBeenCalledWith(
      tx,
      { sessionId: "session-1", userIds: ["p1", "p2", "p3", "p4"] }
    );
  });

  it("changes active court availability while retaining an ongoing match and completed history", async () => {
    const liveMatch = { id: "live-1", matchmakingReasonJson: null, team1Player1: { id: "p1", name: "One" }, team1Player2: { id: "p2", name: "Two" }, team2Player1: { id: "p3", name: "Three" }, team2Player2: { id: "p4", name: "Four" } };
    vi.mocked(prisma.session.findUnique)
      .mockResolvedValueOnce({ ...baseSession, status: SessionStatus.ACTIVE } as never)
      .mockResolvedValueOnce(updatedSession({ courts: [{ id: "court-1", courtNumber: 1, currentMatch: liveMatch }] }) as never);
    const tx = transactionDouble();
    tx.session.findUnique.mockResolvedValue({ status: SessionStatus.ACTIVE, courts: [
      { courtNumber: 1, currentMatchId: "live-1", matches: [{ id: "live-1" }] },
      { courtNumber: 2, currentMatchId: null, matches: [] },
      { courtNumber: 3, currentMatchId: null, matches: [] },
    ] } as never);
    vi.mocked(prisma.$transaction).mockImplementation(async callback => callback(tx as never));
    const response = await PATCH(request({ courtCount: 1, autoQueueEnabled: false, respectPlayerRest: true }), { params: Promise.resolve({ code: "session-1" }) });
    expect(response.status).toBe(200);
    expect((await response.json()).courts[0].currentMatch.id).toBe("live-1");
    expect(tx.court.updateMany).toHaveBeenCalledWith({ where: { sessionId: "session-1", courtNumber: { gt: 1 } }, data: { isActive: false } });
    expect(tx.court.deleteMany).not.toHaveBeenCalled();
    expect(tx.sessionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it("reopens retained courts without creating duplicate courts", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce(baseSession as never).mockResolvedValueOnce(updatedSession() as never);
    const tx = transactionDouble();
    tx.session.findUnique.mockResolvedValue({ status: SessionStatus.ACTIVE, courts: [1, 2, 3].map(courtNumber => ({ courtNumber, currentMatchId: null, matches: [] })) } as never);
    vi.mocked(prisma.$transaction).mockImplementation(async callback => callback(tx as never));
    const response = await PATCH(request({ courtCount: 3, autoQueueEnabled: false, respectPlayerRest: true }), { params: Promise.resolve({ code: "session-1" }) });
    expect(response.status).toBe(200);
    expect(tx.court.createMany).not.toHaveBeenCalled();
    expect(tx.court.updateMany).toHaveBeenCalledWith({ where: { sessionId: "session-1", courtNumber: { lte: 3 } }, data: { isActive: true } });
  });

  it("rejects a count change if the session completes during the save", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce({ ...baseSession, status: SessionStatus.ACTIVE } as never);
    const tx = transactionDouble();
    tx.session.findUnique.mockResolvedValue({ status: SessionStatus.COMPLETED, courts: [] } as never);
    vi.mocked(prisma.$transaction).mockImplementation(async callback => callback(tx as never));
    const response = await PATCH(request({ courtCount: 2, autoQueueEnabled: true, respectPlayerRest: true }), { params: Promise.resolve({ code: "session-1" }) });
    expect(response.status).toBe(409);
    expect(tx.court.updateMany).not.toHaveBeenCalled();
    expect(tx.session.update).not.toHaveBeenCalled();
  });

  it.each([null, 0, 11, 1.5, "3"])("rejects invalid court quantity %j", async courtCount => {
    const response = await PATCH(request({ courtCount, autoQueueEnabled: true, respectPlayerRest: true }), { params: Promise.resolve({ code: "session-1" }) });
    expect(response.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([1, 0])("only saves Level Match settings while the format is still current (%i rows updated)", async (count) => {
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce({
      ...baseSession,
      type: SessionType.RACE,
      matchmakingStyle: SessionMatchmakingStyle.LEVEL_MATCH,
    } as never);
    if (count) {
      vi.mocked(prisma.session.findUnique).mockResolvedValueOnce(
        updatedSession({
          type: SessionType.RACE,
          mode: SessionMode.MIXICANO,
          matchmakingStyle: SessionMatchmakingStyle.LEVEL_MATCH,
          pairingMode: SessionPairingMode.MIXED,
          courts: [
            { id: "court-1", courtNumber: 1, label: "Show" },
            { id: "court-2", courtNumber: 2, label: null },
          ],
        }) as never
      );
    }
    const tx = transactionDouble();
    tx.session.updateMany.mockResolvedValue({ count });
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
      callback(tx as never)
    );

    const response = await PATCH(
      request({
        autoQueueEnabled: true,
        respectPlayerRest: true,
        courtLabels: [
          { courtNumber: 1, label: "Show" },
          { courtNumber: 2, label: "" },
        ],
        gameplaySettings: {
          matchmakingStyle: SessionMatchmakingStyle.LEVEL_MATCH,
          balanceMetric: SessionBalanceMetric.SESSION_POINTS,
          pairingMode: SessionPairingMode.MIXED,
          poolsEnabled: false,
          crossoverFrequency: SessionCrossoverFrequency.BALANCED,
          courtCount: 2,
        },
      }),
      { params: Promise.resolve({ code: "session-1" }) }
    );

    const responsePayload = await response.clone().json();
    expect(response.status, JSON.stringify(responsePayload)).toBe(count ? 200 : 409);
    if (!count) expect(responsePayload).toEqual({ error: "Session settings changed. Refresh and try again." });
    expect(tx.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: baseSession.id, status: SessionStatus.WAITING,
          type: SessionType.RACE, matchmakingStyle: SessionMatchmakingStyle.LEVEL_MATCH,
        },
        data: expect.objectContaining({
          type: SessionType.RACE,
          mode: SessionMode.MIXICANO,
          matchmakingStyle: SessionMatchmakingStyle.LEVEL_MATCH,
        }),
      })
    );
    expect(tx.court.createMany).toHaveBeenCalledWith({
      data: [{ sessionId: "session-1", courtNumber: 2 }],
    });
  });

  it("rejects switching an existing session to retired Level Match", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce({
      ...baseSession,
      type: SessionType.CLUB_PLAY,
      matchmakingStyle: SessionMatchmakingStyle.CLUB_PLAY,
    } as never);
    const response = await PATCH(request({
      autoQueueEnabled: true,
      respectPlayerRest: true,
      gameplaySettings: {
        matchmakingStyle: SessionMatchmakingStyle.LEVEL_MATCH,
        balanceMetric: SessionBalanceMetric.SESSION_POINTS,
        pairingMode: SessionPairingMode.OPEN,
        poolsEnabled: false,
        crossoverFrequency: SessionCrossoverFrequency.BALANCED,
        courtCount: 1,
      },
    }), { params: Promise.resolve({ code: "session-1" }) });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Level Match is retired. Choose another matchmaking style." });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects gameplay changes after the tournament starts", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      ...baseSession,
      status: SessionStatus.ACTIVE,
    } as never);

    const response = await PATCH(
      request({
        autoQueueEnabled: true,
        respectPlayerRest: true,
        courtLabels: [],
        gameplaySettings: {
          matchmakingStyle: SessionMatchmakingStyle.SOCIAL,
          balanceMetric: SessionBalanceMetric.RATING,
          pairingMode: SessionPairingMode.OPEN,
          poolsEnabled: false,
          crossoverFrequency: SessionCrossoverFrequency.BALANCED,
          courtCount: 1,
        },
      }),
      { params: Promise.resolve({ code: "session-1" }) }
    );

    expect(response.status).toBe(409);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([1, 0])("writes Club Play only while the session is still waiting (%i rows updated)", async (count) => {
    const expectedSettings = {
      type: SessionType.CLUB_PLAY,
      mode: SessionMode.MEXICANO,
      matchmakingStyle: SessionMatchmakingStyle.CLUB_PLAY,
      balanceMetric: SessionBalanceMetric.RATING,
      pairingMode: SessionPairingMode.OPEN,
      poolsEnabled: false,
    };
    vi.mocked(prisma.session.findUnique).mockResolvedValueOnce(baseSession as never);
    if (count) vi.mocked(prisma.session.findUnique).mockResolvedValueOnce(updatedSession(expectedSettings) as never);
    const tx = transactionDouble();
    tx.session.updateMany.mockResolvedValue({ count });
    vi.mocked(prisma.$transaction).mockImplementation(async callback => callback(tx as never));

    const response = await PATCH(request({
      autoQueueEnabled: true,
      respectPlayerRest: true,
      gameplaySettings: {
        matchmakingStyle: SessionMatchmakingStyle.CLUB_PLAY,
        balanceMetric: SessionBalanceMetric.SESSION_POINTS,
        pairingMode: SessionPairingMode.OPEN,
        poolsEnabled: true,
        crossoverFrequency: SessionCrossoverFrequency.BALANCED,
        courtCount: 1,
      },
    }), { params: Promise.resolve({ code: "session-1" }) });

    expect(response.status).toBe(count ? 200 : 409);
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { id: "session-1", status: SessionStatus.WAITING },
      data: expect.objectContaining(expectedSettings),
    });
    expect(tx.sessionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it("rejects player groups for club vs club tournaments", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      ...baseSession,
      collabFormat: SessionCollabFormat.INTERCLUB,
    } as never);

    const response = await PATCH(
      request({
        autoQueueEnabled: true,
        respectPlayerRest: true,
        courtLabels: [],
        gameplaySettings: {
          matchmakingStyle: SessionMatchmakingStyle.BALANCED,
          balanceMetric: SessionBalanceMetric.RATING,
          pairingMode: SessionPairingMode.OPEN,
          poolsEnabled: true,
          crossoverFrequency: SessionCrossoverFrequency.BALANCED,
          courtCount: 1,
        },
      }),
      { params: Promise.resolve({ code: "session-1" }) }
    );

    expect(response.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses to close a court with an unfinished match", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      ...baseSession,
      courts: [
        baseSession.courts[0],
        {
          id: "court-2",
          courtNumber: 2,
          currentMatchId: "match-live",
          _count: { matches: 1 },
        },
      ],
    } as never);

    const tx = transactionDouble();
    tx.session.findUnique.mockResolvedValue({ ...baseSession, courts: [
      { courtNumber: 1, currentMatchId: null, matches: [] },
      { courtNumber: 2, currentMatchId: "match-live", matches: [] },
    ] } as never);
    vi.mocked(prisma.$transaction).mockImplementation(async callback => callback(tx as never));
    const response = await PATCH(
      request({
        autoQueueEnabled: true,
        respectPlayerRest: true,
        courtLabels: [{ courtNumber: 1, label: "" }],
        gameplaySettings: {
          matchmakingStyle: SessionMatchmakingStyle.BALANCED,
          balanceMetric: SessionBalanceMetric.SESSION_POINTS,
          pairingMode: SessionPairingMode.OPEN,
          poolsEnabled: false,
          crossoverFrequency: SessionCrossoverFrequency.BALANCED,
          courtCount: 1,
        },
      }),
      { params: Promise.resolve({ code: "session-1" }) }
    );

    expect(response.status).toBe(409);
    expect(tx.court.updateMany).not.toHaveBeenCalled();
  });

  it("restores legacy group assignments from club preferences once", async () => {
    vi.mocked(prisma.session.findUnique)
      .mockResolvedValueOnce({
        ...baseSession,
        poolAssignmentsInitialized: false,
      } as never)
      .mockResolvedValueOnce(updatedSession({ poolsEnabled: true }) as never);
    const tx = transactionDouble();
    tx.sessionPlayer.findMany.mockResolvedValue([
      { playerId: "competitive", isGuest: false },
      { playerId: "social", isGuest: false },
      { playerId: "guest", isGuest: true },
    ]);
    tx.clubMember.findMany.mockResolvedValue([
      { playerId: "competitive", preferredPool: "A" },
      { playerId: "social", preferredPool: "B" },
    ]);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
      callback(tx as never)
    );

    const response = await PATCH(
      request({
        autoQueueEnabled: true,
        respectPlayerRest: true,
        courtLabels: [],
        gameplaySettings: {
          matchmakingStyle: SessionMatchmakingStyle.BALANCED,
          balanceMetric: SessionBalanceMetric.SESSION_POINTS,
          pairingMode: SessionPairingMode.OPEN,
          poolsEnabled: true,
          crossoverFrequency: SessionCrossoverFrequency.BALANCED,
          courtCount: 1,
        },
      }),
      { params: Promise.resolve({ code: "session-1" }) }
    );

    expect(response.status).toBe(200);
    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(1, {
      where: { sessionId: "session-1" },
      data: { pool: "B", pendingPool: null },
    });
    expect(tx.sessionPlayer.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        sessionId: "session-1",
        playerId: { in: ["competitive"] },
      },
      data: { pool: "A", pendingPool: null },
    });
  });
});

vi.mock("@/lib/sessionProfileIdentity", () => ({
  assertSessionMutationActor: vi.fn(async () => {}),
  getSessionParticipantOwners: async () => {
    const session = await prisma.session.findUnique({ where: { id: "session-1" }, include: { players: { include: { player: true } } } });
    return new Map((session?.players ?? []).map((p: { playerId: string; player: { ownerUserId: string | null } }) => [p.playerId, p.player.ownerUserId]));
  },
  getEligibleSessionProfiles: async () => [],
  withSessionProfileRatings: async (_db: unknown, _session: unknown, players: unknown) => players,
}));

vi.mock("@/lib/clubAdmissions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/clubAdmissions")>();
  return { ...actual, admissionTransaction: async (db: { $transaction: (op: unknown) => unknown }, op: unknown) => db.$transaction(op) };
});
