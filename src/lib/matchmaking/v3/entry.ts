import { getRotationBaseline } from "../matchmakingCredit";
import { buildActivePlayers } from "./fairness";

import type { MatchmakerV3Player } from "./types";

export function getNeutralMatchmakingBaseline<T extends MatchmakerV3Player>(
  players: T[],
  {
    randomFn = () => 0,
  }: {
    randomFn?: () => number;
  } = {}
) {
  const activePlayers = buildActivePlayers(players, { randomFn });
  return getRotationBaseline(activePlayers.map((player) => player.effectiveMatchCount));
}

export function applyNeutralEntryBaseline<T extends MatchmakerV3Player>(
  player: T,
  activePlayers: T[],
  {
    now = Date.now(),
    randomFn = () => 0,
  }: {
    now?: number;
    randomFn?: () => number;
  } = {}
): T {
  return {
    ...player,
    matchmakingBaseline: Math.max(
      player.matchmakingBaseline,
      getNeutralMatchmakingBaseline(activePlayers, { randomFn })
    ),
    availableSince: new Date(now),
    restTurns: 0,
  };
}
