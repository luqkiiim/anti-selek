import { costsSchema } from "@/lib/sessionFeesServer";
import { parseSessionDetails, SessionDetailsError } from "@/lib/sessionDetails";
import {
  defaultPartnerPreferenceForGender,
  getLegacyMixedSideOverride,
  isValidMixedSide,
  isValidPartnerPreference,
  isValidPlayerGender,
  resolveMixedSideState,
} from "@/lib/mixedSide";
import {
  DEFAULT_SESSION_CROSSOVER_FREQUENCY,
  isValidSessionPool,
  isValidSessionCrossoverFrequency,
} from "@/lib/sessionPools";
import {
  getLegacySessionModeForSettings,
  getLegacySessionTypeForSettings,
  getSessionSettings,
  isValidSessionBalanceMetric,
  isValidSessionMatchmakingStyle,
  isValidSessionPairingMode,
  isValidSessionScoringType,
} from "@/lib/sessionSettings";
import { isValidSessionCollabFormat } from "@/lib/sessionCollabFormat";
import {
  MixedSide,
  PartnerPreference,
  PlayerGender,
  SessionMatchmakingStyle,
  SessionMode,
  SessionPool,
  SessionCollabFormat,
  SessionType,
} from "@/types/enums";
import {
  DEFAULT_SESSION_POOL_A_NAME,
  DEFAULT_SESSION_POOL_B_NAME,
  DEFAULT_SESSION_POOL_CROSSOVER_MISS_THRESHOLD,
  RETIRED_LEVEL_MATCH_MESSAGE,
  type NormalizedGuestConfig,
  type ParsedCreateSessionRequest,
  type PlayerConfigOverride,
  SessionRouteError,
} from "./sessionRouteShared";
import {
  ClubContractAliasConflictError,
  type ClubContractAliasTelemetryContext,
  readAliasedValue,
} from "@/lib/clubContractAliases";

interface CreateSessionBody {
  fees?: unknown;
  details?: unknown;
  collaborationVersion?: unknown;
  schedulingMode?: unknown;
  scoringFormat?: unknown;
  ratingMode?: unknown;
  name?: unknown;
  type?: unknown;
  mode?: unknown;
  scoringType?: unknown;
  matchmakingStyle?: unknown;
  balanceMetric?: unknown;
  pairingMode?: unknown;
  collabFormat?: unknown;
  isTest?: unknown;
  autoQueueEnabled?: unknown;
  respectPlayerRest?: unknown;
  playerIds?: unknown;
  guestNames?: unknown;
  playerConfigs?: unknown;
  guestConfigs?: unknown;
  clubId?: unknown;
  communityId?: unknown;
  partnerClubId?: unknown;
  partnerCommunityId?: unknown;
  courtCount?: unknown;
  poolsEnabled?: unknown;
  crossoverFrequency?: unknown;
  poolAName?: unknown;
  poolBName?: unknown;
}

function normalizePlayerConfigMap(playerConfigs: unknown) {
  const playerConfigMap = new Map<string, PlayerConfigOverride>();
  if (!Array.isArray(playerConfigs)) {
    return playerConfigMap;
  }

  for (const config of playerConfigs) {
    if (typeof config !== "object" || config === null) continue;

    const candidate = config as {
      playerId?: unknown;
      gender?: unknown;
      partnerPreference?: unknown;
      mixedSideOverride?: unknown;
      pool?: unknown;
      representingClubId?: unknown;
      profileClubId?: unknown;
    };
    if (typeof candidate.playerId !== "string") continue;

    const normalized: PlayerConfigOverride = {};
    if (isValidPlayerGender(candidate.gender)) {
      normalized.gender = candidate.gender;
    }
    if (isValidPartnerPreference(candidate.partnerPreference)) {
      normalized.partnerPreference = candidate.partnerPreference;
    }
    if (isValidMixedSide(candidate.mixedSideOverride)) {
      normalized.mixedSideOverride = candidate.mixedSideOverride;
    } else if (
      isValidPlayerGender(candidate.gender) &&
      isValidPartnerPreference(candidate.partnerPreference)
    ) {
      normalized.mixedSideOverride = getLegacyMixedSideOverride(
        candidate.gender,
        candidate.partnerPreference
      );
    }
    if (isValidSessionPool(candidate.pool)) {
      normalized.pool = candidate.pool;
    }
    if (
      candidate.representingClubId === null ||
      typeof candidate.representingClubId === "string"
    ) {
      normalized.representingClubId = candidate.representingClubId;
    }

    if (typeof candidate.profileClubId === "string" && candidate.profileClubId) normalized.profileClubId = candidate.profileClubId;
    playerConfigMap.set(candidate.playerId, normalized);
  }

  return playerConfigMap;
}

