import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    session: { findUnique: vi.fn() },
    clubMember: { findFirst: vi.fn() },
    match: { findFirst: vi.fn() },
    sessionPlayer: { findUnique: vi.fn(), findMany: vi.fn() },
    queuedMatch: { findUnique: vi.fn(), delete: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/playerGroupPreferences", () => ({
  applyPendingPlayerGroupChangesInTransaction: vi.fn(),
}));

vi.mock("@/lib/sessionCollab", () => ({
  getAcceptedSessionClubIds: vi.fn(),
  getSessionMembership: vi.fn(),
  getSessionOperatorMembership: vi.fn(),
}));

vi.mock("../queue-match/shared", () => ({
  tryRebuildAutomaticQueuedMatchForCode: vi.fn(),
  tryRebuildQueuedMatchForCode: vi.fn(),
}));

import { auth } from "@/lib/auth";
import { applyPendingPlayerGroupChangesInTransaction } from "@/lib/playerGroupPreferences";
import { prisma } from "@/lib/prisma";
import {
  getAcceptedSessionClubIds,
  getSessionMembership,
  getSessionOperatorMembership,
} from "@/lib/sessionCollab";
import {
  tryRebuildAutomaticQueuedMatchForCode,
  tryRebuildQueuedMatchForCode,
} from "../queue-match/shared";
import { POST } from "./route";

function createRequest(playerId: string, isPaused: boolean, extra: Record<string, unknown> = {}) {
  return new Request("http://localhost/api/sessions/ABC/pause-player", {
    method: "POST",
    body: JSON.stringify({ playerId, isPaused, ...extra }),
  });
}

