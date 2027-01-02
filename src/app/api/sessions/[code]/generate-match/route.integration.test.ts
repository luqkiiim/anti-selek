import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockedFunction } from "vitest";
import { getClearCourtsNextUp } from "@/lib/clearSessionCourts";
import {
  MatchStatus,
  MixedSide,
  PartnerPreference,
  PlayerGender,
  SessionMode,
  SessionMatchmakingStyle,
  SessionPool,
  SessionStatus,
  SessionType,
} from "@/types/enums";

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(),
}));

type RouteHandler = typeof import("./route")["POST"];
type PrismaInstance = typeof import("@/lib/prisma")["prisma"];
type RebuildAutomaticQueuedMatchForSessionId =
  typeof import("../queue-match/shared")["tryRebuildAutomaticQueuedMatchForSessionId"];

const tempDatabaseFile = path.resolve(
  process.cwd(),
  "prisma",
  `generate-match-route-${randomUUID()}.db`
);
const tempDatabaseUrl = `file:${tempDatabaseFile.replace(/\\/g, "/")}`;
const mutableEnv = process.env as Record<string, string | undefined>;
const previousEnv = {
  DATABASE_URL: mutableEnv.DATABASE_URL,
  TURSO_DATABASE_URL: mutableEnv.TURSO_DATABASE_URL,
  TURSO_AUTH_TOKEN: mutableEnv.TURSO_AUTH_TOKEN,
  NODE_ENV: mutableEnv.NODE_ENV,
};

let prisma: PrismaInstance;
let POST: RouteHandler;
let GET_SESSION: typeof import("../route")["GET"];
let DELETE_QUEUE: typeof import("../queue-match/route")["DELETE"];
let POST_QUEUE: typeof import("../queue-match/route")["POST"];
let POST_ASSIGN_QUEUE: typeof import("../queue-match/assign/route")["POST"];
let mockedAuth: MockedFunction<typeof import("@/lib/auth")["auth"]>;
let rebuildAutomaticQueuedMatchForSessionId: RebuildAutomaticQueuedMatchForSessionId;


function getSelectedIds(match: {
  team1Player1Id?: string;
  team1Player2Id?: string;
  team2Player1Id?: string;
  team2Player2Id?: string;
  team1Player1?: { id: string };
  team1Player2?: { id: string };
  team2Player1?: { id: string };
  team2Player2?: { id: string };
}) {
  const selectedIds = [
    match.team1Player1Id ?? match.team1Player1?.id,
    match.team1Player2Id ?? match.team1Player2?.id,
    match.team2Player1Id ?? match.team2Player1?.id,
    match.team2Player2Id ?? match.team2Player2?.id,
  ];

  if (selectedIds.some((playerId) => typeof playerId !== "string")) {
    throw new Error("Expected four selected user ids.");
  }

  return selectedIds as string[];
}

function createReasonJson({
  selectedIds,
  team1,
  team2,
}: {
  selectedIds: [string, string, string, string];
  team1: [string, string];
  team2: [string, string];
}) {
  return JSON.stringify({
    version: 1,
    source: "v3",
    sessionType: SessionType.POINTS,
    sessionMode: SessionMode.MEXICANO,
    selectedUserIds: selectedIds,
    team1UserIds: team1,
    team2UserIds: team2,
    summary: ["Stored queued reason."],
    metrics: {
      fairnessBand: 0,
      selectedMatchCounts: [0, 0, 0, 0],
      balanceGap: 0,
      partnerRepeatPenalty: 0,
      opponentRepeatPenalty: 0,
      exactRematchPenalty: 0,
      restTurnRange: 0,
      minimumRestTurns: 0,
      totalRestTurns: 0,
      targetPool: null,
      missedPool: null,
      mixedMode: false,
    },
  });
}

async function removeDatabaseFiles() {
  await Promise.all(
    ["", "-journal", "-shm", "-wal"].map((suffix) =>
      fs.rm(`${tempDatabaseFile}${suffix}`, { force: true })
    )
  );
}

async function createClubAdmin(prefix: string) {
  const adminUserId = `${prefix}-admin`;
  const clubId = `${prefix}-community`;

  await prisma.user.create({
    data: {
      id: adminUserId,
      email: `${prefix}-admin@example.com`,
      passwordHash: "test-password-hash",
      name: `${prefix} Admin`,
      gender: PlayerGender.MALE,
    },
  });

  await prisma.club.create({
    data: {
      id: clubId,
      name: `${prefix} Community ${randomUUID()}`,
      createdById: adminUserId,
    },
  });

  await prisma.player.create({ data: { id: `player-${adminUserId}`, name: `${prefix} Admin Player`, ownerUserId: adminUserId, gender: PlayerGender.MALE } });
  await prisma.clubMember.create({ data: { clubId, playerId: `player-${adminUserId}` } });
  await prisma.clubAccess.create({ data: { clubId, userId: adminUserId, role: "OWNER" } });

  mockedAuth.mockResolvedValue({
    user: {
      id: adminUserId,
      isAdmin: false,
    },
  } as never);

  return { adminUserId, clubId };
}

async function createUsers(
  prefix: string,
  players: Array<{
    key: string;
    gender?: PlayerGender;
    partnerPreference?: PartnerPreference;
    mixedSideOverride?: MixedSide | null;
    elo?: number;
  }>
) {
  await prisma.user.createMany({ data: players.map(player => ({ id: `account-${prefix}-${player.key}`, email: `${prefix}-${player.key}@example.com`, passwordHash: "test-password-hash", name: `${prefix}-${player.key}` })) });
  await prisma.player.createMany({
    data: players.map((player) => ({
      id: `${prefix}-${player.key}`,
      name: `${prefix}-${player.key}`,
      ownerUserId: `account-${prefix}-${player.key}`,
      gender: player.gender ?? PlayerGender.MALE,
      partnerPreference: player.partnerPreference ?? PartnerPreference.OPEN,
      mixedSideOverride: player.mixedSideOverride ?? null,
      elo: player.elo ?? 1000,
    })),
  });
}

async function createSessionWithCourtsAndPlayers({
  prefix,
  clubId,
  type,
  mode,
  autoQueueEnabled = true,
  poolsEnabled = false,
  players,
  courtIds,
}: {
  prefix: string;
  clubId: string;
  type: SessionType;
  mode: SessionMode;
  autoQueueEnabled?: boolean;
  poolsEnabled?: boolean;
  players: Array<{
    playerId: string;
    isGuest?: boolean;
    representingClubId?: string | null;
    profileClubId?: string | null;
    participantAccountId?: string | null;
    gender?: PlayerGender;
    partnerPreference?: PartnerPreference;
    mixedSideOverride?: MixedSide | null;
    matchesPlayed?: number;
    matchmakingMatchesCredit?: number;
    availableSince?: Date;
    joinedAt?: Date;
    arrivalPriorityAt?: Date | null;
    pool?: SessionPool;
  }>;
  courtIds: string[];
}) {
  const sessionId = `${prefix}-session`;
  const code = `${prefix}-code`;

  await prisma.session.create({
    data: {
      id: sessionId,
      code,
      clubId,
      name: `${prefix} Session`,
      type,
      mode,
      status: SessionStatus.ACTIVE,
      autoQueueEnabled,
      poolsEnabled,
      poolAName: poolsEnabled ? "Competitive" : null,
      poolBName: poolsEnabled ? "Social" : null,
      players: {
        create: players.map((player) => ({
          playerId: player.playerId,
          isGuest: player.isGuest ?? false,
          representingClubId: player.representingClubId ?? null,
          profileClubId: player.profileClubId ?? null,
          participantAccountId: player.participantAccountId ?? null,
          gender: player.gender ?? PlayerGender.MALE,
          partnerPreference:
            player.partnerPreference ?? PartnerPreference.OPEN,
          mixedSideOverride: player.mixedSideOverride ?? null,
          matchesPlayed: player.matchesPlayed ?? 0,
          matchmakingMatchesCredit: player.matchmakingMatchesCredit ?? 0,
          availableSince:
            player.availableSince ?? new Date("2026-04-04T00:00:00Z"),
          joinedAt: player.joinedAt ?? new Date("2026-04-04T00:00:00Z"),
          arrivalPriorityAt: player.arrivalPriorityAt ?? null,
          pool: poolsEnabled
            ? player.pool ?? SessionPool.B
            : SessionPool.A,
        })),
      },
      courts: {
        create: courtIds.map((courtId, index) => ({
          id: courtId,
          courtNumber: index + 1,
        })),
      },
    },
  });

  return { sessionId, code };
}

async function postGenerateMatch(
  code: string,
  body: Record<string, unknown>
) {
  return POST(
    new Request(`http://localhost/api/sessions/${code}/generate-match`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    {
      params: Promise.resolve({ code }),
    }
  );
}

beforeAll(async () => {
  mutableEnv.DATABASE_URL = tempDatabaseUrl;
  mutableEnv.TURSO_DATABASE_URL = "";
  mutableEnv.TURSO_AUTH_TOKEN = "";
  mutableEnv.NODE_ENV = "test";

  await removeDatabaseFiles();
  await fs.writeFile(tempDatabaseFile, "");

  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { cwd: process.cwd(), env: process.env as NodeJS.ProcessEnv, stdio: "pipe" });

  vi.resetModules();
  (globalThis as { prisma?: PrismaInstance }).prisma = undefined;

  const authModule = await import("@/lib/auth");
  mockedAuth = vi.mocked(authModule.auth);

  const prismaModule = await import("@/lib/prisma");
  prisma = prismaModule.prisma;

  const routeModule = await import("./route");
  POST = routeModule.POST;
  GET_SESSION = (await import("../route")).GET;
  ({ DELETE: DELETE_QUEUE, POST: POST_QUEUE } = await import("../queue-match/route"));
  POST_ASSIGN_QUEUE = (await import("../queue-match/assign/route")).POST;

  const queueModule = await import("../queue-match/shared");
  rebuildAutomaticQueuedMatchForSessionId =
    queueModule.tryRebuildAutomaticQueuedMatchForSessionId;
});

