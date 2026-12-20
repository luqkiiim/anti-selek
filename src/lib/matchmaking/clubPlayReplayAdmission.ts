import { SessionMode } from "@/types/enums";
import type { BenchmarkPlayer } from "./clubPlayBenchmarkFixtures";
import type { ClubPlaySelectionContext } from "./ladder/clubPlaySelection";
import { getDoublesPartitions, isValidPartitionForMode } from "./v3/balance";
import { getExactPartitionKey } from "./v3/rematch";
import type { V3DoublesPartition } from "./v3/types";

export interface ReplayDecision {
  minute: number;
  completed: number;
  action: "start" | "reserve";
  available: string[];
  counts: Record<string, number>;
  selected: V3DoublesPartition[];
  limits: ClubPlaySelectionContext[];
  mode: SessionMode;
}

/** Independently enumerate all legal options after each court is filled. */
export function analyzeReplayAdmission(roster: readonly BenchmarkPlayer[], decision: ReplayDecision) {
  const byId = new Map(roster.map((player) => [player.id, player]));
  const ratings = (team: string[]) => team.reduce((sum, id) => sum + byId.get(id)!.rating, 0);
  const counts = Object.values(decision.counts);
  let total = counts.reduce((sum, count) => sum + count, 0);
  let available = decision.available;
  const courts = decision.selected.map((selected, index) => {
    const options = [];
    for (let a = 0; a < available.length - 3; a++)
    for (let b = a + 1; b < available.length - 2; b++)
    for (let c = b + 1; c < available.length - 1; c++)
    for (let d = c + 1; d < available.length; d++) {
      const ids: [string, string, string, string] = [available[a], available[b], available[c], available[d]];
      const starts = 1 + Math.max(...ids.map((id) => decision.counts[id]));
      for (const partition of getDoublesPartitions(ids)) {
        if (!isValidPartitionForMode(partition, byId, decision.mode)) continue;
        const gap = Math.abs(ratings(partition.team1) - ratings(partition.team2)) / 2;
        options.push({ gap, starts, partition });
      }
    }
    const allowedBalanceGap = options.reduce((best, option) => Math.max(50, Math.min(best, option.gap)), Infinity);
    const balanced = options.filter((option) => option.gap <= allowedBalanceGap);
    const minimum = balanced.reduce((best, option) => Math.min(best, option.starts), Infinity);
    total += 4;
    const maxStarts = Math.max(minimum, Math.ceil(total / counts.length));
    const admitted = balanced.filter((option) => option.starts <= maxStarts);
    const used = [...selected.team1, ...selected.team2];
    available = available.filter((id) => !used.includes(id));
    const agrees = decision.limits[index].allowedBalanceGap === allowedBalanceGap &&
      decision.limits[index].maxStarts === maxStarts &&
      admitted.some((option) => getExactPartitionKey(option.partition) === getExactPartitionKey(selected));
    return { allowedBalanceGap, maxStarts, legal: options.length, admitted: admitted.length, agrees };
  });
  return { minute: decision.minute, action: decision.action, courts, fairnessAgrees: courts.every((court) => court.agrees) };
}
