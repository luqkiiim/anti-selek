interface ScoredCourt<T> {
  mask: number;
  score: number;
  candidate: T;
}

// Bound the extra search independently of the request deadline. If the search
// cannot finish, the selector can still fill the courts in order.
const MAX_VISITS = 5_000_000;

// The selector has already checked all legal splits. Use the same quartets
// to see if the four or eight people left over can finish their turns.
export function buildClubPlayLookahead(
  due: number, remainingSeats: 4 | 8, legal: ReadonlySet<number>,
) {
  const memo = new Map<number, boolean>();
  return (used: number) => {
    const left = due ^ used;
    if (remainingSeats === 4) return legal.has(left);
    const known = memo.get(left);
    if (known !== undefined) return known;
    // Fix the first player, then try the 35 triples from the other seven.
    const first = left & -left;
    let possible = false;
    search: for (let a = left ^ first; a; a &= a - 1) {
      for (let b = a & (a - 1); b; b &= b - 1) {
        for (let c = b & (b - 1); c; c &= c - 1) {
          const one = first | (a & -a) | (b & -b) | (c & -c);
          if (legal.has(one) && legal.has(left ^ one)) {
            possible = true;
            break search;
          }
        }
      }
    }
    memo.set(left, possible);
    return possible;
  };
}

export function chooseClubPlayBatch<T extends { projectedStarts: number }>(
  courts: ScoredCourt<T>[],
  limits: number[],
  canSeat: (limit: number, seats: number) => boolean,
  interrupted: (visits: number) => boolean,
  leavesBalancedTurns?: (used: number) => boolean,
): T[] | null {
  courts.sort((a, b) => a.score - b.score);
  const caps = [...limits];
  const count = caps.length;
  const path: T[] = [];
  let solution: T[] | null = null;
  let bestScore = Infinity;
  let visits = 0;
  let stopped = false;

  function solve() {
    // Each prefix needs enough eligible players, including complete side pairs.
    if (caps.some((cap, i) => !canSeat(cap, 4 * (i + 1)))) return;
    const choices = caps.map((cap) => courts.filter(({ candidate }) => candidate.projectedStarts <= cap));
    if (choices.some((options) => !options.length)) return;

    // Ignoring overlap gives a lower bound even when scores are negative.
    const lowerBound = Array<number>(count + 1).fill(0);
    for (let i = count - 1; i >= 0; i--) lowerBound[i] = lowerBound[i + 1] + choices[i][0].score;

    function search(index: number, start: number, used: number, total: number) {
      const options = choices[index];
      let end = index + 1;
      while (end < count && caps[end] === caps[index]) end++;
      for (let i = start; i < options.length; i++) {
        if (++visits > MAX_VISITS || interrupted(visits)) {
          stopped = true;
          return;
        }
        const { mask, score, candidate } = options[i];
        // Equal limits make courts interchangeable. Only search increasing
        // indices, so each remaining court in this group costs at least score.
        if (total + (end - index) * score + lowerBound[end] >= bestScore) break;
        if (mask & used) continue;
        if (index === count - 1) {
          if (leavesBalancedTurns && !leavesBalancedTurns(used | mask)) continue;
          bestScore = total + score;
          solution = [...path, candidate];
          break;
        }
        path.push(candidate);
        search(index + 1, caps[index] === caps[index + 1] ? i + 1 : 0, used | mask, total + score);
        path.pop();
        if (stopped) return;
      }
    }
    search(0, 0, 0, 0);
  }

  // Keep the earliest turns protected as long as possible. Try one extra
  // start beyond the batch's fair share before returning to per-court selection.
  const ceiling = caps[count - 1] + 1;
  while (true) {
    solve();
    // Never relax a start limit just to improve a future match.
    if (!solution && !stopped && leavesBalancedTurns) {
      leavesBalancedTurns = undefined;
      solve();
    }
    if (stopped) return null;
    if (solution) return solution;
    if (caps[0] >= ceiling) return null;
    caps[caps.lastIndexOf(caps[0])]++;
  }
}