describe("doubles match selection", () => {
  async function setup(upperCount = 4, lowerCount = 4, clubPlay = false) {
    const prefix = `doubles-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const courtId = `${prefix}-court`;
    const roster = [
      ...Array.from({ length: 4 }, (_, i) => ({ key: `busy${i}` })),
      ...Array.from({ length: upperCount }, (_, i) => i === 0
        ? { key: "override", gender: PlayerGender.FEMALE, mixedSideOverride: MixedSide.UPPER }
        : { key: `upper${i}` }),
      ...Array.from({ length: lowerCount }, (_, i) => ({
        key: `lower${i}`, gender: PlayerGender.FEMALE, partnerPreference: PartnerPreference.FEMALE_FLEX,
      })),
    ];
    await createUsers(prefix, roster);
    const playerIds = roster.map(({ key }) => `${prefix}-${key}`);
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix, clubId, type: clubPlay ? SessionType.CLUB_PLAY : SessionType.POINTS,
      mode: SessionMode.MIXICANO, courtIds: [courtId], autoQueueEnabled: !clubPlay,
      players: roster.map((player, i) => ({ ...player, playerId: playerIds[i] })),
    });
    if (clubPlay) await prisma.session.update({
      where: { id: sessionId },
      data: { matchmakingStyle: SessionMatchmakingStyle.CLUB_PLAY, balanceMetric: "RATING", pairingMode: "MIXED" },
    });
    const current = await prisma.match.create({ data: {
      sessionId, courtId, status: MatchStatus.IN_PROGRESS,
      team1Player1Id: playerIds[0], team1Player2Id: playerIds[1],
      team2Player1Id: playerIds[2], team2Player2Id: playerIds[3],
    } });
    await prisma.court.update({ where: { id: courtId }, data: { currentMatchId: current.id } });

    const params = { params: Promise.resolve({ code }) };
    const postQueue = (body: Record<string, unknown>) => POST_QUEUE(new Request(
      `http://localhost/api/sessions/${code}/queue-match`,
      { method: "POST", body: JSON.stringify(body) },
    ), params);
    const pause = async (playerId: string) => {
      const { POST: postPause } = await import("../pause-player/route");
      return postPause(new Request(`http://localhost/api/sessions/${code}/pause-player`, {
        method: "POST", body: JSON.stringify({ playerId, isPaused: true }),
      }), params);
    };
    return {
      sessionId, code, courtId, current, params, postQueue, pause,
      upper: playerIds.slice(4, 4 + upperCount), lower: playerIds.slice(4 + upperCount),
    };
  }

  it.each(["MENS", "WOMENS"] as const)("queues %s using the same session-side overrides as an open court", async (matchType) => {
    const f = await setup();
    const response = await f.postQueue({ matchType });
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload.queuedMatch.requestedMatchType).toBe(matchType);
    expect(getSelectedIds(payload.queuedMatch).sort()).toEqual((matchType === "MENS" ? f.upper : f.lower).sort());

    const session = await GET_SESSION(new Request(`http://localhost/api/sessions/${f.code}`), f.params);
    expect((await session.json()).queuedMatch).toMatchObject({ requestedMatchType: matchType });
  });

  it("preserves the type for reshuffles and replacements and leaves a failed edit intact", async () => {
    const f = await setup(5);
    const created = await (await f.postQueue({ matchType: "MENS" })).json();
    const originalIds = getSelectedIds(created.queuedMatch);
    const reshuffled = await f.postQueue({ reshuffle: true, excludeUserId: originalIds[0] });
    const shuffled = (await reshuffled.json()).queuedMatch;
    expect(reshuffled.status).toBe(200);
    expect(shuffled.requestedMatchType).toBe("MENS");
    expect(getSelectedIds(shuffled).sort()).toEqual(f.upper.filter(id => id !== originalIds[0]).sort());

    const replaced = await f.postQueue({ replaceUserId: getSelectedIds(shuffled)[0] });
    const updated = (await replaced.json()).queuedMatch;
    expect(replaced.status).toBe(200);
    expect(updated.requestedMatchType).toBe("MENS");
    expect(getSelectedIds(updated)).toContain(originalIds[0]);

    const women = await setup();
    const queued = (await (await women.postQueue({ matchType: "WOMENS" })).json()).queuedMatch;
    expect((await women.postQueue({ replaceUserId: getSelectedIds(queued)[0] })).status).toBe(409);
    const saved = await prisma.queuedMatch.findUniqueOrThrow({ where: { sessionId: women.sessionId } });
    expect(getSelectedIds(saved)).toEqual(getSelectedIds(queued));
    expect(saved.requestedMatchType).toBe("WOMENS");
  });

  it("repairs a paused player's reservation and clears the queue when its type becomes unfillable", async () => {
    const f = await setup(4, 5);
    const queued = (await (await f.postQueue({ matchType: "WOMENS" })).json()).queuedMatch;
    const [firstPaused] = getSelectedIds(queued);
    const repairResponse = await f.pause(firstPaused);
    const repaired = (await repairResponse.json()).queuedMatch;
    expect(repairResponse.status).toBe(200);
    expect(repaired).toMatchObject({ id: queued.id, requestedMatchType: "WOMENS" });
    expect(getSelectedIds(repaired).sort()).toEqual(f.lower.filter(id => id !== firstPaused).sort());

    const clearResponse = await f.pause(getSelectedIds(repaired)[0]);
    expect(clearResponse.status).toBe(200);
    expect((await clearResponse.json()).queuedMatch).toBeNull();
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId: f.sessionId } })).toBeNull();
  });

  it("allows one host request to reserve the single queue slot", async () => {
    const f = await setup();
    const results = await Promise.all([f.postQueue({ matchType: "MENS" }), f.postQueue({ matchType: "WOMENS" })]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const winner = (await results.find(({ ok }) => ok)!.json()).queuedMatch;
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId: f.sessionId } }))
      .toMatchObject({ id: winner.id, requestedMatchType: winner.requestedMatchType });
  });

  it("reserves the slot during repair and leaves an open court empty if the chosen side is unfillable", async () => {
    const f = await setup();
    const created = (await (await f.postQueue({ matchType: "WOMENS" })).json()).queuedMatch;
    const { markTypedQueuesForRefresh } = await import("@/lib/queuedMatchInvalidation");
    const { reconcileSessionQueueAfterCourtChange } = await import("@/app/api/matches/_lib/reconcileSessionQueue");
    await prisma.$transaction(async (tx) => {
      await tx.sessionPlayer.update({
        where: { sessionId_playerId: { sessionId: f.sessionId, playerId: getSelectedIds(created)[0] } },
        data: { isPaused: true },
      });
      await markTypedQueuesForRefresh(tx, { id: created.id });
    });
    expect((await f.postQueue({ matchType: "MENS" })).status).toBe(409);

    await prisma.match.update({ where: { id: f.current.id }, data: { status: MatchStatus.COMPLETED, completedAt: new Date() } });
    await prisma.court.update({ where: { id: f.courtId }, data: { currentMatchId: null } });
    const reconciled = await reconcileSessionQueueAfterCourtChange(f.sessionId, { generateAutomaticIfMissing: true });
    expect(reconciled).toMatchObject({ autoAssignedMatch: null, queuedMatch: null, queuedMatchCleared: true });
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId: f.sessionId } })).toBeNull();
  });

  it.each(["MENS", "WOMENS"] as const)("reshuffles an occupied court as %s while reserving the queue", async (matchType) => {
    const f = await setup();
    const originalIds = getSelectedIds(f.current);
    const originalLower = [originalIds[1], originalIds[3]];
    await prisma.sessionPlayer.updateMany({
      where: { sessionId: f.sessionId, playerId: { in: originalLower } },
      data: { gender: PlayerGender.FEMALE, partnerPreference: PartnerPreference.FEMALE_FLEX },
    });
    const reserved = await prisma.queuedMatch.create({ data: {
      sessionId: f.sessionId,
      team1Player1Id: f.upper[2], team1Player2Id: f.lower[2],
      team2Player1Id: f.upper[3], team2Player2Id: f.lower[3],
    } });
    const response = await postGenerateMatch(f.code, {
      courtId: f.courtId, forceReshuffle: true, expectedMatchId: f.current.id,
      expectedScoreRevision: f.current.scoreRevision, matchType,
    });
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(200);
    const expected = matchType === "MENS"
      ? [originalIds[0], originalIds[2], ...f.upper.slice(0, 2)]
      : [...originalLower, ...f.lower.slice(0, 2)];
    expect(getSelectedIds(payload).sort()).toEqual(expected.sort());
    expect(await prisma.match.findUnique({ where: { id: f.current.id } })).toBeNull();
    expect(await prisma.court.findUnique({ where: { id: f.courtId } })).toMatchObject({ currentMatchId: payload.id });
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId: f.sessionId } })).toEqual(reserved);
  });

  it("preserves the match and score drafts on shortages and stale confirmations", async () => {
    const f = await setup(4, 3);
    const saved = await prisma.match.update({
      where: { id: f.current.id }, data: { scoreRevision: 1, team1Score: 21, team2Score: 18 },
    });
    const reshuffle = (expectedMatchId: string, expectedScoreRevision: number) => postGenerateMatch(f.code, {
      courtId: f.courtId, forceReshuffle: true, matchType: "WOMENS", expectedMatchId, expectedScoreRevision,
    });
    expect((await reshuffle("another-match", 1)).status).toBe(409);
    expect((await reshuffle(f.current.id, 0)).status).toBe(409);
    expect((await reshuffle(f.current.id, 1)).status).toBe(400);
    expect(await prisma.match.findUnique({ where: { id: f.current.id } })).toEqual(saved);
    expect(await prisma.court.findUnique({ where: { id: f.courtId } })).toMatchObject({ currentMatchId: f.current.id });
  });

  it("rolls back the replacement if the score changes after the matchup was selected", async () => {
    const f = await setup();
    const { replaceCurrentCourtMatchAssignment } = await import("./assignments");
    const saved = await prisma.match.update({
      where: { id: f.current.id }, data: { scoreRevision: 1, team1Score: 21, team2Score: 18 },
    });
    await expect(replaceCurrentCourtMatchAssignment({
      sessionId: f.sessionId, courtId: f.courtId, currentMatchId: f.current.id,
      expectedScoreRevision: f.current.scoreRevision,
      matchType: "WOMENS", selectedIds: f.lower,
      partition: { team1: [f.lower[0], f.lower[1]], team2: [f.lower[2], f.lower[3]] },
    })).rejects.toMatchObject({ status: 409 });
    expect(await prisma.match.findUnique({ where: { id: f.current.id } })).toEqual(saved);
    expect(await prisma.court.findUnique({ where: { id: f.courtId } })).toMatchObject({ currentMatchId: f.current.id });
  });

  it("keeps the original match if a new queue reserves a selected player", async () => {
    const f = await setup();
    const { replaceCurrentCourtMatchAssignment } = await import("./assignments");
    const queued = await prisma.queuedMatch.create({ data: {
      sessionId: f.sessionId,
      team1Player1Id: f.upper[0], team1Player2Id: f.lower[0],
      team2Player1Id: f.upper[1], team2Player2Id: f.lower[1],
    } });
    await expect(replaceCurrentCourtMatchAssignment({
      sessionId: f.sessionId, courtId: f.courtId, currentMatchId: f.current.id,
      expectedScoreRevision: f.current.scoreRevision,
      matchType: "WOMENS", selectedIds: f.lower,
      partition: { team1: [f.lower[0], f.lower[1]], team2: [f.lower[2], f.lower[3]] },
    })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("reserved") });
    expect(await prisma.match.findUnique({ where: { id: f.current.id } })).toEqual(f.current);
    expect(await prisma.court.findUnique({ where: { id: f.courtId } })).toMatchObject({ currentMatchId: f.current.id });
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId: f.sessionId } })).toEqual(queued);
  });

  it("keeps the requested doubles lineup when a Club Play court opens", async () => {
    const f = await setup(4, 4, true);
    const queued = await f.postQueue({ matchType: "WOMENS" });
    const { queuedMatch } = await queued.json();
    expect(queued.status).toBe(200);
    await prisma.match.update({ where: { id: f.current.id }, data: { status: MatchStatus.COMPLETED, completedAt: new Date() } });
    await prisma.court.update({ where: { id: f.courtId }, data: { currentMatchId: null } });
    const assigned = await POST_ASSIGN_QUEUE(new Request(`http://localhost/api/sessions/${f.code}/queue-match/assign`, {
      method: "POST",
    }), f.params);
    const payload = await assigned.json();
    expect(assigned.status, JSON.stringify(payload)).toBe(200);
    expect(getSelectedIds(payload)).toEqual(getSelectedIds(queuedMatch));
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId: f.sessionId } })).toBeNull();
  });
});

