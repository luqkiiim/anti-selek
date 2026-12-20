import { getEffectiveMixedSide } from "@/lib/mixedSide";
import { SessionMode } from "../../../types/enums";
import type {
  ActiveMatchmakerLadderPlayer,
  LadderBatchSelection,
  LadderGroupingSummary,
  LadderRestSummary,
  LadderSingleCourtSelection,
} from "./types";
import { compareLadderGroupingSummaries } from "./ladderGrouping";

function inferMixicanoCourtType<
  T extends Pick<
    ActiveMatchmakerLadderPlayer,
    "gender" | "partnerPreference" | "mixedSideOverride"
  >,
>(players: T[]) {
  const effectiveSides = players.map((player) =>
    getEffectiveMixedSide({
      gender: player.gender,
      partnerPreference: player.partnerPreference,
      mixedSideOverride: player.mixedSideOverride,
    })
  );

  if (effectiveSides.some((side) => side === null)) {
    return "UNKNOWN";
  }

  const lowerCount = effectiveSides.filter((side) => side === "LOWER").length;

  if (lowerCount === 0) {
    return "MENS";
  }

  if (lowerCount === effectiveSides.length) {
    return "WOMENS";
  }

  if (lowerCount * 2 === effectiveSides.length) {
    return "MIXED";
  }

  return "HYBRID";
}

function getMixicanoSameGenderCourtScore<
  T extends Pick<
    ActiveMatchmakerLadderPlayer,
    "gender" | "partnerPreference" | "mixedSideOverride"
  >,
>(players: T[]) {
  const matchType = inferMixicanoCourtType(players);
  return matchType === "MENS" || matchType === "WOMENS" ? 1 : 0;
}

function getMixicanoSameGenderBatchScore<T extends ActiveMatchmakerLadderPlayer>(
  selections: LadderSingleCourtSelection<T>[]
) {
  return selections.reduce(
    (sum, selection) => sum + getMixicanoSameGenderCourtScore(selection.players),
    0
  );
}

export function buildRestSummary<
  T extends Pick<ActiveMatchmakerLadderPlayer, "restTurns">,
>(players: T[]): LadderRestSummary {
  const restTurnVector = [...players]
    .map((player) => player.restTurns)
    .sort((left, right) => right - left);

  return {
    totalRestTurns: restTurnVector.reduce(
      (sum, restTurns) => sum + restTurns,
      0
    ),
    minimumRestTurns: restTurnVector[restTurnVector.length - 1] ?? 0,
    restTurnVector,
  };
}

export function getQuartetRandomScore<
  T extends Pick<ActiveMatchmakerLadderPlayer, "randomScore">,
>(players: T[]) {
  return players.reduce((sum, player) => sum + player.randomScore, 0);
}

export function compareRestSummaries(
  left: LadderRestSummary,
  right: LadderRestSummary
) {
  if (left.totalRestTurns !== right.totalRestTurns) {
    return right.totalRestTurns - left.totalRestTurns;
  }

  if (left.minimumRestTurns !== right.minimumRestTurns) {
    return right.minimumRestTurns - left.minimumRestTurns;
  }

  for (
    let index = 0;
    index < Math.max(left.restTurnVector.length, right.restTurnVector.length);
    index++
  ) {
    const leftRestTurns = left.restTurnVector[index] ?? 0;
    const rightRestTurns = right.restTurnVector[index] ?? 0;

    if (leftRestTurns !== rightRestTurns) {
      return rightRestTurns - leftRestTurns;
    }
  }

  return 0;
}

export function compareSingleCourtSelections<
  T extends ActiveMatchmakerLadderPlayer,
>(
  left: LadderSingleCourtSelection<T>,
  right: LadderSingleCourtSelection<T>,
  sessionMode: SessionMode,
  options?: { respectPlayerRest?: boolean }
) {
  const groupingCompare = compareLadderGroupingSummaries(
    left.groupingSummary,
    right.groupingSummary
  );
  if (groupingCompare !== 0) {
    return groupingCompare;
  }

  if (sessionMode === SessionMode.MIXICANO) {
    const sameGenderCourtDiff =
      getMixicanoSameGenderCourtScore(right.players) -
      getMixicanoSameGenderCourtScore(left.players);
    if (sameGenderCourtDiff !== 0) {
      return sameGenderCourtDiff;
    }
  }

  if (left.balanceGap !== right.balanceGap) {
    return left.balanceGap - right.balanceGap;
  }

  if (left.pointDiffGap !== right.pointDiffGap) {
    return left.pointDiffGap - right.pointDiffGap;
  }

  if (left.strengthGap !== right.strengthGap) {
    return left.strengthGap - right.strengthGap;
  }

  if (options?.respectPlayerRest !== false) {
    const restCompare = compareRestSummaries(
      left.restSummary,
      right.restSummary
    );
    if (restCompare !== 0) {
      return restCompare;
    }
  }

  return left.randomScore - right.randomScore;
}

