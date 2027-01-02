import { MixedSide, SessionBalanceMetric, SessionMode } from "@/types/enums";
import { getExactPartitionKey } from "../v3/rematch";
import { getDoublesPartitions, hasLegalEffectiveMixedSides } from "./balance";
import { buildClubPlayLookahead, chooseClubPlayBatch } from "./clubPlayBatch";
import { buildClubPlayCompatibilityScorer } from "./clubPlayCompatibility";
import { buildClubPlayExperience } from "./clubPlayExperience";
import { buildClubPlayDistributionTargets, type ClubPlayDistributionSnapshot } from "./clubPlayDistribution";
import { buildClubPlayRotation } from "./clubPlayRotation";
import { buildActivePlayers } from "./fairness";
import { buildLevelGrouping, type LevelSelectionDiagnostics } from "./levelPolicy";
import type { LevelSelectionOptions } from "./levelSelection";
import { buildRestSummary, summarizeSkillBatch } from "./scoring";
import type {
  ActiveMatchmakerLadderPlayer, LadderDoublesPartition, LadderSingleCourtSelection, MatchmakerLadderPlayer,
} from "./types";

export interface ClubPlaySelectionContext {
  allowedBalanceGap: number;
  maxStarts: number;
}

export interface ClubPlaySelectionDiagnostics extends Omit<LevelSelectionDiagnostics,
  "levelMatchType" | "levelDistribution" | "bestCompatibility" | "allowedCompatibility">, ClubPlaySelectionContext {
  clubPlayMatchType?: ClubPlayDistributionSnapshot;
  clubPlayOrder: number;
  projectedStarts: number;
  fallback: "none";
}

export type ClubPlaySelectionOptions<T extends MatchmakerLadderPlayer> = Pick<LevelSelectionOptions<T>,
  "courtCount" | "respectPlayerRest" | "lockedPlayerIds" | "excludedQuartetKeys" |
  "excludedPartitionKey" | "searchLimits" | "searchBudget" | "history"> & {
  selectionContext?: ClubPlaySelectionContext;
  requiredPartitionKey?: string;
  sessionMode?: SessionMode;
  sessionSeed?: string | number;
  entryRatings?: ReadonlyMap<string, number>;
  clearedPartitionKeys?: readonly string[];
};

const NORMAL_BALANCE_GAP = 50;
// Bound the fourth-power skill cost so extreme gaps cannot overwhelm waiting priority.
const MAX_SKILL_COST = 36;
const balanceCost = (gap: number) => (gap / 35) ** 2;

type Quartet<T> = [T, T, T, T];
type Candidate<T> = {
  players: Quartet<T>;
  ids: Quartet<string>;
  partition: LadderDoublesPartition;
  gap: number;
  projectedStarts: number;
  skill: ReturnType<ReturnType<typeof buildClubPlayCompatibilityScorer>["score"]>;
};

