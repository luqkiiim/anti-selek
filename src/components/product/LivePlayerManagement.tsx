"use client";
import { useIsPresent } from "motion/react";

import { DisclosureSummary } from "./DisclosureSummary";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  DotsThreeVertical,
  MagnifyingGlass,
  Plus,
  Pause,
  Play,
  SkipForward,
  GearSix,
  PencilSimple,
  Trash,
  UserPlus,
} from "@phosphor-icons/react";
import {
  PlayerGender,
  SessionCollabFormat,
  SessionMode,
  SessionPool,
  MixedSide,
} from "@/types/enums";
import {
  getMixedSideOverrideOptionForGender,
  normalizeMixedSideOverrideForGender,
} from "@/lib/mixedSide";
import type { Player, SessionData } from "@/components/session/sessionTypes";
import { api, useAction } from "./api";
import { adminApi, AdminSaveOutcomeUnknownError } from "@/lib/adminClient";
import { normalizeNameLookupKey } from "@/lib/quickAccess";
import { PlayerSearchEmpty } from "./PlayerSearchEmpty";
import { NewSessionPlayerForm } from "./NewSessionPlayerForm";
import { MixedPairingControl } from "./MixedPairingControl";
import { Avatar, ErrorText, Sheet } from "./Primitives";
import "./live-player-management.css";

interface SessionRosterMember {
  id: string;
  name: string;
  avatarUrl?: string | null;
  preferredPool: SessionPool;
  gender: PlayerGender;
  profileClubId?: string | null;
  representingClubId?: string | null;
  representingClubName?: string | null;
  elo: number;
}

type ListScreen = "players" | "roster";
type PlayerOptionsScreen = "preferences" | "rename" | "remove";

export interface LivePlayerManagementProps {
  code: string;
  session: SessionData;
  open: boolean;
  onClose: () => void;
  onChanged: () => Promise<unknown> | unknown;
  manageableClubIds?: string[];
  initialScreen?: ListScreen;
  onPlayerOptions?: (player: Player) => void;
  playerStatus?: (player: Player) => string;
}