export function compareBatchSelections<T extends ActiveMatchmakerLadderPlayer>(
  left: LadderBatchSelection<T>,
  right: LadderBatchSelection<T>,
  sessionMode: SessionMode,
  options?: { respectPlayerRest?: boolean }
) {
  if (left.maxLadderGap !== right.maxLadderGap) {
    return left.maxLadderGap - right.maxLadderGap;
  }

  if (left.totalLadderGap !== right.totalLadderGap) {
    return left.totalLadderGap - right.totalLadderGap;
  }

  if (left.totalPointDiffGap !== right.totalPointDiffGap) {
    return left.totalPointDiffGap - right.totalPointDiffGap;
  }

  if (sessionMode === SessionMode.MIXICANO) {
    const sameGenderBatchDiff =
      getMixicanoSameGenderBatchScore(right.selections) -
      getMixicanoSameGenderBatchScore(left.selections);
    if (sameGenderBatchDiff !== 0) {
      return sameGenderBatchDiff;
    }
  }

  if (left.maxBalanceGap !== right.maxBalanceGap) {
    return left.maxBalanceGap - right.maxBalanceGap;
  }

  if (left.totalBalanceGap !== right.totalBalanceGap) {
    return left.totalBalanceGap - right.totalBalanceGap;
  }

  if (left.maxPointDiffBalanceGap !== right.maxPointDiffBalanceGap) {
    return left.maxPointDiffBalanceGap - right.maxPointDiffBalanceGap;
  }

  if (left.totalPointDiffBalanceGap !== right.totalPointDiffBalanceGap) {
    return left.totalPointDiffBalanceGap - right.totalPointDiffBalanceGap;
  }

  if (left.maxStrengthGap !== right.maxStrengthGap) {
    return left.maxStrengthGap - right.maxStrengthGap;
  }

  if (left.totalStrengthGap !== right.totalStrengthGap) {
    return left.totalStrengthGap - right.totalStrengthGap;
  }

  if (options?.respectPlayerRest !== false) {
    const restCompare = compareRestSummaries(
      left.restSummary,
      right.restSummary
    );
    if (restCompare !== 0) {
      return restCompare;
    }
  }

  return left.totalRandomScore - right.totalRandomScore;
}

export function isGroupingBetter(
  left: LadderGroupingSummary,
  right: LadderGroupingSummary
) {
  return compareLadderGroupingSummaries(left, right) < 0;
}

export function summarizeSkillBatch<T extends ActiveMatchmakerLadderPlayer>(
  selections: LadderSingleCourtSelection<T>[]
): LadderBatchSelection<T> {
  return {
    selections,
    restSummary: buildRestSummary(selections.flatMap((selection) => selection.players)),
    maxLadderGap: Math.max(0, ...selections.map((selection) => selection.groupingSummary.maxLadderGap)),
    totalLadderGap: selections.reduce((sum, selection) => sum + selection.groupingSummary.totalLadderGap, 0),
    totalPointDiffGap: 0,
    maxBalanceGap: Math.max(0, ...selections.map((selection) => selection.balanceGap)),
    totalBalanceGap: selections.reduce((sum, selection) => sum + selection.balanceGap, 0),
    maxPointDiffBalanceGap: Math.max(0, ...selections.map((selection) => selection.pointDiffGap)),
    totalPointDiffBalanceGap: selections.reduce((sum, selection) => sum + selection.pointDiffGap, 0),
    maxStrengthGap: Math.max(0, ...selections.map((selection) => selection.strengthGap)),
    totalStrengthGap: selections.reduce((sum, selection) => sum + selection.strengthGap, 0),
    totalRandomScore: selections.reduce((sum, selection) => sum + selection.randomScore, 0),
  };
}