describe("Club Play assignments", () => {
  async function setup(
    played: number[], mode = SessionMode.MEXICANO, poolsEnabled = false, prefix = `club-play-${randomUUID().slice(0, 8)}`,
  ) {
    const { clubId } = await createClubAdmin(prefix);
    const keys = played.map((_count, index) => `p${index}`);
    const playerIds = keys.map((key) => `${prefix}-${key}`);
    const courtIds = [1, 2, 3].map((number) => `${prefix}-court-${number}`);
    const genderAt = (index: number) => index < 6 ? PlayerGender.MALE : PlayerGender.FEMALE;
    await createUsers(prefix, keys.map((key, index) => ({ key, gender: genderAt(index) })));
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix, clubId, type: SessionType.CLUB_PLAY, mode, courtIds, autoQueueEnabled: false, poolsEnabled,
      players: playerIds.map((playerId, index) => ({
        playerId, matchesPlayed: played[index], gender: genderAt(index),
        partnerPreference: index < 6 ? PartnerPreference.OPEN : PartnerPreference.FEMALE_FLEX,
        pool: index % 2 ? SessionPool.A : SessionPool.B,
      })),
    });
    await prisma.session.update({
      where: { id: sessionId },
      data: { matchmakingStyle: SessionMatchmakingStyle.CLUB_PLAY, balanceMetric: "RATING", pairingMode: mode === SessionMode.MIXICANO ? "MIXED" : "OPEN" },
    });
    return { sessionId, code, clubId, courtIds, playerIds };
  }

  it("loads each player's first pre-game rating even when the court lineup changes", async () => {
    const { loadSessionRecordById } = await import("./shared");
    const { sessionId, clubId, courtIds, playerIds } = await setup(Array(5).fill(0));
    const [a, b, c, d, late] = playerIds;
    // Insert in reverse completion order. The second game matters for the
    // newcomer, but its rating for a returning player must not replace the first.
    for (const [time, partner, beforeElo] of [[2, late, 1020], [1, b, 1000]] as const) {
      const match = await prisma.match.create({ data: {
        sessionId, courtId: courtIds[0], status: MatchStatus.COMPLETED, completedAt: new Date(time * 1000),
        team1Player1Id: a, team1Player2Id: partner, team2Player1Id: c, team2Player2Id: d,
      } });
      await prisma.matchEloAdjustment.createMany({ data: [
        { matchId: match.id, clubId, playerId: a, beforeElo, delta: 20, afterElo: beforeElo + 20 },
        { matchId: match.id, clubId, playerId: partner, beforeElo: 930, delta: 20, afterElo: 950 },
      ] });
    }
    const session = await loadSessionRecordById(sessionId);
    expect(session?.clubPlayEntryRatings).toEqual(new Map([[a, 1000], [b, 930], [late, 930]]));
  });

  it.each(["Clear court", "Clear all courts"])("redraws tied Club Play partners after %s", async (scope) => {
    const { sessionId, code, courtIds, playerIds } = await setup([0, 0, 0, 0], SessionMode.MIXICANO);
    const { POST: clearAll } = await import("../courts/clear/route");
    const courtId = courtIds[0];
    const partners: string[] = [];
    for (let draw = 0; draw < 4; draw++) {
      const response = await postGenerateMatch(code, { courtId });
      expect(response.status).toBe(200);
      const match = await response.json();
      const ids = getSelectedIds(match);
      expect([...ids].sort()).toEqual(playerIds);
      partners.push(ids[ids.indexOf(playerIds[0]) ^ 1]);

      const cleared = scope === "Clear court"
        ? await postGenerateMatch(code, { courtId, undoCurrentMatch: true })
        : await clearAll(new Request(`http://localhost/api/sessions/${code}/courts/clear`, {
          method: "POST", body: JSON.stringify({ courts: [{ courtId, matchId: match.id, scoreRevision: 0 }], nextUp: null }),
        }), { params: Promise.resolve({ code }) });
      expect(cleared.status).toBe(200);
      expect(await prisma.match.count({ where: { sessionId } })).toBe(0);
    }
    expect(new Set(partners.slice(0, 3)).size).toBe(3);
    expect(partners[3]).not.toBe(partners[2]);
    expect(await prisma.sessionPlayer.count({ where: { sessionId, matchesPlayed: { gt: 0 } } })).toBe(0);
  });

  it("redraws three courts from all 23 players after Clear all courts", async () => {
    // Fix the session ID so this example has reproducible overlap.
    const { sessionId, code, courtIds } = await setup(Array(23).fill(0), SessionMode.MEXICANO, false, "redraw-23");
    await prisma.session.update({ where: { id: sessionId }, data: { autoQueueEnabled: true } });
    const { POST: clearAll } = await import("../courts/clear/route");
    async function draw() {
      const response = await postGenerateMatch(code, { courtIds });
      expect(response.status).toBe(200);
      const matches = await prisma.match.findMany({ where: { sessionId } });
      expect(matches).toHaveLength(3);
      const ids = matches.flatMap(getSelectedIds);
      expect(new Set(ids).size).toBe(12);
      return { matches, ids };
    }
    const first = await draw();
    const courts = first.matches.map(({ courtId, id, scoreRevision }) => ({ courtId, matchId: id, scoreRevision }));
    const nextUp = getClearCourtsNextUp(await prisma.queuedMatch.findUnique({ where: { sessionId } }));
    const cleared = await clearAll(new Request(`http://localhost/api/sessions/${code}/courts/clear`, {
      method: "POST", body: JSON.stringify({ courts, nextUp }),
    }), { params: Promise.resolve({ code }) });
    expect(cleared.status).toBe(200);
    expect(await prisma.match.count({ where: { sessionId } })).toBe(0);
    expect(await prisma.queuedMatch.count({ where: { sessionId } })).toBe(0);
    const second = await draw();
    const newcomers = second.ids.filter(id => !first.ids.includes(id));
    expect(newcomers.length).toBeGreaterThan(0);
    expect(newcomers.length).toBeLessThan(11);
    expect(await prisma.sessionPlayer.count({ where: { sessionId, matchesPlayed: { gt: 0 } } })).toBe(0);
  });

  it("fills the largest legal batch across saved groups and records started Mixed categories", async () => {
    const { sessionId, code, courtIds, playerIds } = await setup(Array(8).fill(0), SessionMode.MIXICANO, true);
    const response = await postGenerateMatch(code, { courtIds });
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload.matches.flatMap(getSelectedIds).sort()).toEqual([...playerIds].sort());
    expect(payload.matches.map((match: { matchmakingReason: { clubPlayMatchType: { category: string } } }) =>
      match.matchmakingReason.clubPlayMatchType.category).sort()).toEqual(["MIXED", "UPPER"]);
    const rows = await prisma.match.findMany({ where: { sessionId } });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.courtGroupType === null && row.status === MatchStatus.IN_PROGRESS)).toBe(true);
  });

  it("counts finishes only while available across a late join and repeated breaks", async () => {
    const { loadSessionRecordById } = await import("./shared");
    const { buildMatchmakingState, getRankedCandidates } = await import("./selection");
    const { sessionId, code, playerIds, courtIds } = await setup(Array(7).fill(0), SessionMode.MIXICANO);
    const { POST: guest } = await import("../guests/route");
    const { POST: pause } = await import("../pause-player/route");
    const { POST: score } = await import("@/app/api/matches/[id]/score/route");
    const params = { params: Promise.resolve({ code }) };
    const post = (path: string, body: object) => new Request("http://localhost/api/" + path, {
      method: "POST", body: JSON.stringify(body),
    });
    const finish = async (id: string) => {
      const response = await score(post("matches/" + id + "/score", {
        team1Score: 21, team2Score: 18, scoreRevision: 0,
      }), { params: Promise.resolve({ id }) });
      expect(response.status, await response.text()).toBe(200);
    };
    const seat = (playerId: string) => prisma.sessionPlayer.findUniqueOrThrow({
      where: { sessionId_playerId: { sessionId, playerId } },
    });

    async function waitingTurns() {
      const session = (await loadSessionRecordById(sessionId))!;
      const { busyPlayerIds } = await buildMatchmakingState(session);
      const { rankedCandidates } = getRankedCandidates(session, busyPlayerIds);
      return new Map(rankedCandidates.map((player) => [player.userId, player.restTurns]));
    }

    const first = await (await postGenerateMatch(code, { courtId: courtIds[0] })).json();
    await finish(first.id);
    const playerId = playerIds.find((id) => !getSelectedIds(first).includes(id) && id !== playerIds[6])!;
    const setPaused = async (isPaused: boolean, target = playerId) => {
      const response = await pause(post("sessions/" + code + "/pause-player", { playerId: target, isPaused }), params);
      expect(response.status, await response.text()).toBe(200);
    };
    expect((await waitingTurns()).get(playerId)).toBe(1);
    await setPaused(true);
    expect((await waitingTurns()).has(playerId)).toBe(false);
    await setPaused(false);
    expect((await waitingTurns()).get(playerId)).toBe(1);

    const original = await seat(playerId);
    await setPaused(true);
    const joined = await guest(post("sessions/" + code + "/guests", {
      name: "Late guest", initialElo: 1000, gender: PlayerGender.FEMALE,
    }), params);
    const late = await joined.json();
    expect(joined.ok, JSON.stringify(late)).toBe(true);
    expect(await seat(late.id)).toMatchObject({ matchesPlayed: 0, matchmakingMatchesCredit: 1 });

    expect((await waitingTurns()).get(late.id)).toBe(0);
    const second = await (await postGenerateMatch(code, { courtId: courtIds[0] })).json();
    expect(getSelectedIds(second)).not.toContain(playerId);
    // Starting a game on another court must not count as a completed turn.
    const stillWaiting = playerIds.find((id) => id !== playerId && !getSelectedIds(second).includes(id))!;
    const during = await waitingTurns();
    expect(during.get(stillWaiting)).toBe(getSelectedIds(first).includes(stillWaiting) ? 0 : 1);
    await finish(second.id);
    await setPaused(false);
    const returning = await seat(playerId);
    expect(returning).toMatchObject({ isPaused: false, matchesPlayed: 0, matchmakingMatchesCredit: 1 });
    expect(returning.availableSince).toEqual(original.availableSince);
    expect(returning.ladderEntryAt.getTime()).toBeGreaterThan(original.ladderEntryAt.getTime());

    let after = await waitingTurns();
    expect(after.get(playerId)).toBe(1);
    expect(after.get(late.id)).toBe(getSelectedIds(second).includes(late.id) ? 0 : 1);
    expect(after.get(stillWaiting)).toBe(during.get(stillWaiting)! + 1);

    // Keep both players off this court so we can compare waiting across breaks.
    const others = playerIds.slice(0, 6).filter((id) => id !== playerId);
    const playOthers = async () => {
      const response = await postGenerateMatch(code, {
        courtId: courtIds[0],
        manualTeams: { team1: others.slice(0, 2), team2: others.slice(2, 4) },
      });
      const match = await response.json();
      expect(response.status, JSON.stringify(match)).toBe(200);
      await finish(match.id);
    };
    const lateTurns = after.get(late.id)!;
    await playOthers();
    await playOthers();
    expect((await waitingTurns()).get(playerId)).toBe(3);
    await setPaused(true);
    await setPaused(true, late.id);
    await playOthers();
    await setPaused(true); // A repeated pause request must preserve the original start.
    await setPaused(false);
    await setPaused(false, late.id);
    expect((await waitingTurns()).get(playerId)).toBe(3);
    expect((await waitingTurns()).get(late.id)).toBe(lateTurns + 2);

    await playOthers();
    await setPaused(true, late.id);
    await playOthers();
    await playOthers();
    await setPaused(false, late.id);
    await setPaused(false, late.id);
    after = await waitingTurns();
    expect(after.get(playerId)).toBe(6);
    expect(after.get(late.id)).toBe(lateTurns + 3);

    const next = await postGenerateMatch(code, { courtIds: courtIds.slice(0, 2) });
    const result = await next.json();
    expect(next.status, JSON.stringify(result)).toBe(200);
    expect(result.matches.flatMap(getSelectedIds).sort()).toEqual([...playerIds, late.id].sort());
    const started = await prisma.match.findMany({ where: { sessionId, status: MatchStatus.IN_PROGRESS } });
    expect(started).toHaveLength(2);
    for (const match of started) {
      const expected = getSelectedIds(match).reduce((sum, id) => sum + after.get(id)!, 0);
      expect(JSON.parse(match.matchmakingReasonJson!).metrics.totalRestTurns).toBe(expected);
    }
    const own = started.find((match) => getSelectedIds(match).includes(playerId))!;
    await finish(own.id);
    expect((await waitingTurns()).get(playerId)).toBe(0);
    await finish(started.find((match) => match.id !== own.id)!.id);
    expect((await waitingTurns()).get(playerId)).toBe(1);
  });

  it("assigns the saved teams even when other players have played fewer games", async () => {
    const { sessionId, code, playerIds } = await setup([1, 1, 1, 1, 0, 0, 0, 0]);
    await prisma.queuedMatch.create({ data: {
      sessionId, isAutomatic: true, team1Player1Id: playerIds[0], team1Player2Id: playerIds[1],
      team2Player1Id: playerIds[2], team2Player2Id: playerIds[3],
    } });
    const response = await POST_ASSIGN_QUEUE(new Request(`http://localhost/api/sessions/${code}/queue-match/assign`, {
      method: "POST",
    }), { params: Promise.resolve({ code }) });
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(getSelectedIds(payload)).toEqual(playerIds.slice(0, 4));
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId } })).toBeNull();
    expect(await prisma.match.count({ where: { sessionId, status: MatchStatus.IN_PROGRESS } })).toBe(1);
  });

  it("starts the exact Next up teams when the host saves the score", async () => {
    const { sessionId, code, courtIds } = await setup(Array(9).fill(0));
    await prisma.court.updateMany({ where: { id: { in: courtIds.slice(1) } }, data: { isActive: false } });
    await prisma.session.update({ where: { id: sessionId }, data: { autoQueueEnabled: true } });
    const { POST: postScore } = await import("@/app/api/matches/[id]/score/route");
    const opening = await postGenerateMatch(code, { courtId: courtIds[0] });
    expect(opening.status).toBe(200);
    let { id, queuedMatch } = await opening.json();

    // At the second handoff, the players who just finished are eligible again.
    for (let turn = 0; turn < 2; turn++) {
      const expected = getSelectedIds(queuedMatch);
      const response = await postScore(new Request(`http://localhost/api/matches/${id}/score`, {
        method: "POST", body: JSON.stringify({ team1Score: 21, team2Score: 18, scoreRevision: 0 }),
      }), { params: Promise.resolve({ id }) });
      const saved = await response.json();
      expect(response.status, saved.error).toBe(200);
      expect(getSelectedIds(saved.autoAssignedMatch)).toEqual(expected);
      const court = await prisma.court.findUniqueOrThrow({ where: { id: courtIds[0] }, include: { currentMatch: true } });
      expect(court.currentMatchId).toBe(saved.autoAssignedMatch.id);
      expect(getSelectedIds(court.currentMatch!)).toEqual(expected);
      id = saved.autoAssignedMatch.id;
      queuedMatch = saved.queuedMatch;
    }
  });

  it("refuses a stale fairness decision even when its players and court remain free", async () => {
    const { sessionId, clubId, playerIds, courtIds } = await setup(Array(8).fill(0));
    const { loadSessionRecordById } = await import("./shared");
    const { buildMatchmakingState, getRankedCandidates, selectSingleCourtMatch } = await import("./selection");
    const { createMatchesForAssignments } = await import("./assignments");
    const sessionData = (await loadSessionRecordById(sessionId))!;
    const { playersById, busyPlayerIds, rotationHistory } = await buildMatchmakingState(sessionData);
    const { rankedCandidates } = getRankedCandidates(sessionData, busyPlayerIds);
    const selected = selectSingleCourtMatch({
      sessionData, playersById, rankedCandidates, rotationHistory, reshuffleSource: null,
    });
    await prisma.clubMember.create({ data: {
      clubId, playerId: playerIds.find((id) => !(selected.ids as readonly string[]).includes(id))!, elo: 1275,
    } });
    await expect(createMatchesForAssignments(sessionId, [{
      courtId: courtIds[0], selectedIds: selected.ids, partition: selected.partition,
      matchmakingReasonJson: selected.matchmakingReasonJson,
    }])).rejects.toMatchObject({ status: 409 });
    expect(await prisma.match.count({ where: { sessionId } })).toBe(0);
  });

  it("allows only one of two disjoint starts computed from the same fairness state", async () => {
    const { sessionId, playerIds, courtIds } = await setup(Array(8).fill(0));
    const { loadSessionRecordById } = await import("./shared");
    const { buildMatchmakingState, getRankedCandidates, selectSingleCourtMatch } = await import("./selection");
    const { createMatchesForAssignments } = await import("./assignments");
    const sessionData = (await loadSessionRecordById(sessionId))!;
    const { playersById, busyPlayerIds, rotationHistory } = await buildMatchmakingState(sessionData);
    const { rankedCandidates } = getRankedCandidates(sessionData, busyPlayerIds);
    const batches = [playerIds.slice(0, 4), playerIds.slice(4)].map((ids, index) => {
      const selected = selectSingleCourtMatch({
        sessionData, playersById, rotationHistory, reshuffleSource: null,
        rankedCandidates: rankedCandidates.filter((candidate) => ids.includes(candidate.userId)),
      });
      return { courtId: courtIds[index], selectedIds: selected.ids, partition: selected.partition,
        matchmakingReasonJson: selected.matchmakingReasonJson };
    });
    const results = await Promise.allSettled(batches.map((batch) => createMatchesForAssignments(sessionId, [batch])));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    expect(await prisma.match.count({ where: { sessionId } })).toBe(1);
  });

  it.each([false, true])("consumes only the skip used by the queued lineup (newer request: %s)", async (renewSkip) => {
    const { sessionId, playerIds, courtIds } = await setup([0, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2]);
    const { loadSessionRecordById } = await import("./shared");
    const { createQueuedMatchForSession } = await import("../queue-match/shared");
    const where = { sessionId_playerId: { sessionId, playerId: playerIds[0] } };
    const originalSkip = new Date();
    const newerSkip = new Date(originalSkip.getTime() + 1000);
    await prisma.sessionPlayer.update({ where, data: { skipNextMatchAt: originalSkip } });
    await prisma.court.updateMany({ where: { id: { in: courtIds.slice(1) } }, data: { isActive: false } });
    const current = await prisma.match.create({ data: {
      sessionId, courtId: courtIds[0], status: MatchStatus.IN_PROGRESS,
      team1Player1Id: playerIds[8], team1Player2Id: playerIds[9],
      team2Player1Id: playerIds[10], team2Player2Id: playerIds[11],
    } });
    await prisma.court.update({ where: { id: courtIds[0] }, data: { currentMatchId: current.id } });
    await createQueuedMatchForSession((await loadSessionRecordById(sessionId))!);
    expect((await prisma.sessionPlayer.findUniqueOrThrow({ where })).skipNextMatchAt).toEqual(originalSkip);
    if (renewSkip) await prisma.sessionPlayer.update({ where, data: { skipNextMatchAt: newerSkip } });
    await prisma.match.update({ where: { id: current.id }, data: { status: MatchStatus.COMPLETED, completedAt: new Date() } });
    await prisma.court.update({ where: { id: courtIds[0] }, data: { currentMatchId: null } });
    const { autoAssignQueuedMatch } = await import("@/app/api/matches/_lib/autoAssignQueuedMatch");
    const { autoAssignedMatch: started } = await autoAssignQueuedMatch(sessionId);
    expect(getSelectedIds(started!)).not.toContain(playerIds[0]);
    expect(await prisma.sessionPlayer.findUniqueOrThrow({ where })).toMatchObject({
      skipNextMatchAt: renewSkip ? newerSkip : null, matchmakingMatchesCredit: renewSkip ? 0 : 1,
    });
  });

  it.each([true, false])("rejects promotion after a host edits the queue (automatic: %s)", async (isAutomatic) => {
    const { sessionId, playerIds, courtIds } = await setup(Array(8).fill(0));
    const { createQueuedMatchAssignment, getQueuedMatchAssignmentVersion } = await import("./assignments");
    const queue = await prisma.queuedMatch.create({ data: {
      sessionId, isAutomatic, team1Player1Id: playerIds[0], team1Player2Id: playerIds[1],
      team2Player1Id: playerIds[2], team2Player2Id: playerIds[3],
    } });
    await prisma.queuedMatch.update({ where: { id: queue.id }, data: { team1Player1Id: playerIds[4] } });
    await expect(createQueuedMatchAssignment({
      courtId: courtIds[0], sessionId, queuedMatchId: queue.id,
      partition: { team1: [playerIds[0], playerIds[1]], team2: [playerIds[2], playerIds[3]] },
      isAutomatic, previousQueue: getQueuedMatchAssignmentVersion(queue),
    })).rejects.toMatchObject({ status: 409 });
    expect(await prisma.match.count({ where: { sessionId } })).toBe(0);
    expect(await prisma.queuedMatch.findUnique({ where: { id: queue.id } })).toMatchObject({ team1Player1Id: playerIds[4] });
  });
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterAll(async () => {
  await prisma?.$disconnect();
  (globalThis as { prisma?: PrismaInstance }).prisma = undefined;

  mutableEnv.DATABASE_URL = previousEnv.DATABASE_URL;
  mutableEnv.TURSO_DATABASE_URL = previousEnv.TURSO_DATABASE_URL;
  mutableEnv.TURSO_AUTH_TOKEN = previousEnv.TURSO_AUTH_TOKEN;
  mutableEnv.NODE_ENV = previousEnv.NODE_ENV;

  await removeDatabaseFiles();
});