function messageFor(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function fieldClass() {
  return "pm-field";
}

function mixedSideSummary(player: Player) {
  const side = normalizeMixedSideOverrideForGender(
    player.gender,
    player.mixedSideOverride,
    player.partnerPreference,
  );
  return side ? ` · ${side === MixedSide.UPPER ? "Higher level" : "Lower level"}` : "";
}

function getManagedClubs(session: SessionData, manageableClubIds?: string[]) {
  return (session.clubs?.length ? session.clubs : session.clubId ? [{ id: session.clubId, name: "This club", status: "ACCEPTED", role: "HOST" }] : []).filter(club => club.status === "ACCEPTED" && (!manageableClubIds || manageableClubIds.includes(club.id)));
}

export function LivePlayerManagement({
  code,
  session,
  open,
  onClose,
  onChanged,
  manageableClubIds,
  initialScreen = "players",
  onPlayerOptions,
  playerStatus,
}: LivePlayerManagementProps) {
  const [listScreen, setListScreen] = useState<ListScreen>("players");
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [roster, setRoster] = useState<SessionRosterMember[]>([]);
  const [poolByRosterEntry, setPoolByRosterEntry] = useState<Record<string, SessionPool>>({});
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rosterError, setRosterError] = useState("");
  const [addingGuest, setAddingGuest] = useState(false);
  const [newPlayerName, setNewPlayerName] = useState("");
  const [savingPlayer, setSavingPlayer] = useState(false);

  const canManage = Boolean(!session.viewerIsQuickAccess && (manageableClubIds ? manageableClubIds.length > 0 : session.viewerCanManage));
  const ownPlayer = (player: Player) => !manageableClubIds || manageableClubIds.includes(player.representingClubId ?? player.profileClubId ?? session.clubId ?? "");
  const managedClubs = getManagedClubs(session, manageableClubIds);
  const isMixicano = session.mode === SessionMode.MIXICANO;
  const isInterclub = session.collabFormat === SessionCollabFormat.INTERCLUB;
  const hasAcceptedCollabRoster = new Set(
    (session.clubs ?? [])
      .filter((club) => club.status === "ACCEPTED")
      .map((club) => club.id),
  ).size > 1;
  const selectedPlayer = session.players.find((player) => player.userId === selectedPlayerId) ?? null;
  const alreadyInSession = useMemo(
    () => new Set(session.players.map((player) => player.userId)),
    [session.players],
  );
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const visiblePlayers = useMemo(
    () => session.players
      .slice()
      .sort((left, right) => left.user.name.localeCompare(right.user.name))
      .filter((player) => player.user.name.toLocaleLowerCase().includes(normalizedSearch)),
    [normalizedSearch, session.players],
  );
  const pausedCount = session.players.filter((player) => player.isPaused).length;
  const visibleRoster = useMemo(
    () => roster.filter((member) =>
      !alreadyInSession.has(member.id) &&
      `${member.name} ${member.representingClubName ?? ""}`.toLocaleLowerCase().includes(normalizedSearch),
    ),
    [alreadyInSession, normalizedSearch, roster],
  );

  useEffect(() => {
    if (open) {
      setListScreen(initialScreen);
      if (initialScreen === "roster") void openRoster();
      setSelectedPlayerId(null);
      setSearch("");
      setError("");
      setRosterError("");
      setAddingGuest(false);
    }
    // Opening starts a new picker; polling must not reset an in-progress selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, open, initialScreen]);

  async function runAction(
    operation: () => Promise<unknown>,
    afterChange?: () => void,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await operation();
      await onChanged();
      afterChange?.();
    } catch (caught) {
      setError(messageFor(caught, "Unable to save this change."));
    } finally {
      setBusy(false);
    }
  }

  async function openRoster(searchValue = ""): Promise<SessionRosterMember[] | null> {
    setListScreen("roster");
    setSearch(searchValue);
    setRosterError("");
    setError("");
    setLoadingRoster(true);
    try {
      const rosterUrl = hasAcceptedCollabRoster
        ? `/api/sessions/${code}/roster`
        : session.clubId
          ? `/api/clubs/${session.clubId}/members`
          : null;
      if (!rosterUrl) throw new Error("This session has no club roster to add from.");
      const response = await api<unknown>(rosterUrl);
      if (!Array.isArray(response)) {
        throw new Error("Club member roster returned an invalid response.");
      }
      const members = (response as SessionRosterMember[]).filter(member => !manageableClubIds || manageableClubIds.includes(member.profileClubId ?? member.representingClubId ?? session.clubId ?? ""));
      setRoster(members);
      setPoolByRosterEntry((current) => {
        const next = { ...current };
        for (const member of members) {
          const key = rosterEntryKey(member);
          next[key] ??= member.preferredPool;
        }
        return next;
      });
      return members;
    } catch (caught) {
      setRosterError(messageFor(caught, "Unable to load club members."));
      setRoster([]);
      return null;
    } finally {
      setLoadingRoster(false);
    }
  }

  function openPlayerForm(prefill = "") {
    setNewPlayerName(prefill);
    setError("");
    setAddingGuest(true);
  }

  function rosterEntryKey(member: SessionRosterMember) {
    return `${member.id}:${member.representingClubId ?? ""}`;
  }

  async function admitMember(member: SessionRosterMember, selectedClubId?: string) {
    const pool = poolByRosterEntry[rosterEntryKey(member)] ?? member.preferredPool;
    const profileClubId = selectedClubId ?? member.profileClubId ?? member.representingClubId ?? session.clubId;
    if (!profileClubId) throw new Error("Choose a club profile for this player.");
    const latest = await adminApi<SessionData>(`/api/sessions/${code}`);
    if (latest.status === "COMPLETED") throw new Error("This session has finished. The player is still saved to the club.");
    if (latest.players.some(player => player.userId === member.id && player.profileClubId === profileClubId)) return;
    const result = await adminApi<{ players?: Array<{ playerId?: string; userId?: string; profileClubId?: string | null }> }>(`/api/sessions/${code}/join`, "POST", {
      playerId: member.id, profileClubId, pool: session.poolsEnabled ? pool : SessionPool.A,
      ...(isInterclub ? { representingClubId: profileClubId } : {}),
    });
    if (!result.players?.some(player => (player.playerId ?? player.userId) === member.id && player.profileClubId === profileClubId)) {
      throw new Error(`${member.name} wasn’t added. Try again.`);
    }
  }
  function addMember(member: SessionRosterMember) {
    return runAction(() => admitMember(member), () => { setSearch(""); setListScreen("players"); });
  }

  const title = listScreen === "players" ? "Players" : "Add players";
  if (!open) return null;
  const sessionMatches = normalizedSearch ? visiblePlayers : [];
  const exactSessionMatch = sessionMatches.some(player => player.user.name.trim().toLocaleLowerCase() === normalizedSearch);
  const rosterEmpty = !loadingRoster && !rosterError && !visibleRoster.length && !sessionMatches.length;
  const showNamedAdd = canManage && !addingGuest && rosterEmpty && normalizedSearch.length >= 2;

  return (
    <Sheet title={title} onClose={onClose} open={open} busy={busy || savingPlayer} fitVisualViewport>
      <div className="live-player-management">
        {listScreen === "roster" && !addingGuest ? (
          <button
            type="button"
            className="pm-back"
            disabled={busy}
            onClick={() => {
              setError("");
              setSearch("");
              setListScreen("players");
            }}
          >
            <ArrowLeft size={18} aria-hidden="true" />
            Players
          </button>
        ) : null}

        <ErrorText error={error} />

        {listScreen === "players" ? (
          <>
            <div className="pm-summary">
              <strong>{session.players.length} player{session.players.length === 1 ? "" : "s"}</strong>
              {pausedCount > 0 ? <span>{pausedCount} taking a break</span> : null}
            </div>
            {canManage && session.clubId ? (
              <button type="button" className="pm-primary" onClick={() => void openRoster()} disabled={busy}>
                <UserPlus size={19} aria-hidden="true" />
                Add players
              </button>
            ) : null}
            {session.players.length > 5 ? (
              <label className="pm-search">
                <MagnifyingGlass size={18} aria-hidden="true" />
                <span className="sr-only">Search session players</span>
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Find a player"
                  aria-label="Search session players"
                />
              </label>
            ) : null}
            {visiblePlayers.length ? (
              <div className="pm-player-list">
                {visiblePlayers.map((player) => (
                  <article className="pm-player-card" key={player.userId}>
                    <div className="pm-player-heading">
                      <Avatar name={player.user.name} url={player.user.avatarUrl} />
                      <div className="pm-player-copy">
                        <strong>{player.user.name}</strong>
                        <small>
                          {player.isPaused ? "Paused · " : ""}Rating {player.user.elo}
                          {player.isGuest ? " · Guest" : ""}
                          {session.poolsEnabled ? ` · ${player.pool === SessionPool.A ? session.poolAName || "Competitive" : session.poolBName || "Social"}` : ""}
                          {mixedSideSummary(player)}
                        </small>
                        {player.skipNextMatchAt ? <small className="pm-skip-state">Skipping next</small> : null}
                      </div>
                      {canManage && ownPlayer(player) ? (
                        <button
                          type="button"
                          className="pm-icon-action"
                          aria-label={`Options for ${player.user.name}`}
                          disabled={busy}
                          onClick={() => onPlayerOptions ? onPlayerOptions(player) : setSelectedPlayerId(player.userId)}
                        >
                          <DotsThreeVertical size={20} weight="bold" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              normalizedSearch ? (
                <PlayerSearchEmpty name={search.trim()} disabled={busy} onAdd={canManage && normalizedSearch.length >= 2 ? () => {
                  const prefill = search.trim();
                  void openRoster(prefill).then(members => {
                    if (members && !members.some(member => member.name.trim().toLocaleLowerCase() === normalizedSearch)) {
                      openPlayerForm(prefill);
                    }
                  });
                } : undefined} />
              ) : <p className="pm-empty">No players yet</p>
            )}
          </>
        ) : null}

        {listScreen === "roster" ? (
          <>
            <div className="pm-roster-picker" hidden={addingGuest}>
            <label className="pm-search">
              <MagnifyingGlass size={18} aria-hidden="true" />
              <span className="sr-only">Search club members</span>
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Find a club member"
                aria-label="Search club members"
              />
            </label>
            {rosterError ? <ErrorText error={rosterError} /> : null}
            {loadingRoster ? <p className="pm-empty" role="status">Loading club members…</p> : null}
            {rosterEmpty && (normalizedSearch
              ? <PlayerSearchEmpty name={search.trim()} disabled={busy} onAdd={showNamedAdd ? () => openPlayerForm(search.trim()) : undefined} />
              : <p className="pm-empty">Everyone in this roster is already here.</p>
            )}
            <div className="pm-player-list">
              {visibleRoster.map((member) => {
                const key = rosterEntryKey(member);
                return (
                  <article className="pm-player-card" key={key}>
                    <div className="pm-player-heading">
                      <Avatar name={member.name} url={member.avatarUrl} />
                      <div className="pm-player-copy">
                        <strong>{member.name}</strong>
                        <small>{member.representingClubName ? `${member.representingClubName} · ` : ""}Rating {member.elo}</small>
                      </div>
                      <button type="button" className="pm-secondary" disabled={busy} onClick={() => void addMember(member)}>
                        Add to session
                      </button>
                    </div>
                    {session.poolsEnabled ? (
                      <label className="pm-pool-choice">
                        <span className="sr-only">Group for {member.name}</span>
                        <select
                          value={poolByRosterEntry[key] ?? member.preferredPool}
                          onChange={(event) => setPoolByRosterEntry((current) => ({
                            ...current,
                            [key]: event.target.value as SessionPool,
                          }))}
                          disabled={busy}
                        >
                          <option value={SessionPool.A}>{session.poolAName || "Competitive"}</option>
                          <option value={SessionPool.B}>{session.poolBName || "Social"}</option>
                        </select>
                      </label>
                    ) : null}
                  </article>
                );
              })}
              {sessionMatches.map(player => (
                <article className="pm-player-card" key={player.userId}>
                  <div className="pm-player-heading">
                    <Avatar name={player.user.name} url={player.user.avatarUrl} />
                    <div className="pm-player-copy">
                      <strong>{player.user.name}</strong>
                      <small>Already in session{playerStatus && ` · ${playerStatus(player)}`}</small>
                    </div>
                  </div>
                </article>
              ))}
            </div>
            </div>
            {canManage && (addingGuest ? <NewSessionPlayerForm
              clubs={managedClubs.map(club => ({ ...club, canSave: !!session.viewerAdminClubIds?.includes(club.id) }))}
              mode="live" initialName={newPlayerName} mixed={isMixicano}
              onBusyChange={setSavingPlayer} onCancel={() => setAddingGuest(false)}
              onSaved={async (member, clubId) => {
                await admitMember(member, clubId);
                await onChanged();
                setAddingGuest(false); setSearch(""); setListScreen("players");
              }}
              onGuest={async guest => {
                if (session.players.some(player => normalizeNameLookupKey(player.user.name) === normalizeNameLookupKey(guest.name))) throw new Error("That player is already in the session.");
                await adminApi(`/api/sessions/${code}/guests`, "POST", { ...guest, pool: SessionPool.A });
                try { await onChanged(); } catch { throw new AdminSaveOutcomeUnknownError(); }
                setAddingGuest(false); setSearch(""); setListScreen("players");
              }}
              onCheckGuest={async (name, clubId) => {
                const latest = await adminApi<SessionData>(`/api/sessions/${code}`);
                const found = latest.players.some(player => player.isGuest && normalizeNameLookupKey(player.user.name) === normalizeNameLookupKey(name) && (player.representingClubId ?? latest.clubId ?? "") === clubId);
                if (found) { await onChanged(); setAddingGuest(false); setSearch(""); setListScreen("players"); }
                return found;
              }}
            /> : !showNamedAdd && !exactSessionMatch && <button type="button" className="secondary full" disabled={busy || loadingRoster || !!rosterError} onClick={() => openPlayerForm(search.trim())}><Plus size={18} />Add new player</button>)}

          </>
        ) : null}

      </div>
      {selectedPlayer && canManage && ownPlayer(selectedPlayer) && (
        <PlayerOptions key={selectedPlayer.userId} code={code} session={session}
          player={selectedPlayer} canManage manageableClubIds={manageableClubIds}
          onChanged={onChanged} onClose={() => setSelectedPlayerId(null)} />
      )}
    </Sheet>
  );
}

type SkipResult = {
  skipNextMatchAt: string | null;
  queuedMatchAffected?: boolean;
  queuedMatch?: SessionData["queuedMatch"];
};

export function PlayerOptions({
  code, session, player: selectedPlayer, canManage, manageableClubIds,
  onChanged, onClose, availability,
}: Pick<LivePlayerManagementProps, "code" | "session" | "onChanged" | "onClose" | "manageableClubIds"> & {
  player: Player;
  canManage: boolean;
  availability?: {
    status: string;
    playing: boolean;
    hasPlayed: boolean;
    onPause: () => void;
    onSkipped: (result: SkipResult) => void;
  };
}) {
  const present = useIsPresent();
  const [optionsScreen, setOptionsScreen] = useState<PlayerOptionsScreen>("preferences");
  const [rename, setRename] = useState(selectedPlayer.user.name);
  const { busy, error, setError, run } = useAction(async () => { await onChanged(); });
  const isMixicano = session.mode === SessionMode.MIXICANO;
  const isInterclub = session.collabFormat === SessionCollabFormat.INTERCLUB;
  const selectedPlayerMixedSideOption = getMixedSideOverrideOptionForGender(selectedPlayer.gender);
  const selectedPlayerMixedSideOverride = normalizeMixedSideOverrideForGender(
    selectedPlayer.gender, selectedPlayer.mixedSideOverride, selectedPlayer.partnerPreference,
  );

  const endpoint = `/api/sessions/${code}/players/${encodeURIComponent(selectedPlayer.userId)}`;
  const skipping = !!selectedPlayer.skipNextMatchAt;
  const paused = selectedPlayer.isPaused;
  const pauseLabel = availability?.playing
    ? paused ? "Cancel break" : "Pause after game"
    : paused ? "Resume" : "Pause";
  const optionsTitle = optionsScreen === "preferences" ? selectedPlayer.user.name
    : optionsScreen === "rename" ? "Rename guest" : "Remove player";

  function back() {
    setError("");
    if (optionsScreen === "preferences") onClose();
    else setOptionsScreen("preferences");
  }

  function updatePreference(patch: Record<string, unknown>) {
    return run(() => api(endpoint + "/preferences", "PATCH", patch));
  }

  function saveRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = rename.trim();
    if (name.length < 2) return setError("Guest name must be at least 2 characters.");
    void run(() => api(endpoint, "PATCH", { name }), back);
  }

  function removePlayer() {
    return run(() => api(endpoint, "DELETE"), onClose);
  }

  function toggleSkipNext() {
    void run(async () => {
      const result = await api<SkipResult>(
        endpoint + "/skip-next", "PATCH", { skipNextMatch: !skipping },
      );
      availability?.onSkipped(result);
    }, availability ? onClose : undefined, { backgroundRefresh: !!availability });
  }

  return (
    <Sheet open={present} propagateExit title={optionsTitle} onClose={onClose} busy={busy}>
      <div className="pm-player-options">
        {(!availability || optionsScreen !== "preferences") && (
          <button type="button" className="pm-back" onClick={back}>
            <ArrowLeft size={18} aria-hidden="true" />
            {optionsScreen === "preferences" ? "Players" : "Player actions"}
          </button>
        )}
        <ErrorText error={error} />
        {optionsScreen === "preferences" && <>
          {availability && <small className="pm-current-status">{availability.status}</small>}
          <div className="court-action-list">
            {(!paused || skipping) && (
              <button type="button" className="court-action-row" onClick={toggleSkipNext}>
                <SkipForward size={19} />{skipping ? "Cancel skip" : "Skip next match"}
              </button>
            )}
            {availability && (
              <button type="button" className="court-action-row" onClick={availability.onPause}>
                {paused ? <Play size={19} /> : <Pause size={19} />}{pauseLabel}
              </button>
            )}
            {canManage && (isMixicano || session.poolsEnabled || isInterclub) && (
              <details className="pm-preferences" open={!availability}>
                <DisclosureSummary><GearSix size={19} />Player settings</DisclosureSummary>
                <div>
                  {isMixicano && selectedPlayer.isGuest ? (
                    <label className="pm-label">
                      <span>Gender</span>
                      <select
                        className={fieldClass()}
                        value={selectedPlayer.gender}
                        disabled={busy}
                        onChange={(event) => void updatePreference({
                          gender: event.target.value as PlayerGender,
                          mixedSideOverride: null,
                        })}
                      >
                        <option value={PlayerGender.MALE}>Male</option>
                        <option value={PlayerGender.FEMALE}>Female</option>
                      </select>
                    </label>
                  ) : null}
                  {isMixicano && selectedPlayerMixedSideOption ? <MixedPairingControl
                    gender={selectedPlayer.gender} value={selectedPlayerMixedSideOverride} disabled={busy}
                    onChange={mixedSideOverride => void updatePreference({ mixedSideOverride })}
                  /> : null}
                  {session.poolsEnabled ? (
                    <label className="pm-label">
                      <span>Game group</span>
                      <select
                        className={fieldClass()}
                        value={selectedPlayer.pool}
                        disabled={busy}
                        onChange={(event) => void updatePreference({
                          pool: event.target.value as SessionPool,
                        })}
                      >
                        <option value={SessionPool.A}>{session.poolAName || "Competitive"}</option>
                        <option value={SessionPool.B}>{session.poolBName || "Social"}</option>
                      </select>
                      {selectedPlayer.pendingPool ? (
                        <small>Group changes after the current match.</small>
                      ) : null}
                    </label>
                  ) : null}
                  {isInterclub ? (
                    <label className="pm-label">
                      <span>Represents</span>
                      <select
                        className={fieldClass()}
                        value={selectedPlayer.representingClubId ?? ""}
                        disabled={busy}
                        onChange={(event) => void updatePreference({
                          representingClubId: event.target.value || null,
                        })}
                      >
                        <option value="">Unassigned</option>
                        {getManagedClubs(session, manageableClubIds).map((club) => (
                          <option value={club.id} key={club.id}>{club.name}</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
              </details>
            )}
            {canManage && selectedPlayer.isGuest && (
              <button type="button" className="court-action-row" onClick={() => {
                setRename(selectedPlayer.user.name);
                setOptionsScreen("rename");
              }}><PencilSimple size={19} />Rename guest</button>
            )}
            {canManage && !availability?.playing && !availability?.hasPlayed && (
              <button type="button" className="court-action-row danger" onClick={() => setOptionsScreen("remove")}>
                <Trash size={19} />Remove from session
              </button>
            )}
          </div>
        </>}
        {optionsScreen === "rename" ? (
          <form className="pm-form" onSubmit={saveRename}>
            <label className="pm-label">
              <span>Guest name</span>
              <input className={fieldClass()} value={rename} onChange={(event) => setRename(event.target.value)} maxLength={80} autoFocus />
            </label>
            <button type="submit" className="pm-primary" disabled={busy || rename.trim().length < 2}>
              {busy ? "Saving…" : "Save name"}
            </button>
          </form>
        ) : null}

        {optionsScreen === "remove" ? (
          <div className="pm-remove-confirm">
            <p>Remove <strong>{selectedPlayer.user.name}</strong> from this session?</p>
            <p className="pm-hint">Players with match history or a current match cannot be removed.</p>
            <button type="button" className="pm-danger" disabled={busy} onClick={() => void removePlayer()}>
              {busy ? "Removing…" : "Remove player"}
            </button>
            <button type="button" className="pm-secondary pm-full" disabled={busy} onClick={() => back()}>
              Keep player
            </button>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

export default LivePlayerManagement;
