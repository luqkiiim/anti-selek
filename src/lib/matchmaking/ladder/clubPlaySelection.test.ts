import { describe, expect, it } from "vitest";
import { MixedSide, PlayerGender, SessionMode } from "@/types/enums";
import { buildRestTurnsByUserId } from "../restTurns";
import type { SocialHistoryMatch } from "../v3/types";
import { getExactPartitionKey } from "../v3/rematch";
import { buildClubPlayCompatibilityScorer } from "./clubPlayCompatibility";
import { buildClubPlayDistributionTargets, parseClubPlayDistributionSnapshot } from "./clubPlayDistribution";
import { buildClubPlayExperience } from "./clubPlayExperience";
import { buildClubPlayRotation } from "./clubPlayRotation";
import { findBestClubPlayBatchSelection } from "./clubPlaySelection";
import type { LadderDoublesPartition, MatchmakerLadderPlayer } from "./types";

function player(id: string, strength: number, overrides: Partial<MatchmakerLadderPlayer> = {}): MatchmakerLadderPlayer {
  return {
    userId: id, strength, gender: PlayerGender.MALE, matchesPlayed: 0, matchmakingBaseline: 0,
    availableSince: new Date(0), wins: 0, losses: 0, pointDiff: 0, ladderScore: 0,
    ...overrides,
  };
}

function roster(ratings: number[]) {
  return ratings.map((rating, index) => player(`p${index}`, rating));
}