describe("clear all courts", () => {
  async function setup({ thirdCourtOccupied = true } = {}) {
    const prefix = `clear-courts-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const keys = Array.from({ length: 17 }, (_, index) => `p${index}`);
    await createUsers(prefix, keys.map(key => ({ key })));
    const playerIds = keys.map(key => `${prefix}-${key}`);
    const courtIds = [1, 2, 3].map(number => `${prefix}-court-${number}`);
    const { code, sessionId } = await createSessionWithCourtsAndPlayers({
      prefix, clubId, type: SessionType.POINTS, mode: SessionMode.MEXICANO, courtIds,
      players: playerIds.map(playerId => ({ playerId })),
    });
    const teams = (offset: number) => ({
      team1Player1Id: playerIds[offset], team1Player2Id: playerIds[offset + 1],
      team2Player1Id: playerIds[offset + 2], team2Player2Id: playerIds[offset + 3],
    });
    async function putOnCourt(index: number, status: MatchStatus) {
      const courtId = courtIds[index];
      const match = await prisma.match.create({
        data: { sessionId, courtId, status, ...teams(index * 4), scoreRevision: 1 },
      });
      await prisma.court.update({ where: { id: courtId }, data: { currentMatchId: match.id } });
      return { courtId, matchId: match.id, scoreRevision: match.scoreRevision };
    }
    const courts = [
      await putOnCourt(0, MatchStatus.IN_PROGRESS),
      await putOnCourt(1, MatchStatus.PENDING),
    ];
    const pending = thirdCourtOccupied ? await putOnCourt(2, MatchStatus.PENDING_APPROVAL) : null;
    const completed = await prisma.match.create({
      data: { sessionId, courtId: courtIds[0], status: MatchStatus.COMPLETED, ...teams(0), team1Score: 21, team2Score: 17, winnerTeam: 1 },
    });
    const nextUp = await prisma.queuedMatch.create({ data: { sessionId, ...teams(12), requestedMatchType: "MENS" } });
    const { POST: clear } = await import("../courts/clear/route");
    const submit = (expectedNextUp = getClearCourtsNextUp(nextUp)) => clear(new Request(`http://localhost/api/sessions/${code}/courts/clear`, {
      method: "POST", body: JSON.stringify({ courts, nextUp: expectedNextUp }),
    }), { params: Promise.resolve({ code }) });
    const snapshot = async () => ({
      courts: await prisma.court.findMany({ where: { sessionId }, orderBy: { courtNumber: "asc" } }),
      matches: await prisma.match.findMany({ where: { sessionId }, orderBy: { id: "asc" } }),
      nextUp: await prisma.queuedMatch.findUnique({ where: { sessionId } }),
    });
    return { sessionId, playerIds, courtIds, courts, pending, completed, nextUp, submit, snapshot, putOnCourt };
  }

  it("empties all unfinished courts and Next up while preserving scores and releasing players", async () => {
    const f = await setup();
    const pendingResult = await prisma.match.update({
      where: { id: f.pending!.matchId }, data: { team1Score: 21, team2Score: 19, scoreRevision: 2 },
    });
    const releasedIds = [f.playerIds[0], f.playerIds[12]];
    await prisma.sessionPlayer.updateMany({
      where: { sessionId: f.sessionId, playerId: { in: releasedIds } }, data: { pendingPool: SessionPool.B },
    });

    const response = await f.submit();
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.clearedCourts).toHaveLength(2);
    expect(body.queuedMatch).toBeNull();
    const after = await f.snapshot();
    expect(after.courts.map(court => court.currentMatchId)).toEqual([null, null, pendingResult.id]);
    expect(after.matches).toEqual(expect.arrayContaining([f.completed, pendingResult]));
    expect(after.matches).toHaveLength(2);
    expect(after.nextUp).toBeNull();
    expect(await prisma.session.findUnique({ where: { id: f.sessionId } })).toMatchObject({ status: "ACTIVE", autoQueueEnabled: true });
    const players = await prisma.sessionPlayer.findMany({ where: { sessionId: f.sessionId } });
    expect(players.map(player => player.playerId).sort()).toEqual([...f.playerIds].sort());
    expect(players.filter(player => releasedIds.includes(player.playerId))).toEqual([
      expect.objectContaining({ pool: SessionPool.B, pendingPool: null }),
      expect.objectContaining({ pool: SessionPool.B, pendingPool: null }),
    ]);
  });

  it.each(["score", "court", "queue"] as const)("keeps all courts and Next up when the reviewed %s changes", async (change) => {
    const f = await setup({ thirdCourtOccupied: false });
    if (change === "score") {
      await prisma.match.update({
        where: { id: f.courts[0].matchId }, data: { scoreRevision: 2, gameScoresJson: '[{"team1Score":21,"team2Score":17}]' },
      });
    } else if (change === "court") {
      await f.putOnCourt(2, MatchStatus.IN_PROGRESS);
    } else {
      await prisma.queuedMatch.update({
        where: { id: f.nextUp.id }, data: { team1Player1Id: f.playerIds[16] },
      });
    }
    const before = await f.snapshot();
    expect((await f.submit()).status).toBe(409);
    expect(await f.snapshot()).toEqual(before);
  });

  it("rejects a player without session management access", async () => {
    const f = await setup();
    mockedAuth.mockResolvedValueOnce({ user: { id: `account-${f.playerIds[0]}`, isAdmin: false } } as never);
    const before = await f.snapshot();
    expect((await f.submit()).status).toBe(403);
    expect(await f.snapshot()).toEqual(before);
  });

  it("removes a doubles queue hidden while its lineup is being refreshed", async () => {
    const f = await setup();
    await prisma.queuedMatch.update({ where: { id: f.nextUp.id }, data: { refreshToken: "pending-refresh" } });
    expect((await f.submit(null)).status).toBe(200);
    expect((await f.snapshot()).nextUp).toBeNull();
  });
});

