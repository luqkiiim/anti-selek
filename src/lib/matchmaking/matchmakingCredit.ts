export interface MatchmakingCreditPlayer {
  matchesPlayed: number;
  matchmakingMatchesCredit?: number | null;
}

const ESTIMATED_MATCH_DURATION_MS_FOR_CREDIT = 10 * 60 * 1000;

export function getEffectiveMatchesPlayed(player: MatchmakingCreditPlayer) {
  return player.matchesPlayed + Math.max(0, player.matchmakingMatchesCredit ?? 0);
}

export function getEffectiveActiveTimeBonusMs(player: MatchmakingCreditPlayer) {
  return (
    Math.max(0, player.matchmakingMatchesCredit ?? 0) *
    ESTIMATED_MATCH_DURATION_MS_FOR_CREDIT
  );
}

export function getRotationBaseline(effectiveCounts: readonly number[]) {
  if (!effectiveCounts.length) return 0;

  // A player who is behind should keep their own priority, without passing
  // that deficit on to each arrival. Round a split median down to a whole game.
  const counts = [...effectiveCounts].sort((a, b) => a - b);
  const middle = Math.floor(counts.length / 2);
  return counts.length % 2
    ? counts[middle]
    : Math.floor((counts[middle - 1] + counts[middle]) / 2);
}

export function calculateNoCatchUpMatchmakingCredit({
  player,
  activePlayers,
}: {
  player: MatchmakingCreditPlayer;
  activePlayers: MatchmakingCreditPlayer[];
}) {
  const currentCredit = Math.max(0, player.matchmakingMatchesCredit ?? 0);
  const baseline = getRotationBaseline(activePlayers.map(getEffectiveMatchesPlayed));
  return Math.max(currentCredit, baseline - player.matchesPlayed);
}
