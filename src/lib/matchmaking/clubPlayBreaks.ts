export const CLUB_PLAY_BREAK = "clubPlayBreak";

export const clubPlayBreakEvents = {
  where: { action: CLUB_PLAY_BREAK },
  select: { detailsJson: true },
};

export type ClubPlayBreak = { pausedAt: number; resumedAt: number };

// Store intervals instead of a running total so undoing a score also removes its turn.
export function clubPlayBreaksByPlayer(events: { detailsJson: string }[] = []) {
  const breaks = new Map<string, ClubPlayBreak[]>();
  for (const { detailsJson } of events) {
    let entry;
    try {
      entry = JSON.parse(detailsJson);
    } catch {
      continue;
    }
    if (typeof entry?.playerId !== "string" || !Number.isFinite(entry.pausedAt) ||
        !Number.isFinite(entry.resumedAt) || entry.resumedAt < entry.pausedAt) continue;
    const intervals = breaks.get(entry.playerId) ?? [];
    intervals.push({ pausedAt: entry.pausedAt, resumedAt: entry.resumedAt });
    breaks.set(entry.playerId, intervals);
  }
  return breaks;
}
