import { getEffectiveMixedSide } from "@/lib/mixedSide";
import type { V3DoublesPartition } from "../v3/types";
import {
  buildLevelDistributionTargets, parseLevelDistributionSnapshot,
  type LevelDistributionPlayer, type LevelDistributionSnapshot, type LevelMatchType,
} from "./levelDistribution";

export type ClubPlayDistributionSnapshot = LevelDistributionSnapshot;

export function buildClubPlayDistributionTargets(players: readonly LevelDistributionPlayer[]) {
  const targetFor = buildLevelDistributionTargets(players, false);
  const sides = new Map(players.map((player) => [player.userId, getEffectiveMixedSide(player)]));
  return (partition: V3DoublesPartition, category?: LevelMatchType | null): ClubPlayDistributionSnapshot | undefined => {
    const snapshot = targetFor(partition, category);
    if (!snapshot || snapshot.feasibility) return snapshot;
    const upperSeats = snapshot.target.UPPER + snapshot.target.MIXED / 2;
    const lowerSeats = snapshot.target.LOWER + snapshot.target.MIXED / 2;
    // The minority still gets at least half of its appearances on its own
    // side when both sides have enough players for a same-side court.
    const mixed = Math.min(snapshot.target.MIXED, upperSeats, lowerSeats);
    if (mixed === snapshot.target.MIXED) return snapshot;
    const target = { UPPER: upperSeats - mixed / 2, MIXED: mixed, LOWER: lowerSeats - mixed / 2 };
    const mixedTargetByPlayer = Object.fromEntries([...partition.team1, ...partition.team2].map((id) => {
      const side = sides.get(id);
      return [id, side ? mixed / (2 * target[side] + mixed) : 0];
    }));
    return { ...snapshot, target, mixedTargetByPlayer };
  };
}

export function parseClubPlayDistributionSnapshot(
  value: unknown, partition: V3DoublesPartition,
): ClubPlayDistributionSnapshot | null {
  const snapshot = parseLevelDistributionSnapshot(value, partition);
  return snapshot?.scope === "session" ? snapshot : null;
}
