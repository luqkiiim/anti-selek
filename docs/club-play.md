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
6. Discourage exact rematches and repeated partners. Prefer new courtmates more as the session progresses, with less weight on introductions when the court spans 180 to 300 rating points and none above that. Facing someone for the fourth time or more carries an extra penalty. Games as partners do not count as meetings across the net.
7. When everyone due for another turn is available and needs just one game, check whether the four or eight players left after the draw could still form balanced, legal games. Prefer a draw that leaves those options open. This check applies to single courts and joint searches without host locks. It never reserves players or grants extra starts just to improve the next game.

## Variety and playing up

With Mixed on or off, Club Play gives smaller groups more chances to play same-gender doubles. The preference grows when someone has played fewer than about a third of their games that way and eases off when they have played more. With five women, two women's doubles games must share at least three players. Club Play discounts those unavoidable repeats. There is no quota, and Open still allows any pairing. Stored match-type targets are for reporting only.

With Mixed on, Club Play also tries to space out same-gender doubles for players whose gender makes up less than half the active roster. It gives those games less preference when the player just played one or when another would take them above 40% of their starts. This applies equally to men and women. In six games, the aim is two or three same-gender games per player in the smaller group. Court availability, queued lineups, turn limits and team balance can change that number.

After a player's second start, Club Play gives some preference to sharing a court with a stronger player than they have met so far. A partner and an opponent both count. The stronger player must also be near the top of the active roster. The preference is small on a closely rated roster and fades for a stronger player who has already played well below their level twice.

This preference uses each player's rating before their first completed game in the session, falling back to their current rating when no record exists. Team balance always uses current ratings. Playing up remains optional and cannot override the turn limit, team balance rules or Mixed pairing rules.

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

See [the benchmark](club-play-benchmark.md) for simulation conditions and limitations. The selector lives in `src/lib/matchmaking/ladder/clubPlaySelection.ts`, with rating comparisons in `clubPlayCompatibility.ts`, session history in `clubPlayRotation.ts` and variety and play-up preferences in `clubPlayExperience.ts`.
