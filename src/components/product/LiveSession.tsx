"use client";
import { AnimatePresence } from "motion/react";
import { DisclosureSummary } from "./DisclosureSummary";
import { useAppReady } from "@/components/app/AppStartup";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  DotsThree,
  SquaresFour,
  UsersThree,
  ChartBar,
  Plus,
  DotsThreeVertical,
  CaretRight,
  BookOpen,
  Clock,
  ClockCounterClockwise,
  GearSix,
  SignOut,
  Trash,
  ShareNetwork,
  Trophy,
} from "@phosphor-icons/react";
import { ArrowDownAZ } from "lucide-react";
import type {
  SessionData,
  Match,
  Court,
} from "@/components/session/sessionTypes";
import {
  SessionBalanceMetric,
  SessionMatchmakingStyle,
  SessionPairingMode,
  SessionCrossoverFrequency,
  SessionType,
  SessionPool,
} from "@/types/enums";
import { api, ApiError, useResource, useAction } from "./api";
import { getDoublesTypeLabel } from "@/lib/courtCreate";
import {
  getClearCourtsNextUp,
  isClearableCourtMatch,
  matchesClearCourtsNextUp,
  matchesClearCourtsTargets,
  type ClearCourtsRequest,
  type ClearCourtsResponse,
} from "@/lib/clearSessionCourts";
import { buildCourtReshuffleOptions, type AutomaticCourtOption } from "@/components/session/courtCreateOptions";
import { getCourtDisplayLabel } from "@/lib/courtLabels";
import { isValidMatchScore, MATCH_SCORE_ERROR_MESSAGE, resolveMatchScoreInput } from "@/lib/matchRules";
import { useSessionController } from "./useSessionController";
import { canApprovePendingSubmission, getTeamNumberForPlayerId } from "@/lib/matchApprovalRules";
import { SessionJoinProfilePanel } from "@/components/session/SessionJoinProfilePanel";
import {
  Avatar,
  Sheet,
  Row,
  ErrorText,
} from "./Primitives";
import { Pager, type PagerNavigation } from "./Pager";
import SessionMatchHistory from "./SessionMatchHistory";
import { SessionRefreshControl } from "./SessionRefreshControl";
import LivePlayerManagement, { PlayerOptions } from "./LivePlayerManagement";
import InterclubScoreboard from "./InterclubScoreboard";
import { LiveSessionStandings } from "./LiveSessionStandings";
import { deriveLiveSessionPlayerStats } from "./deriveLiveSessionStandings";
import { SessionGuide } from "./SessionGuide";
import { SessionHint, type Hint } from "./SessionHints";
import { SessionFees } from "./fees/SessionFees";
import { SessionFinishView } from "./SessionFinishView";
import { SessionStandbyView } from "./SessionStandbyView";
import { sessionFinishHighlights } from "./sessionFinishHighlights";
import { shareSessionStandingsImages } from "@/lib/sessionShareImageClient";
import { SessionRecapSavePanel } from "@/components/session/SessionRecapSavePanel";
import { useSessionStandingsImage } from "@/lib/useSessionStandingsImage";
import { getInterclubScore } from "@/lib/interclubScoreboard";
import { adminApi, AdminSaveOutcomeUnknownError } from "@/lib/adminClient";
import type { UnfinishedMatchReview } from "@/lib/sessionFinish";
import { SaveSessionGuests } from "./SaveSessionGuests";
import "./first-session.css";
import { classifyCourtGroupSnapshot, getCourtGroupTypeLabel } from "@/lib/playerGroups";
import { CourtMatchCreateMenu, SessionMatchCreationToolbar } from "./SessionMatchCreationControls";
import {
  applyGeneratedMatches,
  applyPlayerPaused,
  applyQueuedMatch,
  applyUndoneCourtMatch,
  applyScoreApproval,
  applyScoreSubmission,
  applyScoreReopen,
  mergeSessionSnapshot,
  type MatchPayload,
  type SessionSnapshotLike,
} from "@/app/session/[code]/sessionDataMutations";
import { MatchStatus } from "@/types/enums";
import { saveScoreWithBackgroundRefresh, type ScoreSaveResponse } from "./scoreSave";
import { ClubCollaboration, useClubCollaboration } from "./ClubCollaboration";
import { SeriesScoreEditor } from "./SeriesScoreEditor";
import { CourtHandoffStatus, CourtTransition } from "./CourtTransition";
import { RosterTransition, trackRosterBottom } from "./RosterTransition";
import { CourtPairingDetails } from "./CourtPairingDetails";
import { SHARED_SESSION_REFRESH_MS, useSessionPolling } from "@/components/session/useSessionPolling";
import { SessionShareSheet } from "@/components/session/SessionShareSheet";
import { SessionDetailsSummary } from "@/components/session/SessionDetailsSummary";
import { getMatchmakingStyleLabel } from "@/lib/sessionSettings";
import { sessionHref } from "@/lib/appNavigation";
type LiveSettingsDraft = {
  name: string;
  autoQueueEnabled: boolean;
  courtLabels: Record<number, string>;
  matchmakingStyle: SessionMatchmakingStyle;
  balanceMetric: SessionBalanceMetric;
  pairingMode: SessionPairingMode;
  clubPlayPairingMode: SessionPairingMode;
  poolsEnabled: boolean;
  crossoverFrequency: SessionCrossoverFrequency;
  courtCount: number;
};
function settingsDraft(session: SessionData): LiveSettingsDraft {
  return {
    name: session.name,
    autoQueueEnabled: session.autoQueueEnabled,
    courtLabels: Object.fromEntries(session.courts.map(court => [court.courtNumber, court.label ?? ""])),
    matchmakingStyle: session.matchmakingStyle ?? SessionMatchmakingStyle.BALANCED,
    balanceMetric: session.balanceMetric ?? SessionBalanceMetric.RATING,
    pairingMode: session.pairingMode ?? SessionPairingMode.OPEN,
    clubPlayPairingMode: session.matchmakingStyle === SessionMatchmakingStyle.CLUB_PLAY
      ? session.pairingMode ?? SessionPairingMode.MIXED
      : SessionPairingMode.MIXED,
    poolsEnabled: session.poolsEnabled,
    crossoverFrequency: session.crossoverFrequency,
    courtCount: session.courts.length,
  };
}

function getDraftGameplaySettings(draft: LiveSettingsDraft) {
  const clubPlay = draft.matchmakingStyle === SessionMatchmakingStyle.CLUB_PLAY;
  return {
    matchmakingStyle: draft.matchmakingStyle,
    balanceMetric: clubPlay ? SessionBalanceMetric.RATING : draft.balanceMetric,
    pairingMode: clubPlay ? draft.clubPlayPairingMode : draft.pairingMode,
    poolsEnabled: !clubPlay && draft.poolsEnabled,
    crossoverFrequency: draft.crossoverFrequency,
    courtCount: draft.courtCount,
  };
}

type ManualTarget =
  | { kind: "court"; courtId: string }
  | { kind: "queue"; replaceQueuedMatch: boolean };
type ControlConfirmation =
  | { kind: "court-reshuffle"; courtId: string; matchId: string; scoreRevision?: number; format: AutomaticCourtOption }
  | { kind: "court-undo"; courtId: string }
  | { kind: "courts-clear"; expected: ClearCourtsRequest; hasPendingApproval: boolean }
  | { kind: "queue-clear" }
  | { kind: "court-player-rest" | "court-player-exclude"; courtId: string; matchId: string; playerId: string };
type CourtPlayerAction = {
  courtId: string;
  matchId: string;
  player: Match["team1User1"];
};
type PlayerPauseOverlay = {
  isPaused: boolean;
  pending: boolean;
  conflictingRefreshes: number;
};
type PausePlayerResponse = {
  ladderEntryAt?: string;
  queuedMatchAffected?: boolean;
  queuedMatch?: SessionData["queuedMatch"];
};
type CourtHandoff = {
  sessionId: string;
  fromCourtId: string;
  toCourtId: string;
  matchId: string;
  message: string;
  expiresAt: number;
};
const COURT_HANDOFF_NOTICE_MS = 4000;

function getSavedScoreLabel(response: ScoreSaveResponse, court: Court) {
  const scoringFormat = response.scoringFormat ?? court.currentMatch?.scoringFormat;
  const result = resolveMatchScoreInput({ ...response, scoringFormat });
  if (!result) return "Score saved";
  return scoringFormat === "BEST_OF_THREE"
    ? `${result.team1GameWins}–${result.team2GameWins} saved`
    : `${result.team1Score}–${result.team2Score} saved`;
}
type MatchGenerationResponse = Partial<MatchPayload> & {
  matches?: MatchPayload[];
  queuedMatch?: SessionData["queuedMatch"];
  deferredQueueRecovery?: boolean;
  undoneMatchId?: string;
  autoAssignedMatch?: MatchPayload | null;
};
type QueuedMatchOverlay = {
  queuedMatch: SessionData["queuedMatch"] | null;
  expectedId: string | null;
  conflictingRefreshes: number;
};
function canReshuffleMatch(match: Match | null) {
  return match?.status === MatchStatus.PENDING || match?.status === MatchStatus.IN_PROGRESS;
}

function standingsKey(rawSession: SessionData | null) {
  return JSON.stringify([
    rawSession?.status, rawSession?.type, rawSession?.mode, rawSession?.resultsRevision,
    rawSession?.players.map(player => [player.userId, player.sessionPoints, player.user.name, player.user.elo, player.isGuest, player.joinedAt, player.ladderEntryAt]),
    rawSession?.matches,
  ]);
}