function normalizeGuests(
  guestNames: unknown,
  guestConfigs: unknown,
  mode: SessionMode
) {
  const normalizedGuestsByName = new Map<string, NormalizedGuestConfig>();

  const upsertGuest = (
    guestName: string,
    gender: PlayerGender =
      mode === SessionMode.MIXICANO
        ? PlayerGender.MALE
        : PlayerGender.UNSPECIFIED,
    mixedSideOverride: MixedSide | null = null,
    partnerPreference: PartnerPreference = defaultPartnerPreferenceForGender(
      gender
    ),
    pool: SessionPool = SessionPool.B,
    initialElo = 1000,
    overwrite = false
  ) => {
    const trimmed = guestName.trim();
    if (trimmed.length < 2) return;

    const key = trimmed.toLowerCase();
    if (normalizedGuestsByName.has(key) && !overwrite) return;

    normalizedGuestsByName.set(key, {
      name: trimmed,
      gender,
      partnerPreference,
      mixedSideOverride,
      pool,
      initialElo,
    });
  };

  if (Array.isArray(guestNames)) {
    for (const guestName of guestNames) {
      if (typeof guestName === "string") {
        upsertGuest(guestName);
      }
    }
  }

  if (Array.isArray(guestConfigs)) {
    for (const guest of guestConfigs) {
      if (typeof guest !== "object" || guest === null) continue;

      const candidate = guest as {
        name?: unknown;
        gender?: unknown;
        partnerPreference?: unknown;
        mixedSideOverride?: unknown;
        pool?: unknown;
        initialElo?: unknown;
        representingClubId?: unknown;
      };
      if (typeof candidate.name !== "string") continue;

      const gender = isValidPlayerGender(candidate.gender)
        ? candidate.gender
        : mode === SessionMode.MIXICANO
          ? PlayerGender.MALE
          : PlayerGender.UNSPECIFIED;
      const { mixedSideOverride, partnerPreference } = resolveMixedSideState({
        gender,
        mixedSideOverride:
          isValidMixedSide(candidate.mixedSideOverride) ||
          candidate.mixedSideOverride === null
            ? candidate.mixedSideOverride
            : undefined,
        partnerPreference: isValidPartnerPreference(candidate.partnerPreference)
          ? candidate.partnerPreference
          : undefined,
      });
      const initialElo =
        typeof candidate.initialElo === "number" &&
        Number.isInteger(candidate.initialElo) &&
        candidate.initialElo >= 0 &&
        candidate.initialElo <= 5000
          ? candidate.initialElo
          : 1000;
      const pool = isValidSessionPool(candidate.pool)
        ? candidate.pool
        : SessionPool.B;
      const hasRepresentingClubId = Object.prototype.hasOwnProperty.call(
        candidate,
        "representingClubId"
      );
      const representingClubId =
        candidate.representingClubId === null ||
        typeof candidate.representingClubId === "string"
          ? candidate.representingClubId
          : null;

      upsertGuest(
        candidate.name,
        gender,
        mixedSideOverride,
        partnerPreference,
        pool,
        initialElo,
        true
      );
      const key = candidate.name.trim().toLowerCase();
      const normalizedGuest = normalizedGuestsByName.get(key);
      if (normalizedGuest && hasRepresentingClubId) {
        normalizedGuestsByName.set(key, {
          ...normalizedGuest,
          representingClubId,
        });
      }
    }
  }

  return Array.from(normalizedGuestsByName.values());
}