describe("generate match route integration", () => {
  it("creates a real automatic single-court match and assigns the court", async () => {
    const prefix = `single-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds: [courtId],
    });

    const response = await postGenerateMatch(code, { courtId });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.status).toBe(MatchStatus.IN_PROGRESS);
    expect(payload.courtId).toBe(courtId);
    expect(getSelectedIds(payload).sort()).toEqual([...playerIds].sort());
    expect(payload.matchmakingReason).toEqual(
      expect.objectContaining({
        source: "v3",
        sessionType: SessionType.POINTS,
        metrics: expect.objectContaining({
          restTurnRange: 0,
          minimumRestTurns: 0,
          totalRestTurns: 0,
        }),
      })
    );
    expect(payload.matchmakingReasonJson).toBeUndefined();

    const storedCourt = await prisma.court.findUnique({
      where: { id: courtId },
    });
    const storedMatches = await prisma.match.findMany({
      where: { sessionId },
    });

    expect(storedMatches).toHaveLength(1);
    expect(storedCourt?.currentMatchId).toBe(payload.id);
    expect(storedMatches[0]?.matchmakingReasonJson).toEqual(expect.any(String));
  });

  it("stores manual Balanced history metadata without an automatic reason", async () => {
    const prefix = `manual-reason-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds: [courtId],
    });

    const response = await postGenerateMatch(code, {
      courtId,
      manualTeams: {
        team1: [playerIds[0], playerIds[1]],
        team2: [playerIds[2], playerIds[3]],
      },
    });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.matchmakingReason).toBeNull();

    const storedMatch = await prisma.match.findFirst({
      where: { sessionId },
    });

    const historyMetadata = JSON.parse(storedMatch!.matchmakingReasonJson!);
    expect(historyMetadata.socialVariety).toMatchObject({ version: 1, basis: "EFFECTIVE_MIXED_SIDE" });
    expect(historyMetadata.source).toBeUndefined();
    expect(historyMetadata.summary).toBeUndefined();
  });

  it("clears arrival priority when an automatic live match is created", async () => {
    const prefix = `arrival-clear-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6", "late"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const latePlayerId = `${prefix}-late`;
    const courtId = `${prefix}-court-1`;
    const arrivalPriorityAt = new Date("2026-04-04T00:59:00.000Z");

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) =>
        playerId === latePlayerId
          ? {
              playerId,
              matchesPlayed: 0,
              matchmakingMatchesCredit: 4,
              availableSince: new Date("2026-04-04T00:58:00.000Z"),
              arrivalPriorityAt,
            }
          : {
              playerId,
              matchesPlayed: 4,
              availableSince: new Date("2026-04-04T00:00:00.000Z"),
            }
      ),
      courtIds: [courtId],
    });

    const response = await postGenerateMatch(`${prefix}-code`, { courtId });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(getSelectedIds(payload)).toContain(latePlayerId);

    const latePlayer = await prisma.sessionPlayer.findUnique({
      where: {
        sessionId_playerId: {
          sessionId: `${prefix}-session`,
          playerId: latePlayerId,
        },
      },
    });

    expect(latePlayer?.arrivalPriorityAt).toBeNull();
    expect(latePlayer?.matchmakingMatchesCredit).toBe(4);
  });

  it("keeps arrival priority when a manual live match is created", async () => {
    const prefix = `arrival-manual-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "late"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const latePlayerId = `${prefix}-late`;
    const courtId = `${prefix}-court-1`;
    const arrivalPriorityAt = new Date("2026-04-04T00:59:00.000Z");

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({
        playerId,
        arrivalPriorityAt: playerId === latePlayerId ? arrivalPriorityAt : null,
      })),
      courtIds: [courtId],
    });

    const response = await postGenerateMatch(`${prefix}-code`, {
      courtId,
      manualTeams: {
        team1: [playerIds[0], latePlayerId],
        team2: [playerIds[1], playerIds[2]],
      },
    });

    expect(response.status).toBe(200);

    const latePlayer = await prisma.sessionPlayer.findUnique({
      where: {
        sessionId_playerId: {
          sessionId: `${prefix}-session`,
          playerId: latePlayerId,
        },
      },
    });

    expect(latePlayer?.arrivalPriorityAt).toEqual(arrivalPriorityAt);
  });

  it("does not auto-queue the next match for a single-court session with exactly eight active players", async () => {
    const prefix = `single-eight-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds: [courtId],
    });

    const response = await postGenerateMatch(code, { courtId });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.status).toBe(MatchStatus.IN_PROGRESS);
    expect(payload.courtId).toBe(courtId);
    expect(getSelectedIds(payload).every((playerId) => playerIds.includes(playerId))).toBe(
      true
    );
    expect(payload.queuedMatch).toBeNull();

    const storedCourt = await prisma.court.findUnique({
      where: { id: courtId },
    });
    const storedMatches = await prisma.match.findMany({
      where: { sessionId },
    });
    const storedQueuedMatch = await prisma.queuedMatch.findUnique({
      where: { sessionId },
    });

    expect(storedMatches).toHaveLength(1);
    expect(storedCourt?.currentMatchId).toBe(payload.id);
    expect(storedQueuedMatch).toBeNull();
  });

  it("still auto-queues the next match for a single-court session with more than eight active players", async () => {
    const prefix = `single-queue-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = [
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
      "p11",
      "p12",
    ];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds: [courtId],
    });

    const response = await postGenerateMatch(code, { courtId });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.queuedMatch).not.toBeNull();
    expect(payload.matchmakingReason).toEqual(
      expect.objectContaining({ source: "v3" })
    );
    expect(payload.queuedMatch.matchmakingReason).toEqual(
      expect.objectContaining({ source: "v3" })
    );

    const selectedIds = getSelectedIds(payload);
    const queuedIds = getSelectedIds(payload.queuedMatch);
    const storedQueuedMatch = await prisma.queuedMatch.findUnique({
      where: { sessionId },
    });

    expect(new Set([...selectedIds, ...queuedIds]).size).toBe(8);
    expect(
      [...selectedIds, ...queuedIds].every((playerId) => playerIds.includes(playerId))
    ).toBe(true);
    expect(queuedIds.every((playerId) => !selectedIds.includes(playerId))).toBe(true);
    expect(storedQueuedMatch).not.toBeNull();
    expect(storedQueuedMatch?.matchmakingReasonJson).toEqual(expect.any(String));
  });

  it("keeps the automatic queued lineup when a player arrives with priority", async () => {
    const prefix = `arrival-queue-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "late"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;
    const sessionId = `${prefix}-session`;
    const latePlayerId = `${prefix}-late`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({
        playerId,
        matchesPlayed: playerId === latePlayerId ? 0 : 4,
        matchmakingMatchesCredit: playerId === latePlayerId ? 4 : 0,
        arrivalPriorityAt:
          playerId === latePlayerId
            ? new Date("2026-04-04T00:59:00.000Z")
            : null,
      })),
      courtIds: [courtId],
    });

    const currentMatch = await prisma.match.create({
      data: {
        sessionId,
        courtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: playerIds[0],
        team1Player2Id: playerIds[1],
        team2Player1Id: playerIds[2],
        team2Player2Id: playerIds[3],
      },
    });
    await prisma.court.update({
      where: { id: courtId },
      data: { currentMatchId: currentMatch.id },
    });
    await prisma.queuedMatch.create({
      data: {
        sessionId,
        team1Player1Id: playerIds[4],
        team1Player2Id: playerIds[5],
        team2Player1Id: playerIds[6],
        team2Player2Id: playerIds[7],
        isAutomatic: true,
        matchmakingReasonJson: createReasonJson({
          selectedIds: [playerIds[4], playerIds[5], playerIds[6], playerIds[7]],
          team1: [playerIds[4], playerIds[5]],
          team2: [playerIds[6], playerIds[7]],
        }),
      },
    });

    const queuedMatch = await rebuildAutomaticQueuedMatchForSessionId(sessionId);
    const queuedIds = getSelectedIds(queuedMatch!);

    expect(queuedIds).toEqual(playerIds.slice(4, 8));
  });

  it("preserves a manual queued match when an arrival-priority player appears", async () => {
    const prefix = `arrival-manual-queue-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "late"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;
    const sessionId = `${prefix}-session`;
    const latePlayerId = `${prefix}-late`;
    const manualQueuedIds = [playerIds[4], playerIds[5], playerIds[6], playerIds[7]];

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({
        playerId,
        matchesPlayed: playerId === latePlayerId ? 0 : 4,
        matchmakingMatchesCredit: playerId === latePlayerId ? 4 : 0,
        arrivalPriorityAt:
          playerId === latePlayerId
            ? new Date("2026-04-04T00:59:00.000Z")
            : null,
      })),
      courtIds: [courtId],
    });

    const currentMatch = await prisma.match.create({
      data: {
        sessionId,
        courtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: playerIds[0],
        team1Player2Id: playerIds[1],
        team2Player1Id: playerIds[2],
        team2Player2Id: playerIds[3],
      },
    });
    await prisma.court.update({
      where: { id: courtId },
      data: { currentMatchId: currentMatch.id },
    });
    await prisma.queuedMatch.create({
      data: {
        sessionId,
        team1Player1Id: manualQueuedIds[0],
        team1Player2Id: manualQueuedIds[1],
        team2Player1Id: manualQueuedIds[2],
        team2Player2Id: manualQueuedIds[3],
        matchmakingReasonJson: null,
      },
    });

    const queuedMatch = await rebuildAutomaticQueuedMatchForSessionId(sessionId);

    expect(getSelectedIds(queuedMatch!).sort()).toEqual([...manualQueuedIds].sort());
  });

  it("does not auto-queue when the session auto-queue toggle is off", async () => {
    const prefix = `batch-no-auto-queue-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = [
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
      "p11",
      "p12",
    ];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtIds = [`${prefix}-court-1`, `${prefix}-court-2`];

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      autoQueueEnabled: false,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds,
    });

    const response = await postGenerateMatch(code, { courtIds });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.matches).toHaveLength(2);
    expect(payload.queuedMatch).toBeNull();

    const storedQueuedMatch = await prisma.queuedMatch.findUnique({
      where: { sessionId },
    });

    expect(storedQueuedMatch).toBeNull();
  });

  it("creates a real batch across two courts without duplicating players", async () => {
    const prefix = `batch-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtIds = [`${prefix}-court-1`, `${prefix}-court-2`];

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds,
    });

    const response = await postGenerateMatch(code, { courtIds });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.matches).toHaveLength(2);

    const selectedIds = payload.matches.flatMap(getSelectedIds);
    expect(new Set(selectedIds).size).toBe(8);
    expect(selectedIds.sort()).toEqual([...playerIds].sort());

    const storedCourts = await prisma.court.findMany({
      where: { id: { in: courtIds } },
      orderBy: { courtNumber: "asc" },
    });
    const storedMatches = await prisma.match.findMany({
      where: { sessionId },
    });

    expect(storedMatches).toHaveLength(2);
    expect(storedCourts.map((court) => court.currentMatchId).every(Boolean)).toBe(
      true
    );
  });

  it("fills the maximum feasible grouped courts when more courts are requested", async () => {
    const prefix = `group-partial-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["a1", "a2", "a3", "a4", "b1", "b2", "b3", "b4"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtIds = [
      `${prefix}-court-1`,
      `${prefix}-court-2`,
      `${prefix}-court-3`,
    ];

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      autoQueueEnabled: false,
      poolsEnabled: true,
      players: playerIds.map((playerId, index) => ({
        playerId,
        pool: index < 4 ? SessionPool.A : SessionPool.B,
      })),
      courtIds,
    });

    const response = await postGenerateMatch(code, { courtIds });
    const payload = await response.json();

    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload.matches).toHaveLength(2);
    expect(new Set(payload.matches.flatMap(getSelectedIds)).size).toBe(8);
    const storedCourts = await prisma.court.findMany({
      where: { id: { in: courtIds } },
    });
    expect(storedCourts.filter((court) => court.currentMatchId)).toHaveLength(2);
    const storedMatches = await prisma.match.findMany({
      where: { sessionId },
      orderBy: { createdAt: "asc" },
    });
    expect(storedMatches).toHaveLength(2);
    expect(storedMatches[1].createdAt.getTime()).toBeGreaterThan(
      storedMatches[0].createdAt.getTime()
    );
  });

  it("creates three grouped Mixed courts from 23 eligible players", async () => {
    const prefix = `group-mixed-23-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = Array.from({ length: 23 }, (_, index) => `p${index + 1}`);
    const courtIds = Array.from({ length: 3 }, (_, index) => `${prefix}-court-${index + 1}`);
    const genderFor = (index: number) => index % 2 === 0 ? PlayerGender.MALE : PlayerGender.FEMALE;
    await createUsers(prefix, playerKeys.map((key, index) => ({ key, gender: genderFor(index) })));
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MIXICANO,
      poolsEnabled: true,
      autoQueueEnabled: false,
      players: playerKeys.map((key, index) => ({
        playerId: `${prefix}-${key}`,
        gender: genderFor(index),
        pool: index < 12 ? SessionPool.A : SessionPool.B,
      })),
      courtIds,
    });

    const response = await postGenerateMatch(code, { courtIds });
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload.matches).toHaveLength(3);
    expect(new Set(payload.matches.flatMap(getSelectedIds)).size).toBe(12);
    expect(await prisma.match.count({ where: { sessionId } })).toBe(3);
    const storedCourts = await prisma.court.findMany({ where: { sessionId } });
    expect(storedCourts.filter((court) => court.currentMatchId)).toHaveLength(3);
  }, 20_000);

  it("creates a queued next match after filling the last open courts", async () => {
    const prefix = `batch-queue-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = [
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
      "p11",
      "p12",
    ];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtIds = [`${prefix}-court-1`, `${prefix}-court-2`];

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds,
    });

    const response = await postGenerateMatch(code, { courtIds });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.matches).toHaveLength(2);
    expect(payload.queuedMatch).not.toBeNull();
    const selectedIds = payload.matches.flatMap(getSelectedIds);
    const queuedIds = getSelectedIds(payload.queuedMatch);

    expect(new Set([...selectedIds, ...queuedIds]).size).toBe(12);
    expect([...selectedIds, ...queuedIds].sort()).toEqual([...playerIds].sort());

    const storedQueuedMatch = await prisma.queuedMatch.findUnique({
      where: { sessionId },
    });

    expect(storedQueuedMatch).not.toBeNull();
  });

  it("keeps a cleared automatic queue absent through an ordinary session GET", async () => {
    const prefix = `clear-refresh-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = Array.from({ length: 12 }, (_, index) => `p${index + 1}`);
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtIds = [`${prefix}-court-1`, `${prefix}-court-2`];
    await createUsers(prefix, playerKeys.map((key) => ({ key })));
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds,
    });
    expect((await postGenerateMatch(code, { courtIds })).status).toBe(200);
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId } })).not.toBeNull();

    const clearResponse = await DELETE_QUEUE(
      new Request(`http://localhost/api/sessions/${code}/queue-match`, { method: "DELETE" }),
      { params: Promise.resolve({ code }) },
    );
    expect(clearResponse.status).toBe(200);
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId } })).toBeNull();

    const refreshResponse = await GET_SESSION(
      new Request(`http://localhost/api/sessions/${code}`),
      { params: Promise.resolve({ code }) },
    );
    expect(refreshResponse.status).toBe(200);
    expect((await refreshResponse.json()).queuedMatch).toBeNull();
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId } })).toBeNull();
  }, 20_000);

  it("returns committed batch courts when optional queue creation fails", async () => {
    const prefix = `batch-queue-error-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = Array.from({ length: 12 }, (_, index) => `p${index + 1}`);
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtIds = [`${prefix}-court-1`, `${prefix}-court-2`];
    await createUsers(prefix, playerKeys.map((key) => ({ key })));
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds,
    });

    const originalFindMany = prisma.court.findMany.bind(prisma.court);
    const queueFailure = vi.spyOn(prisma.court, "findMany")
      .mockImplementationOnce(originalFindMany)
      .mockRejectedValueOnce(new Error("Queue lookup failed after commit"));
    let response: Response;
    try {
      response = await postGenerateMatch(code, { courtIds });
    } finally {
      queueFailure.mockRestore();
    }
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload.matches).toHaveLength(2);
    expect(payload.queuedMatch).toBeNull();
    expect(await prisma.match.count({ where: { sessionId } })).toBe(2);
    const storedCourts = await prisma.court.findMany({ where: { sessionId } });
    expect(storedCourts.every((court) => court.currentMatchId !== null)).toBe(true);
  });

  it("does not create a deferred queue after the operator loses access", async () => {
    const prefix = `batch-revoked-${randomUUID().slice(0, 8)}`;
    const { clubId, adminUserId } = await createClubAdmin(prefix);
    const playerKeys = Array.from({ length: 12 }, (_, index) => `p${index + 1}`);
    const courtIds = [`${prefix}-court-1`, `${prefix}-court-2`];
    await createUsers(prefix, playerKeys.map((key) => ({ key })));
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerKeys.map((key) => ({ playerId: `${prefix}-${key}` })),
      courtIds,
    });

    const originalFindMany = prisma.court.findMany.bind(prisma.court);
    const revokeBeforeQueueLookup = (async (args: Parameters<typeof originalFindMany>[0]) => {
      await prisma.clubAccess.update({
        where: { clubId_userId: { clubId, userId: adminUserId } },
        data: { status: "REVOKED" },
      });
      return originalFindMany(args);
    }) as unknown as typeof prisma.court.findMany;
    const queueLookup = vi.spyOn(prisma.court, "findMany")
      .mockImplementationOnce(originalFindMany)
      .mockImplementationOnce(revokeBeforeQueueLookup);
    let response: Response;
    try {
      response = await postGenerateMatch(code, { courtIds });
    } finally {
      queueLookup.mockRestore();
    }
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload.matches).toHaveLength(2);
    expect(payload.queuedMatch).toBeNull();
    expect(await prisma.match.count({ where: { sessionId } })).toBe(2);
    expect(await prisma.queuedMatch.findUnique({ where: { sessionId } })).toBeNull();
  });

  it("reshuffles an in-progress match to a different quartet when alternates exist", async () => {
    const prefix = `reshuffle-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const originalQuartet = playerIds.slice(0, 4);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds: [courtId],
    });

    const currentMatch = await prisma.match.create({
      data: {
        id: `${prefix}-current-match`,
        sessionId,
        courtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: originalQuartet[0],
        team1Player2Id: originalQuartet[1],
        team2Player1Id: originalQuartet[2],
        team2Player2Id: originalQuartet[3],
        createdAt: new Date("2026-04-04T00:00:00Z"),
      },
    });

    await prisma.court.update({
      where: { id: courtId },
      data: { currentMatchId: currentMatch.id },
    });

    const response = await postGenerateMatch(code, {
      courtId,
      forceReshuffle: true,
    });
    const payload = await response.json();
    const reshuffledIds = getSelectedIds(payload).sort();

    expect(response.status).toBe(200);
    expect(payload.id).not.toBe(currentMatch.id);
    expect(payload.courtId).toBe(courtId);
    expect(reshuffledIds).not.toEqual([...originalQuartet].sort());
    expect(
      reshuffledIds.some(
        (playerId) => playerId === `${prefix}-p5` || playerId === `${prefix}-p6`
      )
    ).toBe(true);

    const refreshedCourt = await prisma.court.findUnique({
      where: { id: courtId },
    });
    const storedOriginalMatch = await prisma.match.findUnique({
      where: { id: currentMatch.id },
    });
    const storedMatches = await prisma.match.findMany({
      where: { sessionId },
    });

    expect(refreshedCourt?.currentMatchId).toBe(payload.id);
    expect(storedOriginalMatch).toBeNull();
    expect(storedMatches).toHaveLength(1);
  });

  it("records one sacrificed turn atomically when resting a court player", async () => {
    const prefix = `rest-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;
    await createUsers(prefix, playerKeys.map((key) => ({ key })));
    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId, index) => ({ playerId, matchesPlayed: index === 0 ? 2 : 1 })),
      courtIds: [courtId],
    });
    const currentMatch = await prisma.match.create({
      data: {
        id: `${prefix}-current-match`,
        sessionId,
        courtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: playerIds[0],
        team1Player2Id: playerIds[1],
        team2Player1Id: playerIds[2],
        team2Player2Id: playerIds[3],
      },
    });
    await prisma.court.update({ where: { id: courtId }, data: { currentMatchId: currentMatch.id } });

    const response = await postGenerateMatch(code, {
      courtId,
      forceReshuffle: true,
      excludedUserId: playerIds[0],
      restUserId: playerIds[0],
      expectedMatchId: currentMatch.id,
    });
    const payload = await response.json();
    const restedPlayer = await prisma.sessionPlayer.findUnique({
      where: { sessionId_playerId: { sessionId, playerId: playerIds[0] } },
    });

    expect(response.status).toBe(200);
    expect(getSelectedIds(payload)).not.toContain(playerIds[0]);
    expect(restedPlayer).toMatchObject({
      matchesPlayed: 2,
      matchmakingMatchesCredit: 1,
      sessionPoints: 0,
      isPaused: false,
      skipNextMatchAt: null,
    });
    expect(await prisma.match.count({ where: { sessionId } })).toBe(1);

    const duplicateResponse = await postGenerateMatch(code, {
      courtId,
      forceReshuffle: true,
      excludedUserId: playerIds[0],
      restUserId: playerIds[0],
      expectedMatchId: currentMatch.id,
    });
    expect(duplicateResponse.status).toBe(409);
    expect((await prisma.sessionPlayer.findUnique({
      where: { sessionId_playerId: { sessionId, playerId: playerIds[0] } },
    }))?.matchmakingMatchesCredit).toBe(1);
  });

  it("does not consume a rest turn for stale or unavailable replacement requests", async () => {
    const stalePrefix = `rest-stale-${randomUUID().slice(0, 8)}`;
    const { clubId: staleClubId } = await createClubAdmin(stalePrefix);
    const stalePlayers = ["p1", "p2", "p3", "p4", "p5"].map((key) => `${stalePrefix}-${key}`);
    const staleCourtId = `${stalePrefix}-court-1`;
    await createUsers(stalePrefix, stalePlayers.map((_, index) => ({ key: `p${index + 1}` })));
    const { sessionId: staleSessionId, code: staleCode } = await createSessionWithCourtsAndPlayers({
      prefix: stalePrefix,
      clubId: staleClubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: stalePlayers.map((playerId) => ({ playerId })),
      courtIds: [staleCourtId],
    });
    const staleMatch = await prisma.match.create({
      data: {
        id: `${stalePrefix}-current-match`, sessionId: staleSessionId, courtId: staleCourtId,
        status: MatchStatus.IN_PROGRESS, team1Player1Id: stalePlayers[0], team1Player2Id: stalePlayers[1],
        team2Player1Id: stalePlayers[2], team2Player2Id: stalePlayers[3],
      },
    });
    await prisma.court.update({ where: { id: staleCourtId }, data: { currentMatchId: staleMatch.id } });
    const staleResponse = await postGenerateMatch(staleCode, {
      courtId: staleCourtId, forceReshuffle: true, excludedUserId: stalePlayers[0],
      restUserId: stalePlayers[0], expectedMatchId: "old-match-id",
    });
    expect(staleResponse.status).toBe(409);
    expect((await prisma.sessionPlayer.findUnique({ where: { sessionId_playerId: { sessionId: staleSessionId, playerId: stalePlayers[0] } } }))?.matchmakingMatchesCredit).toBe(0);

    const shortPrefix = `rest-short-${randomUUID().slice(0, 8)}`;
    const { clubId: shortClubId } = await createClubAdmin(shortPrefix);
    const shortPlayers = ["p1", "p2", "p3", "p4"].map((key) => `${shortPrefix}-${key}`);
    const shortCourtId = `${shortPrefix}-court-1`;
    await createUsers(shortPrefix, ["p1", "p2", "p3", "p4"].map((key) => ({ key })));
    const { sessionId: shortSessionId, code: shortCode } = await createSessionWithCourtsAndPlayers({
      prefix: shortPrefix,
      clubId: shortClubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: shortPlayers.map((playerId) => ({ playerId })),
      courtIds: [shortCourtId],
    });
    const shortMatch = await prisma.match.create({
      data: {
        id: `${shortPrefix}-current-match`, sessionId: shortSessionId, courtId: shortCourtId,
        status: MatchStatus.IN_PROGRESS, team1Player1Id: shortPlayers[0], team1Player2Id: shortPlayers[1],
        team2Player1Id: shortPlayers[2], team2Player2Id: shortPlayers[3],
      },
    });
    await prisma.court.update({ where: { id: shortCourtId }, data: { currentMatchId: shortMatch.id } });
    const noReplacementResponse = await postGenerateMatch(shortCode, {
      courtId: shortCourtId, forceReshuffle: true, excludedUserId: shortPlayers[0],
      restUserId: shortPlayers[0], expectedMatchId: shortMatch.id,
    });
    expect(noReplacementResponse.status).toBe(400);
    expect((await prisma.sessionPlayer.findUnique({ where: { sessionId_playerId: { sessionId: shortSessionId, playerId: shortPlayers[0] } } }))?.matchmakingMatchesCredit).toBe(0);
    expect(await prisma.match.findUnique({ where: { id: shortMatch.id } })).not.toBeNull();
  });

  it("replaces one live-match player with the next eligible waiting player", async () => {
    const prefix = `replace-live-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4", "p5", "p6"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: [
        { playerId: playerIds[0], matchesPlayed: 2 },
        { playerId: playerIds[1], matchesPlayed: 2 },
        { playerId: playerIds[2], matchesPlayed: 2 },
        { playerId: playerIds[3], matchesPlayed: 2 },
        { playerId: playerIds[4], matchesPlayed: 0 },
        { playerId: playerIds[5], matchesPlayed: 1 },
      ],
      courtIds: [courtId],
    });

    const currentMatch = await prisma.match.create({
      data: {
        id: `${prefix}-current-match`,
        sessionId,
        courtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: playerIds[0],
        team1Player2Id: playerIds[1],
        team2Player1Id: playerIds[2],
        team2Player2Id: playerIds[3],
        createdAt: new Date("2026-04-04T00:00:00Z"),
      },
    });

    await prisma.court.update({
      where: { id: courtId },
      data: { currentMatchId: currentMatch.id },
    });

    const response = await postGenerateMatch(code, {
      courtId,
      replaceUserId: playerIds[1],
    });
    const payload = await response.json();
    const replacedIds = getSelectedIds(payload).sort();

    expect(response.status).toBe(200);
    expect(payload.id).not.toBe(currentMatch.id);
    expect(replacedIds).toEqual(
      [playerIds[0], playerIds[2], playerIds[3], playerIds[4]].sort()
    );

    const refreshedCourt = await prisma.court.findUnique({
      where: { id: courtId },
    });
    const storedOriginalMatch = await prisma.match.findUnique({
      where: { id: currentMatch.id },
    });

    expect(refreshedCourt?.currentMatchId).toBe(payload.id);
    expect(storedOriginalMatch).toBeNull();
  });

  it("undoes an in-progress match and clears the court when no queued match exists", async () => {
    const prefix = `undo-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = ["p1", "p2", "p3", "p4"];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds: [courtId],
    });

    const currentMatch = await prisma.match.create({
      data: {
        id: `${prefix}-current-match`,
        sessionId,
        courtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: playerIds[0],
        team1Player2Id: playerIds[1],
        team2Player1Id: playerIds[2],
        team2Player2Id: playerIds[3],
        createdAt: new Date("2026-04-04T00:00:00Z"),
      },
    });

    await prisma.court.update({
      where: { id: courtId },
      data: { currentMatchId: currentMatch.id },
    });

    const response = await postGenerateMatch(code, {
      courtId,
      undoCurrentMatch: true,
    });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual({
      ok: true,
      undoneMatchId: currentMatch.id,
      autoAssignedMatch: null,
      queuedMatchCleared: false,
      queuedMatch: null,
    });

    const refreshedCourt = await prisma.court.findUnique({
      where: { id: courtId },
    });
    const storedMatch = await prisma.match.findUnique({
      where: { id: currentMatch.id },
    });
    const storedMatches = await prisma.match.findMany({
      where: { sessionId },
    });

    expect(refreshedCourt?.currentMatchId).toBeNull();
    expect(storedMatch).toBeNull();
    expect(storedMatches).toHaveLength(0);
  });

  it("undoes a live match, promotes the queued match, and rebuilds the queue", async () => {
    const prefix = `undo-refill-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const playerKeys = [
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
      "p11",
      "p12",
    ];
    const playerIds = playerKeys.map((key) => `${prefix}-${key}`);
    const courtId = `${prefix}-court-1`;

    await createUsers(
      prefix,
      playerKeys.map((key) => ({ key }))
    );

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.POINTS,
      mode: SessionMode.MEXICANO,
      players: playerIds.map((playerId) => ({ playerId })),
      courtIds: [courtId],
    });

    const currentMatch = await prisma.match.create({
      data: {
        id: `${prefix}-current-match`,
        sessionId,
        courtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: playerIds[0],
        team1Player2Id: playerIds[1],
        team2Player1Id: playerIds[2],
        team2Player2Id: playerIds[3],
        createdAt: new Date("2026-04-04T00:00:00Z"),
      },
    });

    await prisma.court.update({
      where: { id: courtId },
      data: { currentMatchId: currentMatch.id },
    });

    const queuedReasonJson = createReasonJson({
      selectedIds: [
        playerIds[4],
        playerIds[5],
        playerIds[6],
        playerIds[7],
      ],
      team1: [playerIds[4], playerIds[5]],
      team2: [playerIds[6], playerIds[7]],
    });

    await prisma.queuedMatch.create({
      data: {
        sessionId,
        team1Player1Id: playerIds[4],
        team1Player2Id: playerIds[5],
        team2Player1Id: playerIds[6],
        team2Player2Id: playerIds[7],
        matchmakingReasonJson: queuedReasonJson,
      },
    });

    const response = await postGenerateMatch(code, {
      courtId,
      undoCurrentMatch: true,
    });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.ok).toBe(true);
    expect(payload.undoneMatchId).toBe(currentMatch.id);
    expect(payload.autoAssignedMatch).not.toBeNull();
    expect(payload.autoAssignedMatch.matchmakingReason?.summary).toEqual([
      "Stored queued reason.",
    ]);
    expect(payload.queuedMatchCleared).toBe(false);
    expect(payload.queuedMatch).not.toBeNull();
    const autoAssignedIds = getSelectedIds(payload.autoAssignedMatch).sort();
    const rebuiltQueuedIds = getSelectedIds(payload.queuedMatch).sort();

    expect(autoAssignedIds).toEqual(playerIds.slice(4, 8).sort());
    expect(
      rebuiltQueuedIds.every((playerId) => !autoAssignedIds.includes(playerId))
    ).toBe(true);
    expect(
      rebuiltQueuedIds.every((playerId) =>
        [...playerIds.slice(0, 4), ...playerIds.slice(8, 12)].includes(playerId)
      )
    ).toBe(true);

    const refreshedCourt = await prisma.court.findUnique({
      where: { id: courtId },
    });
    const storedAutoAssignedMatch = await prisma.match.findUnique({
      where: { id: payload.autoAssignedMatch.id },
    });
    const storedQueuedMatch = await prisma.queuedMatch.findUnique({
      where: { sessionId },
    });

    expect(refreshedCourt?.currentMatchId).toBe(payload.autoAssignedMatch.id);
    const { socialVariety, ...promotedReason } = JSON.parse(storedAutoAssignedMatch!.matchmakingReasonJson!);
    expect(promotedReason).toEqual(JSON.parse(queuedReasonJson));
    expect(socialVariety).toEqual({
      version: 1,
      basis: "EFFECTIVE_MIXED_SIDE",
      courtType: "UPPER",
      effectiveSideByUserId: Object.fromEntries(playerIds.slice(4, 8).map((id) => [id, "UPPER"])),
    });
    expect(storedQueuedMatch).not.toBeNull();
    expect(getSelectedIds(storedQueuedMatch!).sort()).toEqual(rebuiltQueuedIds);
  });

  it("preserves the race regression behavior through the real POST route", async () => {
    const prefix = `race-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const waitingSince = new Date("2026-04-04T00:00:00Z");
    const mixedAvailableSince = new Date("2026-04-04T00:21:00Z");
    const mixedFinishedAt = new Date("2026-04-04T00:20:00Z");
    const openCourtId = `${prefix}-court-open`;
    const busyCourtId = `${prefix}-court-busy`;

    await createUsers(prefix, [
      { key: "M1" },
      { key: "M2" },
      { key: "M3" },
      { key: "M4" },
      { key: "M5" },
      { key: "M6" },
      { key: "M7" },
      {
        key: "F1",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F2",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F3",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F4",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F5",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
    ]);

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.RACE,
      mode: SessionMode.MIXICANO,
      players: [
        { playerId: `${prefix}-M1`, availableSince: waitingSince },
        { playerId: `${prefix}-M2`, availableSince: waitingSince },
        { playerId: `${prefix}-M3`, availableSince: waitingSince },
        { playerId: `${prefix}-M4`, availableSince: waitingSince },
        {
          playerId: `${prefix}-M5`,
          matchesPlayed: 1,
          availableSince: mixedAvailableSince,
        },
        {
          playerId: `${prefix}-M6`,
          matchesPlayed: 1,
          availableSince: mixedAvailableSince,
        },
        { playerId: `${prefix}-M7`, availableSince: waitingSince },
        {
          playerId: `${prefix}-F1`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
          matchesPlayed: 1,
          availableSince: mixedAvailableSince,
        },
        {
          playerId: `${prefix}-F2`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
          matchesPlayed: 1,
          availableSince: mixedAvailableSince,
        },
        {
          playerId: `${prefix}-F3`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
          availableSince: waitingSince,
        },
        {
          playerId: `${prefix}-F4`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
          availableSince: waitingSince,
        },
        {
          playerId: `${prefix}-F5`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
          availableSince: waitingSince,
        },
      ],
      courtIds: [openCourtId, busyCourtId],
    });

    const completedMatch = await prisma.match.create({
      data: {
        id: `${prefix}-mixed-completed`,
        sessionId,
        courtId: openCourtId,
        status: MatchStatus.COMPLETED,
        team1Player1Id: `${prefix}-M5`,
        team1Player2Id: `${prefix}-F1`,
        team2Player1Id: `${prefix}-M6`,
        team2Player2Id: `${prefix}-F2`,
        team1Score: 21,
        team2Score: 18,
        winnerTeam: 1,
        createdAt: new Date("2026-04-04T00:10:00Z"),
        completedAt: mixedFinishedAt,
      },
    });

    const activeMensMatch = await prisma.match.create({
      data: {
        id: `${prefix}-mens-active`,
        sessionId,
        courtId: busyCourtId,
        status: MatchStatus.IN_PROGRESS,
        team1Player1Id: `${prefix}-M1`,
        team1Player2Id: `${prefix}-M2`,
        team2Player1Id: `${prefix}-M3`,
        team2Player2Id: `${prefix}-M4`,
        createdAt: new Date("2026-04-04T00:15:00Z"),
      },
    });

    await prisma.court.update({
      where: { id: busyCourtId },
      data: { currentMatchId: activeMensMatch.id },
    });

    const response = await postGenerateMatch(code, { courtId: openCourtId });
    const payload = await response.json();
    const selectedIds = getSelectedIds(payload);
    const completedMixedIds = new Set([
      `${prefix}-M5`,
      `${prefix}-M6`,
      `${prefix}-F1`,
      `${prefix}-F2`,
    ]);
    const waitingIds = new Set([
      `${prefix}-M7`,
      `${prefix}-F3`,
      `${prefix}-F4`,
      `${prefix}-F5`,
    ]);

    expect(response.status).toBe(200);
    expect(payload.courtId).toBe(openCourtId);
    expect(selectedIds.filter((playerId) => completedMixedIds.has(playerId))).toHaveLength(
      1
    );
    expect(selectedIds.filter((playerId) => waitingIds.has(playerId))).toHaveLength(3);

    const refreshedOpenCourt = await prisma.court.findUnique({
      where: { id: openCourtId },
    });
    const refreshedBusyCourt = await prisma.court.findUnique({
      where: { id: busyCourtId },
    });
    const storedMatches = await prisma.match.findMany({
      where: { sessionId },
    });

    expect(refreshedOpenCourt?.currentMatchId).toBe(payload.id);
    expect(refreshedBusyCourt?.currentMatchId).toBe(activeMensMatch.id);
    expect(storedMatches.map((match) => match.id)).toContain(completedMatch.id);
    expect(storedMatches.map((match) => match.id)).toContain(activeMensMatch.id);
    expect(storedMatches.map((match) => match.id)).toContain(payload.id);
  });

  it("creates a women's court from effective side overrides instead of raw gender", async () => {
    const prefix = `womens-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const courtId = `${prefix}-court-1`;
    const lowerSideIds = [
      `${prefix}-F1`,
      `${prefix}-F2`,
      `${prefix}-F3`,
      `${prefix}-MLOW`,
    ].sort();

    await createUsers(prefix, [
      {
        key: "F1",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F2",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F3",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "MLOW",
        mixedSideOverride: MixedSide.LOWER,
      },
      {
        key: "FUP",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.OPEN,
        mixedSideOverride: MixedSide.UPPER,
      },
    ]);

    const { code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.ELO,
      mode: SessionMode.MIXICANO,
      players: [
        {
          playerId: `${prefix}-F1`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
        },
        {
          playerId: `${prefix}-F2`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
        },
        {
          playerId: `${prefix}-F3`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
        },
        {
          playerId: `${prefix}-MLOW`,
          mixedSideOverride: MixedSide.LOWER,
        },
        {
          playerId: `${prefix}-FUP`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.OPEN,
          mixedSideOverride: MixedSide.UPPER,
        },
      ],
      courtIds: [courtId],
    });

    const response = await postGenerateMatch(code, {
      courtId,
      matchType: "WOMENS",
    });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(getSelectedIds(payload).sort()).toEqual(lowerSideIds);
  });

  it("rejects men's/women's court creation while a queued match exists", async () => {
    const prefix = `queue-guard-${randomUUID().slice(0, 8)}`;
    const { clubId } = await createClubAdmin(prefix);
    const courtId = `${prefix}-court-1`;

    await createUsers(prefix, [
      { key: "M1" },
      { key: "M2" },
      { key: "M3" },
      { key: "M4" },
      {
        key: "F1",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F2",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F3",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
      {
        key: "F4",
        gender: PlayerGender.FEMALE,
        partnerPreference: PartnerPreference.FEMALE_FLEX,
      },
    ]);

    const { sessionId, code } = await createSessionWithCourtsAndPlayers({
      prefix,
      clubId,
      type: SessionType.ELO,
      mode: SessionMode.MIXICANO,
      players: [
        { playerId: `${prefix}-M1` },
        { playerId: `${prefix}-M2` },
        { playerId: `${prefix}-M3` },
        { playerId: `${prefix}-M4` },
        {
          playerId: `${prefix}-F1`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
        },
        {
          playerId: `${prefix}-F2`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
        },
        {
          playerId: `${prefix}-F3`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
        },
        {
          playerId: `${prefix}-F4`,
          gender: PlayerGender.FEMALE,
          partnerPreference: PartnerPreference.FEMALE_FLEX,
        },
      ],
      courtIds: [courtId],
    });

    await prisma.queuedMatch.create({
      data: {
        sessionId,
        team1Player1Id: `${prefix}-F1`,
        team1Player2Id: `${prefix}-F2`,
        team2Player1Id: `${prefix}-F3`,
        team2Player2Id: `${prefix}-F4`,
      },
    });

    const response = await postGenerateMatch(code, {
      courtId,
      matchType: "WOMENS",
    });
    const payload = await response.json();

    expect(response.status).toBe(409);
    expect(payload).toEqual({
      error: "Resolve the queued match before creating a Women's Court.",
    });
  });
});

