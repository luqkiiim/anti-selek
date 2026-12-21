"use client";

import { DisclosureSummary } from "./DisclosureSummary";
import { useEffect, useId, useRef, useState } from "react";
import { CaretLeft, CheckCircle, Eye, EyeSlash } from "@phosphor-icons/react";
import { parseClubInviteInput } from "@/lib/clubInvite";
import { Avatar, ErrorText, Sheet } from "./Primitives";
import { api, ApiError } from "./api";
import { formatProfileDate } from "./profileDate";
import type { AdmissionCandidate, AdmissionDiscovery, AdmissionKind, AdmissionRequest, AdmissionRequestSummary } from "./admissionTypes";
import "./admission.css";

type ClubResult = { id: string; name: string; avatarUrl: string | null; isPasswordProtected: boolean };

type PlayerSearch = {
  url: string;
  players: AdmissionCandidate[];
  error?: string;
  dismissed?: boolean;
};

function playerMeta(player: AdmissionCandidate) {
  const matches = player.matchesPlayed ?? 0;
  return `${player.elo ?? "—"} rating · ${matches} ${matches === 1 ? "match" : "matches"}`;
}

export function JoinClubAdmission({ open, initialValue, accountName, accountGender, accountReady = true, onCompleteAccountDetails, onClose, onOpenClub }: {
  open: boolean;
  initialValue: string;
  accountName: string;
  accountGender: string;
  accountReady?: boolean;
  onCompleteAccountDetails?: () => void;
  onClose: () => void;
  onOpenClub: (clubId: string, identity?: { id: string; name: string; avatarUrl?: string | null }) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [clubQuery, setClubQuery] = useState("");
  const [clubResults, setClubResults] = useState<ClubResult[]>([]);
  const [clubSearching, setClubSearching] = useState(false);
  const [clubSearchError, setClubSearchError] = useState("");
  const searchVersion = useRef(0);
  const [discovery, setDiscovery] = useState<AdmissionDiscovery | null>(null);
  const [latestRequest, setLatestRequest] = useState<AdmissionRequestSummary | null>(null);
  const [mode, setMode] = useState<"start" | "existing" | "new">("start");
  const [query, setQuery] = useState("");
  const [selectedPlayer, setSelectedPlayer] = useState<AdmissionCandidate | null>(null);
  const [profileIncomplete, setProfileIncomplete] = useState(false);
  const [search, setSearch] = useState<PlayerSearch | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestVersion = useRef(0);
  const initialClubLoaded = useRef("");
  const submissionLock = useRef(false);
  const retry = useRef<{ signature: string; key: string } | null>(null);

  async function loadClub(clubId: string) {
    const version = ++requestVersion.current;
    setBusy(true);
    setError("");
    try {
      const result = await api<AdmissionDiscovery>(`/api/clubs/join-requests?${new URLSearchParams({ clubId })}`);
      if (requestVersion.current !== version) return;
      setDiscovery(result);
      setLatestRequest(result.requests[0] ?? null);
      setMode("start");
      setSelectedPlayer(null);
      setQuery("");
      setValue(clubId);
    } catch (reason) {
      if (requestVersion.current === version) setError(reason instanceof Error ? reason.message : "Unable to find this club");
    } finally {
      if (requestVersion.current === version) setBusy(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const clubId = parseClubInviteInput(initialValue);
    if (clubId && initialClubLoaded.current !== clubId) {
      initialClubLoaded.current = clubId;
      void Promise.resolve().then(() => loadClub(clubId));
    }
    return () => { requestVersion.current += 1; };
    // Account completion hides this sheet without discarding its selected club or profile.
  }, [open, initialValue]);

  useEffect(() => {
    const version = ++searchVersion.current;
    const controller = new AbortController();
    const q = clubQuery.trim();
    setClubResults([]);
    setClubSearchError("");
    if (!open || discovery || q.length < 2) { setClubSearching(false); return () => controller.abort(); }
    setClubSearching(true);
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/clubs/search?${new URLSearchParams({ q })}`, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || "Unable to search clubs");
        if (version === searchVersion.current && !controller.signal.aborted) setClubResults(data.clubs);
      } catch (reason) {
        if (version === searchVersion.current && !controller.signal.aborted) setClubSearchError(reason instanceof Error ? reason.message : "Unable to search clubs");
      } finally {
        if (version === searchVersion.current && !controller.signal.aborted) setClubSearching(false);
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [clubQuery, open, discovery]);

  const accountDetailsComplete = !!accountName.trim() && ["MALE", "FEMALE"].includes(accountGender);
  useEffect(() => { if (accountReady && accountDetailsComplete) setProfileIncomplete(false); }, [accountReady, accountName, accountGender, accountDetailsComplete]);
  const needsDetails = accountReady && (!accountDetailsComplete || profileIncomplete);
  const clubId = discovery?.club.id;
  const searchName = mode === "new" ? accountName.trim().slice(0, 64) : query.trim();
  const searchEnabled = open && clubId && !discovery.requiresJoinCode && !discovery.identityReviewRequired &&
    (mode === "existing" ? !selectedPlayer : mode === "new" && accountReady && !needsDetails);
  const searchUrl = searchEnabled && searchName
    ? `/api/clubs/join-requests?${new URLSearchParams({ clubId, q: searchName })}`
    : null;
  // Only results for the current club and input can be selected, even during the debounce.
  const matches = search?.url === searchUrl ? search : null;
  const searching = !!searchUrl && !matches;

  useEffect(() => {
    setSearch(null);
    if (!searchUrl) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await api<AdmissionDiscovery>(searchUrl, "GET", undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (result.requiresJoinCode || result.identityReviewRequired || !result.club.allowJoinRequests ||
            result.requests[0]?.status === "PENDING" || result.requests[0]?.status === "APPROVED") {
          setDiscovery(result);
          setLatestRequest(result.requests[0] ?? null);
          setMode("start");
          return;
        }
        setSearch({ url: searchUrl, players: result.players });
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && (reason.code === "JOIN_CODE_REQUIRED" || reason.code === "PASSWORD_REQUIRED")) {
          setDiscovery(current => current ? { ...current, requiresJoinCode: true, players: [] } : current);
          setMode("start");
          return;
        }
        setSearch({ url: searchUrl, players: [], error: reason instanceof Error ? reason.message : "Unable to search players" });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [searchUrl]);

  async function verifyEntry(entered: string) {
    if (!discovery) return;
    const clubId = discovery.club.id;
    const version = ++requestVersion.current;
    setBusy(true);
    setError("");
    try {
      await api("/api/clubs/join-entry", "POST", { clubId, password: entered });
      if (requestVersion.current === version) await loadClub(clubId);
    } catch (reason) {
      if (requestVersion.current !== version) return;
      setError(reason instanceof Error ? reason.message : "Unable to verify the club join code");
    } finally { setBusy(false); }
  }

  const currentPending = latestRequest
    ? latestRequest.status === "PENDING" ? latestRequest : null
    : discovery?.requests.find(request => request.status === "PENDING") ?? null;
  const mostRecentRequest = latestRequest ?? discovery?.requests[0] ?? null;
  const hasActiveAccess = discovery?.access?.status === "ACTIVE";
  const isMember = hasActiveAccess && !!discovery?.membership && !discovery?.identityReviewRequired;

  async function submit(kind: AdmissionKind, requestedPlayerId?: string) {
    if (!discovery || !showFooter || searching || submissionLock.current) return;
    if (!accountReady || !accountName.trim() || !["MALE", "FEMALE"].includes(accountGender) || profileIncomplete) return;
    submissionLock.current = true;
    setBusy(true);
    setError("");
    try {
      const body = { clubId: discovery.club.id, kind, ...(requestedPlayerId ? { requestedPlayerId } : {}), note: note.trim() || undefined };
      const signature = JSON.stringify(body);
      if (retry.current?.signature !== signature) retry.current = { signature, key: crypto.randomUUID() };
      const result = await api<AdmissionRequest | { status: "MEMBER"; clubId: string }>("/api/clubs/join-requests", "POST", { ...body, idempotencyKey: retry.current.key });
      retry.current = null;
      if (result.status === "MEMBER") {
        onOpenClub(result.clubId, discovery.club);
        return;
      }
      setLatestRequest(result);
      setSelectedPlayer(null);
      setQuery("");
      setMode("start");
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === "ACCOUNT_PROFILE_INCOMPLETE") setProfileIncomplete(true);
      if (reason instanceof ApiError && (reason.code === "JOIN_CODE_REQUIRED")) {
        setSelectedPlayer(null);
        setMode("start");
        setDiscovery(current => current ? { ...current, requiresJoinCode: true, players: [] } : current);
        await loadClub(discovery.club.id);
      }
      setError(reason instanceof Error ? reason.message : "Unable to send your request");
    } finally {
      submissionLock.current = false;
      setBusy(false);
    }
  }

  async function cancel(request: AdmissionRequestSummary) {
    if (!discovery) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<AdmissionRequest>(`/api/clubs/${discovery.club.id}/join-requests/${request.id}`, "PATCH", { action: "CANCEL", revision: request.revision });
      setLatestRequest(result);
      setNote("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to cancel your request");
    } finally {
      setBusy(false);
    }
  }

  const reviewMatches = mode === "new" && matches && !matches.dismissed && matches.players.length > 0;
  const players = matches?.players ?? discovery?.players ?? [];
  const needsRequest = !!discovery && !isMember && !currentPending && !discovery.identityReviewRequired &&
    mostRecentRequest?.status !== "APPROVED";
  const canRequest = needsRequest && discovery.club.allowJoinRequests;
  const showCode = canRequest && discovery.requiresJoinCode;
  const showFooter = canRequest && !showCode && (mode === "new" ? !reviewMatches : mode === "existing" && !!selectedPlayer);
  const footer = showFooter ? <div className="admission-action-footer">
    <ErrorText error={error} />
    {needsDetails
      ? <button type="button" className="primary" disabled={busy} onClick={onCompleteAccountDetails}>Complete account details</button>
      : <button type="button" className="primary" disabled={busy || !accountReady || searching}
          onClick={() => selectedPlayer ? void submit("EXISTING_PLAYER", selectedPlayer.id) : void submit("NEW_PLAYER")}>
          {busy ? "Sending…" : "Send request"}
        </button>}
  </div> : undefined;

  const codeForm = <ClubCodeForm busy={busy} error={error} onEdit={() => setError("")} onSubmit={verifyEntry} />;

  return <Sheet open={open} title="Join a club" busy={busy} fitVisualViewport footer={footer} onClose={() => { requestVersion.current += 1; onClose(); }}>
    {!showFooter && !showCode && !currentPending && <ErrorText error={error} />}
    {!discovery ? <>
      <div className="admission-club-search">
        <label className="field-label">Search clubs by name<input value={clubQuery} maxLength={64} onChange={event => setClubQuery(event.target.value)} placeholder="Enter at least 2 characters" autoComplete="off" /></label>
        <ErrorText error={clubSearchError} />
        {clubSearching && <p role="status">Searching clubs…</p>}
        {!clubSearching && clubQuery.trim().length >= 2 && !clubResults.length && !clubSearchError && <p className="admission-empty">No clubs found.</p>}
        {!!clubResults.length && <div className="admission-club-results">{clubResults.map(club => <button type="button" className="admission-club-result" key={club.id} disabled={busy} onClick={() => void loadClub(club.id)}><Avatar name={club.name} url={club.avatarUrl} /><span><strong>{club.name}</strong><small>{club.isPasswordProtected ? "Club join code required" : "Admin approval required"}</small></span></button>)}</div>}
      </div>
      <details className="admission-invite">
        <DisclosureSummary>Have an invite link or club ID?</DisclosureSummary>
        <form className="admission-form" onSubmit={event => {
          event.preventDefault();
          const id = parseClubInviteInput(value);
          if (!id) { setError("Enter a valid invite link or club ID."); return; }
          void loadClub(id);
        }}>
          <input aria-label="Invite link or club ID" value={value} onChange={event => { setValue(event.target.value); setError(""); }}
            placeholder="Paste link or enter ID" autoComplete="off" />
          <button className="primary" disabled={busy || !value.trim()}>{busy ? "Finding club…" : "Find club"}</button>
        </form>
      </details>
    </> : <>
      <div className="admission-club-heading"><Avatar name={discovery.club.name} url={discovery.club.avatarUrl} /><h3>{discovery.club.name}</h3></div>
      {isMember ? <div className="admission-status is-approved" role="status"><strong>You’re already a member.</strong><button className="primary" type="button" onClick={() => onOpenClub(discovery.club.id, discovery.club)}>Open club</button></div>
        : currentPending ? <PendingRequest key={currentPending.id} request={currentPending} busy={busy} error={error}
            onRefresh={() => void loadClub(discovery.club.id)} onCancel={() => void cancel(currentPending)}
            codeForm={discovery.requiresJoinCode ? codeForm : null} />
        : discovery.identityReviewRequired ? <div className="admission-status" role="status"><strong>Ask an admin to restore your Player profile.</strong><span>Your existing profile needs an admin review before you can join or open this club.</span></div>
        : mostRecentRequest?.status === "REJECTED" && !hasActiveAccess && mode === "start" ? <div className="admission-status is-rejected" role="status"><strong>Request declined</strong>{mostRecentRequest.playerNote && <p className="admission-player-note">{mostRecentRequest.playerNote}</p>}</div>
        : mostRecentRequest?.status === "APPROVED" ? <div className="admission-status" role="status"><strong>Your request was approved.</strong><span>Ask an admin if your club access has changed.</span><button className="primary" type="button" onClick={() => onOpenClub(discovery.club.id, discovery.club)}>Open club</button></div>
        : null}

      {needsRequest && !discovery.club.allowJoinRequests && <div className="admission-status"><strong>Requests are closed.</strong></div>}
      {canRequest && hasActiveAccess && mode === "start" && <div className="admission-status is-approved" role="status"><strong>Your account already has club access.</strong></div>}

      {canRequest && (showCode ? codeForm : mode === "start" ? <>
        <h3 className="admission-question">Have you played with this club before?</h3>
        <div className="admission-choices">
          <button type="button" className="admission-choice" onClick={() => setMode("existing")}><strong>Yes, find my profile</strong></button>
          <button type="button" className="admission-choice" onClick={() => setMode("new")}><strong>I’m new to this club</strong></button>
        </div>
      </> : <>
        <div className="admission-navigation">
          <button type="button" className="secondary admission-back" onClick={() => {
            setMode("start"); setSelectedPlayer(null); setQuery(""); setError("");
          }}><CaretLeft size={18} aria-hidden="true" />Back</button>
          {selectedPlayer && <button type="button" className="text-button" onClick={() => {
            setSelectedPlayer(null); setError("");
          }}>Change player</button>}
        </div>
        {selectedPlayer ? <div className="admission-player-choice selected" role="status" aria-label="Selected player">
          <PlayerDetails player={selectedPlayer} />
          <CheckCircle size={26} weight="fill" aria-hidden="true" />
        </div> : mode === "existing" ? <>
          <label className="field-label admission-search">Search by name
            <input type="search" value={query} maxLength={64} autoComplete="off"
              onChange={event => setQuery(event.target.value)} placeholder="Player name" />
          </label>
          {searching ? <p role="status">Searching…</p>
            : matches?.error ? <ErrorText error={matches.error} />
            : players.length ? <div className="admission-player-list" aria-label="Unclaimed player profiles">
              {players.map(player => <PlayerChoice key={player.id} player={player} onClick={() => setSelectedPlayer(player)} />)}
            </div> : <p className="admission-empty" role="status">No unclaimed profiles found.</p>}
        </> : reviewMatches ? <section className="admission-duplicates">
          <h3>{matches.players.length === 1 ? "Is this you?" : "Is one of these you?"}</h3>
          {matches.players.map(player => <PlayerChoice key={player.id} player={player} onClick={() => {
            setQuery(searchName); setMode("existing"); setSelectedPlayer(player);
          }} />)}
          <button type="button" className="secondary" onClick={() => setSearch({ ...matches, dismissed: true })}>
            {matches.players.length === 1 ? "This isn’t me" : "None of these are me"}
          </button>
        </section> : <>
          <h3 className="admission-new-heading">New player profile</h3>
          {!accountReady ? <p role="status">Loading your account details…</p> :
            <div className="admission-account-summary"><strong>{accountName || "Name needed"}</strong>
              <span>{accountGender === "MALE" ? "Male" : accountGender === "FEMALE" ? "Female" : "Gender needed"}</span>
            </div>}
          {searching && <p role="status">Checking for matches…</p>}
          <ErrorText error={matches?.error ?? ""} />
        </>}
        {showFooter && <>
          {needsDetails && <p className="muted">Complete your account details to continue.</p>}
          <details className="admission-note">
            <DisclosureSummary>Add note (optional)</DisclosureSummary>
            <label className="field-label">Note for the admin
              <textarea rows={3} maxLength={1000} value={note} onChange={event => setNote(event.target.value)}
                onFocus={event => event.currentTarget.scrollIntoView({ block: "nearest" })} />
            </label>
          </details>
        </>}
      </>)}
      <button type="button" className="text-button admission-change-club" disabled={busy} onClick={() => {
        requestVersion.current += 1;
        setValue("");
        setQuery("");
        setDiscovery(null);
        setLatestRequest(null);
        setSelectedPlayer(null);
        setMode("start");
        setNote("");
        setError("");
      }}>Find a different club</button>
    </>}
  </Sheet>;
}

function PlayerDetails({ player }: { player: AdmissionCandidate }) {
  return <>
    <Avatar name={player.name} url={player.avatarUrl} />
    <span><strong>{player.name}</strong><small>{playerMeta(player)}{player.lastPlayedAt ? ` · last played ${formatProfileDate(player.lastPlayedAt)}` : ""}</small></span>
  </>;
}

function PlayerChoice({ player, onClick }: { player: AdmissionCandidate; onClick: () => void }) {
  return <button type="button" className="admission-player-choice" onClick={onClick}>
    <PlayerDetails player={player} />
    <b>This is me</b>
  </button>;
}

function ClubCodeForm({ busy, error, onEdit, onSubmit }: {
  busy: boolean;
  error: string;
  onEdit: () => void;
  onSubmit: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  const [visible, setVisible] = useState(false);
  const id = useId();
  return <form className="admission-form admission-entry-code" onSubmit={event => {
    event.preventDefault();
    if (!code || busy) return;
    setVisible(false);
    setCode("");
    onSubmit(code);
  }}>
    <div className="admission-code-field">
      <label className="field-label" htmlFor={id}>Club join code</label>
      <div className="admission-code-input">
        <input id={id} type={visible ? "text" : "password"} value={code} maxLength={100}
          autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
          onChange={event => { setCode(event.target.value); onEdit(); }} />
        <button type="button" className="icon-button" aria-label={visible ? "Hide code" : "Show code"}
          onClick={() => setVisible(current => !current)}>
          {visible ? <EyeSlash size={21} /> : <Eye size={21} />}
        </button>
      </div>
      {error && <span id={`${id}-error`} role="alert">{error}</span>}
    </div>
    <button className="primary" disabled={busy || !code}>Continue</button>
  </form>;
}

function PendingRequest({ request, busy, error, onRefresh, onCancel, codeForm }: {
  request: AdmissionRequestSummary;
  busy: boolean;
  error: string;
  onRefresh: () => void;
  onCancel: () => void;
  codeForm: React.ReactNode;
}) {
  const [action, setAction] = useState<"cancel" | "unlock" | null>(null);
  const existing = request.kind !== "NEW_PLAYER";
  const name = existing ? request.requestedPlayer?.name : request.proposedPlayerName;
  const unlocking = !!codeForm && action === "unlock";
  return <div className="admission-status admission-pending">
    <strong role="status">Waiting for admin approval</strong>
    <span>{existing ? "Existing player" : "New player"}{name && <> · <b>{name}</b></>}</span>
    <small>Sent {formatProfileDate(request.createdAt)}</small>
    {!unlocking && <ErrorText error={error} />}
    {action === "cancel" ? <>
      <strong role="alert">Cancel this request?</strong>
      <button type="button" className="text-button admission-cancel" disabled={busy} onClick={onCancel}>Yes, cancel request</button>
      <button type="button" className="secondary" onClick={() => setAction(null)}>Keep request</button>
    </> : <>
      {unlocking ? codeForm : codeForm && <button type="button" className="text-button" onClick={() => setAction("unlock")}>View player</button>}
      <button type="button" className="secondary" onClick={onRefresh}>Refresh status</button>
      <button type="button" className="text-button admission-cancel" onClick={() => setAction("cancel")}>Cancel request</button>
    </>}
  </div>;
}
