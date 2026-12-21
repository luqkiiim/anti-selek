import { describe, expect, it } from "vitest";
import { individualRatingChanges, ratingConfidence } from "./individualRating";
import { resolveMatchResult, resolveMatchScoreInput } from "./matchRules";

const newPlayer = { matches: 0, partners: 0, opponents: 0, daysInactive: 0 };
const regular = { matches: 50, partners: 10, opponents: 20, daysInactive: 0 };
const seat = (rating = 1000, evidence = newPlayer) => ({ rating, evidence });
const result = (team1Score: number, team2Score: number) => resolveMatchScoreInput({ team1Score, team2Score })!;
const series = (...scores: number[][]) => resolveMatchScoreInput({
  scoringFormat: "BEST_OF_THREE", gameScores: scores.map(([team1Score, team2Score]) => ({ team1Score, team2Score })),
})!;

describe("individual doubles ratings", () => {
  it("separates partner confidence from team strength without attributing play to one partner", () => {
    const team = [seat(1400, regular), seat(600), seat(), seat(1000, regular)];
    expect(individualRatingChanges(team, result(21, 19))).toEqual([10, 24, -24, -10]);
    expect(individualRatingChanges(team, result(19, 21))).toEqual([-10, -24, 24, 10]);
    expect(ratingConfidence({ ...regular, matches: 4 }).provisional).toBe(true);
    expect(ratingConfidence({ ...regular, matches: 5 }).provisional).toBe(false);
    expect(ratingConfidence({ ...regular, partners: 1, opponents: 2 }).k).toBeGreaterThan(20);
    expect(ratingConfidence({ ...regular, daysInactive: 180 }).percent).toBeLessThan(ratingConfidence(regular).percent);
  });

  it("protects close underdog losses, rewards upsets and bounds margins", () => {
    const players = [seat(1400), seat(1400), seat(), seat()];
    const change = (a: number, b: number) => individualRatingChanges(players, result(a,b));
    expect(change(21,19)).toEqual([0,0,0,0]);
    expect(change(21,1)[0]).toBeGreaterThan(change(21,19)[0]);
    expect(change(19,21)[2]).toBeGreaterThan(change(21,1)[0]);
    const equal = [seat(),seat(),seat(),seat()];
    const gain = (a: number, b: number) => individualRatingChanges(equal, result(a,b))[0];
    expect(gain(21,0)).toEqual(gain(21,5));
    expect(gain(11,5)).toEqual(gain(22,10));
    expect(gain(1,0)).toBeLessThan(gain(21,19));
    expect(gain(21,19)).toEqual(individualRatingChanges(equal, series([21,19],[21,19]))[0]);
    const comeback = individualRatingChanges(equal, series([21,19],[1,21],[21,19]));
    expect(comeback[0]).toBeGreaterThan(0);
    expect(comeback[0]).toBeLessThan(gain(21,19));
  });

  it("keeps direction, bounds and symmetry across rating gaps and scores", () => {
    for (let gap = -1000; gap <= 1000; gap += 50) {
      const a = [seat(1000 + gap), seat(1000 + gap, regular)];
      const b = [seat(), seat(1000, regular)];
      let previous = 0;
      for (let loser = 20; loser >= 0; loser--) {
        const changes = individualRatingChanges([...a,...b], result(21, loser));
        expect(changes[0]).toBeGreaterThanOrEqual(previous);
        expect(changes.every((n, i) => Number.isInteger(n) && Math.abs(n) <= 65 && (i < 2 ? n >= 0 : n <= 0))).toBe(true);
        expect(individualRatingChanges([...b,...a], result(loser,21))).toEqual([...changes.slice(2),...changes.slice(0,2)]);
        previous = changes[0];
      }
    }
  });

  it("rejects implausible new leads and still reads historical scores", () => {
    expect(result(99,0)).toBeNull();
    expect(series([21,19],[99,0])).toBeNull();
    expect(result(121,119)).not.toBeNull();
    expect(resolveMatchResult({ team1Score: 99, team2Score: 0 })?.winnerTeam).toBe(1);
    expect(resolveMatchResult({ scoringFormat: "BEST_OF_THREE", gameScores: [
      { team1Score: 99, team2Score: 0 }, { team1Score: 21, team2Score: 15 },
    ] })?.winnerTeam).toBe(1);
  });
});
