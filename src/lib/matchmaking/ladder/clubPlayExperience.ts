import { PlayerGender, SessionMode } from "@/types/enums";
import type { buildClubPlayRotation } from "./clubPlayRotation";
import type { LadderDoublesPartition, MatchmakerLadderPlayer } from "./types";

type Rotation = ReturnType<typeof buildClubPlayRotation>;
const fraction = (value: number) => Math.max(0, Math.min(1, value));

/** Session history affects preferences only, never eligibility or team ratings. */
export function buildClubPlayExperience(
  players: readonly MatchmakerLadderPlayer[],
  roster: readonly MatchmakerLadderPlayer[],
  rotation: Rotation,
  sessionMode: SessionMode,
  entryRatings?: ReadonlyMap<string, number>,
) {
  const gender = new Map(players.map(p => [p.userId, p.gender]));
  const entry = new Map(players.map(p => [p.userId, entryRatings?.get(p.userId) ?? p.strength]));
  const rating = (id: string) => entry.get(id)!;
  const mean = roster.reduce((sum, p) => sum + rating(p.userId), 0) / roster.length;
  const deviation = Math.sqrt(roster.reduce((sum, p) => sum + (rating(p.userId) - mean) ** 2, 0) / roster.length);
  const intensity = 12 * Math.min(1, (deviation / 165) ** 2);

  function sameGender(ids: readonly string[]) {
    const first = gender.get(ids[0]);
    return (first === PlayerGender.MALE || first === PlayerGender.FEMALE) &&
      ids.every(id => gender.get(id) === first);
  }

  // A stronger courtmate must be high relative to both the roster and this
  // player. Smoothly scale the benefit and give no credit on a tied roster.
  function opportunity(id: string, high: number) {
    if (!deviation) return 0;
    return fraction(((high - mean) / deviation - 1.25) * 2) * fraction((high - rating(id)) / deviation);
  }

  const ownGames = new Map<string, number>();
  const lastWasOwn = new Set<string>();
  const playedDown = new Map<string, number>();
  // Use each player's most recent start, even when courts finish out of order.
  // Pairing-side overrides do not change who played same-gender doubles.
  for (const game of rotation.starts) {
    const ids = [...game.team1, ...game.team2];
    const own = sameGender(ids);
    const low = Math.min(...ids.filter(id => entry.has(id)).map(rating));
    for (const id of ids) {
      if (own) {
        ownGames.set(id, (ownGames.get(id) ?? 0) + 1);
        lastWasOwn.add(id);
      } else {
        lastWasOwn.delete(id);
      }
      if (deviation && entry.has(id) && rating(id) - low >= 2 * deviation) {
        playedDown.set(id, (playedDown.get(id) ?? 0) + 1);
      }
    }
  }

  const sizes = new Map<string | undefined, number>();
  for (const p of roster) sizes.set(p.gender, (sizes.get(p.gender) ?? 0) + 1);
  const preferences = new Map(roster.map(p => {
    const id = p.userId;
    const { past, shared } = rotation.turn(id);
    let best = 0;
    for (const other of shared.keys()) {
      if (entry.has(other)) best = Math.max(best, opportunity(id, rating(other)));
    }
    const share = sizes.get(p.gender)! / roster.length;
    const own = ownGames.get(id) ?? 0;
    // Include the proposed game when checking the 40% target. Turn limits
    // and balance still take priority over both variety preferences.
    const excess = Math.max(0, own + 1 - 0.4 * (past.length + 1));
    const minorityCost = sessionMode === SessionMode.MIXICANO && share < 0.5
      ? 3 * excess + (lastWasOwn.has(id) ? 2 : 0)
      : 0;
    return [id, {
      best, own, minorityCost,
      ramp: past.length < 2 ? 0 : Math.min(1, 0.3 + past.length * 0.175),
      composition: 3 * ((1 - share) ** 2 * ((past.length + 1) / 3 - own)),
    }];
  }));

  function playUpCredit(ids: readonly string[]) {
    if (!intensity) return 0;
    const high = Math.max(rating(ids[0]), rating(ids[1]), rating(ids[2]), rating(ids[3]));
    let credit = 0, down = 0;
    for (const id of ids) {
      const { ramp, best } = preferences.get(id)!;
      credit += ramp * Math.max(0, opportunity(id, high) - best);
      if (rating(id) === high) down = Math.max(down, playedDown.get(id) ?? 0);
    }
    // Limit the benefit to two players and ease off once the strongest
    // participant has already played down twice.
    return intensity * Math.min(2, credit) * 0.5 ** Math.max(0, down - 1);
  }

  function scoreCourt(score: number, ids: readonly string[], spread: number, encounterWeight: number) {
    let repeats = 0;
    for (let i = 0; i < 3; i++) {
      const { shared } = rotation.turn(ids[i]);
      for (let j = i + 1; j < 4; j++) if (shared.has(ids[j])) repeats++;
    }
    if (sameGender(ids)) {
      for (const id of ids) score -= preferences.get(id)!.composition;
      for (const id of ids) score += preferences.get(id)!.minorityCost;
      if (ids.some(id => preferences.get(id)!.own > 0)) {
        // Two groups of four from N people share at least 8-N players.
        const overlap = Math.max(0, 8 - sizes.get(gender.get(ids[0]))!);
        repeats = Math.max(0, repeats - overlap * (overlap - 1) / 2);
      }
    }
    const fade = fraction((spread - 180) / 120);
    return score + encounterWeight * (repeats + fade * (6 - repeats));
  }

  function opponentCost({ team1, team2 }: LadderDoublesPartition) {
    let cost = 0;
    for (const id of team1) {
      const { shared, partners } = rotation.turn(id);
      for (const other of team2) {
        const faced = (shared.get(other) ?? 0) - (partners.get(other) ?? 0);
        cost += 4 * Math.max(0, faced - 2);
      }
    }
    return cost;
  }

  return { scoreCourt, opponentCost, playUpCredit };
}
