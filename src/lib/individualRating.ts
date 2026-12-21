import type { ResolvedMatchResult } from "./matchRules";

export interface RatingEvidence {
  matches: number;
  partners: number;
  opponents: number;
  daysInactive: number;
}

// Use the history before this match. A manual starting rating is a seed,
// not evidence. Repeated partners and long absences reduce confidence.
export function ratingConfidence(history: RatingEvidence) {
  const { matches, partners, opponents, daysInactive } = history;
  const baseK = matches < 5 ? 48 : matches < 15 ? 40 : matches < 40 ? 28 : 20;
  const variety = (Math.min(1, partners / 5) + Math.min(1, opponents / 10)) / 2;
  const inactivity = Math.max(0, Math.min(1, (daysInactive - 60) / 120));
  const confidence = Math.min(1, matches / 40) * (0.7 + 0.3 * variety) * (1 - 0.4 * inactivity);
  const k = Math.min(48, baseK + Math.round(6 * (1 - variety) + 8 * inactivity));
  return { k, provisional: matches < 5, percent: Math.round(100 * confidence) };
}

type RatedSeat = { rating: number; evidence: RatingEvidence };

// A series is one observation. Average signed rally shares per game so a
// single long deuce cannot dominate. The series winner is decided by games.
function winnerLead(result: ResolvedMatchResult) {
  const games = result.gameScores.length ? result.gameScores : [result];
  const direction = result.winnerTeam === 1 ? 1 : -1;
  return games.reduce((sum, { team1Score: a, team2Score: b }) =>
    sum + direction * (a - b) / (a + b), 0) / games.length;
}

export function individualRatingChanges(seats: RatedSeat[], result: ResolvedMatchResult) {
  if (seats.length !== 4 || !result.winnerTeam) throw new Error("A complete doubles result is required");
  const [a, b, c, d] = seats;
  const gap = (a.rating + b.rating - c.rating - d.rating) / 2;
  const winnerGap = result.winnerTeam === 1 ? gap : -gap;
  const winProbability = 1 / (1 + 10 ** (-winnerGap / 400));
  // Equal teams use 21–19 as a neutral lead. A favourite needs more
  // separation for full credit. Upsets already earn the larger Elo residual.
  const expectedLead = 0.05 + 0.5 * Math.max(0, winProbability - 0.5);
  // Winning two games with fewer total rallies still counts as a close win.
  const difference = Math.max(0, winnerLead(result)) - expectedLead;
  // Protect narrow losses more strongly than we reward a blowout.
  const performance = Math.min(1.35, Math.max(0, 1 + (difference < 0 ? 6 : 2) * difference));
  const games = result.gameScores.length ? result.gameScores : [result];
  const lengthWeight = games.reduce((sum, g) =>
    sum + Math.min(1, Math.max(g.team1Score, g.team2Score) / 11), 0) / games.length;
  const change = (1 - winProbability) * performance * lengthWeight;
  return seats.map(({ evidence }, index) => {
    const magnitude = Math.round(ratingConfidence(evidence).k * change);
    return !magnitude || (index < 2 ? 1 : 2) === result.winnerTeam ? magnitude : -magnitude;
  });
}