describe("Club Play selection", () => {
  it("prefers someone who sat through completed games even if the scores were entered rapidly", () => {
    const players = roster(Array(8).fill(1000));
    const choose = (respectPlayerRest = true) => findBestClubPlayBatchSelection(players, {
      courtCount: 1, sessionSeed: "rapid", respectPlayerRest,
    }).selection!.selections[0].ids;
    const opening = choose();
    const waiting = players.filter((p) => !opening.includes(p.userId));
    for (const p of waiting) {
      p.availableSince = new Date(1_000);
      p.restTurns = 6;
    }
    expect(choose()).toEqual(waiting.map((p) => p.userId));
    expect(choose(false)).toEqual(opening);
    for (const p of players) p.availableSince = new Date(60_000);
    expect(choose()).toEqual(waiting.map((p) => p.userId));
  });

  it("fills three courts with local quartets when the entire fair cohort must play", () => {
    const players = roster([500, 510, 520, 530, 850, 860, 870, 880, 1270, 1280, 1290, 1300])
      .map((entrant, index) => ({ ...entrant, pool: index % 2 ? "A" : "B" }));
    const result = findBestClubPlayBatchSelection(players, { courtCount: 3 });
    expect(result.debug.baselineCertified).toBe(true);
    expect(result.selection?.selections.map((selection) =>
      selection.players.map(({ strength }) => strength).sort((a, b) => a - b)
    ).sort((left, right) => left[0] - right[0])).toEqual([[500, 510, 520, 530], [850, 860, 870, 880], [1270, 1280, 1290, 1300]]);
    expect(result.selection?.maxBalanceGap).toBe(0);
  });

  it("leaves a balanced third court whether courts open together or separately", () => {
    const players = roster([630, 650, 670, 730, 750, 840, 880, 1100, 1150, 1200, 1220, 1290]);
    // Starting 1100, 1150, 1220 and 1290 together would strand 1200 with
    // a minimum gap of 55. Check the actual remaining courts instead.
    for (const courtCount of [1, 2]) {
      const first = findBestClubPlayBatchSelection(players, { courtCount }).selection!;
      const busy = first.selections.flatMap(court => court.ids);
      const remaining = players.filter(p => !busy.includes(p.userId));
      const next = findBestClubPlayBatchSelection(remaining, { courtCount: 3 - courtCount }).selection!;
      expect(Math.max(first.maxBalanceGap, next.maxBalanceGap)).toBeLessThanOrEqual(50);
      expect([...busy, ...next.selections.flatMap(court => court.ids)].sort()).toEqual(players.map(p => p.userId).sort());
    }

    const batch = findBestClubPlayBatchSelection(players, { courtCount: 3 }).selection!;
    expect(batch.maxBalanceGap).toBeLessThanOrEqual(50);
    expect(batch.selections.flatMap((court) => court.ids).sort()).toEqual(players.map((p) => p.userId).sort());
    expect(batch.selections.map((court) => court.clubPlayDiagnostics?.clubPlayOrder)).toEqual([0, 1, 2]);
  });

  it("rewards a new play-up opportunity using entry ratings and eases off for frequent play-downs", () => {
    const players = roster(Array(12).fill(1000));
    const entry = new Map([["p11", 1300]]);
    const ordinary = { team1: ["p0", "p1"], team2: ["p2", "p3"] } satisfies LadderDoublesPartition;
    const other = { team1: ["p11", "p4"], team2: ["p5", "p6"] } satisfies LadderDoublesPartition;
    const together = { team1: ["p0", "p11"], team2: ["p1", "p2"] } satisfies LadderDoublesPartition;
    function credit(history: SocialHistoryMatch[], ratings = entry) {
      const rotation = buildClubPlayRotation(players, players, history, buildClubPlayCompatibilityScorer(players), 1);
      return buildClubPlayExperience(players, players, rotation, SessionMode.MIXICANO, ratings)
        .playUpCredit([...together.team1, ...together.team2]);
    }
    expect(credit([ordinary])).toBe(0);
    const fresh = credit([ordinary, ordinary]);
    expect(fresh).toBeGreaterThan(0);
    expect(credit([ordinary, ordinary], new Map())).toBe(0);
    expect(credit([ordinary, ordinary, other, other])).toBeCloseTo(fresh / 2);
    expect(credit([ordinary, together])).toBe(0);
  });

  it.each([PlayerGender.FEMALE, PlayerGender.MALE])(
    "spaces same-gender games for a %s minority only with Mixed on", (gender) => {
      const other = gender === PlayerGender.FEMALE ? PlayerGender.MALE : PlayerGender.FEMALE;
      const players = roster(Array(10).fill(1000));
      players.forEach((p, i) => { p.gender = i < 4 ? gender : other; });
      const own: SocialHistoryMatch = { team1: ["p0", "p1"], team2: ["p2", "p3"] };
      const mixed: SocialHistoryMatch[] = [
        { team1: ["p0", "p4"], team2: ["p1", "p5"] },
        { team1: ["p2", "p6"], team2: ["p3", "p7"] },
      ];
      function cost(history: SocialHistoryMatch[], mode: SessionMode, size = 10) {
        const active = players.slice(0, size);
        // Load newest first to check that spacing follows the player's actual start order.
        const games = history.map((game, i) => ({ ...game, createdAt: new Date(i) })).reverse();
        const rotation = buildClubPlayRotation(active, active, games, buildClubPlayCompatibilityScorer(active, mode), 1);
        return buildClubPlayExperience(active, active, rotation, mode)
          .scoreCourt(0, [...own.team1, ...own.team2], 0, 1);
      }
      const on = SessionMode.MIXICANO, off = SessionMode.MEXICANO;
      const spaced = [own, ...mixed, ...mixed, ...mixed];
      const consecutive = [...mixed, ...mixed, ...mixed, own];
      expect(cost(consecutive, on)).toBeGreaterThan(cost(spaced, on));
      expect(cost(consecutive, off)).toBe(cost(spaced, off));
      expect(cost(consecutive, on, 8)).toBe(cost(spaced, on, 8));

      // A second game in five stays at the target. A third pushes past it
      // even if the immediately preceding game was mixed.
      const frequent = [own, ...mixed, own, ...mixed];
      expect(cost(spaced, on)).toBe(cost(spaced, off));
      expect(cost(frequent, on)).toBeGreaterThan(cost(frequent, off));
    },
  );

  it("discourages a fourth meeting as opponents without counting games as partners", () => {
    const players = roster(Array(4).fill(1000));
    const game = { team1: ["p0", "p1"], team2: ["p2", "p3"] } satisfies LadderDoublesPartition;
    const swap = { team1: ["p0", "p2"], team2: ["p1", "p3"] } satisfies LadderDoublesPartition;
    const history = [game, game, game];
    const rotation = buildClubPlayRotation(players, players, history, buildClubPlayCompatibilityScorer(players), 1);
    const experience = buildClubPlayExperience(players, players, rotation, SessionMode.MIXICANO);
    expect(experience.opponentCost(swap)).toBeLessThan(experience.opponentCost(game));
  });

  it("protects both courts' turns when a late player and a returning player rejoin at the median", () => {
    const players = roster(Array(12).fill(1000));
    const [late, returning, paused, busy, ...waiting] = players;
    const entry = new Date(30_000);
    Object.assign(late, { joinedAt: entry, availableSince: entry, matchmakingBaseline: 2 });
    Object.assign(returning, { ladderEntryAt: entry, availableSince: entry, matchesPlayed: 1, matchmakingBaseline: 2 });
    paused.isPaused = true;
    busy.isBusy = true;
    busy.matchesPlayed = 2;
    for (const p of waiting) p.matchesPlayed = 1;

    const choose = () => findBestClubPlayBatchSelection(players, { courtCount: 2 }).selection!.selections;
    const batch = choose();
    expect(batch.flatMap((court) => court.ids).sort()).toEqual(waiting.map((p) => p.userId).sort());
    expect(batch.map((court) => court.clubPlayContext?.maxStarts)).toEqual([2, 2]);

    // Once the others catch up, both arrivals can play without counting
    // games missed before joining or on break as actual starts.
    for (const p of waiting) p.matchesPlayed++;
    waiting[0].isBusy = waiting[1].isBusy = true;
    const next = choose().flatMap((court) => court.ids);
    expect(next).toEqual(expect.arrayContaining([late.userId, returning.userId]));
    expect(next).not.toContain(paused.userId);
    expect(next).not.toContain(busy.userId);
    expect([late.matchesPlayed, returning.matchesPlayed]).toEqual([0, 1]);
  });

  it("rotates repeated courtmates when a nearby balanced batch is available", () => {
    const players = roster([950, 960, 970, 980, 1000, 1010, 1020, 1030]);
    const options = { courtCount: 2, sessionMode: SessionMode.MEXICANO };
    const opening = findBestClubPlayBatchSelection(players, options).selection!;
    expect(opening.maxBalanceGap).toBeLessThanOrEqual(50);

    const history = [
      { team1: ["p0", "p3"], team2: ["p1", "p2"] },
      { team1: ["p4", "p7"], team2: ["p5", "p6"] },
      { team1: ["p0", "p2"], team2: ["p1", "p3"] },
      { team1: ["p4", "p6"], team2: ["p5", "p7"] },
    ] satisfies LadderDoublesPartition[];
    const firstGroups = history.map(({ team1, team2 }) => [...team1, ...team2].sort().join());
    const rotated = findBestClubPlayBatchSelection(players, { ...options, history }).selection!;
    expect(rotated.selections.every(({ ids }) => !firstGroups.includes([...ids].sort().join()))).toBe(true);
    expect(rotated.maxBalanceGap).toBeLessThanOrEqual(30);
  });

  it("keeps an unavoidable 310-point court eligible and balances its teams", () => {
    const result = findBestClubPlayBatchSelection(roster([990, 1100, 1190, 1300]), { courtCount: 1 });
    expect(result.selection?.selections[0].clubPlayDiagnostics).toMatchObject({
      levelSpread: 310, balanceGap: 0, baselineCertified: true, fallback: "none",
    });
  });

  it("keeps busy players off court and relaxes balance only if necessary", () => {
    const players = roster([500, 510, 520, 530, 540, 550, 1250, 1260]);
    for (const p of players.slice(0, 6)) p.matchesPlayed = 1;
    players[7].isBusy = true;
    const normal = findBestClubPlayBatchSelection(players, { courtCount: 1 }).selection!.selections[0];
    expect(normal.ids).not.toContain("p7");
    expect(normal.balanceGap).toBeLessThanOrEqual(50);
    const forced = findBestClubPlayBatchSelection(players, { courtCount: 1, lockedPlayerIds: new Set(["p6"]) })
      .selection!.selections[0];
    expect(forced.ids).toContain("p6");
    expect(forced.ids).not.toContain("p7");
    expect(forced.clubPlayDiagnostics?.ceilingFeasible).toBe(false);
    expect(forced.balanceGap).toBe(forced.clubPlayDiagnostics?.bestBalanceGap);
  });

  it("protects the next turn even when an extra start would produce a closer game", () => {
    const players = roster([900, 950, 990, 1000, 1010, 1020, 1040, 1070]);
    for (const p of players.slice(2, 6)) p.matchesPlayed = 1;
    const result = findBestClubPlayBatchSelection(players, { courtCount: 1 }).selection!.selections[0];
    expect(result.ids).toEqual(["p0", "p1", "p6", "p7"]);
    expect(result.clubPlayContext?.maxStarts).toBe(1);
  });

  it("uses the smallest attainable start limit when only busy players are behind", () => {
    const players = roster(Array(8).fill(1000));
    for (const p of players.slice(4)) p.isBusy = true;
    for (const p of players.slice(0, 4)) p.matchesPlayed = 2;
    const selected = findBestClubPlayBatchSelection(players, { courtCount: 1 }).selection!.selections[0];
    expect(selected.clubPlayContext?.maxStarts).toBe(3);
  });

  it("does not force a large jump after two ordinary starts", () => {
    const players = roster([500, 520, 540, 560, 1190, 1210, 850, 950]);
    players[6].isBusy = true;
    players[7].isBusy = true;
    const close: LadderDoublesPartition = { team1: ["p0", "p3"], team2: ["p1", "p2"] };
    const higher: LadderDoublesPartition = { team1: ["p4", "p7"], team2: ["p5", "p6"] };
    const result = findBestClubPlayBatchSelection(players, {
      courtCount: 1, lockedPlayerIds: new Set(["p0", "p1"]),
      history: [close, higher, close, higher],
    }).selection?.selections[0];
    expect(result?.clubPlayDiagnostics?.levelSpread).toBe(60);
    expect(result?.balanceGap).toBeLessThanOrEqual(50);
  });

  it("finds a close same-side court when most ratings are tied", () => {
    const players = [
      ...roster([500, 1000, 1020, 1020, 1040, 1040, 1060]),
      ...[1000, 1000, 1020, 1020, 1040, 1040, 1550].map((rating, index) =>
        player(`f${index}`, rating, { gender: PlayerGender.FEMALE })),
    ];
    const result = findBestClubPlayBatchSelection(players, { courtCount: 2 });
    expect(result.debug.baselineCertified).toBe(true);
    const ownSide = result.selection?.selections.filter((court) => court.clubPlayDiagnostics?.matchType !== "MIXED") ?? [];
    expect(ownSide.length).toBeGreaterThan(0);
    expect(ownSide.every((court) => court.groupingSummary.maxLadderGap <= 40)).toBe(true);
  });

  it("keeps separated tied cohorts together even when doubles mix favors a wider court", () => {
    const ratings = [500, 500, 1100, 1100, 1700, 1700];
    const players = [...roster(ratings), ...ratings.map((rating, index) =>
      player(`f${index}`, rating, { gender: PlayerGender.FEMALE }))];
    const result = findBestClubPlayBatchSelection(players, { courtCount: 2 });
    expect(result.selection?.selections.map((court) => court.clubPlayDiagnostics?.matchType)).toEqual(["MIXED", "MIXED"]);
  });

  it("compares raw ratings across mixed sides and balances the teams", () => {
    const players = [
      player("u1", 1300), player("u2", 1250), player("u3", 1100), player("u4", 1050),
      player("l1", 950, { gender: PlayerGender.FEMALE }), player("l2", 900, { gender: PlayerGender.FEMALE }),
      player("l3", 750, { gender: PlayerGender.FEMALE }), player("l4", 700, { gender: PlayerGender.FEMALE }),
    ];
    const scorer = buildClubPlayCompatibilityScorer(players);
    const topFour = [players[0], players[1], players[4], players[5]];
    // A top-ranked pair on each side can still span 400 rating points.
    const closer = [players[2], players[3], players[4], players[5]];
    expect(scorer.score(closer).worst).toBeLessThan(scorer.score(topFour).worst);
    expect(scorer.score(topFour).loads).toEqual(buildClubPlayCompatibilityScorer(players, SessionMode.MEXICANO).score(topFour).loads);
    const selection = findBestClubPlayBatchSelection(players, {
      courtCount: 1, lockedPlayerIds: new Set(topFour.map(({ userId }) => userId)),
    }).selection?.selections[0];
    expect(selection?.clubPlayDiagnostics).toMatchObject({ matchType: "MIXED", balanceGap: 0 });
    expect(selection && getExactPartitionKey(selection.partition)).toBe("l1|u2||l2|u1");
  });

  it("allows open play without assigning a conventional match type or type target", () => {
    const players = roster([1000, 1000, 1000, 1000]);
    players[3].gender = PlayerGender.UNSPECIFIED;
    expect(findBestClubPlayBatchSelection(players, { courtCount: 1 }).selection).toBeNull();
    const result = findBestClubPlayBatchSelection(players, { courtCount: 1, sessionMode: SessionMode.MEXICANO });
    expect(result.selection?.selections[0].clubPlayDiagnostics).toMatchObject({ matchType: null });
    expect(result.selection?.selections[0].clubPlayDiagnostics?.clubPlayMatchType).toBeUndefined();
  });

  it("stores effective-side exposure for a mixed-side override", () => {
    const players = [
      player("p1", 1, { gender: PlayerGender.FEMALE, mixedSideOverride: MixedSide.UPPER }),
      player("p2", 1), player("p3", 1), player("p4", 1),
      player("p5", 1, { gender: PlayerGender.FEMALE }), player("p6", 1, { gender: PlayerGender.FEMALE }),
      player("p7", 1, { gender: PlayerGender.FEMALE }), player("p8", 1, { gender: PlayerGender.FEMALE }),
    ];
    const partition: LadderDoublesPartition = { team1: ["p1", "p2"], team2: ["p3", "p4"] };
    const snapshot = buildClubPlayDistributionTargets(players)(partition);
    expect(snapshot).toMatchObject({ category: "UPPER", scope: "session" });
    expect(snapshot?.target.UPPER).toBeCloseTo(1 / 3);
    expect(snapshot?.mixedTargetByPlayer.p1).toBeCloseTo(1 / 3);
    expect(parseClubPlayDistributionSnapshot(snapshot, partition)).toEqual(snapshot);
    expect(parseClubPlayDistributionSnapshot(snapshot, { team1: ["p1", "p3"], team2: ["p2", "p4"] })).toBeNull();
  });

  it("balances accumulated mixed exposure on tied ratings", () => {
    const players = roster([1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000])
      .map((entrant, index) => ({ ...entrant, gender: index < 4 ? PlayerGender.MALE : PlayerGender.FEMALE }));
    const mixedOne: LadderDoublesPartition = { team1: ["p0", "p4"], team2: ["p1", "p5"] };
    const mixedTwo: LadderDoublesPartition = { team1: ["p2", "p6"], team2: ["p3", "p7"] };
    const targetFor = buildClubPlayDistributionTargets(players);
    const history = [mixedOne, mixedTwo].map((partition) => ({
      ...partition,
      clubPlayMatchType: targetFor(partition),
    }));
    const result = findBestClubPlayBatchSelection(players, { courtCount: 2, history });
    expect(result.selection?.selections.map((selection) => selection.clubPlayDiagnostics?.matchType)).toEqual(["UPPER", "LOWER"]);
  });

  it("caps minority individual exposure only when an own-side court exists", () => {
    const makeSide = (prefix: string, gender: PlayerGender, count: number) =>
      Array.from({ length: count }, (_, index) => player(`${prefix}${index}`, 1000, { gender }));
    const majority = makeSide("u", PlayerGender.MALE, 12);
    const minority = makeSide("l", PlayerGender.FEMALE, 4);
    const partition: LadderDoublesPartition = { team1: ["u0", "l0"], team2: ["u1", "l1"] };
    const targets = buildClubPlayDistributionTargets([...majority, ...minority])(partition);
    expect(targets?.target).toEqual({ UPPER: 0.625, MIXED: 0.25, LOWER: 0.125 });
    expect(targets?.mixedTargetByPlayer.l0).toBe(0.5);
    const constrained = buildClubPlayDistributionTargets([...majority.slice(0, 10), ...minority.slice(0, 2)])(partition);
    expect(constrained?.target.LOWER).toBe(0);
    expect(constrained?.mixedTargetByPlayer.l0).toBe(1);
  });

  it("keeps a requested alternative only within the current decision's fairness and balance envelope", () => {
    const players = roster([1000, 1000, 1000, 1000, 1000]);
    players[4].matchesPlayed = 1;
    const initial = findBestClubPlayBatchSelection(players, { courtCount: 1 }).selection?.selections[0];
    expect(initial?.clubPlayContext).toBeDefined();
    const admissible = findBestClubPlayBatchSelection(players, {
      courtCount: 1, selectionContext: initial?.clubPlayContext,
      requiredPartitionKey: getExactPartitionKey(initial!.partition),
    });
    expect(admissible.selection?.selections[0].partition).toEqual(initial?.partition);
    const stale = findBestClubPlayBatchSelection(players, {
      courtCount: 1, selectionContext: initial?.clubPlayContext, requiredPartitionKey: "p0|p4||p1|p2",
    });
    expect(stale.selection).toBeNull();
  });

  it("never returns a partial batch when interrupted between courts", () => {
    const players = roster(Array(8).fill(1000));
    for (const maxBranches of [0, 70]) {
      const result = findBestClubPlayBatchSelection(players, { courtCount: 2, searchLimits: { maxBranches } });
      expect(result.selection).toBeNull();
      expect(result.debug).toMatchObject({ searchLimitReached: true, baselineCertified: false });
    }
  });

  it("draws all three opening partnerships across sessions for four equal players", () => {
    const players = roster(Array(4).fill(1000));
    const draw = (sessionSeed: string, entries = players) => getExactPartitionKey(
      findBestClubPlayBatchSelection(entries, { courtCount: 1, sessionSeed }).selection!.selections[0].partition,
    );
    const openings = Array.from({ length: 48 }, (_, i) => draw(`session-${i}`));
    expect(new Set(openings).size).toBe(3);
    expect(draw("session-0", [...players].reverse())).toBe(openings[0]);
  });

  it("draws only legal mixed pairings and always prefers a better balance", () => {
    const players = roster([1000, 1000, 1000, 1000]);
    players[2].gender = players[3].gender = PlayerGender.FEMALE;
    const openings = () => new Set(Array.from({ length: 24 }, (_, sessionSeed) => getExactPartitionKey(
      findBestClubPlayBatchSelection(players, { courtCount: 1, sessionSeed }).selection!.selections[0].partition,
    )));
    expect(openings()).toEqual(new Set(["p0|p2||p1|p3", "p0|p3||p1|p2"]));

    // Both splits remain within the allowed gap, but only one balances exactly.
    players[0].strength = players[2].strength = 1001;
    expect(openings()).toEqual(new Set(["p0|p3||p1|p2"]));
    const best = "p0|p3||p1|p2";
    const redraw = findBestClubPlayBatchSelection(players, { courtCount: 1, clearedPartitionKeys: [best] });
    expect(getExactPartitionKey(redraw.selection!.selections[0].partition)).toBe(best);
  });

  it("varies the overlap across redraws while keeping each retry stable", () => {
    const players = roster(Array(12).fill(1000));
    const clearedPartitionKeys: string[] = [];
    const draw = () => findBestClubPlayBatchSelection(players, {
      courtCount: 1, sessionSeed: "redraw", clearedPartitionKeys,
    }).selection!.selections[0];
    const overlaps = new Set<number>();
    let previous = draw();
    for (let i = 0; i < 16; i++) {
      clearedPartitionKeys.push(getExactPartitionKey(previous.partition));
      const next = draw();
      expect(draw().partition).toEqual(next.partition);
      overlaps.add(next.ids.filter(id => previous.ids.includes(id)).length);
      previous = next;
    }
    expect(overlaps.size).toBeGreaterThan(1);
  });

  it("ignores opening redraws for player selection after a game finishes", () => {
    const players = roster(Array(12).fill(1000));
    const draw = (clearedPartitionKeys: string[], history: SocialHistoryMatch[] = []) =>
      findBestClubPlayBatchSelection(players, {
        courtCount: 1, sessionSeed: "redraw", clearedPartitionKeys, history,
      }).selection!.selections[0];
    const clears = [getExactPartitionKey(draw([]).partition)];
    const played = draw(clears);
    const history = [{ ...played.partition, completedAt: new Date(1000) }];
    for (const player of players) if (played.ids.includes(player.userId)) player.matchesPlayed++;
    expect(draw(clears, history).ids).toEqual(draw([], history).ids);
  });

  it("keeps the draw independent of past sessions and input order", () => {
    const players = roster(Array(16).fill(1000));
    const choose = (seed: string, entries = players) => findBestClubPlayBatchSelection(entries,
      { courtCount: 2, sessionSeed: seed }).selection!.selections.map((s) => s.ids);
    const first = choose("session-a");
    expect(choose("session-b")).not.toEqual(first);
    expect(choose("session-a", [...players].reverse())).toEqual(first);
  });

  it("counts earlier games but awards no missed turns before a join or during a break", () => {
    const players = roster(Array(10).fill(1000));
    const [returning, late] = players;
    const entry = new Date(45 * 60_000);
    Object.assign(late, { joinedAt: entry, availableSince: entry, matchmakingBaseline: 2 });
    Object.assign(returning, { ladderEntryAt: entry, availableSince: entry, matchesPlayed: 1, matchmakingBaseline: 2 });
    const history: SocialHistoryMatch[] = [
      { team1: ["p0", "p2"], team2: ["p3", "p4"], createdAt: new Date(0) },
      ...[10, 20, 30, 40].map((minute): SocialHistoryMatch => ({
        team1: ["p2", "p3"], team2: ["p4", "p5"], createdAt: new Date(minute * 60_000),
      })),
    ];
    const rotation = buildClubPlayRotation(players, players, history, buildClubPlayCompatibilityScorer(players), 1);
    expect(rotation.turn("p0")).toMatchObject({ count: 2, behind: 0 });
    expect(rotation.turn("p0").partners.get("p2")).toBe(1);
    expect(rotation.turn("p1")).toMatchObject({ count: 2, behind: 0 });
    expect(rotation.turn("p6").behind).toBeGreaterThan(0);
    rotation.reserve(["p2", "p3", "p4", "p5"]);
    expect(rotation.turn("p0").behind).toBeGreaterThan(0);
    expect(rotation.turn("p1").behind).toBe(rotation.turn("p0").behind);
  });

  function playStaggeredSession(sessionSeed: number) {
    const players = roster([1270, 1250, 1240, 1100, 1040, 1000, 990, 970, 950, 945, 940,
      925, 890, 875, 840, 790, 780, 760, 750, 745, 625]);
    for (const [i, p] of players.entries()) {
      p.userId = String(i + 1).padStart(2, "0");
      if ([4, 7, 9, 10, 11, 20, 21].includes(i + 1)) p.gender = PlayerGender.FEMALE;
    }
    const durations = [
      [14, 12, 13, 14, 10, 10, 13, 12, 11, 11],
      [14, 10, 14, 13, 10, 12, 12, 11, 11, 13],
      [11, 14, 11, 12, 13, 14, 10, 10, 12, 13],
    ];
    const history: SocialHistoryMatch[] = [];
    const free = [0, 0, 0];
    while (Math.min(...free) < 120) {
      const minute = Math.min(...free);
      const courts = free.flatMap((t, i) => t === minute ? [i] : []);
      const now = minute * 60_000;
      const turns = buildRestTurnsByUserId(players, history.filter((m) => m.completedAt && m.completedAt.getTime() <= now));
      for (const p of players) {
        p.isBusy = p.availableSince.getTime() > now;
        p.restTurns = turns.get(p.userId);
      }
      const batch = findBestClubPlayBatchSelection(players, {
        courtCount: courts.length, sessionSeed, history,
      }).selection!;
      for (const [index, selection] of batch.selections.entries()) {
        const court = courts[index];
        free[court] += durations[court].shift()!;
        history.unshift({ ...selection.partition, createdAt: new Date(now), clubPlayOrder: index,
          completedAt: new Date(free[court] * 60_000) });
        for (const id of selection.ids) {
          const p = players[Number(id) - 1];
          expect(p.availableSince.getTime()).toBeLessThanOrEqual(now);
          p.availableSince = new Date(free[court] * 60_000);
          p.matchesPlayed++;
        }
      }
    }
    expect(history).toHaveLength(30);
    expect(players.every((p) => p.matchesPlayed === 5 || p.matchesPlayed === 6)).toBe(true);
    return {
      lowestStarts: players[20].matchesPlayed,
      closeMens: history.filter((game) => {
        const ids = [...game.team1, ...game.team2];
        return ids.includes("01") && ids.every((id) => {
          const p = players[Number(id) - 1];
          return p.gender === PlayerGender.MALE && p.strength >= 1000;
        });
      }).length,
    };
  }

  it("shares 30 staggered games while making room for close men's games and sixth turns at the lowest rating", () => {
    const sessions = Array.from({ length: 36 }, (_, index) => playStaggeredSession(index + 1));
    expect(sessions.filter((s) => s.lowestStarts === 6).length).toBeGreaterThanOrEqual(sessions.length / 2);
    // Count sessions with a close game so repeats in one draw cannot hide
    // the strongest player missing out in another.
    expect(sessions.filter((s) => s.closeMens > 0).length).toBeGreaterThanOrEqual(2 * sessions.length / 3);
  }, 15_000);
});
