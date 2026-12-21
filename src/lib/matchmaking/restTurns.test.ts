import { describe, expect, it } from "vitest";

import {
  buildRestTurnsByUserId,
  calculateRestTurnsForPlayer,
} from "./restTurns";

const completedMatches = [
  {
    team1: ["A", "B"] as [string, string],
    team2: ["C", "D"] as [string, string],
    completedAt: new Date("2026-03-18T00:10:00Z"),
  },
  {
    team1: ["E", "F"] as [string, string],
    team2: ["G", "H"] as [string, string],
    completedAt: new Date("2026-03-18T00:20:00Z"),
  },
  {
    team1: ["A", "E"] as [string, string],
    team2: ["B", "F"] as [string, string],
    completedAt: new Date("2026-03-18T00:30:00Z"),
  },
  {
    team1: ["C", "G"] as [string, string],
    team2: ["D", "H"] as [string, string],
    completedAt: new Date("2026-03-18T00:40:00Z"),
  },
];

describe("rest turns", () => {
  it("counts completed matches after eligibility where the player did not play", () => {
    expect(
      calculateRestTurnsForPlayer(
        {
          userId: "A",
          availableSince: new Date("2026-03-18T00:15:00Z"),
        },
        completedMatches
      )
    ).toBe(2);
  });

  it("does not count matches before eligibility or matches containing the player", () => {
    expect(
      calculateRestTurnsForPlayer(
        {
          userId: "E",
          availableSince: new Date("2026-03-18T00:05:00Z"),
        },
        completedMatches
      )
    ).toBe(2);
  });

  it("freezes at pause, excludes finishes through resume, and recalculates after an undo", () => {
    const finishes = [1, 2, 3, 4, 4, 4, 5, 6, 7, 8].map((time) =>
      ({ ...completedMatches[0], completedAt: new Date(time) }));
    const player = {
      userId: "late", availableSince: new Date(1),
      restBreaks: [{ pausedAt: 3, resumedAt: 4 }, { pausedAt: 5, resumedAt: 7 }],
    };
    // Only finishes 2, 3, 5 and 8 count. The three simultaneous finishes were missed.
    expect(calculateRestTurnsForPlayer(player, finishes)).toBe(4);
    expect(calculateRestTurnsForPlayer(player, finishes.filter((match) => match.completedAt.getTime() !== 3))).toBe(3);
    expect(calculateRestTurnsForPlayer({ ...player, availableSince: new Date(8) }, finishes)).toBe(0);
  });

  it("builds a rest-turn map for matchmaker inputs", () => {
    expect(
      buildRestTurnsByUserId(
        [
          {
            userId: "A",
            availableSince: new Date("2026-03-18T00:15:00Z"),
          },
          {
            userId: "Z",
            availableSince: new Date("2026-03-18T00:00:00Z"),
          },
        ],
        completedMatches
      )
    ).toEqual(
      new Map([
        ["A", 2],
        ["Z", 4],
      ])
    );
  });
});
