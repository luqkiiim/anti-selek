# Club Play

Club Play aims to give everyone a fair number of games, mostly with people near their level, with some variety in partners, opponents and difficulty. Every session starts with a new draw. Club ratings still inform skill and team balance. All game counts, waiting turns, partner history and fairness adjustments reset at the start of a session.

## Choosing a court

When two or three courts open together, Club Play scores possible games against the same pool of available players. It compares complete sets of games so that a good first choice can give way to a better outcome across all courts. Each person can play on only one court. The selector checks each court’s turn and balance limits in order before accepting the set.

Single courts, batches larger than three courts, more than 30 available players and host-locked selections use the per-court search. It also handles cases where the joint search cannot find a complete balanced set within its work limit. The shared request deadline still applies. Neither search predicts future court openings or session length.

1. Consider available players in a single pool. Mixed uses the effective Higher and Lower pairing sides, including overrides. Both teams must have the same side composition. Open allows any two pairs.
2. Keep splits with a gap of at most 50 points between team averages, using raw ratings. If none qualify, keep the closest legal splits. Host locks and exclusions still apply.
3. Divide the active roster's total effective starts plus four by the active player count and round up. Normally no selected player can exceed that number after the game starts. If every balanced option exceeds it, use the smallest achievable limit. Players on court count toward the average but cannot be picked twice.
4. Prefer players who have played less, waited through more completed games or repeatedly fallen behind the session average. Someone with few comfortable options gets extra consideration when one appears. A draw based on the session ID varies who goes first. When team splits for the same four players tie for the best score, the draw also decides who partners with whom. Retrying an unchanged request keeps the teams stable.
5. Compare raw ratings across all four players, including in mixed games. A large step up costs more than the same step down. Cap the skill penalty at 36 so extreme ratings cannot overwhelm waiting priority. Close same-side and Open games receive a bonus of up to 5.5 points. Mixed games carry a cost of 3 points per court and 0.6 per player. This preference fades as the four ratings spread out, and the extra preference over mixed games scales down when the whole active roster spans fewer than 320 points.
6. Discourage exact rematches and repeated partners. The penalty for sharing a court again is smaller when the other three players average near a player's rating. Repeating the same type of doubles or the same difficulty becomes less attractive. There are no individual game-type quotas or scheduled play-up games. Stored match-type targets are for reporting only.

## Waiting turns

A player earns one turn for each other game completed after they became available. The timestamp establishes the order of events. Minutes and seconds have no weight. Three courts finishing while someone is waiting add three turns. Their own game, a pending score, an active match and a queued lineup add none.

With rest priority enabled, the bonus is `(turns × 4 / 13)²`. The scale is fixed across court counts and was calibrated for 30 matches in two hours across three courts. A player's start count and accumulated shortfall are separate. They update when a game starts.

You can enter scores quickly to test the rotation. Keep the order of finishes, court openings, arrivals and breaks realistic. Submitting three scores one by one can trigger more decisions than opening three courts together. A fresh session gets its own draw, and score changes can affect ratings.

## Changes during play

- A late arrival begins with zero waiting turns at check-in. The app uses the session's existing median-based adjustment so missed games do not create a catch-up streak. This adjustment changes selection priority only. Actual games played stay unchanged.
- Pausing freezes waiting turns. Someone who has waited through three games returns with three turns, however many games finish during the break. Each further break works the same way. Finishing their own game resets the count. If other games finish while they are away, the rotation baseline still adjusts to prevent a catch-up streak.
- Before the first game finishes, clearing automatic matches triggers a fresh draw from all eligible players. The number of returning players can vary. Being chosen in a cleared match gives no advantage or penalty in the player draw. Balance limits and Mixed pairing rules still apply.
- When team splits for the same four players tie, Club Play tries unused splits first, then the least recently cleared split. Clearing a match does not earn a waiting turn or count as a game.
- The selector reconstructs priority from started matches in this session, using the current active roster and each player's latest entry time. Canceled games, pending lineups and queue reservations do not count as starts. Next up retains the displayed teams unless a host changes them or a player becomes unavailable.
- A player who is alone on one side cannot form a legal Mixed court. Open can include that player. A side with only two players needs mixed games to get turns.

## Expected results

On three courts, 30 doubles games provide 120 places. With 21 players, an even rotation gives 15 players six games and six players five games. Game lengths, availability, host choices and legal team combinations can change that split.

See [the benchmark](club-play-benchmark.md) for simulation conditions and limitations. The selector lives in `src/lib/matchmaking/ladder/clubPlaySelection.ts`, with rating comparisons in `clubPlayCompatibility.ts` and session history in `clubPlayRotation.ts`.
