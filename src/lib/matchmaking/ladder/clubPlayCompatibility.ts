import { getEffectiveMixedSide } from "@/lib/mixedSide";
import { MixedSide, SessionMode } from "@/types/enums";
import type { LevelMatchType } from "./levelDistribution";
import type { MatchmakerLadderPlayer } from "./types";

type RatedPlayer = Pick<MatchmakerLadderPlayer,
  "userId" | "strength" | "isPaused" | "gender" | "partnerPreference" | "mixedSideOverride">;

export function buildClubPlayCompatibilityScorer(
  players: readonly RatedPlayer[], sessionMode = SessionMode.MIXICANO,
) {
  const mixed = sessionMode === SessionMode.MIXICANO;
  const sides = new Map(players.map((player) => [player.userId, mixed ? getEffectiveMixedSide(player) : null]));
  const roster = players.filter((p) => !p.isPaused && (!mixed || sides.get(p.userId)));
  const ranks = new Map<string, { percentile: number; behindLeader: number }>();
  let span = 0;
  for (const player of players) {
    const peers = roster.filter((p) => sides.get(p.userId) === sides.get(player.userId));
    const below = peers.filter((p) => p.strength < player.strength).length;
    const tied = peers.filter((p) => p.strength === player.strength).length;
    const behindLeader = Math.max(player.strength, ...peers.map((p) => p.strength)) - player.strength;
    ranks.set(player.userId, { percentile: (below + tied / 2) / Math.max(1, peers.length), behindLeader });
    if (!player.isPaused) span = Math.max(span, behindLeader);
  }

  // Across sides, blend the difference in rank with distance from each side's leader.
  function ahead(player: RatedPlayer, other: RatedPlayer) {
    if (sides.get(player.userId) === sides.get(other.userId)) return other.strength - player.strength;
    const a = ranks.get(player.userId)!;
    const b = ranks.get(other.userId)!;
    return ((b.percentile - a.percentile) * span + a.behindLeader - b.behindLeader) / 2;
  }

  function score(quartet: readonly RatedPlayer[]) {
    const lower = quartet.filter((p) => sides.get(p.userId) === MixedSide.LOWER).length;
    const matchType: LevelMatchType | null = !mixed ? null : lower === 2 ? "MIXED" : lower ? "LOWER" : "UPPER";
    let worst = 0, total = 0;
    const loads = quartet.map((p) => {
      const gaps = quartet.map((other) => ahead(p, other));
      // A large step up is more costly than the same step down.
      const risk = (Math.max(...gaps) / 330) ** 4 + (Math.min(...gaps) / 430) ** 4;
      worst = Math.max(worst, risk);
      total += risk;
      return gaps.reduce((sum, gap) => sum + gap, 0) / 3;
    });
    return { matchType, loads, worst, fit: worst + total / 4 };
  }
  return { score, sides };
}