function mockTransaction(
  updateSpy: ReturnType<typeof vi.fn>,
  queuedMatch: Record<string, unknown> | null = null
) {
  const tx = {
    session: { findUnique: vi.fn().mockResolvedValue({ id: "session-1", collaborationVersion: 1, status: "ACTIVE" }) },
    sessionPlayer: {
      findUnique: prisma.sessionPlayer.findUnique,
      findMany: prisma.sessionPlayer.findMany,
      update: updateSpy,
    },
    queuedMatch: {
      findUnique: vi.fn().mockResolvedValue(queuedMatch),
      delete: vi.fn().mockResolvedValue({}),
    },
    court: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    match: {
      findFirst: prisma.match.findFirst,
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
    callback(tx as never)
  );
  return tx;
}

describe("pause player route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue({
      user: { id: "global-admin-account", isAdmin: true },
    } as never);
    vi.mocked(prisma.clubMember.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1",
      clubId: null,
      type: "POINTS",
      status: "ACTIVE",
    } as never);
    vi.mocked(getAcceptedSessionClubIds).mockResolvedValue([] as never);
    vi.mocked(getSessionMembership).mockResolvedValue(null as never);
    vi.mocked(getSessionOperatorMembership).mockResolvedValue(null as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue(null);
    vi.mocked(tryRebuildAutomaticQueuedMatchForCode).mockResolvedValue(null);
    vi.mocked(tryRebuildQueuedMatchForCode).mockResolvedValue(null);
    vi.mocked(applyPendingPlayerGroupChangesInTransaction).mockResolvedValue({
      appliedCount: 0,
      appliedUserIds: [],
      automaticQueueInvalidated: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("credits a returning player against their own club after games were missed", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1", status: "ACTIVE", collabFormat: "INTERCLUB",
    } as never);
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: new Date("2026-05-08T04:00:00.000Z"),
      inactiveSeconds: 0,
      representingClubId: "club-a",
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue({
      id: "completed-match-1",
    } as never);
    vi.mocked(prisma.sessionPlayer.findMany).mockResolvedValue([
      { matchesPlayed: 2, matchmakingMatchesCredit: 0 },
      { matchesPlayed: 3, matchmakingMatchesCredit: 1 },
      { matchesPlayed: 4, matchmakingMatchesCredit: 0 },
    ] as never);

    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("late-player", false), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(prisma.sessionPlayer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ representingClubId: "club-a", isPaused: false }),
      })
    );
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isPaused: false,
          pausedAt: null,
          availableSince: now,
          ladderEntryAt: now,
          arrivalPriorityAt: now,
          inactiveSeconds: { increment: 600 },
          matchmakingMatchesCredit: 3,
        }),
      })
    );
    expect(tryRebuildAutomaticQueuedMatchForCode).toHaveBeenCalledWith("ABC");
  });

  it("uses the resumed player's group baseline in grouped sessions", async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1",
      clubId: null,
      type: "POINTS",
      status: "ACTIVE",
      poolsEnabled: true,
    } as never);
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: new Date("2026-05-08T04:00:00.000Z"),
      inactiveSeconds: 0,
      matchesPlayed: 0,
      matchmakingMatchesCredit: 0,
      pool: "A",
    } as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue({ id: "completed-match-1" } as never);
    vi.mocked(prisma.sessionPlayer.findMany).mockResolvedValue([
      { matchesPlayed: 5, matchmakingMatchesCredit: 0 },
    ] as never);
    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("late-player", false), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(prisma.sessionPlayer.findMany).toHaveBeenCalledWith({
      where: {
        sessionId: "session-1",
        playerId: { not: "late-player" },
        isPaused: false,
        pool: "A",
      },
      select: {
        matchesPlayed: true,
        matchmakingMatchesCredit: true,
      },
    });
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ matchmakingMatchesCredit: 5 }),
      })
    );
  });

  it("credits a short resumed player when another match completed while paused", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: new Date("2026-05-08T04:09:30.000Z"),
      inactiveSeconds: 0,
      matchesPlayed: 0,
      matchmakingMatchesCredit: 0,
    } as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue({
      id: "completed-match-1",
    } as never);
    vi.mocked(prisma.sessionPlayer.findMany).mockResolvedValue([
      { matchesPlayed: 4, matchmakingMatchesCredit: 0 },
      { matchesPlayed: 5, matchmakingMatchesCredit: 0 },
    ] as never);

    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("late-player", false), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isPaused: false,
          pausedAt: null,
          availableSince: now,
          ladderEntryAt: now,
          arrivalPriorityAt: now,
          inactiveSeconds: { increment: 30 },
          matchmakingMatchesCredit: 4,
        }),
      })
    );
    expect(tryRebuildAutomaticQueuedMatchForCode).toHaveBeenCalledWith("ABC");
  });

  it("blocks quick-access users from pausing players", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "quick-access-account", isAdmin: false, isQuickAccess: true },
    } as never);

    const response = await POST(createRequest("active-player", true), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(403);
    expect(prisma.sessionPlayer.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("denies an owned Player self-pause without active club access", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "account-owner", isAdmin: false },
    } as never);
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1",
      clubId: "club-1",
      type: "POINTS",
      status: "ACTIVE",
    } as never);
    vi.mocked(prisma.clubMember.findFirst).mockResolvedValue({
      id: "player-profile-1", ownerUserId: "account-owner",
    } as never);
    vi.mocked(getAcceptedSessionClubIds).mockResolvedValue(["club-1"] as never);
    vi.mocked(getSessionMembership).mockResolvedValue(null as never);

    const response = await POST(createRequest("player-profile-1", true), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(403);
    expect(prisma.sessionPlayer.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("allows an active MEMBER to self-pause a Player with a different account id", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "account-owner", isAdmin: false },
    } as never);
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1",
      clubId: "club-1",
      type: "POINTS",
      status: "ACTIVE",
    } as never);
    vi.mocked(prisma.clubMember.findFirst).mockResolvedValue({
      id: "player-profile-1", ownerUserId: "account-owner",
    } as never);
    vi.mocked(getAcceptedSessionClubIds).mockResolvedValue(["club-1"] as never);
    vi.mocked(getSessionMembership).mockResolvedValue({
      clubId: "club-1",
      role: "MEMBER",
    } as never);
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: null,
      inactiveSeconds: 0,
      matchesPlayed: 0,
      matchmakingMatchesCredit: 0,
      pool: "A",
    } as never);
    const updateSpy = vi.fn(async ({ data }) => ({ id: "player-profile-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("player-profile-1", true), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(getSessionMembership).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "account-owner",
        acceptedOnly: true,
      })
    );
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isPaused: true }) })
    );
  });

  it("clears skip-next state when pausing a player", async () => {
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: null,
      inactiveSeconds: 0,
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);

    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("active-player", true), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isPaused: true,
          skipNextMatchAt: null,
          skipNextMatchRequestedById: null,
        }),
      })
    );
  });

  it("releases all pending players when pausing cancels a manual queue", async () => {
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: null,
      inactiveSeconds: 0,
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);
    const manualQueue = {
      id: "queue-1",
      isAutomatic: false,
      matchmakingReasonJson: JSON.stringify({ legacy: "present" }),
      team1Player1Id: "active-player",
      team1Player2Id: "p2",
      team2Player1Id: "p3",
      team2Player2Id: "p4",
    };
    const updateSpy = vi.fn(async ({ data }) => ({ id: "player-1", ...data }));
    const tx = mockTransaction(updateSpy, manualQueue);

    const response = await POST(createRequest("active-player", true), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(applyPendingPlayerGroupChangesInTransaction).toHaveBeenCalledWith(
      tx,
      {
        sessionId: "session-1",
        userIds: ["active-player", "p2", "p3", "p4"],
      }
    );
    expect(tryRebuildQueuedMatchForCode).toHaveBeenCalledWith("ABC");
  });

  it("transactionally pauses a court player and clears their current match", async () => {
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: null,
      inactiveSeconds: 0,
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue({
      id: "court-match-1",
      team1Player1Id: "active-player",
      team1Player2Id: "p2",
      team2Player1Id: "p3",
      team2Player2Id: "p4",
    } as never);
    const updateSpy = vi.fn(async ({ data }) => ({ id: "player-1", ...data }));
    const tx = mockTransaction(updateSpy);

    const response = await POST(createRequest("active-player", true, {
      courtId: "court-1",
      currentMatchId: "court-match-1",
    }), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(tx.court.updateMany).toHaveBeenCalledWith({
      where: {
        id: "court-1",
        sessionId: "session-1",
        currentMatchId: "court-match-1",
      },
      data: { currentMatchId: null },
    });
    expect(tx.match.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "court-match-1",
        sessionId: "session-1",
        courtId: "court-1",
        status: { in: ["PENDING", "IN_PROGRESS"] },
      }),
    }));
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ isPaused: true }),
    }));
    expect(applyPendingPlayerGroupChangesInTransaction).toHaveBeenCalledWith(tx, {
      sessionId: "session-1",
      userIds: ["active-player", "p2", "p3", "p4"],
    });
    expect(tryRebuildAutomaticQueuedMatchForCode).not.toHaveBeenCalled();
    expect(tryRebuildQueuedMatchForCode).not.toHaveBeenCalled();
  });

  it("rejects a stale court match before pausing the player", async () => {
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: null,
      inactiveSeconds: 0,
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue(null);
    const updateSpy = vi.fn();
    mockTransaction(updateSpy);

    const response = await POST(createRequest("active-player", true, {
      courtId: "court-1",
      currentMatchId: "stale-match",
    }), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(409);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not allow a player to clear their court by pausing themselves", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "account-owner", isAdmin: false },
    } as never);
    vi.mocked(prisma.clubMember.findFirst).mockResolvedValue({
      id: "active-player",
      ownerUserId: "account-owner",
    } as never);
    const updateSpy = vi.fn();
    mockTransaction(updateSpy);

    const response = await POST(createRequest("active-player", true, {
      courtId: "court-1",
      currentMatchId: "court-match-1",
    }), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).not.toBe(200);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("does not pause the player when the court no longer references the match", async () => {
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: null,
      inactiveSeconds: 0,
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue({
      id: "court-match-1",
      team1Player1Id: "active-player",
      team1Player2Id: "p2",
      team2Player1Id: "p3",
      team2Player2Id: "p4",
    } as never);
    const updateSpy = vi.fn();
    const tx = mockTransaction(updateSpy);
    tx.court.updateMany.mockResolvedValue({ count: 0 });

    const response = await POST(createRequest("active-player", true, {
      courtId: "court-1",
      currentMatchId: "court-match-1",
    }), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(409);
    expect(tx.match.deleteMany).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("does not release pending groups when pausing cancels an automatic queue", async () => {
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: null,
      inactiveSeconds: 0,
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);
    const updateSpy = vi.fn(async ({ data }) => ({ id: "player-1", ...data }));
    mockTransaction(updateSpy, {
      id: "queue-1",
      isAutomatic: true,
      matchmakingReasonJson: null,
      team1Player1Id: "active-player",
      team1Player2Id: "p2",
      team2Player1Id: "p3",
      team2Player2Id: "p4",
    });

    const response = await POST(createRequest("active-player", true), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(applyPendingPlayerGroupChangesInTransaction).not.toHaveBeenCalled();
  });

  it("keeps earlier completed turns when no match finishes during a Club Play break", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-08T04:10:00Z"));
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1", type: "CLUB_PLAY", status: "ACTIVE", clubId: null,
    } as never);
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      availableSince: new Date("2026-05-08T04:01:00Z"),
      pausedAt: new Date("2026-05-08T04:07:00Z"),
      matchesPlayed: 2, matchmakingMatchesCredit: 1, inactiveSeconds: 0,
    } as never);
    const update = vi.fn(async ({ data }) => data);
    mockTransaction(update);
    const response = await POST(createRequest("active-player", false), { params: Promise.resolve({ code: "ABC" }) });
    expect(response.status).toBe(200);
    expect(update.mock.calls[0][0].data).toMatchObject({
      availableSince: undefined, ladderEntryAt: undefined, matchmakingMatchesCredit: 1,
    });
  });

  it("does not reset queue time or credit when no match completed while paused", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: new Date("2026-05-08T04:09:30.000Z"),
      inactiveSeconds: 0,
      matchesPlayed: 3,
      matchmakingMatchesCredit: 4,
    } as never);

    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("active-player", false), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(prisma.sessionPlayer.findMany).not.toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isPaused: false,
          pausedAt: null,
          availableSince: undefined,
          ladderEntryAt: undefined,
          arrivalPriorityAt: undefined,
          inactiveSeconds: { increment: 30 },
          matchmakingMatchesCredit: 4,
        }),
      })
    );
    expect(tryRebuildAutomaticQueuedMatchForCode).not.toHaveBeenCalled();
  });

  it("does not reset queue time or credit after a long pause with no completed match", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: new Date("2026-05-08T04:00:00.000Z"),
      inactiveSeconds: 0,
      matchesPlayed: 0,
      matchmakingMatchesCredit: 0,
    } as never);

    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("late-player", false), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(prisma.sessionPlayer.findMany).not.toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          availableSince: undefined,
          ladderEntryAt: undefined,
          arrivalPriorityAt: undefined,
          inactiveSeconds: { increment: 600 },
          matchmakingMatchesCredit: 0,
        }),
      })
    );
    expect(tryRebuildAutomaticQueuedMatchForCode).not.toHaveBeenCalled();
  });

  it("does not set arrival priority for a real resume before the session is active", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "session-1",
      clubId: null,
      type: "POINTS",
      status: "WAITING",
    } as never);
    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: new Date("2026-05-08T04:00:00.000Z"),
      inactiveSeconds: 0,
      matchesPlayed: 0,
      matchmakingMatchesCredit: 0,
    } as never);
    vi.mocked(prisma.match.findFirst).mockResolvedValue({
      id: "completed-match-1",
    } as never);
    vi.mocked(prisma.sessionPlayer.findMany).mockResolvedValue([
      { matchesPlayed: 2, matchmakingMatchesCredit: 0 },
    ] as never);

    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("late-player", false), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          availableSince: now,
          ladderEntryAt: now,
          arrivalPriorityAt: undefined,
          inactiveSeconds: { increment: 600 },
          matchmakingMatchesCredit: 2,
        }),
      })
    );
    expect(tryRebuildAutomaticQueuedMatchForCode).not.toHaveBeenCalled();
  });

  it("excludes matches involving the resumed player from the advancement check", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    vi.mocked(prisma.sessionPlayer.findUnique).mockResolvedValue({
      pausedAt: new Date("2026-05-08T04:09:00.000Z"),
      inactiveSeconds: 0,
      matchesPlayed: 1,
      matchmakingMatchesCredit: 0,
    } as never);

    const updateSpy = vi.fn(async ({ data }) => ({ id: "session-player-1", ...data }));
    mockTransaction(updateSpy);

    const response = await POST(createRequest("resumed-player", false), {
      params: Promise.resolve({ code: "ABC" }),
    });

    expect(response.status).toBe(200);
    expect(prisma.match.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: {
            OR: expect.arrayContaining([
              { team1Player1Id: "resumed-player" },
              { team1Player2Id: "resumed-player" },
              { team2Player1Id: "resumed-player" },
              { team2Player2Id: "resumed-player" },
            ]),
          },
        }),
      })
    );
    expect(prisma.sessionPlayer.findMany).not.toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          availableSince: undefined,
          ladderEntryAt: undefined,
          arrivalPriorityAt: undefined,
          inactiveSeconds: { increment: 60 },
          matchmakingMatchesCredit: 0,
        }),
      })
    );
  });

  it('rejects pause changes after the session ends', async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValue({id:'session-1',clubId:null,type:'POINTS',status:'COMPLETED'} as never);
    const response = await POST(createRequest('player-1', true), {params:Promise.resolve({code:'ABC'})});
    expect(response.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

vi.mock("@/lib/clubAdmissions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/clubAdmissions")>();
  return { ...actual, admissionTransaction: async (db: { $transaction?: (op: unknown) => unknown }, op: (tx: unknown) => unknown) => db.$transaction ? db.$transaction(op) : op(db) };
});

vi.mock("@/lib/sessionProfileIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessionProfileIdentity")>();
  return { ...actual,
    assertSessionMutationActor: vi.fn(async () => {}),
    getSessionParticipantOwners: async (_db: unknown, session: { id: string; clubId: string }, ids: string[]) => {
      const member = await prisma.clubMember.findFirst({ where: { playerId: ids[0], clubId: session.clubId } });
      const actor = await auth();
      const access = await getSessionMembership(prisma, { session, userId: actor!.user!.id!, acceptedOnly: true });
      return new Map(ids.map(id => [id, access ? member?.ownerUserId ?? null : null]));
    },
  };
});