export default function LiveSession({
  code,
  onBack,
  onEnded,
  onDeleted,
  onOpenMember,
  profileMemberIds,
  globalClubId,
  activeTab, onTabChange, onSessionData, onHistory, onOpenProfile, covered = false,
}: {
  activeTab?: string;
  covered?: boolean;
  onTabChange?: (tab: string) => void;
  onSessionData?: (session: SessionData) => void;
  onHistory?: () => void;
  onOpenProfile?: (id: string, clubId: string | null) => void;
  globalClubId?: string;
  code: string;
  onBack: () => void;
  onEnded: () => Promise<void>;
  onDeleted?: () => Promise<void>;
  onOpenMember?: (userId: string) => void;
  profileMemberIds?: readonly string[];
}) {
  const endpoint = "/api/sessions/" + code;
  const readQuery = globalClubId ? `?view=global&clubId=${encodeURIComponent(globalClubId)}` : "";
  const [showHistory, setShowHistory] = useState(false);
  const [localTab, setLocalTab] = useState("Courts");
  const tab = activeTab ?? localTab;
  const resource = useSessionController(code, globalClubId);
  const [pauseOverlays, setPauseOverlays] = useState<Record<string, PlayerPauseOverlay>>({});
  const [pauseError, setPauseError] = useState("");
  const [queuedMatchOverlay, setQueuedMatchOverlay] = useState<QueuedMatchOverlay | null>(null);
  const pauseRequestsRef = useRef(new Set<string>());
  const rawSession = resource.data;
  const isCollaboration = rawSession?.collaborationVersion === 2 && (rawSession.clubs?.length ?? 0) > 1;
  const collaborationEnabled = !!isCollaboration && !globalClubId && !rawSession?.viewerIsQuickAccess;
  const collaboration = useClubCollaboration(code, collaborationEnabled);
  const lineupMode = !!isCollaboration && rawSession?.schedulingMode === "LINEUP";
  const manageableClubIds = isCollaboration ? collaboration.data?.capabilities.manageClubIds ?? [] : undefined;
  const mayManagePlayer = (player: SessionData["players"][number]) => !isCollaboration || !!manageableClubIds?.includes(player.representingClubId ?? player.profileClubId ?? rawSession?.clubId ?? "");
  const canManageRoster = !globalClubId && !rawSession?.viewerIsQuickAccess && (isCollaboration ? !!manageableClubIds?.length : !!rawSession?.viewerCanManage);
  const [acknowledgeRemainingLineup, setAcknowledgeRemainingLineup] = useState(false);
  const s = useMemo(
    () => rawSession && queuedMatchOverlay
      ? { ...rawSession, queuedMatch: queuedMatchOverlay.queuedMatch }
      : rawSession,
    [rawSession, queuedMatchOverlay],
  );
  const standingsVisible = !!rawSession && !showHistory && (tab === "Standings" || rawSession.status === "COMPLETED");
  // Warm standings while Courts/Players are open; tab changes reuse the same revision.
  const standingsEnabled = !!rawSession && !showHistory && rawSession.status !== "WAITING";
  const standingsRevision = useMemo(() => standingsKey(rawSession), [rawSession]);
  const standings = useResource<{
    currentLeaderboard: {
      userId: string;
      name: string;
      sessionPoints: number;
      score?: number;
    }[];
  }>(endpoint + "/leaderboard" + readQuery, { enabled: standingsEnabled, refreshKey: standingsRevision });
  useAppReady(!!resource.error || (!!rawSession && (
    !collaborationEnabled || !!collaboration.data || !!collaboration.error
  ) && (rawSession.status !== "COMPLETED" || !!standings.data || !!standings.error)));
  const [sheet, setSheet] = useState(""),
    [confirmingMatchIds, setConfirmingMatchIds] = useState<Set<string>>(() => new Set()),
    [savingScoreMatchIds, setSavingScoreMatchIds] = useState<Set<string>>(() => new Set()),
    [scoreErrors, setScoreErrors] = useState<Record<string, string>>({}),
    [scores, setScores] = useState<Record<string, { values: [string, string]; revision: number }>>({}),
    [courtControlId, setCourtControlId] = useState<string | null>(null),
    [courtPlayerAction, setCourtPlayerAction] = useState<CourtPlayerAction | null>(null),
    [confirmation, setConfirmation] = useState<ControlConfirmation | null>(null),
    [manualTarget, setManualTarget] = useState<ManualTarget | null>(null),
    [manualSelection, setManualSelection] = useState<string[]>([]);
  const scoreRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const confirmingMatchIdsRef = useRef(new Set<string>());
  const savingScoreMatchIdsRef = useRef(new Set<string>());
  const [finishReview, setFinishReview] = useState<UnfinishedMatchReview[]>([]);
  const [finishUncertain, setFinishUncertain] = useState(false);
  const [courtChanges, setCourtChanges] = useState<Record<string, {
    kind: "created" | "scored";
    matchId: string;
  }>>({});
  const [courtHandoffs, setCourtHandoffs] = useState<Record<string, CourtHandoff>>({});
  useEffect(() => {
    const handoffs = Object.values(courtHandoffs);
    if (!handoffs.length) return;
    const nextExpiry = Math.min(...handoffs.map(handoff => handoff.expiresAt));
    const timer = setTimeout(() => {
      const now = Date.now();
      setCourtHandoffs(current => Object.fromEntries(
        Object.entries(current).filter(([, handoff]) => handoff.expiresAt > now),
      ));
    }, Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [courtHandoffs]);
  const [playerNotice, setPlayerNotice] = useState("");
  useEffect(() => {
    if (!playerNotice) return;
    const timer = setTimeout(() => setPlayerNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [playerNotice]);
  const [playerManagement, setPlayerManagement] = useState<{ screen: "players" | "roster" } | null>(null);
  const [rosterSort, setRosterSort] = useState<"name" | "rating">("name");
  const [optionsPlayerId, setOptionsPlayerId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [saveRecapOpen, setSaveRecapOpen] = useState(false);
  const [celebrateFinish, setCelebrateFinish] = useState(false);
  const [shareError, setShareError] = useState("");
  const [shareMode, setShareMode] = useState<"message" | "details" | null>(null);
  const [liveSettingsDraft, setLiveSettingsDraft] = useState<LiveSettingsDraft | null>(null);
  const [confirmAutoQueueOff, setConfirmAutoQueueOff] = useState(false);
  const [confirmedQueueId, setConfirmedQueueId] = useState<string | null>(null);
  const sessionTabs = ["Players", "Courts", "Standings"] as const;
  function setTab(next: string) { if (onTabChange) onTabChange(next); else setLocalTab(next); }
  const pagerNavigationRef = useRef<PagerNavigation>(null);
  function navigateTab(nextTab: string) {
    if (pagerNavigationRef.current) pagerNavigationRef.current.navigate(nextTab);
    else setTab(nextTab);
  }
  function openHistory() { setCelebrateFinish(false); if (onHistory) onHistory(); else setShowHistory(true); }
  useEffect(() => { if (s) onSessionData?.(s); }, [s, onSessionData]);
  const initialSettingsOpened = useRef(false);
  useEffect(() => {
    if (!initialSettingsOpened.current && s?.viewerCanManage && !s.viewerIsQuickAccess && !globalClubId && location.hash === "#settings") {
      initialSettingsOpened.current = true;
      setLiveSettingsDraft(settingsDraft(s));
      setSheet("settings");
    }
  }, [s, globalClubId]);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const manualRefresh = useRef(false);
  const view = useRef({ standingsVisible, standingsRevision, refreshStandings: standings.refreshForKey });
  useEffect(() => {
    view.current = { standingsVisible, standingsRevision, refreshStandings: standings.refreshForKey };
  }, [standingsVisible, standingsRevision, standings.refreshForKey]);
  const refreshSession = resource.refresh;
  const refreshCollaboration = collaboration.refresh;
  const refreshView = useCallback(async ({ explicit = false, afterMutation = false } = {}) => {
    const [result, collaborationOk] = await Promise.all([
      refreshSession(afterMutation),
      refreshCollaboration(afterMutation),
    ]);
    if (!result || result === "retry" || !collaborationOk) return false;
    const currentView = view.current;
    if (currentView.standingsVisible) {
      const key = standingsKey(result.data);
      try {
        await currentView.refreshStandings(key, (!explicit && !afterMutation) || key !== currentView.standingsRevision);
      } catch {
        return false;
      }
    }
    setCheckedAt(Date.now());
    setRefreshFailed(false);
    return true;
  }, [refreshSession, refreshCollaboration]);
  async function refresh() {
    await refreshView({ afterMutation: true });
  }
  async function refreshOnDemand() {
    if (manualRefresh.current) return;
    manualRefresh.current = true;
    setRefreshing(true);
    try {
      setRefreshFailed(!(await refreshView({ explicit: true })));
    } catch {
      setRefreshFailed(true);
    } finally {
      manualRefresh.current = false;
      setRefreshing(false);
    }
  }
  const action = useAction(refresh);
  async function generateMatch(body: Record<string, unknown>) {
    await resource.cancelDeferredQueueRecovery();
    const result = await api<MatchGenerationResponse>(endpoint + "/generate-match", "POST", body);
    const matches = result.matches ?? (result.id && result.status ? [result as MatchPayload] : []);
    if (matches.length) {
      setCourtChanges(current => {
        const next = { ...current };
        for (const match of matches) {
          if (match.courtId) next[match.courtId] = { kind: "created", matchId: match.id };
        }
        return next;
      });
    }
    if (result.queuedMatch !== undefined) setQueuedMatchOverlay(null);
    resource.update(current => {
      let next = current;
      if (body.undoCurrentMatch && typeof body.courtId === "string" && result.undoneMatchId) {
        const court = current.courts.find(court => court.id === body.courtId);
        // A late acknowledgement must not erase a newer lineup on this court.
        if (!court || (court.currentMatch && court.currentMatch.id !== result.undoneMatchId)) return current;
        next = applyUndoneCourtMatch(next, body.courtId);
        if (result.autoAssignedMatch) next = applyGeneratedMatches(next, [result.autoAssignedMatch]);
      }
      if (matches.length) next = applyGeneratedMatches(next, matches);
      if (result.queuedMatch !== undefined) next = applyQueuedMatch(next, result.queuedMatch ?? null);
      return next;
    }, { urgent: true });
    if (result.deferredQueueRecovery) resource.scheduleDeferredQueueRecovery();
    return result;
  }
  async function changeQueuedMatch(method: "POST" | "DELETE", body?: Record<string, unknown>) {
    await resource.cancelDeferredQueueRecovery();
    const result = await (body === undefined
      ? api<{ queuedMatch?: SessionData["queuedMatch"] }>(endpoint + "/queue-match", method)
      : api<{ queuedMatch?: SessionData["queuedMatch"] }>(endpoint + "/queue-match", method, body));
    if (method === "DELETE" || result.queuedMatch !== undefined) {
      setQueuedMatchOverlay(null);
      resource.update(current => applyQueuedMatch(current, method === "DELETE" ? null : result.queuedMatch ?? null), { urgent: true });
    }
    return result;
  }
  useEffect(() => {
    if (!rawSession) return;
    setPauseOverlays((current) => {
      const next = { ...current };
      let changed = false;
      for (const [userId, overlay] of Object.entries(current)) {
        const player = rawSession.players.find((candidate) => candidate.userId === userId);
        if (!player || (!overlay.pending && (
          player.isPaused === overlay.isPaused || overlay.conflictingRefreshes > 0
        ))) {
          delete next[userId];
          changed = true;
        } else if (!overlay.pending) {
          next[userId] = { ...overlay, conflictingRefreshes: 1 };
          changed = true;
        }
      }
      return changed ? next : current;
    });
    setQueuedMatchOverlay((current) => {
      if (!current) return null;
      const queueId = rawSession.queuedMatch?.id ?? null;
      if (queueId === current.expectedId || current.conflictingRefreshes > 0) return null;
      return { ...current, conflictingRefreshes: 1 };
    });
  }, [rawSession]);
  const canManage = !globalClubId && !s?.viewerIsQuickAccess && (isCollaboration ? !!collaboration.data?.capabilities.host : !!s?.viewerCanManage);
  const clearableCourts = s?.courts.flatMap(({ id, currentMatch }) =>
    currentMatch && isClearableCourtMatch(currentMatch.status)
      ? [{ courtId: id, matchId: currentMatch.id, scoreRevision: currentMatch.scoreRevision ?? 0 }]
      : [],
  ) ?? [];
  const nextUpForClear = getClearCourtsNextUp(s?.queuedMatch);
  const canClearCourts = canManage && !lineupMode && s?.status === "ACTIVE" && clearableCourts.length > 0;
  const clearCourtsIsCurrent = canClearCourts && confirmation?.kind === "courts-clear" &&
    matchesClearCourtsTargets(confirmation.expected.courts, clearableCourts) &&
    matchesClearCourtsNextUp(confirmation.expected.nextUp, nextUpForClear);
  const canJoin = !!s && !globalClubId && !s.viewerIsQuickAccess && !s.selectedSelf && !!s.eligibleProfiles?.length && s.status !== "COMPLETED";
  const canRename = canManage && !!s?.viewerCanRename && s.status === "WAITING";
  const ended = s?.status === "COMPLETED";
  const sessionPlayerById = new Map(s?.players.map((player) => [player.userId, player]) ?? []);
  const profileMemberIdSet = new Set(profileMemberIds ?? s?.players.filter(p => !p.isGuest).map(p => p.userId) ?? []);
  const openMember = onOpenProfile ? (id: string) => {
    const player = s?.players.find(p => p.userId === id);
    onOpenProfile(id, player?.profileClubId ?? (s?.ratingPolicyVersion === 2 ? null : s?.clubId ?? null));
  } : onOpenMember;
  const viewerPlayerId = s?.viewerPlayerId ?? s?.selectedSelf?.playerId ?? "";
  function maySubmitScore(match: Match) {
    return !globalClubId && !s?.viewerIsQuickAccess && match.status === MatchStatus.IN_PROGRESS &&
      (canManageRoster || playersInMatch(match).some(p => p.id === viewerPlayerId));
  }
  function mayApproveScore(match: Match) {
    return !globalClubId && !s?.viewerIsQuickAccess && match.status === MatchStatus.PENDING_APPROVAL && canApprovePendingSubmission({
      match: { team1User1Id: match.team1User1.id, team1User2Id: match.team1User2.id, team2User1Id: match.team2User1.id, team2User2Id: match.team2User2.id },
      approverUserId: s?.viewerUserId ?? "", approverPlayerId: viewerPlayerId, approverIsAdmin: canManageRoster,
      approverIsClaimed: true, scoreSubmittedByUserId: match.scoreSubmittedByUserId, scoreSubmittedByPlayerId: match.scoreSubmittedByPlayerId,
    });
  }
  const sharedOrganizer = isCollaboration && !!collaboration.data && (
    collaboration.data.capabilities.manageClubIds.length > 0 ||
    !!collaboration.data.capabilities.reviewClubIds?.length
  );
  const sharedScorer = s?.status === "ACTIVE" && tab === "Courts" && s.courts.some(court => {
    const match = court.currentMatch;
    if (!match) return false;
    if (match.status === MatchStatus.PENDING_APPROVAL) {
      return mayApproveScore(match) || (!!s.viewerUserId && match.scoreSubmittedByUserId === s.viewerUserId);
    }
    if (match.status !== MatchStatus.IN_PROGRESS || !viewerPlayerId) return false;
    const team = getTeamNumberForPlayerId({
      team1Player1Id: match.team1User1.id, team1Player2Id: match.team1User2.id,
      team2Player1Id: match.team2User1.id, team2Player2Id: match.team2User2.id,
    }, viewerPlayerId);
    if (team === 1) return !!(match.team2User1.isClaimed || match.team2User2.isClaimed);
    if (team === 2) return !!(match.team1User1.isClaimed || match.team1User2.isClaimed);
    return false;
  });
  const checkSharedSession = !globalClubId && !s?.viewerIsQuickAccess &&
    ((sharedOrganizer && (s?.status === "WAITING" || s?.status === "ACTIVE")) || sharedScorer);
  const lastCheckedAt = checkedAt ?? resource.initialReadAt;
  useSessionPolling(refreshView, {
    enabled: !showHistory && !covered,
    intervalMs: checkSharedSession ? SHARED_SESSION_REFRESH_MS : null,
    lastCheckedAt,
  });
  function applyScoreResult(court: Court, response: ScoreSaveResponse) {
    const completed = response.status === MatchStatus.COMPLETED;
    const incoming = response.autoAssignedMatch;
    if (completed) {
      setCourtChanges(current => ({ ...current, [court.id]: { kind: "scored", matchId: response.id } }));
      if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) navigator.vibrate?.(12);
      setQueuedMatchOverlay(null);
      const destination = s?.courts.find(candidate => candidate.id === incoming?.courtId);
      if (s && incoming && destination) {
        const action = destination.id === court.id
          ? "Next match started"
          : `Next match on ${getCourtDisplayLabel(destination)}`;
        const handoff: CourtHandoff = {
          sessionId: s.id,
          fromCourtId: court.id,
          toCourtId: destination.id,
          matchId: incoming.id,
          message: `${getSavedScoreLabel(response, court)} · ${action}`,
          expiresAt: Date.now() + COURT_HANDOFF_NOTICE_MS,
        };
        setCourtHandoffs(current => ({ ...current, [court.id]: handoff }));
      }
    }
    resource.update(current => {
      if (!completed) return applyScoreSubmission(current, response);
      const scored = applyScoreApproval(current, response);
      return applyQueuedMatch(
        incoming ? applyGeneratedMatches(scored, [incoming]) : scored,
        response.queuedMatch ?? null,
      );
    }, { urgent: true });
  }

  async function pendingScoreAction(court: Court, match: Match, operation: "approve" | "reopen") {
    if (savingScoreMatchIdsRef.current.has(match.id)) return;
    setMatchSaving(match.id, true);
    try {
      const response = match.scoringFormat === "BEST_OF_THREE"
        ? await api<ScoreSaveResponse>(`/api/matches/${encodeURIComponent(match.id)}/${operation}`, "POST", {scoreRevision:match.scoreRevision??0})
        : await api<ScoreSaveResponse>(`/api/matches/${encodeURIComponent(match.id)}/${operation}`, "POST");
      if (operation === "reopen") {
        resource.update(current => applyScoreReopen(current, response));
      } else {
        applyScoreResult(court, response);
      }
      void refresh().catch(() => {});
    } catch (error) { setScoreErrors(previous => ({ ...previous, [match.id]: error instanceof Error ? error.message : "Unable to update score." })); }
    finally { setMatchSaving(match.id, false); }
  }
  const sessionStats = deriveLiveSessionPlayerStats(
    s?.players.map((player) => player.userId) ?? [],
    s?.matches ?? [],
  );
  const standingRows = standings.data?.currentLeaderboard.map((entry) => {
    const player = sessionPlayerById.get(entry.userId);
    const stats = sessionStats.get(entry.userId);
    const ladderScore = entry.score ?? ((stats?.wins ?? 0) - (stats?.losses ?? 0));
    return {
      userId: entry.userId,
      name: entry.name,
      avatarUrl: player?.user.avatarUrl,
      group: player?.pool === SessionPool.B ? ("B" as const) : ("A" as const),
      score: s?.type === SessionType.LADDER && ladderScore > 0 ? `+${ladderScore}` : s?.type === SessionType.LADDER ? ladderScore : entry.sessionPoints,
      matchesPlayed: stats?.matchesPlayed ?? 0,
      wins: stats?.wins ?? 0,
      losses: stats?.losses ?? 0,
      pointDiff: stats?.pointDiff ?? 0,
      canOpenMember: !player?.isGuest && profileMemberIdSet.has(entry.userId),
    };
  }) ?? [];
  const finalPlayers = standings.data?.currentLeaderboard
    .map((entry) => sessionPlayerById.get(entry.userId))
    .filter((player): player is NonNullable<typeof player> => !!player) ?? [];
  const shareImageRevision = JSON.stringify({
    name: s?.name,
    players: s?.players.map((player) => [player.userId, player.user.name, player.sessionPoints]),
    matches: s?.matches?.map((match) => [match.id, match.team1Score, match.team2Score, match.winnerTeam]),
  });
  const shareImage = useSessionStandingsImage({
    code,
    enabled: ended && finalPlayers.length > 0,
    revision: shareImageRevision,
  });
  const finalPlayerStats = new Map(
    Array.from(sessionStats, ([userId, stats]) => [userId, {
      played: stats.matchesPlayed,
      wins: stats.wins,
      losses: stats.losses,
    }] as const),
  );
  const finalPointDiff = new Map(Array.from(sessionStats, ([userId, stats]) => [userId, stats.pointDiff] as const));
  const busyPlayerIds = new Set<string>();
  s?.courts.forEach((court) => {
    if (!court.currentMatch) return;
    playersInMatch(court.currentMatch).forEach((player) => busyPlayerIds.add(player.id));
  });
  if (s?.queuedMatch) playerInQueue(s.queuedMatch).forEach((player) => busyPlayerIds.add(player.id));
  const availablePlayerCount = s?.players.filter((player) => !player.isPaused && !busyPlayerIds.has(player.userId)).length ?? 0;
  const openCourts = s?.courts.filter((court) => !court.currentMatch).sort((left, right) => left.courtNumber - right.courtNumber) ?? [];
  const creatableOpenCourtIds = s?.queuedMatch ? [] : openCourts.slice(0, Math.floor(availablePlayerCount / 4)).map((court) => court.id);
  const canQueueNextMatch = !!s && s.status === "ACTIVE" && s.courts.length > 0 && openCourts.length === 0 && !s.queuedMatch && availablePlayerCount >= 4;

  async function shareResults() {
    if (!s || sharing) return;
    if (!shareImage.images) {
      if (shareImage.error) shareImage.retry();
      return;
    }
    setSharing(true);
    setShareError("");
    try {
      const result = await shareSessionStandingsImages({
        images: shareImage.images,
        fileName: `${s.name}-standings`,
        shareTitle: `${s.name} standings`,
      });
      if (result.method === "save-panel") setSaveRecapOpen(true);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setShareError(error instanceof Error ? error.message : "Unable to share standings");
      }
    } finally {
      setSharing(false);
    }
  }
  const draftGameplay = liveSettingsDraft && getDraftGameplaySettings(liveSettingsDraft);
  const clubPlayDraft = draftGameplay?.matchmakingStyle === SessionMatchmakingStyle.CLUB_PLAY;
  const canSelectClubPlay = !!s?.clubId &&
    (s.collaborationVersion ?? 1) < 2 &&
    (s.clubs?.length ?? 0) <= 1 &&
    s.collabFormat !== "INTERCLUB" && s.schedulingMode !== "LINEUP";
  const hasLiveSettingsChanges = !!(
    s && liveSettingsDraft && draftGameplay && (
      (canRename && liveSettingsDraft.name.trim() !== s.name) ||
      liveSettingsDraft.autoQueueEnabled !== s.autoQueueEnabled ||
      (s.status !== "COMPLETED" && liveSettingsDraft.courtCount !== s.courts.length) ||
      s.courts.some(
        (court) =>
          (liveSettingsDraft.courtLabels[court.courtNumber] ?? "").trim() !==
          (court.label ?? "").trim(),
      ) ||
      (s.status === "WAITING" && (
        draftGameplay.matchmakingStyle !== (s.matchmakingStyle ?? SessionMatchmakingStyle.BALANCED) ||
        draftGameplay.balanceMetric !== (s.balanceMetric ?? SessionBalanceMetric.RATING) ||
        draftGameplay.pairingMode !== (s.pairingMode ?? SessionPairingMode.OPEN) ||
        draftGameplay.poolsEnabled !== s.poolsEnabled ||
        draftGameplay.crossoverFrequency !== s.crossoverFrequency
      ))
    )
  );

  function score(m: Match): [string, string] {
    const freshMatch =
      m.status === "IN_PROGRESS" &&
      m.team1Score === 0 &&
      m.team2Score === 0 &&
      !m.completedAt;
    return (
      scores[m.id]?.values ?? [
        freshMatch || m.team1Score == null ? "" : String(m.team1Score),
        freshMatch || m.team2Score == null ? "" : String(m.team2Score),
      ]
    );
  }
  function setMatchConfirmation(matchId: string, confirming: boolean) {
    const next = new Set(confirmingMatchIdsRef.current);
    if (confirming) next.add(matchId);
    else next.delete(matchId);
    confirmingMatchIdsRef.current = next;
    setConfirmingMatchIds(next);
  }
  function setMatchSaving(matchId: string, saving: boolean) {
    const next = new Set(savingScoreMatchIdsRef.current);
    if (saving) next.add(matchId);
    else next.delete(matchId);
    savingScoreMatchIdsRef.current = next;
    setSavingScoreMatchIds(next);
  }
  function update(m: Match, i: number, v: string, autoAdvance: false | "court" | "sheet" = false) {
    setMatchConfirmation(m.id, false);
    setScoreErrors((previous) => {
      if (!(m.id in previous)) return previous;
      const next = { ...previous };
      delete next[m.id];
      return next;
    });
    const value = v.replace(/\D/g, "").slice(0, isCollaboration ? 16 : 2);
    setScores((prev) => {
      const next: [string, string] = [...score(m)];
      next[i] = value;
      return { ...prev, [m.id]: { values: next, revision: prev[m.id]?.revision ?? m.scoreRevision ?? 0 } };
    });
    if (!isCollaboration && autoAdvance && i === 0 && value.length === 2) {
      requestAnimationFrame(() => {
        scoreRefs.current[`${autoAdvance === "sheet" ? "sheet" : m.id}-1`]?.focus();
      });
    }
  }
  const queued = s?.queuedMatch;
  const playerPoolById = new Map(s?.players.map((player) => [player.userId, player.pool]));
  function matchGroupLabel(match: Match | NonNullable<SessionData["queuedMatch"]> | null | undefined) {
    if (!s?.poolsEnabled || !match) return null;
    return getCourtGroupTypeLabel(match.courtGroupType ?? null) ??
      getCourtGroupTypeLabel(classifyCourtGroupSnapshot(
        [match.team1User1.id, match.team1User2.id],
        [match.team2User1.id, match.team2User2.id],
        playerPoolById,
      ).courtGroupType);
  }
  const queuedGroupLabel = matchGroupLabel(queued);
  function playersInMatch(match: Pick<Match, "team1User1" | "team1User2" | "team2User1" | "team2User2">) {
    return [
      match.team1User1,
      match.team1User2,
      match.team2User1,
      match.team2User2,
    ];
  }
  function playerInQueue(match: NonNullable<SessionData["queuedMatch"]>) {
    return playersInMatch(match);
  }
  function playingCourtFor(userId: string) {
    return s?.courts.find((court) =>
      court.currentMatch &&
      playersInMatch(court.currentMatch).some((player) => player.id === userId),
    );
  }
  function isRosterPlayerPaused(player: SessionData["players"][number]) {
    return pauseOverlays[player.userId]?.isPaused ?? player.isPaused;
  }
  function playerStatus(player: SessionData["players"][number]) {
    const court = playingCourtFor(player.userId);
    if (isRosterPlayerPaused(player)) return court ? "Break after this game" : "On break";
    const courtName = court && (court.label || "Court " + court.courtNumber);
    if (player.skipNextMatchAt) return courtName ? `Skipping next · ${courtName}` : "Skipping next";
    if (queued && playerInQueue(queued).some(p => p.id === player.userId)) return "Up next";
    return courtName ? `Playing on ${courtName}` : "Waiting";
  }
  const sortedPlayers = [...(s?.players ?? [])].sort((left, right) => {
    const ratingOrder = rosterSort === "rating" ? right.user.elo - left.user.elo : 0;
    return ratingOrder || left.user.name.localeCompare(right.user.name, undefined, { sensitivity: "base" });
  });
  const activePlayers = sortedPlayers.filter((player) =>
    !isRosterPlayerPaused(player) || !!playingCourtFor(player.userId),
  );
  const pausedPlayers = sortedPlayers.filter((player) =>
    isRosterPlayerPaused(player) && !playingCourtFor(player.userId),
  );
  function ownsSessionSeat(player: SessionData["players"][number]) {
    if (!s || globalClubId || s.viewerIsQuickAccess) return false;
    if (s.ratingPolicyVersion === 2) return s.eligibleProfiles?.some(profile => profile.playerId === player.userId && profile.profileClubId === player.profileClubId) ?? false;
    return player.userId === viewerPlayerId;
  }
  function canOpenOptions(player: SessionData["players"][number]) {
    return !ended && ((canManageRoster && mayManagePlayer(player)) || ownsSessionSeat(player));
  }
  const participant = !!s?.players.some(ownsSessionSeat);
  const readOnly = !!globalClubId || !!s?.viewerIsQuickAccess;
  function hint(page: string, id?: Hint) {
    if (readOnly || !s?.viewerUserId || !id || page !== tab) return null;
    return <SessionHint key={s.viewerUserId + id} userId={s.viewerUserId} hint={id} />;
  }
  const courtHint = !canManage || lineupMode ? undefined
    : canQueueNextMatch ? "queue"
    : s?.courts.some(court => court.currentMatch?.status === MatchStatus.IN_PROGRESS) ? "court"
    : creatableOpenCourtIds.length ? "manual" : undefined;
  const optionsPlayer = s?.players.find(p => p.userId === optionsPlayerId && canOpenOptions(p));
  function openOptions(player: SessionData["players"][number]) {
    setOptionsPlayerId(player.userId);
  }
  function rosterRow(player: SessionData["players"][number]) {
    const paused = isRosterPlayerPaused(player);
    const state = paused ? "break" : player.skipNextMatchAt ? "skip" : undefined;
    const status = playerStatus(player);
    const availabilityId = `availability-${paused && !playingCourtFor(player.userId) ? "break" : "active"}-${player.userId}`;
    const content = <>
      <Avatar name={player.user.name} url={player.user.avatarUrl} />
      <span className="person-info">
        <strong title={player.user.name}>{player.user.name}{ownsSessionSeat(player) && <span className="roster-you">You</span>}</strong>
        <small id={availabilityId} title={status}>
          <span key={status} data-state={state}>{status}</span> · {player.user.elo}
        </small>
      </span>
    </>;
    return canOpenOptions(player) ? (
      <button type="button" key={player.userId} className="person" aria-haspopup="dialog"
        aria-label={`Options for ${player.user.name}`} aria-describedby={availabilityId}
        disabled={pauseOverlays[player.userId]?.pending}
        onClick={() => openOptions(player)}>
        {content}<DotsThreeVertical size={21} weight="bold" aria-hidden="true" />
      </button>
    ) : <div key={player.userId} className="person">{content}</div>;
  }
  async function toggleRosterPlayerPause(userId: string, currentPaused: boolean) {
    if (pauseRequestsRef.current.has(userId)) return;
    pauseRequestsRef.current.add(userId);
    const previousOverlay = pauseOverlays[userId];
    const isPaused = !currentPaused;
    setPauseError("");
    setPlayerNotice("");
    setPauseOverlays((current) => ({
      ...current,
      [userId]: { isPaused, pending: true, conflictingRefreshes: 0 },
    }));
    try {
      const data = await api<PausePlayerResponse>(endpoint + "/pause-player", "POST", {
        playerId: userId,
        isPaused,
      });
      // Commit the confirmed status to the roster used for court eligibility.
      // This also invalidates any score read started before the pause response.
      resource.update(current => applyPlayerPaused(current, userId, isPaused, data.ladderEntryAt), { urgent: true });
      const playerName = s?.players.find(player => player.userId === userId)?.user.name ?? "Player";
      setPlayerNotice(isPaused
        ? playingCourtFor(userId) ? `${playerName} will pause after this game.` : `${playerName} is on break.`
        : playingCourtFor(userId) ? `Break cancelled for ${playerName}.` : `${playerName} is ready to play again.`);
      setPauseOverlays((current) => ({
        ...current,
        [userId]: { isPaused, pending: false, conflictingRefreshes: 0 },
      }));
      if (data.queuedMatchAffected === true) {
        const queuedMatch = data.queuedMatch ?? null;
        setQueuedMatchOverlay({
          queuedMatch,
          expectedId: queuedMatch?.id ?? null,
          conflictingRefreshes: 0,
        });
      }
      void refresh().catch(() => {});
    } catch (error) {
      setPauseOverlays((current) => {
        const next = { ...current };
        if (previousOverlay) next[userId] = previousOverlay;
        else delete next[userId];
        return next;
      });
      setPauseError(error instanceof Error ? error.message : "Failed to update player status");
    } finally {
      pauseRequestsRef.current.delete(userId);
    }
  }
  const courtControl = s?.courts.find((court) => court.id === courtControlId) ?? null;
  const controlMatch = courtControl?.currentMatch ?? null;
  const reshuffle = confirmation?.kind === "court-reshuffle" ? confirmation : null;
  const reshuffleOptions = reshuffle && s ? buildCourtReshuffleOptions({
    players: s.players,
    courts: s.courts,
    queuedMatch: s.queuedMatch ?? null,
  }, reshuffle.courtId) : [];
  const reshuffleIsCurrent = !!reshuffle && controlMatch?.id === reshuffle.matchId &&
    controlMatch.scoreRevision === reshuffle.scoreRevision && canReshuffleMatch(controlMatch);
  const reshuffleAvailable = reshuffleIsCurrent && reshuffleOptions.some(
    option => option.key === reshuffle?.format && !option.disabled,
  );
  const controlQueue = s?.queuedMatch ?? null;
  function getManualPlayers(selectionTarget: ManualTarget | null): SessionData["players"] {
    if (!s || !selectionTarget) return [];
    const onCourt = new Set(
      s.courts.flatMap((court) =>
        court.currentMatch ? playersInMatch(court.currentMatch).map((player) => player.id) : [],
      ),
    );
    const queuedIds = new Set(
      s.queuedMatch ? playerInQueue(s.queuedMatch).map((player) => player.id) : [],
    );
    const mayReuseQueue = selectionTarget.kind === "queue" && selectionTarget.replaceQueuedMatch;
    return s.players
      .filter((player) =>
        !player.isPaused &&
        !onCourt.has(player.userId) &&
        (mayReuseQueue || !queuedIds.has(player.userId)),
      )
      .slice()
      .sort((a, b) => a.user.name.localeCompare(b.user.name));
  }
  const manualPlayers = getManualPlayers(manualTarget);
  function validateScore(match: Match) {
    const values = score(match).map(Number);
    if (
      score(match).some((v) => v.trim() === "") ||
      values.some((v) => !Number.isSafeInteger(v) || v < 0 || (!isCollaboration && v > 99)) ||
      values[0] === values[1]
    )
      throw new Error(isCollaboration ? "Enter unequal, nonnegative whole scores." : "Enter unequal whole scores from 0 to 99.");
    if (!isValidMatchScore(values[0], values[1])) throw new Error(MATCH_SCORE_ERROR_MESSAGE);
    return values;
  }
  function confirmScore(court: Court, match: Match) {
    if (action.busy || savingScoreMatchIdsRef.current.has(match.id)) return;
    try {
      const values = validateScore(match);
      if (!confirmingMatchIdsRef.current.has(match.id)) {
        setMatchConfirmation(match.id, true);
        return;
      }
      setScoreErrors((previous) => {
        if (!(match.id in previous)) return previous;
        const next = { ...previous };
        delete next[match.id];
        return next;
      });
      // Lock synchronously so rapid clicks cannot submit the same match twice.
      setMatchSaving(match.id, true);
      void saveScore(court, match, values);
    } catch (error) {
      setScoreErrors((previous) => ({
        ...previous,
        [match.id]: error instanceof Error ? error.message : "Check both scores.",
      }));
    }
  }
  async function saveScore(court: Court, match: Match, values: number[]) {
    try {
      await saveScoreWithBackgroundRefresh(
        () => api<ScoreSaveResponse>(
          "/api/matches/" + match.id + "/score",
          "POST",
          { team1Score: values[0], team2Score: values[1], ...(match.scoreRevision !== undefined ? {scoreRevision:scores[match.id]?.revision ?? match.scoreRevision} : {}) },
        ),
        (response) => {
          applyScoreResult(court, response);
          setScores((current) => {
            const next = { ...current };
            delete next[match.id];
            return next;
          });
          setMatchConfirmation(match.id, false);
        },
        refresh,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setScores(current=>{const next={...current};delete next[match.id];return next;});
        setMatchConfirmation(match.id,false);
        await refresh().catch(() => {});
      }
      setScoreErrors((previous) => ({
        ...previous,
        [match.id]: error instanceof Error ? error.message : "Unable to save score.",
      }));
    } finally {
      setMatchSaving(match.id, false);
    }
  }
  const visibleHandoffs = s?.status === "ACTIVE" ? Object.values(courtHandoffs).filter(handoff =>
    handoff.sessionId === s.id && s.courts.some(court =>
      court.id === handoff.toCourtId && court.currentMatch?.id === handoff.matchId &&
      court.currentMatch.status === MatchStatus.IN_PROGRESS
    )
  ) : [];
  if (showHistory) {
    return (
      <div className="pc-app">
        <SessionMatchHistory
          globalClubId={globalClubId}
          code={code}
          onBack={() => setShowHistory(false)}
        />
      </div>
    );
  }
  function reviewCourts(session: SessionData): UnfinishedMatchReview[] {
    return session.courts.flatMap(court => court.currentMatch ? [{
      id: court.currentMatch.id, status: court.currentMatch.status, scoreRevision: court.currentMatch.scoreRevision ?? 0,
      courtNumber: court.courtNumber, courtLabel: court.label,
    }] : []);
  }
  function openFinish() {
    if (!s) return;
    action.setError("");
    setFinishReview(reviewCourts(s));
    setSheet("end");
  }
  async function finishSession() {
    await resource.cancelDeferredQueueRecovery();
    try {
      await adminApi(endpoint + "/end", "POST", {
        ...(isCollaboration ? { acknowledgeRemainingLineup } : { discardUnfinishedMatches: finishReview }),
      });
      // If the following refresh fails, check the saved result before another write.
      setFinishUncertain(true);
      setCelebrateFinish(true);
    } catch (failure) {
      if (failure instanceof AdminSaveOutcomeUnknownError) setFinishUncertain(true);
      if (failure instanceof ApiError && failure.code === "UNFINISHED_MATCHES") {
        const details = failure.details as { unfinishedMatches: UnfinishedMatchReview[] };
        setFinishReview(details.unfinishedMatches);
      }
      throw failure;
    }
  }
  function closeSheet() {
    setSheet("");
    setCourtControlId(null);
    setCourtPlayerAction(null);
    setConfirmation(null);
    setManualTarget(null);
    setManualSelection([]);
    setConfirmAutoQueueOff(false);
  }
  function finishControlAction() {
    setSheet("");
    setCourtControlId(null);
    setCourtPlayerAction(null);
    setConfirmation(null);
    setManualTarget(null);
    setManualSelection([]);
  }
  function openCourtControls(court: Court) {
    setCourtControlId(court.id);
    setConfirmation(null);
    action.setError("");
    setSheet("court-controls");
  }
  function openCourtPlayerActions(court: Court, player: Match["team1User1"]) {
    if (!court.currentMatch || !canManage) return;
    setCourtControlId(court.id);
    setCourtPlayerAction({ courtId: court.id, matchId: court.currentMatch.id, player });
    setConfirmation(null);
    action.setError("");
    setSheet("court-player");
  }
  function openNextControls() {
    setCourtControlId(null);
    setConfirmation(null);
    action.setError("");
    setSheet("next");
  }
  function openLiveSettings() {
    if (!s) return;
    setLiveSettingsDraft(settingsDraft(s));
    setConfirmAutoQueueOff(false);
    setConfirmedQueueId(null);
    action.setError("");
    setSheet("settings");
  }
  function changeAutoQueue(value: boolean) {
    if (!liveSettingsDraft) return;
    if (value) {
      setLiveSettingsDraft((current) => current ? { ...current, autoQueueEnabled: true } : current);
      setConfirmAutoQueueOff(false);
      setConfirmedQueueId(null);
      return;
    }
    if (s?.queuedMatch) {
      setConfirmAutoQueueOff(true);
      return;
    }
    setLiveSettingsDraft((current) => current ? { ...current, autoQueueEnabled: false } : current);
    setConfirmAutoQueueOff(false);
    setConfirmedQueueId(null);
  }
  function confirmDisableAutoQueue() {
    setLiveSettingsDraft((current) => current ? { ...current, autoQueueEnabled: false } : current);
    setConfirmedQueueId(s?.queuedMatch?.id ?? null);
    setConfirmAutoQueueOff(false);
  }
  function saveLiveSettings() {
    if (!s || !liveSettingsDraft) return;
    if (canRename && !liveSettingsDraft.name.trim()) return;
    const queuedMatchWillBeCleared =
      !liveSettingsDraft.autoQueueEnabled && !!s.queuedMatch;
    if (queuedMatchWillBeCleared && confirmedQueueId !== s.queuedMatch?.id) {
      setConfirmAutoQueueOff(true);
      return;
    }
    const payload = {
      ...(canRename && liveSettingsDraft.name.trim() !== s.name ? { name: liveSettingsDraft.name.trim() } : {}),
      autoQueueEnabled: liveSettingsDraft.autoQueueEnabled,
      respectPlayerRest: s.respectPlayerRest,
      ...(s.status !== "COMPLETED" && liveSettingsDraft.courtCount !== s.courts.length ? { courtCount: liveSettingsDraft.courtCount } : {}),
      courtLabels: Array.from({ length: liveSettingsDraft.courtCount }, (_, index) => ({
        courtNumber: index + 1,
        label: liveSettingsDraft.courtLabels[index + 1]?.trim() || null,
      })).filter(court => Object.hasOwn(liveSettingsDraft.courtLabels, court.courtNumber)),
      ...(s.status === "WAITING" ? {
        gameplaySettings: getDraftGameplaySettings(liveSettingsDraft),
      } : {}),
    };
    void action.run(
      async () => {
        if (!payload.autoQueueEnabled) await resource.cancelDeferredQueueRecovery();
        return api(endpoint, "PATCH", payload);
      },
      () => {
        setSheet("");
        setConfirmAutoQueueOff(false);
        setConfirmedQueueId(null);
      },
    );
  }
  function resetSession() {
    void action.run(
      async () => {
        await resource.cancelDeferredQueueRecovery();
        const snapshot = await api<SessionSnapshotLike>(endpoint + "/reset", "POST");
        resource.update(current => mergeSessionSnapshot(current, snapshot), { urgent: true });
      },
      () => {
        setScores({});
        confirmingMatchIdsRef.current = new Set();
        setConfirmingMatchIds(new Set());
        setScoreErrors({});
        setPauseOverlays({});
        setPauseError("");
        setQueuedMatchOverlay(null);
        setConfirmedQueueId(null);
        setSheet("");
        setTab("Courts");
      },
      { backgroundRefresh: true },
    );
  }
  async function deleteSession() {
    if (deleting) return;
    setDeleting(true);
    action.setError("");
    try {
      await resource.cancelDeferredQueueRecovery();
      await api(endpoint + "/delete", "DELETE");
      await onDeleted?.();
    } catch (error) {
      action.setError(error instanceof Error ? error.message : "Unable to delete session");
    } finally {
      setDeleting(false);
    }
  }
  async function rollbackSession() {
    if (rollingBack) return;
    setRollingBack(true);
    action.setError("");
    try {
      await api(endpoint + "/rollback", "POST");
      await onDeleted?.();
    } catch (error) {
      action.setError(error instanceof Error ? error.message : "Unable to roll back session");
    } finally {
      setRollingBack(false);
    }
  }
  function startManual(target: ManualTarget) {
    setManualTarget(target);
    setManualSelection([]);
    setCourtControlId(target.kind === "court" ? target.courtId : null);
    action.setError("");
    setSheet("manual-match");
  }
  function toggleManualPlayer(userId: string) {
    setManualSelection((current) => {
      if (current.includes(userId)) return current.filter((id) => id !== userId);
      if (current.length >= 4) return current;
      return [...current, userId];
    });
  }
  function startConfirmedControl(confirmation: ControlConfirmation) {
    setConfirmation(confirmation);
    action.setError("");
    setSheet("confirm-control");
  }
  async function runManualMatch() {
    if (!manualTarget || manualSelection.length !== 4) {
      throw new Error("Choose four active players for the match.");
    }
    const eligibleIds = new Set(manualPlayers.map((player) => player.userId));
    if (manualSelection.some((id) => !eligibleIds.has(id)) || new Set(manualSelection).size !== 4) {
      throw new Error("One or more selected players are no longer available. Review the lineup.");
    }
    const manualTeams = {
      team1: [manualSelection[0], manualSelection[1]],
      team2: [manualSelection[2], manualSelection[3]],
    };
    if (manualTarget.kind === "court") {
      await generateMatch({
        courtId: manualTarget.courtId,
        manualTeams,
      });
      return;
    }
    let replacedQueuedMatch = false;
    if (manualTarget.replaceQueuedMatch) {
      await changeQueuedMatch("DELETE");
      replacedQueuedMatch = true;
    }
    try {
      await changeQueuedMatch("POST", { manualTeams });
    } catch (error) {
      if (replacedQueuedMatch) {
        await refresh().catch(() => {});
        const detail = error instanceof Error ? error.message : "Unable to create the manual lineup.";
        throw new Error(`The previous next match was cleared, but the manual lineup could not be queued: ${detail}`);
      }
      throw error;
    }
  }
  async function confirmControlAction() {
    if (!confirmation) return;
    if (confirmation.kind === "court-player-rest" || confirmation.kind === "court-player-exclude") {
      if (controlMatch?.id !== confirmation.matchId) throw new Error("This lineup changed. Open the court again.");
      await generateMatch({
        courtId: confirmation.courtId,
        forceReshuffle: true,
        excludedUserId: confirmation.playerId,
        expectedMatchId: confirmation.matchId,
        ...(confirmation.kind === "court-player-rest" ? { restUserId: confirmation.playerId } : {}),
      });
      return;
    }
    if (confirmation.kind === "court-reshuffle") {
      await generateMatch({
        courtId: confirmation.courtId,
        forceReshuffle: true,
        expectedMatchId: confirmation.matchId,
        ...(confirmation.scoreRevision !== undefined ? { expectedScoreRevision: confirmation.scoreRevision } : {}),
        ...(confirmation.format === "BEST" ? {} : { matchType: confirmation.format }),
      });
      return;
    }
    if (confirmation.kind === "court-undo") {
      await generateMatch({
        courtId: confirmation.courtId,
        undoCurrentMatch: true,
      });
      return;
    }
    if (confirmation.kind === "courts-clear") {
      const { expected } = confirmation;
      await resource.cancelDeferredQueueRecovery();
      let result: ClearCourtsResponse;
      try {
        result = await api<ClearCourtsResponse>(endpoint + "/courts/clear", "POST", expected);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) void refresh().catch(() => {});
        throw error;
      }
      const clearedByCourtId = new Map(result.clearedCourts.map(({ courtId, matchId }) => [courtId, matchId]));
      const previousRawQueue = getClearCourtsNextUp(rawSession?.queuedMatch);
      setQueuedMatchOverlay(current =>
        current && matchesClearCourtsNextUp(expected.nextUp, getClearCourtsNextUp(current.queuedMatch)) ? null : current,
      );
      resource.update(current => {
        const currentQueue = getClearCourtsNextUp(current.queuedMatch);
        const clearQueue = matchesClearCourtsNextUp(expected.nextUp, currentQueue) ||
          (queuedMatchOverlay && matchesClearCourtsNextUp(previousRawQueue, currentQueue));
        return {
          ...current,
          courts: current.courts.map(court => court.currentMatch && court.currentMatch.id === clearedByCourtId.get(court.id)
            ? { ...court, currentMatch: null }
            : court),
          queuedMatch: clearQueue ? result.queuedMatch : current.queuedMatch,
        };
      }, { urgent: true });
      return;
    }
    await changeQueuedMatch("DELETE");
  }
  function pauseAndClearGame() {
    if (!courtPlayerAction) return;
    const target = courtPlayerAction;
    const targetCourt = s?.courts.find((court) => court.id === target.courtId);
    const currentMatchPlayerIds = new Set(
      targetCourt?.currentMatch?.id === target.matchId
        ? playersInMatch(targetCourt.currentMatch).map((player) => player.id)
        : [],
    );
    const queuedPlayerIds = new Set(
      s?.queuedMatch ? playerInQueue(s.queuedMatch).map((player) => player.id) : [],
    );
    const playersAvailableForCourt = s?.players.filter((player) =>
      !player.isPaused &&
      player.userId !== target.player.id &&
      !queuedPlayerIds.has(player.userId) &&
      (!busyPlayerIds.has(player.userId) || currentMatchPlayerIds.has(player.userId)),
    ).length ?? 0;
    let noReplacementMessage = "";
    void action.run(async () => {
      await api(endpoint + "/pause-player", "POST", {
        playerId: target.player.id,
        isPaused: true,
        courtId: target.courtId,
        currentMatchId: target.matchId,
      });

      if (playersAvailableForCourt < 4) {
        noReplacementMessage = "Player paused. The court is clear until four eligible players are available.";
        return;
      }

      try {
        await generateMatch({ courtId: target.courtId });
      } catch (error) {
        await refresh().catch(() => {});
        finishControlAction();
        const detail = error instanceof Error ? error.message : "No replacement match could be created.";
        throw new Error(`Player paused and the court was cleared. ${detail}`);
      }
    }, () => {
      finishControlAction();
      if (noReplacementMessage) action.setError(noReplacementMessage);
    });
  }
  function runQueuePlayerAction(kind: "exclude" | "replace", userId: string) {
    if (!controlQueue) return;
    void action.run(
      () => changeQueuedMatch("POST", {
        ...(kind === "exclude"
          ? { reshuffle: true, excludeUserId: userId }
          : { replaceUserId: userId }),
      }),
      finishControlAction,
    );
  }
  const fees = s?.viewerCanManageFees && !globalClubId ? <SessionFees session={s} /> : null;
  const collaborationPanel = s && collaborationEnabled && (
    <ClubCollaboration session={s} data={collaboration.data} error={collaboration.error} onChanged={refresh} onManagePlayers={() => setPlayerManagement({ screen: s.status === "WAITING" ? "players" : "roster" })} onReset={() => setSheet("reset")} />
  );
  return (
    <div className={`pc-app${ended ? " session-ended" : ""}${s?.status === "WAITING" ? " session-standby" : ""}${s?.status === "ACTIVE" && canManage ? " has-finish-action" : ""}`}>
      {saveRecapOpen && shareImage.images && s && <SessionRecapSavePanel
        images={shareImage.images} fileName={`${s.name}-standings`} onClose={() => setSaveRecapOpen(false)} />}
      {shareMode && s && <SessionShareSheet session={s} initialEditing={shareMode === "details"}
        sessionUrl={new URL(sessionHref(s.code), "https://antiselek.com").href}
        onSaved={details => resource.update(current => ({ ...current, details, courts: current.courts.map(court => {
          const savedLabel = details.courtLabels?.find(item => item.courtNumber === court.courtNumber);
          return savedLabel ? { ...court, label: savedLabel.label } : court;
        }) }))}
        onClose={() => setShareMode(null)} />}
      <header className="pc-header session-header">
        <button className="icon-button" aria-label="Back" onClick={onBack}>
          <ArrowLeft size={23} />
        </button>
        <div className="session-header-title">
          <strong>{s?.name || "Session"}</strong>
          <small>{s?.clubs?.find((c) => c.role === "HOST")?.name}</small>
        </div>
        {s ? (
          <div className="session-header-actions">
            <SessionRefreshControl checkedAt={lastCheckedAt} refreshing={refreshing} failed={refreshFailed} onRefresh={refreshOnDemand} />
            <button
              className="icon-button"
              aria-label="More options"
              onClick={() => setSheet("menu")}
            >
              <DotsThree size={26} />
            </button>
          </div>
        ) : (
          <span />
        )}
      </header>
      {s?.status === "ACTIVE" && canManage && <div className="session-finish-toolbar"><button type="button" className="secondary" onClick={openFinish}><SignOut size={17} />Finish session</button></div>}
      <Pager pages={ended ? ["results"] : s?.status !== "ACTIVE" ? [tab] : sessionTabs} active={ended ? "results" : tab} onChange={setTab} navigationRef={pagerNavigationRef}>{tab => <>
          <ErrorText
            error={((tab !== "Players" || s?.status !== "ACTIVE") && pauseError) || resource.error || standings.error || (!sheet ? action.error : "")}
          />
          {!s && !resource.error && <p role="status">Loading session…</p>}
          {resource.error && !s && <button className="secondary" onClick={resource.retry}>Try again</button>}
          {s?.status === "WAITING" && playerNotice && <p role="status" className="session-action-notice">{playerNotice}</p>}
          {s?.status === "ACTIVE" && tab === "Courts" && <SessionDetailsSummary session={s} />}
          {canJoin && s && (tab === "Players" || s.status === "WAITING") && <SessionJoinProfilePanel code={code} sessionStatus={s.status} canStartSession={canManage && s.status === "WAITING"} eligibleProfiles={s.eligibleProfiles ?? []} selectedSelf={s.selectedSelf ?? null} isInterclub={s.collabFormat === "INTERCLUB"} onJoined={profile => {
            resource.update(current => ({ ...current, viewerPlayerId: profile.playerId, selectedSelf: { playerId: profile.playerId, profileClubId: profile.profileClubId } }));
            void refresh().catch(() => {});
          }} />}
          {canJoin && s?.status === "ACTIVE" && tab === "Courts" && <button className="secondary full" onClick={() => setTab("Players")}>Join session</button>}
          {!ended && (s?.status === "WAITING" || tab === "Courts") && collaborationPanel}
          {s && ended ? (
            <>
              {standings.data ? (
                <SessionFinishView
                  fees={fees}
                  sessionType={s.type}
                  sessionSettings={s}
                  players={finalPlayers}
                  pointDiffByUserId={finalPointDiff}
                  playerStatsByUserId={finalPlayerStats}
                  onShareResults={finalPlayers.length > 0 ? () => void shareResults() : undefined}
                  onViewHistory={openHistory}
                  sharingResults={sharing || shareImage.preparing}
                  imageError={shareError || shareImage.error}
                  sharePreparationFailed={!!shareImage.error}
                  celebrate={celebrateFinish}
                  highlights={sessionFinishHighlights(finalPlayers, sessionStats)}
                  onOpenMember={openMember}
                  profileMemberIds={profileMemberIds}
                >
                  {getInterclubScore(s) ? <InterclubScoreboard session={s} /> : null}
                </SessionFinishView>
              ) : <>
                {!standings.error && <p role="status">Loading final results…</p>}
                <button className="secondary full" onClick={openHistory}>View match history</button>
              </>}
              {collaborationPanel}
              <SaveSessionGuests session={s} />
              <button className="text-button full" onClick={onBack}>Back to club</button>
            </>
          ) : s?.status === "WAITING" ? (
            <SessionStandbyView
              fees={fees}
              session={s}
              canManage={canManage}
              canManagePlayers={canManageRoster}
              startBlocked={!!isCollaboration && (!collaboration.data || collaboration.data.clubs.filter(club=>club.status === "ACCEPTED").length !== 2 || !collaboration.data.clubs.filter(club=>club.status === "ACCEPTED").every(club=>club.rulesConfirmedRevision === collaboration.data?.rulesRevision))}
              busy={action.busy}
              onSettings={openLiveSettings}
              onShare={() => setShareMode("message")}
              onManagePlayers={() => setPlayerManagement({ screen: "players" })}
              canOpenOptions={canOpenOptions}
              onPlayerOptions={openOptions}
              onStart={() => void action.run(
                () => api(endpoint + "/start", "POST"),
                () => setTab("Courts"),
              )}
              onOpenMember={openMember}
              profileMemberIds={profileMemberIds}
            />
          ) : s && tab === "Courts" ? (
            <>
              <div className="session-summary">
                <span>
                  <i className="live-indicator" />
                  Live session
                </span>
                <small>
                  {s.players.length} {s.players.length === 1 ? "player" : "players"} · {s.courts.length} {s.courts.length === 1 ? "court" : "courts"}
                </small>
              </div>
              <InterclubScoreboard session={s} />
              <CourtTransition revision={courtHint ?? ""}>
                {hint(tab, courtHint)}
              </CourtTransition>
              <CourtTransition revision={canQueueNextMatch ? "queue" : creatableOpenCourtIds.length ? "create" : ""}>
                {canManage && !lineupMode && (creatableOpenCourtIds.length > 0 || canQueueNextMatch) && (
                  <SessionMatchCreationToolbar
                    isHost={canManage && !lineupMode}
                    isActive={s.status === "ACTIVE"}
                    hasQueuedMatch={!!s.queuedMatch}
                    creatableOpenCourtIds={creatableOpenCourtIds}
                    canQueueNextMatch={canQueueNextMatch}
                    creatingMatches={action.busy}
                    creatingQueuedMatch={action.busy}
                    onGenerateMatch={(body) => void action.run(() => generateMatch(body))}
                    players={s.players}
                    courts={s.courts}
                    onQueueNextMatch={(matchType) => void action.run(() =>
                      changeQueuedMatch("POST", matchType ? { matchType } : undefined)
                    )}
                  />
                )}
              </CourtTransition>
              {s.courts.map(court => {
                const match = court.currentMatch;
                const change = courtChanges[court.id];
                const groupLabel = matchGroupLabel(match);
                const message = visibleHandoffs.find(handoff => handoff.fromCourtId === court.id)?.message;
                const incomingMatchId = visibleHandoffs.find(handoff => handoff.toCourtId === court.id)?.matchId;
                return (
                  <section className="court-card" key={court.id} data-incoming-match={incomingMatchId}>
                    {incomingMatchId && (
                      <span className="court-handoff-highlight" key={incomingMatchId} aria-hidden="true" />
                    )}
                    <CourtTransition court={change?.kind ?? "initial"} revision={change ? `${change.kind}:${change.matchId}` : ""}>
                      <div className="section-heading">
                        <div className="court-heading-title">
                          <h3>{court.label || "Court " + court.courtNumber}</h3>
                          {groupLabel && <span className="court-group-label">{groupLabel}</span>}
                        </div>
                        <div className="court-heading-actions">
                          {match && (
                            <button
                              className="icon-button court-more"
                              aria-label={`${court.label || "Court " + court.courtNumber} options`}
                              onClick={() => openCourtControls(court)}
                            >
                              <DotsThree size={23} />
                            </button>
                          )}
                        </div>
                      </div>
                      <CourtHandoffStatus message={message} />
                      {match ? (
                        <>
                          {[
                            [match.team1User1, match.team1User2],
                            [match.team2User1, match.team2User2],
                          ].map((team, i) => (
                            <div className="team-row" key={`${match.id}-${i}`}>
                              <div className="team-players">
                                {team.map((player) => canManage && !lineupMode ? (
                                  <button
                                    type="button"
                                    className="match-player court-player-action"
                                    key={player.id}
                                    aria-label={`Player actions for ${player.name}`}
                                    disabled={action.busy || savingScoreMatchIds.has(match.id)}
                                    onClick={() => openCourtPlayerActions(court, player)}
                                  >
                                    <Avatar name={player.name} url={player.avatarUrl} />
                                    <strong>{player.name}</strong>
                                    <CaretRight size={14} aria-hidden="true" />
                                  </button>
                                ) : (
                                  <span className="match-player" key={player.id}>
                                    <Avatar name={player.name} url={player.avatarUrl} />
                                    <strong>{player.name}</strong>
                                  </span>
                                ))}
                              </div>
                              {match.scoringFormat === "BEST_OF_THREE" ? null : maySubmitScore(match) ? (
                                <>
                                  <input
                                    ref={(node) => {
                                      scoreRefs.current[`${match.id}-${i}`] = node;
                                    }}
                                    type="text"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    maxLength={isCollaboration ? 16 : 2}
                                    aria-label={"Team " + (i + 1) + " score"}
                                    disabled={savingScoreMatchIds.has(match.id)}
                                    value={score(match)[i]}
                                    onChange={(e) =>
                                      update(match, i, e.target.value, "court")
                                    }
                                  />
                                </>
                              ) : (
                                <span className="score-placeholder">
                                  {score(match)[i]}
                                </span>
                              )}
                            </div>
                          ))}
                          {match.scoringFormat === "BEST_OF_THREE" && (
                            <SeriesScoreEditor key={match.id} match={match} canEdit={maySubmitScore(match)} onSaved={async (response) => {
                              if (response?.status === MatchStatus.COMPLETED) {
                                applyScoreResult(court, response);
                                void refresh().catch(() => {});
                                return;
                              }
                              await refresh();
                            }} />
                          )}
                          <ErrorText error={scoreErrors[match.id] ?? ""} />
                          {maySubmitScore(match) && match.scoringFormat !== "BEST_OF_THREE" && (
                            <button
                              className="primary"
                              disabled={action.busy || savingScoreMatchIds.has(match.id)}
                              aria-busy={savingScoreMatchIds.has(match.id)}
                              onClick={() => confirmScore(court, match)}
                            >
                              {confirmingMatchIds.has(match.id) ? "Confirm" : "Save score"}
                            </button>
                          )}
                          {match.status === MatchStatus.PENDING_APPROVAL && <div className="pending-score-actions">
                            <p role="status">Waiting for score approval</p>
                            {mayApproveScore(match) && <button className="primary" disabled={savingScoreMatchIds.has(match.id)} onClick={() => void pendingScoreAction(court, match, "approve")}>Approve score</button>}
                            {canManageRoster && <button className="secondary full" disabled={savingScoreMatchIds.has(match.id)} onClick={() => void pendingScoreAction(court, match, "reopen")}>Edit score</button>}
                          </div>}
                        </>
                      ) : (
                        <>
                          <CourtMatchCreateMenu
                            isHost={canManage && !lineupMode}
                            isActive={s.status === "ACTIVE"}
                            court={court}
                            players={s.players}
                            courts={s.courts}
                            queuedMatch={s.queuedMatch ?? null}
                            isCreating={action.busy}
                            onGenerateMatch={(courtId, matchType) => void action.run(() => generateMatch({ courtId, ...(matchType ? { matchType } : {}) }))}
                            onOpenManualMatch={(courtId) => startManual({ kind: "court", courtId })}
                          />
                        </>
                      )}
                    </CourtTransition>
                  </section>
                );
              })}
              <CourtTransition revision={queued?.id ?? (canQueueNextMatch ? "manual" : "")}>
                {queued && (
                  <button className="next-up" aria-label="Next up options" onClick={openNextControls}>
                    <Clock size={21} />
                    <span>
                      <span className="next-up-heading">
                        <strong>Next up</strong>
                        {queued.requestedMatchType && (
                          <span className="court-group-label">{getDoublesTypeLabel(queued.requestedMatchType)}</span>
                        )}
                        {queuedGroupLabel && <span className="court-group-label">{queuedGroupLabel}</span>}
                      </span>
                      <span className="next-up-teams">
                        <span className="next-up-team">
                          {[queued.team1User1, queued.team1User2].map((player) => (
                            <span className="match-player" key={player.id}>
                              <Avatar name={player.name} url={player.avatarUrl} />
                              <strong>{player.name}</strong>
                            </span>
                          ))}
                        </span>
                        <b>vs</b>
                        <span className="next-up-team">
                          {[queued.team2User1, queued.team2User2].map((player) => (
                            <span className="match-player" key={player.id}>
                              <Avatar name={player.name} url={player.avatarUrl} />
                              <strong>{player.name}</strong>
                            </span>
                          ))}
                        </span>
                      </span>
                    </span>
                    <DotsThree size={23} />
                  </button>
                )}
                {canManage && !lineupMode && !queued && s.courts.length > 0 && s.courts.every((court) => !!court.currentMatch) && s.players.filter((player) => !player.isPaused && !playingCourtFor(player.userId)).length >= 4 && (
                  <button
                    className="secondary full"
                    onClick={() => startManual({ kind: "queue", replaceQueuedMatch: false })}
                  >
                    Choose next match manually
                  </button>
                )}
              </CourtTransition>
            </>
          ) : s && tab === "Players" ? (
            <>
              <div className="section-heading" ref={trackRosterBottom}>
                <h2>Players</h2>
                <div className="session-roster-tools">
                  <small>
                    {s.players.length} total{pausedPlayers.length > 0 && ` · ${pausedPlayers.length} on break`}
                  </small>
                  <div className="session-roster-sort" role="group" aria-label="Sort players">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Sort alphabetically"
                      aria-pressed={rosterSort === "name"}
                      onClick={() => setRosterSort("name")}
                    >
                      <ArrowDownAZ size={20} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Sort by rating"
                      aria-pressed={rosterSort === "rating"}
                      onClick={() => setRosterSort("rating")}
                    >
                      <Trophy size={20} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
              <RosterTransition>
                {pauseError ? <ErrorText key="error" error={pauseError} />
                  : playerNotice ? <p key="notice" role="status" className="session-action-notice">{playerNotice}</p>
                  : hint(tab, canManageRoster && s.players.some(mayManagePlayer) ? "players" : participant ? "self" : undefined)}
              </RosterTransition>
              {canManageRoster && <button className="primary full" onClick={() => setPlayerManagement({ screen: "roster" })}><Plus size={18} />Add players</button>}
              {fees}
              <RosterTransition>
                {activePlayers.length > 0 && (
                  <div key="active" className="roster session-roster">
                    <RosterTransition>{activePlayers.map(rosterRow)}</RosterTransition>
                  </div>
                )}
                {pausedPlayers.length > 0 && (
                  <section key="paused" className="paused-players">
                    <div className="section-heading"><h3>On break</h3></div>
                    <div className="roster session-roster">
                      <RosterTransition>{pausedPlayers.map(rosterRow)}</RosterTransition>
                    </div>
                  </section>
                )}
              </RosterTransition>
            </>
          ) : (
            s && (
              <>
                {!standings.data && !standings.error ? <p role="status">Loading standings…</p> : <LiveSessionStandings
                  rows={standingRows}
                  groupsEnabled={s.poolsEnabled}
                  groupAName={s.poolAName ?? "Competitive"}
                  groupBName={s.poolBName ?? "Social"}
                  scoreLabel={s.type === SessionType.LADDER ? "net wins" : "points"}
                  onOpenMember={openMember}
                />}
                {canManage && <p className="muted">Finish the session to reveal the podium.</p>}
                <details>
                  <DisclosureSummary>How standings work</DisclosureSummary>
                  <p>
                    Standings use this session&apos;s scoring rules. Results update
                    after scores are saved.
                  </p>
                </details>
              </>
            )
          )}
      </>}</Pager>
      {s?.status === "ACTIVE" && (
        <nav className="bottom-nav" aria-label="Session navigation">
          {sessionTabs.map((t, i) => {
            const Icon = [UsersThree, SquaresFour, ChartBar][i];
            return (
              <button
                key={t}
                className={tab === t ? "active" : ""}
                aria-current={tab === t ? "page" : undefined}
                onClick={() => navigateTab(t)}
              >
                <Icon size={25} weight={tab === t ? "fill" : "regular"} />
                <span>{t}</span>
              </button>
            );
          })}
        </nav>
      )}
      <Sheet open={!!sheet}
          title={
            sheet === "guide" ? "Session guide" : sheet === "menu"
                ? "Options"
                : sheet === "end"
                  ? "Finish this session?"
                  : sheet === "rollback"
                    ? "Rollback this session?"
                  : sheet === "delete"
                    ? s?.status === "ACTIVE" ? "Cancel this session?" : "Delete this session?"
                  : sheet === "pause-court"
                    ? "Pause & clear game?"
                    : sheet === "settings"
                      ? "Session settings"
                      : sheet === "reset"
                        ? "Reset this session?"
                      : sheet === "court-player"
                        ? "Player actions"
                      : sheet === "court-controls"
                        ? courtControl?.label || `Court ${courtControl?.courtNumber ?? ""} options`
                      : sheet === "court-details"
                        ? "Details"
                      : sheet === "confirm-control"
                          ? confirmation?.kind === "court-player-rest"
                            ? "Sit out this game?"
                            : confirmation?.kind === "court-undo"
                            ? "Clear court?"
                            : confirmation?.kind === "courts-clear"
                              ? "Clear all courts?"
                            : confirmation?.kind === "queue-clear"
                              ? "Clear next match?"
                              : "Reshuffle this match?"
                          : sheet === "manual-match"
                            ? manualTarget?.kind === "court"
                              ? "Create manual match"
                              : manualTarget?.replaceQueuedMatch
                                ? "Edit next match manually"
                                : "Choose next match"
                            : "Next match"
          }
          // Court updates can still be refreshing when Options opens. Keep history and dismissal available.
          busy={deleting || rollingBack || (action.busy && sheet !== "menu")}
          onClose={closeSheet}
        >
          <ErrorText error={action.error} />
          {sheet === "guide" && s ? (
            <SessionGuide session={s} host={canManage} managePlayers={canManageRoster}
              participant={participant} lineup={lineupMode} readOnly={readOnly}
              navigate={destination => {
                if (destination === "Session settings") return openLiveSettings();
                closeSheet();
                if (destination === "Match history") openHistory();
                else setTab(destination);
              }} />
          ) : sheet === "menu" ? (
            <>
              <Row disabled={action.busy} title={ended ? "Share session message" : "Share session"} icon={ShareNetwork} onClick={() => { setSheet(""); setShareMode("message"); }} />
              {canJoin && <Row disabled={action.busy} title="Join session" icon={UsersThree} onClick={() => { setSheet(""); setTab("Players"); }} />}
              <Row disabled={action.busy} title="Session guide" icon={BookOpen} onClick={() => setSheet("guide")} />
              <Row title="Match history" icon={ClockCounterClockwise} onClick={() => { setSheet(""); openHistory(); }} />
              {canManage && !ended && <>
                <Row disabled={action.busy} title="Session settings" icon={GearSix} onClick={openLiveSettings} />
                <Row disabled={action.busy} title="Finish session" icon={SignOut} onClick={openFinish} />
                {tab === "Courts" && canClearCourts && (
                  <Row disabled={action.busy} title="Clear all courts" icon={Trash} onClick={() => startConfirmedControl({
                    kind: "courts-clear",
                    expected: { courts: clearableCourts, nextUp: nextUpForClear },
                    hasPendingApproval: s.courts.some(court => court.currentMatch?.status === MatchStatus.PENDING_APPROVAL),
                  })} />
                )}
              </>}
              {s?.viewerCanDelete && (
                <Row disabled={action.busy} title={s.status === "ACTIVE" ? "Cancel session" : "Delete session"} icon={Trash} onClick={() => { action.setError(""); setSheet("delete"); }} />
              )}
              {s?.viewerCanRollback && (
                <Row disabled={action.busy} title="Rollback session" icon={Trash} onClick={() => { action.setError(""); setSheet("rollback"); }} />
              )}
            </>
          ) : sheet === "settings" ? (
            <>
              {s && liveSettingsDraft ? (
                <div className="live-settings">
                  <details className="live-settings-section">
                    <DisclosureSummary>Session details</DisclosureSummary>
                    <SessionDetailsSummary session={s} />
                    {s.viewerCanEditDetails && <button type="button" className="secondary full" onClick={() => { setSheet(""); setShareMode("details"); }}>Edit session details</button>}
                  </details>
                  {canRename ? (
                    <section className="live-settings-section">
                      <label className="live-settings-field">
                        Session name
                        <input
                          aria-label="Session name"
                          type="text"
                          value={liveSettingsDraft.name}
                          required
                          disabled={action.busy}
                          onChange={(event) => setLiveSettingsDraft((current) => current ? {
                            ...current,
                            name: event.target.value,
                          } : current)}
                        />
                      </label>
                    </section>
                  ) : null}
                  <section className="live-settings-section" aria-labelledby="live-matchmaking-heading">
                    <h3 id="live-matchmaking-heading">Session controls</h3>
                    <div className="live-settings-options">
                      <div className="live-settings-row">
                        <span>
                          <strong>Prepare the next game</strong>
                          <small>Reserve four players when all courts are busy.</small>
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-label="Prepare the next game"
                          aria-checked={liveSettingsDraft.autoQueueEnabled}
                          className="live-settings-switch"
                          onClick={() => changeAutoQueue(!liveSettingsDraft.autoQueueEnabled)}
                        >
                          <span className="setup-switch" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    {confirmAutoQueueOff ? (
                      <div className="live-settings-warning" role="group" aria-label="Confirm turning off Prepare the next game">
                        <p>This session has a next match queued. Saving with “Prepare the next game” off will remove it.</p>
                        <div className="live-settings-confirm-actions">
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => liveSettingsDraft.autoQueueEnabled
                              ? setConfirmAutoQueueOff(false)
                              : changeAutoQueue(true)}
                          >
                            {liveSettingsDraft.autoQueueEnabled ? "Keep auto queue" : "Keep the next match"}
                          </button>
                          <button
                            type="button"
                            className="live-settings-confirm-button"
                            onClick={confirmDisableAutoQueue}
                          >
                            Turn off and clear on save
                          </button>
                        </div>
                      </div>
                    ) : !liveSettingsDraft.autoQueueEnabled && s.queuedMatch ? (
                      <p className="live-settings-warning" role="status">
                        Saving will remove the current next match.
                      </p>
                    ) : null}
                  </section>

                  <section className="live-settings-section" aria-labelledby="live-courts-heading">
                    <div className="live-settings-section-heading">
                      <h3 id="live-courts-heading">Courts</h3>
                      <p>Leave blank to use the default court name.</p>
                    </div>
                    {s.status !== "COMPLETED" && s.viewerCanChangeCourtCount !== false && (
                      <label className="live-settings-field">
                        Available courts
                        <select
                          aria-label="Court count"
                          className="live-settings-select"
                          value={liveSettingsDraft.courtCount}
                          disabled={action.busy}
                          onChange={(event) => setLiveSettingsDraft(current => current ? {
                            ...current, courtCount: Number(event.target.value),
                          } : current)}
                        >
                          {Array.from({ length: 10 }, (_, index) => index + 1).map(count => (
                            <option value={count} key={count}>{count}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    {liveSettingsDraft.courtCount < s.courts.length && (
                      <p className="live-settings-hint" role="status">
                        Courts {liveSettingsDraft.courtCount + 1}{liveSettingsDraft.courtCount + 1 < s.courts.length ? `–${s.courts.length}` : ""} will close. Finish or clear their matches first. Scores and history stay.
                      </p>
                    )}
                    <div className="live-settings-courts">
                      {Array.from({ length: liveSettingsDraft.courtCount }, (_, index) => {
                        const courtNumber = index + 1;
                        return (
                          <label className="live-settings-court" key={courtNumber}>
                            <span>Court {courtNumber}</span>
                            <input
                              aria-label={`Court ${courtNumber} label`}
                              type="text"
                              value={liveSettingsDraft.courtLabels[courtNumber] ?? ""}
                              maxLength={24}
                              placeholder={`Court ${courtNumber}`}
                              onChange={(event) => setLiveSettingsDraft((current) => current ? {
                                ...current,
                                courtLabels: {
                                  ...current.courtLabels,
                                  [courtNumber]: event.target.value,
                                },
                              } : current)}
                            />
                          </label>
                        );
                      })}
                    </div>
                  </section>

                  {s.status === "WAITING" ? (
                    <>
                      <section className="live-settings-section" aria-labelledby="live-format-heading">
                        <div className="live-settings-section-heading">
                          <h3 id="live-format-heading">Session format</h3>
                          <p>Choose how the next round of play will work.</p>
                        </div>
                        <label className="live-settings-field">
                          Matchmaking style
                          <select
                            aria-label="Matchmaking style"
                            className="live-settings-select"
                            value={liveSettingsDraft.matchmakingStyle}
                            onChange={(event) => setLiveSettingsDraft((current) => current ? {
                              ...current,
                              matchmakingStyle: event.target.value as SessionMatchmakingStyle,
                            } : current)}
                          >
                            <option value={SessionMatchmakingStyle.BALANCED}>Balanced</option>
                            <option value={SessionMatchmakingStyle.SOCIAL}>Social</option>
                            {s.matchmakingStyle === SessionMatchmakingStyle.LEVEL_MATCH && (
                              <option value={SessionMatchmakingStyle.LEVEL_MATCH}>Level Match</option>
                            )}
                            {canSelectClubPlay && <option value={SessionMatchmakingStyle.CLUB_PLAY}>Club Play</option>}
                          </select>
                        </label>
                        {!clubPlayDraft && liveSettingsDraft.matchmakingStyle !== SessionMatchmakingStyle.SOCIAL && (
                          <label className="live-settings-field">
                            Balance teams using
                            <select
                              aria-label="Balance teams using"
                              className="live-settings-select"
                              value={liveSettingsDraft.balanceMetric}
                              onChange={(event) => setLiveSettingsDraft((current) => current ? {
                                ...current,
                                balanceMetric: event.target.value as SessionBalanceMetric,
                              } : current)}
                            >
                              <option value={SessionBalanceMetric.RATING}>Club rating</option>
                              <option value={SessionBalanceMetric.SESSION_POINTS}>Session points</option>
                            </select>
                          </label>
                        )}
                        <label className="live-settings-field">
                          Pairing
                          <select
                            aria-label="Pairing"
                            className="live-settings-select"
                            value={draftGameplay?.pairingMode}
                            onChange={(event) => setLiveSettingsDraft((current) => current ? {
                              ...current,
                              [clubPlayDraft ? "clubPlayPairingMode" : "pairingMode"]: event.target.value as SessionPairingMode,
                            } : current)}
                          >
                            <option value={SessionPairingMode.OPEN}>Open pairs</option>
                            <option value={SessionPairingMode.MIXED}>Mixed pairs</option>
                          </select>
                        </label>
                        {!clubPlayDraft && <div className="live-settings-row live-settings-group-toggle">
                          <span>
                            <strong>Player groups</strong>
                            <small>Separate Competitive and Social players.</small>
                          </span>
                          <button
                            type="button"
                            role="switch"
                            aria-label="Player groups"
                            aria-checked={liveSettingsDraft.poolsEnabled}
                            className="live-settings-switch"
                            onClick={() => setLiveSettingsDraft((current) => current ? {
                              ...current,
                              poolsEnabled: !current.poolsEnabled,
                            } : current)}
                          >
                            <span className="setup-switch" aria-hidden="true" />
                          </button>
                        </div>}
                        {draftGameplay?.poolsEnabled && (
                          <>
                            <label className="live-settings-field">
                              Mix groups
                              <select
                                aria-label="Mix groups"
                                className="live-settings-select"
                                value={liveSettingsDraft.crossoverFrequency}
                                onChange={(event) => setLiveSettingsDraft((current) => current ? {
                                  ...current,
                                  crossoverFrequency: event.target.value as SessionCrossoverFrequency,
                                } : current)}
                              >
                                <option value={SessionCrossoverFrequency.OCCASIONAL}>Occasionally</option>
                                <option value={SessionCrossoverFrequency.BALANCED}>Sometimes</option>
                                <option value={SessionCrossoverFrequency.FREQUENT}>Often</option>
                              </select>
                            </label>
                            <p className="live-settings-hint">Save, then open a player’s settings to assign their group. Each group needs at least two active players before the session can start.</p>
                          </>
                        )}
                      </section>
                    </>
                  ) : null}

                  <button
                    type="button"
                    className="primary"
                    disabled={!hasLiveSettingsChanges || action.busy || (canRename && !liveSettingsDraft.name.trim())}
                    onClick={saveLiveSettings}
                  >
                    {action.busy ? "Saving settings…" : "Save settings"}
                  </button>
                  {s.status === "ACTIVE" ? (
                    <details className="live-settings-format">
                      <DisclosureSummary>
                        <strong>Session format</strong>
                        <span>Fixed while live</span>
                      </DisclosureSummary>
                      <div className="live-settings-readonly" aria-label="Current game format">
                        <div className="setting-line">
                          <span>Court count</span>
                          <strong>{s.courts.length}</strong>
                        </div>
                        <div className="setting-line">
                          <span>Matchmaking style</span>
                          <strong>{s.matchmakingStyle ? getMatchmakingStyleLabel(s.matchmakingStyle) : "—"}</strong>
                        </div>
                      </div>
                    </details>
                  ) : null}
                  {s.status === "ACTIVE" && canManage && !isCollaboration ? (
                    <button
                      type="button"
                      className="secondary full danger-outline"
                      disabled={action.busy}
                      onClick={() => setSheet("reset")}
                    >
                      Reset session to change setup
                    </button>
                  ) : null}
                </div>
              ) : <p role="status">Loading session settings…</p>}
            </>
          ) : sheet === "reset" ? (
            <>
              <p>This permanently removes every match, score, and standing from this session, and reverses its rating changes.</p>
              <p className="muted">The roster and current settings stay. The session returns to Ready to play, where you can change its setup before starting again.</p>
              <button
                type="button"
                className="secondary full danger-outline"
                disabled={action.busy || (!!isCollaboration && (!collaboration.data?.capabilities.host || !collaboration.data.clubs.filter(club=>club.status === "ACCEPTED").every(club=>club.resetConfirmedRevision === collaboration.data?.resultsRevision)))}
                onClick={resetSession}
              >
                {action.busy ? "Resetting session…" : "Reset session"}
              </button>
              <button type="button" className="text-button" disabled={action.busy} onClick={() => setSheet("settings")}>
                Keep playing
              </button>
            </>
          ) : sheet === "end" ? (
            <>
              <p>Finish {s?.name} and view {s?.matches?.some(match => match.status === MatchStatus.COMPLETED) ? "the final standings and podium" : "the session results"}?</p>
              {finishReview.length > 0 && <>
                <p>These games have unfinished results:</p>
                <ul className="finish-game-list">{finishReview.map(match => <li key={match.id}>{match.courtLabel || `Court ${match.courtNumber ?? ""}`}{match.status === "PENDING_APPROVAL" ? " · awaiting score approval" : " · unsaved game"}</li>)}</ul>
                <button className="primary full" onClick={() => { closeSheet(); setTab("Courts"); }}>Review scores</button>
                {isCollaboration && <p className="muted">Complete or clear unfinished games before finishing.</p>}
              </>}
              {lineupMode && collaboration.data?.lineup.some(row => !row.cancelled && !row.matchId) && <label className="setup-toggle"><span>Acknowledge remaining unplayed matches</span><input type="checkbox" checked={acknowledgeRemainingLineup} onChange={event => setAcknowledgeRemainingLineup(event.target.checked)} /></label>}
              {finishUncertain ? <button className="secondary full" onClick={() => void action.run(async () => {
                const latest = await adminApi<SessionData>(endpoint);
                await refresh();
                setFinishUncertain(false);
                if (latest.status === "COMPLETED") closeSheet();
                else setFinishReview(reviewCourts(latest));
              })}>Refresh to check</button> : <button
                className={finishReview.length ? "secondary full" : "primary full"}
                disabled={action.busy || (isCollaboration && finishReview.length > 0) || (lineupMode && !acknowledgeRemainingLineup && !!collaboration.data?.lineup.some(row => !row.cancelled && !row.matchId))}
                onClick={() => void action.run(finishSession, async () => { setFinishUncertain(false); setSheet(""); await onEnded(); })}
              >{finishReview.length ? "Finish & discard unfinished games" : "Finish & show results"}</button>}
              <button className="text-button" onClick={closeSheet}>Keep playing</button>
            </>
          ) : sheet === "rollback" ? (
            <>
              <p>This permanently removes {s?.name || "this session"}, including its matches, scores, and standings.</p>
              <p className="muted">Rating changes from this session will be reversed. This cannot be undone.</p>
              <button type="button" className="secondary full danger-outline" disabled={rollingBack} onClick={() => void rollbackSession()}>
                {rollingBack ? "Rolling back session…" : "Rollback and delete session"}
              </button>
              <button type="button" className="text-button" disabled={rollingBack} onClick={() => setSheet("")}>Keep session</button>
            </>
          ) : sheet === "delete" ? (
            <>
              <p>This permanently removes {s?.name || "this session"}, including its matches, scores, and standings.</p>
              {s?.status !== "WAITING" && <p className="muted">Any rating changes from this session will be reversed.</p>}
              <p className="muted">This cannot be undone.</p>
              <button type="button" className="secondary full danger-outline" disabled={deleting} onClick={() => void deleteSession()}>
                {deleting ? "Deleting session…" : s?.status === "ACTIVE" ? "Cancel and delete session" : "Delete session"}
              </button>
              <button type="button" className="text-button" onClick={() => setSheet("")}>Keep session</button>
            </>
          ) : sheet === "court-player" && courtPlayerAction ? (
            <>
              <div className="court-player-action-identity">
                <Avatar name={courtPlayerAction.player.name} url={courtPlayerAction.player.avatarUrl} large />
                <strong>{courtPlayerAction.player.name}</strong>
              </div>
              <div className="court-action-list">
                <button
                  type="button"
                  className="court-action-row"
                  aria-label={`Reshuffle without ${courtPlayerAction.player.name}`}
                  disabled={action.busy}
                  onClick={() => startConfirmedControl({
                    kind: "court-player-exclude",
                    courtId: courtPlayerAction.courtId,
                    matchId: courtPlayerAction.matchId,
                    playerId: courtPlayerAction.player.id,
                  })}
                >
                  Reshuffle without {courtPlayerAction.player.name}
                </button>
                <button
                  type="button"
                  className="court-action-row"
                  disabled={action.busy}
                  onClick={() => startConfirmedControl({
                    kind: "court-player-rest",
                    courtId: courtPlayerAction.courtId,
                    matchId: courtPlayerAction.matchId,
                    playerId: courtPlayerAction.player.id,
                  })}
                >
                  Sit out this game
                </button>
                <button
                  type="button"
                  className="court-action-row"
                  disabled={action.busy}
                  onClick={() => setSheet("pause-court")}
                >
                  Pause &amp; clear game
                </button>
              </div>
            </>
          ) : sheet === "pause-court" && courtPlayerAction ? (
            <>
              <p>Pause {courtPlayerAction.player.name} and clear this unfinished game? Unsaved scores will be discarded. A replacement game will be created if enough players are available.</p>
              <button className="primary full" onClick={() => pauseAndClearGame()}>Pause &amp; clear game</button>
              <button className="text-button" onClick={() => setSheet("court-player")}>Keep playing</button>
            </>
          ) : sheet === "court-details" && s && controlMatch ? (
            <CourtPairingDetails match={controlMatch} session={s} />
          ) : sheet === "court-controls" && courtControl ? (
            controlMatch ? (
              <>
                <div className="court-action-list">
                  <button
                    type="button"
                    className="court-action-row"
                    onClick={() => setSheet("court-details")}
                  >
                    Details
                  </button>
                  {canManage && !lineupMode && <>
                  <button
                    type="button"
                    className="court-action-row"
                    disabled={action.busy || !canReshuffleMatch(controlMatch)}
                    onClick={() => startConfirmedControl({
                      kind: "court-reshuffle",
                      courtId: courtControl.id,
                      matchId: controlMatch.id,
                      scoreRevision: controlMatch.scoreRevision,
                      format: "BEST",
                    })}
                  >
                    Reshuffle match
                  </button>
                  <button
                    type="button"
                    className="court-action-row"
                    disabled={action.busy}
                    onClick={() => startConfirmedControl({ kind: "court-undo", courtId: courtControl.id })}
                  >
                    Clear court
                  </button>
                  </>}
                </div>
              </>
            ) : <p>This game has ended.</p>
          ) : sheet === "confirm-control" && confirmation?.kind === "courts-clear" ? (
            <>
              <p>
                Clear {confirmation.expected.courts.length} {confirmation.expected.courts.length === 1 ? "court" : "courts"}?
                {" "}Any draft scores and Next up will be discarded.
              </p>
              {confirmation.hasPendingApproval && <p>Courts with scores awaiting approval will stay as they are.</p>}
              {!clearCourtsIsCurrent && !action.error && <p role="status">The session changed. Reopen the confirmation to review.</p>}
              <button type="button" className="secondary full danger-outline" disabled={action.busy || !clearCourtsIsCurrent}
                onClick={() => void action.run(confirmControlAction, finishControlAction, { backgroundRefresh: true })}>
                Clear all courts
              </button>
              <button type="button" className="text-button" disabled={action.busy} onClick={() => {
                action.setError("");
                setConfirmation(null);
                setSheet("menu");
              }}>
                Cancel
              </button>
            </>
          ) : sheet === "confirm-control" && confirmation ? (
            <>
              {confirmation.kind === "court-player-rest" ? (
                <p>Reshuffle without {courtPlayerAction?.player.name}? This counts as their turn. Unsaved scores will be lost.</p>
              ) : confirmation.kind === "court-player-exclude" ? (
                <p>Reshuffle without {courtPlayerAction?.player.name}? They’ll stay available and this won’t count as their turn. Unsaved scores will be lost.</p>
              ) : confirmation.kind === "court-reshuffle" ? (
                <>
                  <fieldset className="court-action-list reshuffle-formats" disabled={action.busy || !reshuffleIsCurrent}>
                    <legend className="sr-only">Match format</legend>
                    {reshuffleOptions.map(option => (
                      <label className="court-action-row reshuffle-format" key={option.key}>
                        <input
                          type="radio"
                          name="court-reshuffle-format"
                          checked={confirmation.format === option.key}
                          disabled={option.disabled}
                          onChange={() => {
                            setConfirmation({ ...confirmation, format: option.key });
                            action.setError("");
                          }}
                        />
                        <span>
                          {option.label}
                          {option.detail && <small>{option.detail}</small>}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                  {reshuffleIsCurrent
                    ? <p>Reshuffling discards any draft scores.</p>
                    : <p role="status">The match or score changed. Reopen court options to try again.</p>}
                </>
              ) : confirmation.kind === "court-undo" ? (
                <p>Return the four players on {courtControl?.label || `Court ${courtControl?.courtNumber ?? ""}`} to the available pool and clear this court? Unsaved scores will be lost.</p>
              ) : (
                <p>Remove the queued next match and return its players to the available pool?</p>
              )}
              <button
                className="primary"
                disabled={action.busy || (confirmation.kind === "court-reshuffle" && !reshuffleAvailable)}
                onClick={() => void action.run(confirmControlAction, () => {
                  finishControlAction();
                }, { backgroundRefresh: confirmation.kind === "court-undo" })}
              >
                {confirmation.kind === "court-player-rest" ? "Confirm sit out" : confirmation.kind === "court-reshuffle" || confirmation.kind === "court-player-exclude" ? "Reshuffle match" : confirmation.kind === "court-undo" ? "Clear court" : "Clear next match"}
              </button>
              <button className="text-button" disabled={action.busy} onClick={() => {
                const returnSheet = confirmation.kind === "queue-clear" ? "next" : confirmation.kind.startsWith("court-player-") ? "court-player" : "court-controls";
                setConfirmation(null);
                setSheet(returnSheet);
              }}>
                {confirmation.kind.startsWith("court-player-") ? "Cancel" : "Keep current lineup"}
              </button>
            </>
          ) : sheet === "manual-match" && manualTarget ? (
            <>
              <p className="control-intro">
                {manualTarget.kind === "queue" && manualTarget.replaceQueuedMatch
                  ? "Choose four active players. Saving replaces the current Next up match."
                  : manualTarget.kind === "queue"
                    ? "Choose four active players for the next match."
                    : `Choose four active players for ${s?.courts.find((court) => court.id === manualTarget.courtId)?.label || "this court"}.`}
              </p>
              {manualSelection.length > 0 && (
                <div className="manual-team-summary">
                  <div><strong>Team 1</strong><span>{manualSelection.slice(0, 2).map((id) => manualPlayers.find((p) => p.userId === id)?.user.name).filter(Boolean).join(" & ") || "Choose two players"}</span></div>
                  <b>vs</b>
                  <div><strong>Team 2</strong><span>{manualSelection.slice(2, 4).map((id) => manualPlayers.find((p) => p.userId === id)?.user.name).filter(Boolean).join(" & ") || "Choose two players"}</span></div>
                </div>
              )}
              <div className="manual-player-list">
                {manualPlayers.map((player) => {
                  const selectionIndex = manualSelection.indexOf(player.userId);
                  return (
                    <button
                      key={player.userId}
                      className="manual-player-option"
                      aria-pressed={selectionIndex >= 0}
                      disabled={action.busy || (selectionIndex < 0 && manualSelection.length >= 4)}
                      onClick={() => toggleManualPlayer(player.userId)}
                    >
                      <Avatar name={player.user.name} url={player.user.avatarUrl} />
                      <strong>{player.user.name}</strong>
                      <span>{selectionIndex < 0 ? "Add" : `Team ${selectionIndex < 2 ? 1 : 2} · ${selectionIndex % 2 + 1}`}</span>
                    </button>
                  );
                })}
              </div>
              {manualPlayers.length < 4 && <p className="muted">Four active players are required.</p>}
              <p className="muted" aria-live="polite">{Math.min(manualSelection.length, 4)} of 4 selected</p>
              <button
                className="primary"
                disabled={action.busy || manualSelection.length !== 4 || manualPlayers.length < 4}
                onClick={() => void action.run(runManualMatch, finishControlAction, {
                  backgroundRefresh: manualTarget.kind === "court",
                })}
              >
                {manualTarget.kind === "queue" ? "Save next match" : "Create match"}
              </button>
            </>
          ) : sheet === "next" && queued ? (
            <>
              <div className="next-teams">
                <div className="next-team">
                  {[queued.team1User1, queued.team1User2].map((player) => (
                    <span className="match-player" key={player.id}>
                      <Avatar name={player.name} url={player.avatarUrl} />
                      <strong>{player.name}</strong>
                    </span>
                  ))}
                </div>
                <span>vs</span>
                <div className="next-team">
                  {[queued.team2User1, queued.team2User2].map((player) => (
                    <span className="match-player" key={player.id}>
                      <Avatar name={player.name} url={player.avatarUrl} />
                      <strong>{player.name}</strong>
                    </span>
                  ))}
                </div>
              </div>
              <p className="muted">
                {s?.courts.some((c) => !c.currentMatch)
                  ? "A court is ready."
                  : "Courts are still in use."}
              </p>
              {canManage && (
                <>
                  <button
                    className="secondary full control-action"
                    disabled={action.busy}
                    onClick={() => void action.run(
                      () => changeQueuedMatch("POST", { reshuffle: true }),
                      finishControlAction,
                    )}
                  >
                    Reshuffle next match
                  </button>
                  <div className="control-section">
                    <h3>Reshuffle without one player</h3>
                    <div className="control-player-list">
                      {playerInQueue(queued).map((player) => (
                        <button
                          key={player.id}
                          className="control-player-button"
                          disabled={action.busy}
                          onClick={() => runQueuePlayerAction("exclude", player.id)}
                        >
                          <Avatar name={player.name} url={player.avatarUrl} />
                          <span>Leave out {player.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="control-section">
                    <h3>Replace one player</h3>
                    <div className="control-player-list">
                      {playerInQueue(queued).map((player) => (
                        <button
                          key={player.id}
                          className="control-player-button"
                          disabled={action.busy}
                          onClick={() => runQueuePlayerAction("replace", player.id)}
                        >
                          <Avatar name={player.name} url={player.avatarUrl} />
                          <span>Replace {player.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    className="secondary full"
                    disabled={action.busy}
                    onClick={() => startManual({ kind: "queue", replaceQueuedMatch: true })}
                  >
                    Edit manually
                  </button>
                  <button
                    className="secondary full danger-outline"
                    disabled={action.busy}
                    onClick={() => startConfirmedControl({ kind: "queue-clear" })}
                  >
                    Clear next match
                  </button>
                </>
              )}
              {canManage && (
                <button
                  className="primary"
                  disabled={!s?.courts.some((c) => !c.currentMatch)}
                  onClick={() =>
                    void action.run(
                      () => api(endpoint + "/queue-match/assign", "POST"),
                      finishControlAction,
                    )
                  }
                >
                  Start next match
                </button>
              )}
            </>
          ) : (
            <p>No match queued yet.</p>
          )}
      </Sheet>
      <AnimatePresence>
        {s && optionsPlayer && <PlayerOptions
          key={optionsPlayer.userId}
          code={code} session={s}
          player={{ ...optionsPlayer, isPaused: isRosterPlayerPaused(optionsPlayer) }}
          canManage={canManageRoster && mayManagePlayer(optionsPlayer)}
          manageableClubIds={manageableClubIds}
          onClose={() => setOptionsPlayerId(null)}
          onChanged={refresh}
          availability={{
            status: playerStatus(optionsPlayer),
            playing: !!playingCourtFor(optionsPlayer.userId),
            hasPlayed: !!sessionStats.get(optionsPlayer.userId)?.matchesPlayed,
            onPause: () => {
              setOptionsPlayerId(null);
              void toggleRosterPlayerPause(optionsPlayer.userId, isRosterPlayerPaused(optionsPlayer));
            },
            onSkipped: ({ skipNextMatchAt, queuedMatchAffected, queuedMatch }) => {
              setPauseError("");
              if (queuedMatchAffected) setQueuedMatchOverlay(null);
              resource.update(current => ({
                ...(queuedMatchAffected ? applyQueuedMatch(current, queuedMatch ?? null) : current),
                players: current.players.map(p => p.userId === optionsPlayer.userId
                  ? { ...p, skipNextMatchAt } : p),
              }), { urgent: true });
              const name = optionsPlayer.user.name;
              setPlayerNotice(optionsPlayer.skipNextMatchAt ? `Skip cancelled for ${name}.`
                : skipNextMatchAt ? `${name} will skip one turn.` : `${name} skipped the queued match.`);
            },
          }}
        />}
      </AnimatePresence>
      {s && <LivePlayerManagement
        initialScreen={playerManagement?.screen}
        playerStatus={playerStatus}
        onPlayerOptions={openOptions}
        code={code}
        session={s}
        open={!!playerManagement && canManageRoster && !ended}
        onClose={() => setPlayerManagement(null)}
        onChanged={refresh}
        manageableClubIds={manageableClubIds}
      />}
    </div>
  );
}
