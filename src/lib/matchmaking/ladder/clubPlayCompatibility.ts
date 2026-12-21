import { getEffectiveMixedSide } from "@/lib/mixedSide";
import { MixedSide, SessionMode } from "@/types/enums";
import type { LevelMatchType } from "./levelDistribution";
import type { MatchmakerLadderPlayer } from "./types";

type RatedPlayer = Pick<MatchmakerLadderPlayer,
  "userId" | "strength" | "isPaused" | "gender" | "partnerPreference" | "mixedSideOverride">;

const COURT_SPREAD_SCALE = 320;

export function buildClubPlayCompatibilityScorer(
  players: readonly RatedPlayer[], sessionMode = SessionMode.MIXICANO,
) {
  const mixed = sessionMode === SessionMode.MIXICANO;
  const sides = new Map(players.map((player) => [player.userId, mixed ? getEffectiveMixedSide(player) : null]));

  // When the whole roster is close, let variety decide the format.
  const activeRatings = players.filter((p) => !p.isPaused && (!mixed || sides.get(p.userId))).map((p) => p.strength);
  const range = activeRatings.length ? Math.max(...activeRatings) - Math.min(...activeRatings) : 0;
  const preference = Math.min(1, range / COURT_SPREAD_SCALE);

  function score(quartet: readonly RatedPlayer[]) {
    const lower = quartet.filter((p) => sides.get(p.userId) === MixedSide.LOWER).length;
    const matchType: LevelMatchType | null = !mixed ? null : lower === 2 ? "MIXED" : lower ? "LOWER" : "UPPER";
    const ratings = quartet.map((p) => p.strength);
    const high = Math.max(...ratings);
    const low = Math.min(...ratings);
    const sum = ratings.reduce((total, rating) => total + rating, 0);
    let worst = 0, total = 0;
    const loads = ratings.map((rating) => {
      // Compare all four on the same rating scale. A large step up costs more than a step down.
      const risk = ((high - rating) / 330) ** 4 + ((low - rating) / 430) ** 4;
      worst = Math.max(worst, risk);
      total += risk;
      return (sum - 4 * rating) / 3;
    });
    // Prefer close same-side or Open courts, with no hard cutoff on the spread.
    const spread = (high - low) / COURT_SPREAD_SCALE;
    const courtCost = preference * (matchType === "MIXED" ? 3 : -5.5 * Math.exp(-(spread ** 4)));
    return { matchType, loads, worst, fit: worst + total / 4, courtCost };
  }
  return { score, sides };
}
