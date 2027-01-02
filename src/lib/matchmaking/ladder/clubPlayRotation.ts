import { getExactPartitionKey } from "../v3/rematch";
import type { SocialHistoryMatch } from "../v3/types";
import type { buildClubPlayCompatibilityScorer } from "./clubPlayCompatibility";
import type { LevelMatchType } from "./levelDistribution";
import { getEffectiveMatchCount } from "./fairness";
import type { ActiveMatchmakerLadderPlayer, MatchmakerLadderPlayer } from "./types";

type Experience = { type: LevelMatchType | null; load?: number };
type Turn = {
  count: number;
  behind: number;
  past: Experience[];
  partners: Map<string, number>;
  shared: Map<string, number>;
};

function hash(value: string) {
  let result = 2166136261;
  for (const char of value) result = Math.imul(result ^ char.charCodeAt(0), 16777619);
  return result >>> 0;
}

// The opening draw is reproducible across retries. A later arrival gets a
// separate draw so a new seat or a break cannot reshuffle the original group.
function openingDraw(players: MatchmakerLadderPlayer[], seed: string | number, firstStart: number) {
  const positions = new Map<string, number>();
  const ids: string[] = [];
  for (const player of players) {
    if (player.joinedAt && player.joinedAt.getTime() > firstStart) {
      positions.set(player.userId, hash(seed + "|" + player.userId) / 2 ** 32);
    } else ids.push(player.userId);
  }
  ids.sort();
  let state = Math.imul(typeof seed === "number" ? seed : hash(seed), 0x9e3779b1) ^ 0x7e340653;
  for (let k = ids.length - 1; k > 0; k--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const j = Math.floor((state / 2 ** 32) * (k + 1));
    [ids[k], ids[j]] = [ids[j], ids[k]];
  }
  ids.forEach((id, i) => positions.set(id, i / ids.length));
  return positions;
}

export function buildClubPlayRotation(
  players: MatchmakerLadderPlayer[], roster: MatchmakerLadderPlayer[], history: readonly SocialHistoryMatch[],
  skill: ReturnType<typeof buildClubPlayCompatibilityScorer>, seed: string | number,
  clearedCourtCount = 0,
) {
  const starts = [...history].sort((a, b) =>
    (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) ||
    (a.clubPlayOrder ?? 0) - (b.clubPlayOrder ?? 0) || (a.id ?? "").localeCompare(b.id ?? ""));
  // Only the number of cleared courts advances the opening shuffle. The players
  // on those courts have the same chance as anyone else on the next draw.
  const redraw = clearedCourtCount > 0 && !starts.some(match => match.completedAt) &&
    players.every(player => player.matchesPlayed === 0);
  const drawSeed = redraw ? `redraw:${clearedCourtCount}:${seed}` : seed;
  const positions = openingDraw(players, drawSeed, starts[0]?.createdAt?.getTime() ?? Infinity);
  const byId = new Map(players.map((p) => [p.userId, p]));
  const turns = new Map<string, Turn>();
  const seen = new Set<string>();
  for (const p of roster) {
    // Only the current session's join/resume offset is applied.
    turns.set(p.userId, { count: getEffectiveMatchCount(p) - p.matchesPlayed,
      behind: 0, past: [], partners: new Map(), shared: new Map() });
  }
  const turn = (id: string) => turns.get(id)!;
  const total = (present: MatchmakerLadderPlayer[]) => present.reduce((sum, p) => sum + turn(p.userId).count, 0);
  function accrue(present: MatchmakerLadderPlayer[]) {
    if (!present.length) return;
    const mean = total(present) / present.length;
    for (const p of present) {
      const state = turn(p.userId);
      state.behind += Math.max(0, mean - state.count);
    }
  }

  for (const match of starts) {
    // Resuming resets the shortfall calculation independently of saved rest
    // turns. Earlier games still count toward participation and variety.
    accrue(roster.filter((p) => {
      const entry = p.ladderEntryAt ?? p.joinedAt;
      return !entry || (match.createdAt && match.createdAt >= entry);
    }));
    const ids = [...match.team1, ...match.team2];
    const quartet = ids.map((id) => byId.get(id));
    const fit = quartet.every((p) => p !== undefined) ? skill.score(quartet) : undefined;
    seen.add(getExactPartitionKey(match));
    for (const [index, id] of ids.entries()) {
      const state = turns.get(id);
      if (!state) continue;
      state.count++;
      state.past.push({ type: match.clubPlayMatchType?.category ?? fit?.matchType ?? null, load: fit?.loads[index] });
      const partner = ids[index ^ 1];
      state.partners.set(partner, (state.partners.get(partner) ?? 0) + 1);
      for (const other of ids) if (id !== other) state.shared.set(other, (state.shared.get(other) ?? 0) + 1);
    }
  }
  for (const p of roster) {
    const state = turn(p.userId);
    state.count = Math.max(state.count, getEffectiveMatchCount(p));
  }

  function priority(p: ActiveMatchmakerLadderPlayer, respectRest: boolean) {
    const state = turn(p.userId);
    // One turn is another court finishing while this player is available.
    // At the tested pace, three finishes carry the old 12-minute bonus.
    const waitBonus = respectRest ? (p.restTurns * 4 / 13) ** 2 : 0;
    return 6 * state.count - waitBonus + 3 * positions.get(p.userId)! - 1.5 * state.behind;
  }

  function variety(id: string, partner: string, ids: string[], type: LevelMatchType | null, load: number) {
    const { past, partners, shared } = turn(id);
    const same = past.filter((game) => game.type === type).length;
    const repeats = ids.reduce((sum, other) => sum + (shared.get(other) ?? 0), 0);
    const similar = past.reduce((sum, game) => game.load == null ? sum :
      sum + Math.exp(-(((load - game.load) / 130) ** 2)), 0);
    // Ease courtmate repeats near the player's level while still rotating partners.
    const repeatWeight = 1 - 0.8 * Math.exp(-((load / 190) ** 2));
    return 0.65 * (partners.get(partner) ?? 0) + 0.16 * repeats * repeatWeight +
      1.5 * Math.log((same + 1) / (past.length + 1)) + (type === "MIXED" ? 0.6 : 0) +
      0.25 * similar / Math.max(1, past.length);
  }

  return {
    turn, seen, priority, variety, starts,
    drawPosition: (id: string) => positions.get(id)!,
    totalStarts: () => total(roster),
    reserve(ids: string[]) {
      accrue(roster);
      for (const id of ids) turn(id).count++;
    },
  };
}