export function parseCreateSessionRequest(
  body: unknown,
  telemetry?: ClubContractAliasTelemetryContext
): ParsedCreateSessionRequest {
  if (!body || typeof body !== "object") {
    throw new SessionRouteError("Invalid request body", 400);
  }

  const bodyRecord = body as CreateSessionBody & Record<string, unknown>;
  const {
    name,
    type,
    mode,
    scoringType,
    matchmakingStyle,
    balanceMetric,
    pairingMode,
    collabFormat = SessionCollabFormat.FREE_PLAY,
    playerIds = [],
    guestNames = [],
    playerConfigs = [],
    guestConfigs = [],
    courtCount = 2,
    isTest = false,
    autoQueueEnabled = false,
    respectPlayerRest = true,
    poolsEnabled = false,
    crossoverFrequency = DEFAULT_SESSION_CROSSOVER_FREQUENCY,
  } = bodyRecord;
  if (isTest !== false) {
    throw new SessionRouteError("Test sessions are no longer available. Create a regular session instead.", 400);
  }

  let clubId: unknown;
  let partnerClubId: unknown;
  try {
    clubId = readAliasedValue(
      bodyRecord,
      "clubId",
      "communityId",
      "club identifier",
      telemetry
    );
    partnerClubId = readAliasedValue(
      bodyRecord,
      "partnerClubId",
      "partnerCommunityId",
      "partner club identifier",
      telemetry
    );
  } catch (error) {
    if (error instanceof ClubContractAliasConflictError) {
      throw new SessionRouteError(error.message, 400);
    }
    throw error;
  }

  const collaborationVersion = partnerClubId ? 2 : 1;
  if (bodyRecord.collaborationVersion !== undefined && bodyRecord.collaborationVersion !== collaborationVersion) throw new SessionRouteError("Invalid collaboration version", 400);
  const schedulingMode = bodyRecord.schedulingMode ?? "FREE_PLAY";
  const scoringFormat = bodyRecord.scoringFormat ?? "SINGLE_GAME";
  const ratingMode = bodyRecord.ratingMode ?? (collaborationVersion === 2 && collabFormat === SessionCollabFormat.INTERCLUB ? "UNRATED" : "RATED");
  if (!["FREE_PLAY", "LINEUP"].includes(String(schedulingMode)) || !["SINGLE_GAME", "BEST_OF_THREE"].includes(String(scoringFormat)) || !["RATED", "UNRATED"].includes(String(ratingMode))) throw new SessionRouteError("Invalid friendly settings", 400);
  if ((collaborationVersion !== 2 || collabFormat !== SessionCollabFormat.INTERCLUB) && (schedulingMode !== "FREE_PLAY" || scoringFormat !== "SINGLE_GAME" || ratingMode !== "RATED")) throw new SessionRouteError("Friendly settings require an upgraded Club vs club session", 400);
  if (typeof name !== "string" || !name.trim()) {
    throw new SessionRouteError("Tournament name required", 400);
  }
  if (typeof clubId !== "string" || !clubId) {
    throw new SessionRouteError("Club is required", 400);
  }
  if (
    partnerClubId !== undefined &&
    partnerClubId !== null &&
    (typeof partnerClubId !== "string" ||
      partnerClubId.length === 0 ||
      partnerClubId === clubId)
  ) {
    throw new SessionRouteError("Invalid partner club", 400);
  }
  if (
    !Number.isInteger(courtCount) ||
    (courtCount as number) < 1 ||
    (courtCount as number) > 10
  ) {
    throw new SessionRouteError(
      "Court count must be an integer between 1 and 10",
      400
    );
  }
  const legacyTypeInput = type ?? SessionType.POINTS;
  const legacyModeInput = mode ?? SessionMode.MEXICANO;

  if (
    ![SessionMode.MEXICANO, SessionMode.MIXICANO].includes(
      legacyModeInput as SessionMode
    )
  ) {
    throw new SessionRouteError("Invalid tournament mode", 400);
  }
  if (
    ![
      SessionType.POINTS,
      SessionType.SOCIAL_MIX,
      SessionType.ELO,
      SessionType.LADDER,
      SessionType.RACE,
      SessionType.CLUB_PLAY,
    ].includes(
      legacyTypeInput as SessionType
    )
  ) {
    throw new SessionRouteError("Invalid tournament type", 400);
  }
  if (
    scoringType !== undefined &&
    !isValidSessionScoringType(scoringType)
  ) {
    throw new SessionRouteError("Invalid scoring type", 400);
  }
  if (
    matchmakingStyle !== undefined &&
    !isValidSessionMatchmakingStyle(matchmakingStyle)
  ) {
    throw new SessionRouteError("Invalid matchmaking style", 400);
  }
  if (
    balanceMetric !== undefined &&
    !isValidSessionBalanceMetric(balanceMetric)
  ) {
    throw new SessionRouteError("Invalid balance metric", 400);
  }
  if (pairingMode !== undefined && !isValidSessionPairingMode(pairingMode)) {
    throw new SessionRouteError("Invalid pairing mode", 400);
  }
  if (
    collabFormat !== undefined &&
    !isValidSessionCollabFormat(collabFormat)
  ) {
    throw new SessionRouteError("Invalid collab format", 400);
  }
  if (!isValidSessionCrossoverFrequency(crossoverFrequency)) {
    throw new SessionRouteError("Invalid crossover frequency", 400);
  }

  const requestedPlayerIds = Array.isArray(playerIds)
    ? playerIds.filter((id): id is string => typeof id === "string")
    : [];
  const normalizedAutoQueueEnabled = autoQueueEnabled === true;
  const normalizedRespectPlayerRest = respectPlayerRest !== false;
  const clubPlay =
    matchmakingStyle === SessionMatchmakingStyle.CLUB_PLAY ||
    legacyTypeInput === SessionType.CLUB_PLAY;
  const normalizedPoolsEnabled = !clubPlay && poolsEnabled === true;
  const normalizedPoolAName = DEFAULT_SESSION_POOL_A_NAME;
  const normalizedPoolBName = DEFAULT_SESSION_POOL_B_NAME;
  const normalizedCollabFormat =
    typeof collabFormat === "string"
      ? (collabFormat as SessionCollabFormat)
      : SessionCollabFormat.FREE_PLAY;
  if (clubPlay && (partnerClubId || normalizedCollabFormat === SessionCollabFormat.INTERCLUB)) {
    throw new SessionRouteError("Club Play is available for single-club sessions.", 400);
  }
  if (normalizedCollabFormat === SessionCollabFormat.INTERCLUB) {
    if (typeof partnerClubId !== "string" || !partnerClubId) {
      throw new SessionRouteError(
        "Club vs club tournaments require a partner club",
        400
      );
    }
    if (normalizedPoolsEnabled) {
      throw new SessionRouteError(
        "Club vs club tournaments do not support player groups",
        400
      );
    }
  }
  const settings = getSessionSettings({
    type: typeof type === "string" ? type : undefined,
    mode: typeof mode === "string" ? mode : undefined,
    scoringType: scoringType as string | undefined,
    matchmakingStyle: matchmakingStyle as string | undefined,
    balanceMetric: balanceMetric as string | undefined,
    pairingMode: pairingMode as string | undefined,
  });
  const legacyType = getLegacySessionTypeForSettings(settings);
  if (legacyType === SessionType.RACE) {
    throw new SessionRouteError(RETIRED_LEVEL_MATCH_MESSAGE, 400);
  }
  const legacyMode = getLegacySessionModeForSettings(settings);

  const fees = costsSchema.optional().safeParse(bodyRecord.fees);
  if (!fees.success) throw new SessionRouteError("Check the session fees.", 400);
  let details;
  if (bodyRecord.details !== undefined) {
    try { details = parseSessionDetails(bodyRecord.details, Array.from({ length: courtCount as number }, (_, index) => index + 1)); }
    catch (error) {
      if (error instanceof SessionDetailsError) throw new SessionRouteError(error.message, 400);
      throw error;
    }
  }
  return {
    ...(details ? { details } : {}),
    ...(fees.data ? { fees: fees.data } : {}),
    collaborationVersion,
    schedulingMode: schedulingMode as "FREE_PLAY" | "LINEUP",
    scoringFormat: scoringFormat as "SINGLE_GAME" | "BEST_OF_THREE",
    ratingMode: ratingMode as "RATED" | "UNRATED",
    name: name.trim(),
    type: legacyType,
    mode: legacyMode,
    scoringType: settings.scoringType,
    matchmakingStyle: settings.matchmakingStyle,
    balanceMetric: settings.balanceMetric,
    pairingMode: settings.pairingMode,
    collabFormat: normalizedCollabFormat,
    clubId,
    partnerClubId:
      typeof partnerClubId === "string" ? partnerClubId : null,
    isTest: false,
    courtCount: courtCount as number,
    requestedPlayerIds,
    playerConfigMap: normalizePlayerConfigMap(playerConfigs),
    normalizedGuests: normalizeGuests(
      guestNames,
      guestConfigs,
      legacyMode
    ),
    autoQueueEnabled: schedulingMode === "LINEUP" ? false : normalizedAutoQueueEnabled,
    respectPlayerRest: normalizedRespectPlayerRest,
    poolsEnabled: normalizedPoolsEnabled,
    poolAName: normalizedPoolAName,
    poolBName: normalizedPoolBName,
    crossoverMissThreshold: DEFAULT_SESSION_POOL_CROSSOVER_MISS_THRESHOLD,
    crossoverFrequency: normalizedPoolsEnabled
      ? crossoverFrequency
      : DEFAULT_SESSION_CROSSOVER_FREQUENCY,
  };
}