export function findBestClubPlayBatchSelection<T extends MatchmakerLadderPlayer>(
  players: T[], options: ClubPlaySelectionOptions<T>,
) {
  type Player = ActiveMatchmakerLadderPlayer<T>;
  const { courtCount, sessionMode = SessionMode.MIXICANO, selectionContext } = options;
  const deadline = performance.now() + Math.min(4000, options.searchLimits?.maxMs ?? Infinity);
  const expired = () => performance.now() >= deadline || options.searchBudget?.isExpired();
  const empty = (searchLimitReached = false) => ({
    selection: null, debug: { baselineCertified: false, searchLimitReached },
  });
  const mixed = sessionMode === SessionMode.MIXICANO;
  const skill = buildClubPlayCompatibilityScorer(players, sessionMode);
  const side = (id: string) => skill.sides.get(id);
  const ratings = new Map(players.map((p) => [p.userId, p.strength]));
  const teamRating = ([a, b]: [string, string]) => (ratings.get(a)! + ratings.get(b)!) / 2;
  const roster = players.filter((p) => !p.isPaused && (!mixed || side(p.userId)));
  if (!Number.isInteger(courtCount) || courtCount < 1 || roster.length < 4 * courtCount ||
      roster.some((p) => !Number.isFinite(p.strength))) return empty();
  const rotation = buildClubPlayRotation(players, roster, options.history ?? [], skill,
    options.sessionSeed ?? 0, options.clearedPartitionKeys?.length);
  const experience = buildClubPlayExperience(players, roster, options.history ?? [], rotation, options.entryRatings);
  // Never-cleared splits come first, then the least recently cleared.
  const cleared = new Map(options.clearedPartitionKeys?.map((key, i) => [key, i + 1]));
  const lastClear = (split: LadderDoublesPartition) => cleared.size ? cleared.get(getExactPartitionKey(split)) ?? 0 : 0;
  let available = buildActivePlayers(roster, { randomFn: () => 0 })
    .sort((a, b) => a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);
  for (const p of available) p.effectiveMatchCount = rotation.turn(p.userId).count;
  const locked = new Set(options.lockedPlayerIds);
  if ([...locked].some((id) => !available.some((p) => p.userId === id))) return empty();

  // Each Mixed court consumes two side pairs. Reserve enough complete pairs
  // for any host-locked players still waiting after this court.
  function canFill(pool: Player[], seats: number, remaining: string[]) {
    if (remaining.length > seats || pool.length < seats) return false;
    if (!mixed) return true;
    let required = 0, possible = 0;
    for (const group of [MixedSide.UPPER, MixedSide.LOWER]) {
      const needed = Math.ceil(remaining.filter((id) => side(id) === group).length / 2);
      const pairs = Math.floor(pool.filter((p) => side(p.userId) === group).length / 2);
      if (needed > pairs) return false;
      required += needed;
      possible += pairs;
    }
    return required <= seats / 2 && possible >= seats / 2;
  }
  if (!canFill(available, courtCount * 4, [...locked])) return empty();

  // Keep the existing match-type snapshot for history and reports only.
  const snapshot = mixed ? buildClubPlayDistributionTargets(players) : undefined;
  const selections: LadderSingleCourtSelection<Player>[] = [];
  function record(best: Candidate<Player>, bestBalanceGap: number, allowedBalanceGap: number, maxStarts: number) {
    const { partition, ids, players: chosen, gap, projectedStarts } = best;
    const groupingSummary = buildLevelGrouping(chosen);
    selections.push({
      ids, players: chosen, partition, groupingSummary, restSummary: buildRestSummary(chosen),
      balanceGap: gap, strengthGap: gap, pointDiffGap: 0, randomScore: 0,
      clubPlayContext: { allowedBalanceGap, maxStarts },
      clubPlayDiagnostics: {
        metric: SessionBalanceMetric.RATING, levelSpread: groupingSummary.maxLadderGap,
        matchType: best.skill.matchType, compatibility: best.skill.worst,
        clubPlayMatchType: snapshot?.(partition, best.skill.matchType), clubPlayOrder: selections.length,
        balanceGap: gap, bestBalanceGap, allowedBalanceGap, ceilingFeasible: bestBalanceGap <= NORMAL_BALANCE_GAP,
        maxStarts, projectedStarts, baselineCertified: true, searchLimitReached: false, fallback: "none",
      },
    });
  }

  let branches = 0;
  for (let index = 0; index < courtCount; index++) {
    let bestBalanceGap = Infinity;
    const candidates: Candidate<Player>[] = [];
    for (let a = 0; a < available.length - 3; a++)
    for (let b = a + 1; b < available.length - 2; b++)
    for (let c = b + 1; c < available.length - 1; c++)
    for (let d = c + 1; d < available.length; d++) {
      if (++branches > (options.searchLimits?.maxBranches ?? 200_000) || (branches % 64 === 1 && expired())) return empty(true);
      const quartet: Quartet<Player> = [available[a], available[b], available[c], available[d]];
      const ids = quartet.map((p) => p.userId) as Quartet<string>;
      if (options.excludedQuartetKeys?.has(ids.join("|"))) continue;
      if (locked.size && !canFill(available.filter((p) => !ids.includes(p.userId)), (courtCount - index - 1) * 4,
        [...locked].filter((id) => !ids.includes(id)))) continue;
      const projectedStarts = 1 + Math.max(...quartet.map((p) => p.effectiveMatchCount));
      let fit: Candidate<Player>["skill"] | undefined;
      // Both searches keep the first split on equal scores. All splits put
      // ids[0] first, so the draw orders that player's possible partners.
      const partitions = getDoublesPartitions(ids).sort((left, right) =>
        lastClear(left) - lastClear(right) || rotation.drawPosition(left.team1[1]) - rotation.drawPosition(right.team1[1]));
      for (const partition of partitions) {
        if (mixed && !hasLegalEffectiveMixedSides(partition, side)) continue;
        if (options.excludedPartitionKey || options.requiredPartitionKey) {
          const key = getExactPartitionKey(partition);
          if (key === options.excludedPartitionKey || (options.requiredPartitionKey && key !== options.requiredPartitionKey)) continue;
        }
        const gap = Math.abs(teamRating(partition.team1) - teamRating(partition.team2));
        bestBalanceGap = Math.min(bestBalanceGap, gap);
        if (gap > Math.max(NORMAL_BALANCE_GAP, bestBalanceGap)) continue;
        fit ??= skill.score(quartet);
        candidates.push({ players: quartet, ids, partition, gap, projectedStarts, skill: fit });
      }
    }

    const allowedBalanceGap = selectionContext?.allowedBalanceGap ?? Math.max(NORMAL_BALANCE_GAP, bestBalanceGap);
    const supply = new Map<string, number>();
    let minimumStarts = Infinity;
    for (const [i, candidate] of candidates.entries()) {
      if (i % 64 === 0 && expired()) return empty(true);
      if (candidate.gap > allowedBalanceGap) continue;
      minimumStarts = Math.min(minimumStarts, candidate.projectedStarts);
      // Players with fewer comfortable options get priority when one appears.
      const weight = Math.exp(-candidate.skill.fit - balanceCost(candidate.gap));
      for (const id of candidate.ids) supply.set(id, (supply.get(id) ?? 0) + weight);
    }
    if (!Number.isFinite(minimumStarts)) return empty();
    // Bound the highest projected start count, relaxing only as far as
    // necessary to seat four eligible players on a balanced court.
    const starts = rotation.totalStarts();
    const fairShare = Math.ceil((starts + 4) / roster.length);
    const encounterWeight = Math.min(1, (starts / (4 * roster.length)) ** 2);
    const maxStarts = selectionContext?.maxStarts ?? Math.max(fairShare, minimumStarts);
    const priority = new Map(available.map((p) => [p.userId,
      rotation.priority(p, options.respectPlayerRest !== false) + 0.65 * Math.log1p(supply.get(p.userId) ?? 0)]));
    // Score the whole batch against a single snapshot. A bit per available
    // player lets us reject overlapping courts without allocating sets.
    const joint = index === 0 && courtCount >= 2 && courtCount <= 3 && available.length <= 30 &&
      !locked.size && !selectionContext && bestBalanceGap <= NORMAL_BALANCE_GAP;
    const caps = joint ? Array.from({ length: courtCount }, (_, i) =>
      Math.ceil((starts + 4 * (i + 1)) / roster.length)) : [];
    // Only look ahead when everyone who needs another turn is available
    // and needs exactly one. Do not reserve anyone or predict future scores.
    const left = roster.length * fairShare - starts - 4 * courtCount;
    const due = available.filter(p => p.effectiveMatchCount === fairShare - 1);
    const look = (joint || courtCount === 1) && (left === 4 || left === 8) &&
      !locked.size && !selectionContext && bestBalanceGap <= NORMAL_BALANCE_GAP &&
      due.length === 4 * courtCount + left && roster.every(p => {
        const count = rotation.turn(p.userId).count;
        return count === fairShare || count === fairShare - 1;
      });
    const masked = joint ? available : look ? due : [];
    const bits = new Map(masked.map((p, i) => [p.userId, 1 << i]));
    const maskOf = (ids: readonly string[]) => ids.reduce((mask, id) => mask | bits.get(id)!, 0);
    let leavesBalancedTurns: ((used: number) => boolean) | undefined;
    if (look) {
      const legal = new Set<number>();
      for (const candidate of candidates) {
        if (candidate.gap <= NORMAL_BALANCE_GAP && candidate.projectedStarts <= fairShare) {
          legal.add(maskOf(candidate.ids));
        }
      }
      leavesBalancedTurns = buildClubPlayLookahead(maskOf(due.map(p => p.userId)), left, legal);
    }
    const groups = new Map<number, { mask: number; score: number; candidate: Candidate<Player> }>();
    const scoreLimit = joint ? Math.max(maxStarts, caps[courtCount - 1] + 1) : maxStarts;
    let best: Candidate<Player> | undefined;
    let lowest = Infinity;
    let bestWithNext: Candidate<Player> | undefined;
    let lowestWithNext = Infinity;
    for (const [i, candidate] of candidates.entries()) {
      if (i % 64 === 0 && expired()) return empty(true);
      if (candidate.gap > allowedBalanceGap || candidate.projectedStarts > scoreLimit) continue;
      const { partition, ids, skill: { fit, matchType, loads, courtCost } } = candidate;
      let score = Math.min(MAX_SKILL_COST, 1.5 * fit) + balanceCost(candidate.gap) + courtCost;
      // Load is the other three players' mean minus this player's rating,
      // so its range is 4/3 of the rating range.
      const spread = 0.75 * (Math.max(...loads) - Math.min(...loads));
      score = experience.scoreCourt(score, ids, spread, encounterWeight);
      score += experience.opponentCost(partition);
      score -= experience.playUpCredit(ids);
      if (rotation.seen.has(getExactPartitionKey(partition))) score += 2;
      // Sum in roster order so rounding cannot break a tie between splits.
      for (const [k, id] of ids.entries()) {
        const team = partition.team1.includes(id) ? partition.team1 : partition.team2;
        const partner = team[0] === id ? team[1] : team[0];
        score += priority.get(id)! + rotation.variety(id, partner, ids, matchType, loads[k]);
      }
      if (candidate.projectedStarts <= maxStarts && score < lowest) { best = candidate; lowest = score; }
      if (!joint && leavesBalancedTurns && candidate.projectedStarts <= maxStarts &&
          score < lowestWithNext && leavesBalancedTurns(maskOf(ids))) {
        bestWithNext = candidate;
        lowestWithNext = score;
      }
      if (joint) {
        // Other courts only depend on who is seated, so keep the best split.
        const mask = maskOf(ids);
        if (score < (groups.get(mask)?.score ?? Infinity)) groups.set(mask, { mask, score, candidate });
      }
    }
    if (expired()) return empty(true);
    best = bestWithNext ?? best;
    if (!best) return empty();
    if (joint) {
      const branchLimit = options.searchLimits?.maxBranches ?? Infinity;
      let exhausted = false;
      const batch = chooseClubPlayBatch([...groups.values()], caps,
        (cap, seats) => canFill(available.filter((p) => p.effectiveMatchCount < cap), seats, []),
        (visits) => {
          exhausted = branches + visits > branchLimit || (visits % 1024 === 0 && !!expired());
          return exhausted;
        }, leavesBalancedTurns);
      if (exhausted || expired()) return empty(true);
      if (batch) {
        // Retain the same per-court admission checks and diagnostics as a
        // single start, including when busy players make a limit unattainable.
        const used = new Set<string>();
        for (const [i, court] of batch.entries()) {
          let gap = Infinity, minimum = Infinity;
          for (const candidate of candidates) {
            if (candidate.gap > allowedBalanceGap || candidate.ids.some((id) => used.has(id))) continue;
            gap = Math.min(gap, candidate.gap);
            minimum = Math.min(minimum, candidate.projectedStarts);
          }
          const limit = Math.max(caps[i], minimum);
          if (court.projectedStarts > limit) break;
          record(court, gap, allowedBalanceGap, limit);
          for (const id of court.ids) used.add(id);
        }
        if (expired()) return empty(true);
        if (selections.length === courtCount) {
          return { selection: summarizeSkillBatch(selections), debug: { baselineCertified: true, searchLimitReached: false } };
        }
        selections.length = 0;
      }
    }
    record(best, bestBalanceGap, allowedBalanceGap, maxStarts);
    const { ids } = best;
    rotation.reserve(ids);
    for (const id of ids) locked.delete(id);
    available = available.filter((p) => !ids.includes(p.userId));
  }
  return { selection: summarizeSkillBatch(selections), debug: { baselineCertified: true, searchLimitReached: false } };
}