// These cases use the real local SQLite writer, role checks and assignment services.
describe("upgraded collaboration mutation boundaries", () => {
  async function upgradedFixture(schedulingMode = "FREE_PLAY", collabFormat = "INTERCLUB", ownedFirst = false) {
    const prefix = `collaboration-${randomUUID()}`;
    const host = await createClubAdmin(`${prefix}-host`);
    const partner = await createClubAdmin(`${prefix}-partner`);
    await createUsers(prefix, ["H1", "H2", "P1", "P2"].map(key => ({ key })));
    const playerIds = ["H1", "H2", "P1", "P2"].map(key => `${prefix}-${key}`);
    const courtId = `${prefix}-court`;
    if (ownedFirst) {
      await prisma.clubAccess.create({ data: { clubId: host.clubId, userId: `account-${playerIds[0]}`, role: "MEMBER", status: "ACTIVE" } });
      await prisma.clubMember.create({ data: { clubId: host.clubId, playerId: playerIds[0] } });
      const { clubOwnershipTransaction, claimClubPlayer } = await import("@/lib/clubPlayerOwnership");
      await clubOwnershipTransaction(prisma, tx => claimClubPlayer(tx, { clubId: host.clubId, playerId: playerIds[0], userId: `account-${playerIds[0]}`, actorUserId: host.adminUserId }));
    }
    const fixture = await createSessionWithCourtsAndPlayers({ prefix, clubId: host.clubId, type: SessionType.POINTS, mode: SessionMode.MEXICANO, autoQueueEnabled: true, courtIds: [courtId], players: playerIds.map((playerId, index) => ({ playerId, isGuest: !(ownedFirst && index === 0), representingClubId: index < 2 ? host.clubId : partner.clubId, ...(ownedFirst && index === 0 ? { profileClubId: host.clubId, participantAccountId: `account-${playerId}` } : {}) })) });
    await prisma.session.update({ where: { id: fixture.sessionId }, data: {
      collaborationVersion: 2, collabFormat, schedulingMode, scoringFormat: "BEST_OF_THREE", ratingMode: "UNRATED",
      sessionClubs: { create: [{ clubId: host.clubId, role: "HOST", status: "ACCEPTED" }, { clubId: partner.clubId, role: "PARTNER", status: "ACCEPTED" }] },
    } });
    const as = (userId: string) => mockedAuth.mockResolvedValue({ user: { id: userId, isAdmin: false } } as never);
    as(host.adminUserId);
    return { ...fixture, prefix, host, partner, playerIds, courtId, as };
  }

  it.each(["host", "partner"] as const)("blocks the %s club from mutating the opposite roster through every player endpoint", async side => {
    const f = await upgradedFixture();
    f.as(f[side].adminUserId);
    const targetId = side === "host" ? f.playerIds[2] : f.playerIds[0];
    const params = { params: Promise.resolve({ code: f.code, userId: targetId }) };
    const request = (suffix: string, method: string, body?: unknown) => new Request(`http://localhost/api/sessions/${f.code}/${suffix}`, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const { PATCH: preferences } = await import("../players/[userId]/preferences/route");
    const { PATCH: skip } = await import("../players/[userId]/skip-next/route");
    const { PATCH: rename, DELETE: remove } = await import("../players/[userId]/route");
    const { POST: pause } = await import("../pause-player/route");
    const responses = [
      await preferences(request("preferences", "PATCH", { gender: "FEMALE" }), params),
      await skip(request("skip", "PATCH", { skipNextMatch: true }), params),
      await rename(request("rename", "PATCH", { name: "Cross-club rename" }), params),
      await remove(request("remove", "DELETE"), params),
      await pause(request("pause", "POST", { playerId: targetId, isPaused: true }), { params: Promise.resolve({ code: f.code }) }),
    ];
    expect(responses.map(r => r.status)).toEqual([409, 409, 409, 409, 409]);
    const seat = await prisma.sessionPlayer.findUniqueOrThrow({ where: { sessionId_playerId: { sessionId: f.sessionId, playerId: targetId } } });
    expect(seat).toMatchObject({ isPaused: false, gender: "MALE", skipNextMatchAt: null });
    expect((await prisma.player.findUniqueOrThrow({ where: { id: targetId } })).name).toBe(targetId);
  });

  it("preserves own availability for a participant without granting roster controls", async () => {
    const f = await upgradedFixture("FREE_PLAY", "INTERCLUB", true); f.as(`account-${f.playerIds[0]}`);
    const { POST: pause } = await import("../pause-player/route");
    const { PATCH: skip } = await import("../players/[userId]/skip-next/route");
    const { PATCH: preferences } = await import("../players/[userId]/preferences/route");
    const params = { params: Promise.resolve({ code: f.code, userId: f.playerIds[0] }) };
    expect((await pause(new Request(`http://localhost/api/sessions/${f.code}/pause-player`, { method: "POST", body: JSON.stringify({ playerId: f.playerIds[0], isPaused: true }) }), { params: Promise.resolve({ code: f.code }) })).status).toBe(200);
    expect((await skip(new Request(`http://localhost/api/sessions/${f.code}/skip`, { method: "PATCH", body: JSON.stringify({ skipNextMatch: true }) }), params)).status).toBe(200);
    expect((await preferences(new Request(`http://localhost/api/sessions/${f.code}/preferences`, { method: "PATCH", body: JSON.stringify({ gender: "FEMALE" }) }), params)).status).toBe(403);
    expect(await prisma.sessionPlayer.findUniqueOrThrow({ where: { sessionId_playerId: { sessionId: f.sessionId, playerId: f.playerIds[0] } } })).toMatchObject({ isPaused: true, gender: "MALE" });
  });

  it("associates mixed-collaboration guests with their own club without assigning a member profile", async () => {
    const f = await upgradedFixture("FREE_PLAY", "FREE_PLAY"); f.as(f.partner.adminUserId);
    const { POST: addGuest } = await import("../guests/route");
    const response = await addGuest(new Request(`http://localhost/api/sessions/${f.code}/guests`, { method: "POST", body: JSON.stringify({ name: "Mixed guest", profileClubId: f.partner.clubId }) }), { params: Promise.resolve({ code: f.code }) });
    expect(response.status).toBe(200);
    const guest = await response.json();
    expect(await prisma.sessionPlayer.findUniqueOrThrow({ where: { sessionId_playerId: { sessionId: f.sessionId, playerId: guest.id } } })).toMatchObject({ isGuest: true, profileClubId: null, participantAccountId: null, representingClubId: f.partner.clubId });
  });

  it("allows visiting staff to add only visiting guests and rejects host court controls", async () => {
    const f = await upgradedFixture(); f.as(f.partner.adminUserId);
    const { POST: addGuest } = await import("../guests/route");
    const { PATCH: labels } = await import("../courts/labels/route");
    const params = { params: Promise.resolve({ code: f.code }) };
    const guestRequest = (clubId: string) => new Request(`http://localhost/api/sessions/${f.code}/guests`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Visiting guest", representingClubId: clubId }) });
    expect((await addGuest(guestRequest(f.host.clubId), params)).status).toBe(409);
    const own = await addGuest(guestRequest(f.partner.clubId), params);
    expect(own.status).toBe(200);
    const added = await own.json();
    expect(added).toMatchObject({ profileClubId: null, representingClubId: f.partner.clubId });
    expect((await postGenerateMatch(f.code, { courtId: f.courtId })).status).toBe(409);
    const labelRequest = new Request(`http://localhost/api/sessions/${f.code}/courts/labels`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ courts: [{ courtId: f.courtId, label: "Stolen court" }] }) });
    expect((await labels(labelRequest, params)).status).toBe(409);
    expect((await prisma.court.findUniqueOrThrow({ where: { id: f.courtId } })).label).toBeNull();
  });

  it("blocks automatic, manual and queued generation in LINEUP without touching stored assignments", async () => {
    const f = await upgradedFixture("LINEUP");
    const { POST: queue, DELETE: deleteQueue } = await import("../queue-match/route");
    const { POST: assign } = await import("../queue-match/assign/route");
    const params = { params: Promise.resolve({ code: f.code }) };
    for (const extra of [{}, { forceReshuffle: true }, { manualTeams: { team1: f.playerIds.slice(0, 2), team2: f.playerIds.slice(2) } }]) {
      const response = await postGenerateMatch(f.code, { courtId: f.courtId, ...extra });
      expect(response.status).toBe(409); expect((await response.json()).error).toContain("agreed lineup");
    }
    for (const body of [{}, { manualTeams: { team1: f.playerIds.slice(0, 2), team2: f.playerIds.slice(2) } }, { reshuffle: true }]) {
      expect((await queue(new Request(`http://localhost/api/sessions/${f.code}/queue-match`, { method: "POST", body: JSON.stringify(body) }), params)).status).toBe(409);
    }
    expect((await assign(new Request(`http://localhost/api/sessions/${f.code}/queue-match/assign`, { method: "POST" }), params)).status).toBe(409);
    expect((await deleteQueue(new Request(`http://localhost/api/sessions/${f.code}/queue-match`, { method: "DELETE" }), params)).status).toBe(409);
    expect(await rebuildAutomaticQueuedMatchForSessionId(f.sessionId)).toBeNull();
    expect(await prisma.match.count({ where: { sessionId: f.sessionId } })).toBe(0);
    expect(await prisma.queuedMatch.count({ where: { sessionId: f.sessionId } })).toBe(0);
  });

  it.each(["FREE_PLAY", "LINEUP"])("keeps deferred queue recovery within %s collaboration permissions", async schedulingMode => {
    const f = await upgradedFixture(schedulingMode);
    // Fill the court before adding waiting players so queue creation occurs
    // only through the explicit recovery request under test.
    const match = await prisma.match.create({ data: { sessionId: f.sessionId, courtId: f.courtId, status: "IN_PROGRESS", team1Player1Id: f.playerIds[0], team1Player2Id: f.playerIds[1], team2Player1Id: f.playerIds[2], team2Player2Id: f.playerIds[3] } });
    await prisma.court.update({ where: { id: f.courtId }, data: { currentMatchId: match.id } });
    // Nine players avoid the existing eight-player/one-court autoqueue suppression.
    const waitingKeys = ["H3", "H4", "H5", "P3", "P4"];
    await createUsers(f.prefix, waitingKeys.map(key => ({ key })));
    await prisma.sessionPlayer.createMany({ data: waitingKeys.map(key => ({ sessionId: f.sessionId, playerId: `${f.prefix}-${key}`, isGuest: true, representingClubId: key.startsWith("H") ? f.host.clubId : f.partner.clubId })) });
    const recover = () => GET_SESSION(new Request(`http://localhost/api/sessions/${f.code}?recoverDeferredQueue=1`), { params: Promise.resolve({ code: f.code }) });

    f.as(f.partner.adminUserId);
    const partnerResponse = await recover();
    expect(partnerResponse.status).toBe(200);
    expect((await partnerResponse.json()).queuedMatch).toBeNull();
    expect(await prisma.queuedMatch.count({ where: { sessionId: f.sessionId } })).toBe(0);

    f.as(f.host.adminUserId);
    const hostResponse = await recover();
    expect(hostResponse.status).toBe(200);
    const hostBody = await hostResponse.json();
    if (schedulingMode === "LINEUP") {
      expect(hostBody.queuedMatch).toBeNull();
      expect(await prisma.queuedMatch.count({ where: { sessionId: f.sessionId } })).toBe(0);
    } else {
      expect(hostBody.queuedMatch).not.toBeNull();
      expect(await prisma.queuedMatch.count({ where: { sessionId: f.sessionId } })).toBe(1);
    }
    expect((await prisma.court.findUniqueOrThrow({ where: { id: f.courtId } })).currentMatchId).toBe(match.id);
  });

  it("allows removing an unplayed guest referenced only by cancelled rows while retaining durable guest identity", async () => {
    const f = await upgradedFixture("LINEUP");
    const row = await prisma.sessionLineupRow.create({ data: { sessionId: f.sessionId, position: 1, cancelled: true, team1Player1Id: f.playerIds[0] } });
    const { DELETE: remove } = await import("../players/[userId]/route");
    const response = await remove(new Request(`http://localhost/api/sessions/${f.code}/players/${f.playerIds[0]}`, { method: "DELETE" }), { params: Promise.resolve({ code: f.code, userId: f.playerIds[0] }) });
    expect(response.status).toBe(200);
    expect(await prisma.sessionPlayer.findUnique({ where: { sessionId_playerId: { sessionId: f.sessionId, playerId: f.playerIds[0] } } })).toBeNull();
    expect(await prisma.player.findUnique({ where: { id: f.playerIds[0] } })).not.toBeNull();
    expect((await prisma.sessionLineupRow.findUniqueOrThrow({ where: { id: row.id } })).team1Player1Id).toBe(f.playerIds[0]);
  });

  it("returns undone lineup rows to review and never automatically fills their court", async () => {
    const f = await upgradedFixture("LINEUP");
    const match = await prisma.match.create({ data: { sessionId: f.sessionId, courtId: f.courtId, status: "IN_PROGRESS", scoringFormat: "BEST_OF_THREE", team1Player1Id: f.playerIds[0], team1Player2Id: f.playerIds[1], team2Player1Id: f.playerIds[2], team2Player2Id: f.playerIds[3] } });
    await prisma.court.update({ where: { id: f.courtId }, data: { currentMatchId: match.id } });
    const row = await prisma.sessionLineupRow.create({ data: { sessionId: f.sessionId, position: 1, revision: 7, hostConfirmedRevision: 7, partnerConfirmedRevision: 7, matchId: match.id, team1Player1Id: f.playerIds[0], team1Player2Id: f.playerIds[1], team2Player1Id: f.playerIds[2], team2Player2Id: f.playerIds[3] } });
    const response = await postGenerateMatch(f.code, { courtId: f.courtId, undoCurrentMatch: true });
    expect(response.status).toBe(200);
    expect(await prisma.sessionLineupRow.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ revision: 8, hostConfirmedRevision: null, partnerConfirmedRevision: null, matchId: null });
    expect(await prisma.court.findUniqueOrThrow({ where: { id: f.courtId } })).toMatchObject({ currentMatchId: null });
    expect(await prisma.queuedMatch.count({ where: { sessionId: f.sessionId } })).toBe(0);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: f.sessionId } })).resultsRevision).toBe(1);
    expect(await prisma.sessionCollaborationEvent.count({ where: { sessionId: f.sessionId, action: "undoMatch" } })).toBe(1);
    const { DELETE: remove } = await import("../players/[userId]/route");
    const denied = await remove(new Request(`http://localhost/api/sessions/${f.code}/players/${f.playerIds[0]}`, { method: "DELETE" }), { params: Promise.resolve({ code: f.code, userId: f.playerIds[0] }) });
    expect(denied.status).toBe(409); expect((await denied.json()).error).toContain("Remove this player from the lineup first");
  });

  it("snapshots BO3 rules and allows removal after an unscored assignment is cleared", async () => {
    const f = await upgradedFixture();
    const response = await postGenerateMatch(f.code, { courtId: f.courtId, manualTeams: { team1: f.playerIds.slice(0, 2), team2: f.playerIds.slice(2) } });
    expect(response.status).toBe(200);
    const match = await prisma.match.findFirstOrThrow({ where: { sessionId: f.sessionId } });
    expect(match.scoringFormat).toBe("BEST_OF_THREE");
    expect(await prisma.sessionPlayer.count({ where: { sessionId: f.sessionId, hasStartedMatch: true } })).toBe(4);
    expect((await postGenerateMatch(f.code, { courtId: f.courtId, undoCurrentMatch: true })).status).toBe(200);
    expect(await prisma.match.count({ where: { sessionId: f.sessionId } })).toBe(0);
    const { DELETE: remove } = await import("../players/[userId]/route");
    const removed = await remove(new Request(`http://localhost/api/sessions/${f.code}/players/${f.playerIds[0]}`, { method: "DELETE" }), { params: Promise.resolve({ code: f.code, userId: f.playerIds[0] }) });
    expect(removed.status).toBe(200);
    expect(await prisma.sessionPlayer.findUnique({ where: { sessionId_playerId: { sessionId: f.sessionId, playerId: f.playerIds[0] } } })).toBeNull();
    expect(await prisma.sessionPlayer.count({ where: { sessionId: f.sessionId, hasStartedMatch: true } })).toBe(3);
  });
});
