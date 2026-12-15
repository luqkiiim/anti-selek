import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PartnerPreference,
  PlayerGender,
  SessionMode,
  SessionPool,
  SessionStatus,
} from "@/types/enums";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  invalidTargetResponse: vi.fn(),
  rateLimit: vi.fn(),
  checkInvalidTargetRateLimit: vi.fn(),
  sessionFindUnique: vi.fn(),
  sessionPlayerFindMany: vi.fn(),
  sessionPlayerFindUnique: vi.fn(),
  transaction: vi.fn(),
  playerCreate: vi.fn(),
  sessionPlayerCreate: vi.fn(),
  getSessionOperatorMembership: vi.fn(),
  isAccountSessionPlayer: vi.fn(),
  tryRebuildAutomaticQueuedMatchForSessionId: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: mocks.auth,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    session: {
      findUnique: mocks.sessionFindUnique,
    },
    sessionPlayer: {
      findMany: mocks.sessionPlayerFindMany,
      findUnique: mocks.sessionPlayerFindUnique,
    },
    player: {
      create: mocks.playerCreate,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock("@/lib/rateLimit", () => ({
  checkInvalidTargetRateLimit: mocks.checkInvalidTargetRateLimit,
  invalidTargetResponse: mocks.invalidTargetResponse,
  rateLimit: mocks.rateLimit,
}));

vi.mock("@/lib/sessionCollab", () => ({
  getSessionOperatorMembership: mocks.getSessionOperatorMembership,
  isAccountSessionPlayer: mocks.isAccountSessionPlayer,
}));

vi.mock("../queue-match/shared", () => ({
  tryRebuildAutomaticQueuedMatchForSessionId:
    mocks.tryRebuildAutomaticQueuedMatchForSessionId,
}));

import { POST } from "./route";

function postGuest(body: unknown = { name: "Late Guest" }) {
  return POST(
    new Request("http://localhost/api/sessions/ABC/guests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ code: "ABC" }) }
  );
}

function mockGuestTransaction() {
  mocks.playerCreate.mockResolvedValue({
    id: "guest-1",
    name: "Late Guest",
    elo: 1000,
    gender: PlayerGender.MALE,
    partnerPreference: PartnerPreference.OPEN,
    mixedSideOverride: null,
  });
  mocks.sessionPlayerCreate.mockResolvedValue({});
  mocks.transaction.mockImplementation((callback) =>
    callback({
      session: { findUnique: vi.fn().mockResolvedValue({ id: "session-1", collaborationVersion: 1, status: "ACTIVE" }) },
      player: { create: mocks.playerCreate },
      sessionPlayer: { create: mocks.sessionPlayerCreate },
    })
  );
}

describe("guest route", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.auth.mockResolvedValue({
      user: { id: "admin-1", isAdmin: true },
    });
    mocks.rateLimit.mockResolvedValue(null);
    mocks.checkInvalidTargetRateLimit.mockResolvedValue(null);
    mocks.invalidTargetResponse.mockImplementation(() =>
      Response.json({ error: "Unauthorized" }, { status: 403 })
    );
    mocks.getSessionOperatorMembership.mockResolvedValue(null);
    mocks.isAccountSessionPlayer.mockResolvedValue(true);
    mocks.tryRebuildAutomaticQueuedMatchForSessionId.mockResolvedValue(null);
    mockGuestTransaction();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sets no-catch-up credit and arrival priority for active-session guests", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-1",
      clubId: null,
      status: SessionStatus.ACTIVE,
      mode: SessionMode.MEXICANO,
      poolsEnabled: false,
    });
    mocks.sessionPlayerFindMany.mockResolvedValue([
      { matchesPlayed: 4, matchmakingMatchesCredit: 0 },
      { matchesPlayed: 5, matchmakingMatchesCredit: 0 },
    ]);

    const response = await postGuest();

    expect(response.status).toBe(200);
    expect(mocks.sessionPlayerCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        matchmakingMatchesCredit: 4,
        joinedAt: now,
        ladderEntryAt: now,
        availableSince: now,
        arrivalPriorityAt: now,
      }),
    });
    expect(mocks.tryRebuildAutomaticQueuedMatchForSessionId).toHaveBeenCalledWith(
      "session-1"
    );
  });

  it("compares a guest only with teammates in club vs club", async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-1",
      clubId: "host",
      collabFormat: "INTERCLUB",
      sessionClubs: [{ clubId: "partner", role: "PARTNER", status: "ACCEPTED" }],
      status: SessionStatus.ACTIVE,
      mode: SessionMode.MEXICANO,
    });
    mocks.sessionPlayerFindMany.mockResolvedValue([]);

    const response = await postGuest({ name: "Late Guest", representingClubId: "partner" });

    expect(response.status).toBe(200);
    expect(mocks.sessionPlayerFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { sessionId: "session-1", isPaused: false, representingClubId: "partner" },
    }));
  });

  it("uses the guest's group baseline in active grouped sessions", async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-1",
      clubId: null,
      status: SessionStatus.ACTIVE,
      mode: SessionMode.MEXICANO,
      poolsEnabled: true,
    });
    mocks.sessionPlayerFindMany.mockResolvedValue([
      { matchesPlayed: 6, matchmakingMatchesCredit: 0 },
    ]);

    const response = await postGuest({ name: "Late Guest", pool: SessionPool.A });

    expect(response.status).toBe(200);
    expect(mocks.sessionPlayerFindMany).toHaveBeenCalledWith({
      where: {
        sessionId: "session-1",
        isPaused: false,
        pool: SessionPool.A,
      },
      select: {
        matchesPlayed: true,
        matchmakingMatchesCredit: true,
      },
    });
    expect(mocks.sessionPlayerCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        pool: SessionPool.A,
        matchmakingMatchesCredit: 6,
      }),
    });
  });

  it("does not set arrival priority for waiting-session guests", async () => {
    const now = new Date("2026-05-08T04:10:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-1",
      clubId: null,
      status: SessionStatus.WAITING,
      mode: SessionMode.MEXICANO,
      poolsEnabled: false,
    });

    const response = await postGuest();

    expect(response.status).toBe(200);
    expect(mocks.sessionPlayerCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        matchmakingMatchesCredit: 0,
        arrivalPriorityAt: null,
      }),
    });
    expect(mocks.sessionPlayerFindMany).not.toHaveBeenCalled();
    expect(
      mocks.tryRebuildAutomaticQueuedMatchForSessionId
    ).not.toHaveBeenCalled();
  });

  it("defaults guests in grouped sessions to Social", async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-1",
      clubId: null,
      status: SessionStatus.WAITING,
      mode: SessionMode.MEXICANO,
      poolsEnabled: true,
    });

    const response = await postGuest();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.sessionPlayerCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ pool: SessionPool.B }),
    });
    expect(body.pool).toBe(SessionPool.B);
  });

  it("requires operator access when a null-host session has an accepted linked club", async () => {
    mocks.auth.mockResolvedValue({
      user: { id: "account-player", isAdmin: false },
    });
    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-1",
      clubId: null,
      sessionClubs: [
        { clubId: "linked-club", role: "HOST", status: "ACCEPTED" },
      ],
      status: SessionStatus.ACTIVE,
      mode: SessionMode.MEXICANO,
      poolsEnabled: false,
    });

    const response = await postGuest();

    expect(response.status).toBe(403);
    expect(mocks.getSessionOperatorMembership).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "account-player",
        acceptedOnly: true,
      })
    );
    expect(mocks.isAccountSessionPlayer).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("keeps the participant fallback for a truly clubless session", async () => {
    mocks.auth.mockResolvedValue({
      user: { id: "account-player", isAdmin: false },
    });
    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-1",
      clubId: null,
      sessionClubs: [],
      status: SessionStatus.WAITING,
      mode: SessionMode.MEXICANO,
      poolsEnabled: false,
    });

    const response = await postGuest();

    expect(response.status).toBe(200);
    expect(mocks.isAccountSessionPlayer).toHaveBeenCalledWith(
      expect.anything(),
      "session-1",
      "account-player"
    );
    expect(mocks.transaction).toHaveBeenCalled();
  });
});

vi.mock("@/lib/clubAdmissions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/clubAdmissions")>();
  return { ...actual, admissionTransaction: async (db: { $transaction?: (op: unknown) => unknown }, op: (tx: unknown) => unknown) => db.$transaction ? db.$transaction(op) : op(db) };
});

vi.mock("@/lib/sessionProfileIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessionProfileIdentity")>();
  return { ...actual, assertSessionMutationActor: vi.fn(async () => {}), assertSessionProfileContextsUnambiguous: vi.fn(async () => {}), withSessionProfileRatings: async (_db: unknown, _session: unknown, players: unknown) => players };
});
