"use client";

import { useState } from "react";
import { ChevronDown, Clock3, Plus } from "lucide-react";
import { buildCourtCreateOptionStates } from "@/components/session/courtCreateOptions";
import type { CourtCreateOptionState } from "@/components/session/courtCreateOptions";
import type { Court, Player, QueuedMatch } from "@/components/session/sessionTypes";
import { getDoublesTypeLabel, type SideSpecificCourtCreateType } from "@/lib/courtCreate";
import type { GenerateMatchRequestBody } from "./sessionMatchCreation";
import { buildGenerateMatchesRequest } from "./sessionMatchCreation";
import { Sheet } from "./Primitives";
import styles from "./session-match-creation.module.css";

export interface SessionMatchCreationToolbarProps {
  isHost: boolean;
  isActive: boolean;
  hasQueuedMatch?: boolean;
  /** Eligible IDs are prepared by the session view model in court order. */
  creatableOpenCourtIds: string[];
  canQueueNextMatch: boolean;
  creatingMatches?: boolean;
  creatingQueuedMatch?: boolean;
  onGenerateMatch: (body: GenerateMatchRequestBody) => void;
  players: Player[];
  courts: Court[];
  onQueueNextMatch: (matchType?: SideSpecificCourtCreateType) => void;
}

export function SessionMatchCreationToolbar({
  isHost,
  isActive,
  hasQueuedMatch = false,
  creatableOpenCourtIds,
  canQueueNextMatch,
  creatingMatches = false,
  creatingQueuedMatch = false,
  onGenerateMatch,
  players,
  courts,
  onQueueNextMatch,
}: SessionMatchCreationToolbarProps) {
  const [queuePickerOpen, setQueuePickerOpen] = useState(false);
  if (!isHost || !isActive || hasQueuedMatch) return null;

  if (canQueueNextMatch) {
    const options = queuePickerOpen ? buildCourtCreateOptionStates({
      players: players.filter((player) => !player.skipNextMatchAt),
      courts,
      queuedMatch: null,
    }) : [];
    return (
      <div className={styles.toolbar}>
        <button
          className={`${styles.primary} ${styles.queue}`}
          type="button"
          disabled={creatingQueuedMatch || creatingMatches}
          aria-expanded={queuePickerOpen}
          aria-haspopup="dialog"
          onClick={() => setQueuePickerOpen(true)}
        >
          <Clock3 aria-hidden="true" size={18} />
          {creatingQueuedMatch ? "Queueing..." : "Queue next match"}
        </button>
        <Sheet open={queuePickerOpen} title="Queue next match" onClose={() => setQueuePickerOpen(false)}>
          <div className="court-action-list">
            {options.map((option) => {
              if (option.key === "MANUAL") return null;
              const matchType = option.key === "BEST" ? undefined : option.key;
              return (
                <button
                  className={`court-action-row ${styles.option}`}
                  key={option.key}
                  type="button"
                  disabled={option.disabled || creatingQueuedMatch || creatingMatches}
                  onClick={() => {
                    setQueuePickerOpen(false);
                    onQueueNextMatch(matchType);
                  }}
                >
                  <span>{matchType ? getDoublesTypeLabel(matchType) : option.label}</span>
                  {option.detail ? <small>{option.detail}</small> : null}
                </button>
              );
            })}
          </div>
        </Sheet>
      </div>
    );
  }

  const request = buildGenerateMatchesRequest(creatableOpenCourtIds);

  return (
    <div className={styles.toolbar}>
      <button
        className={styles.primary}
        type="button"
        disabled={!request || creatingMatches || creatingQueuedMatch}
        onClick={() => {
          if (request) onGenerateMatch(request);
        }}
      >
        <Plus aria-hidden="true" size={19} />
        {creatingMatches ? "Creating..." : "Create matches"}
        {creatableOpenCourtIds.length > 1 ? (
          <span className={styles.count}>{creatableOpenCourtIds.length}</span>
        ) : null}
      </button>
    </div>
  );
}

export interface CourtMatchCreateMenuProps {
  isHost: boolean;
  isActive: boolean;
  court: Court;
  players: Player[];
  courts: Court[];
  queuedMatch: QueuedMatch | null;
  isCreating?: boolean;
  onGenerateMatch: (
    courtId: string,
    matchType?: SideSpecificCourtCreateType
  ) => void;
  onOpenManualMatch: (courtId: string) => void;
}

export function CourtMatchCreateMenu({
  isHost,
  isActive,
  court,
  players,
  courts,
  queuedMatch,
  isCreating = false,
  onGenerateMatch,
  onOpenManualMatch,
}: CourtMatchCreateMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const canShow = isHost && isActive && !court.currentMatch;
  const courtName = court.label || `Court ${court.courtNumber}`;
  const options = buildCourtCreateOptionStates({ players, courts, queuedMatch });

  if (!canShow) return null;

  const handleOption = (option: CourtCreateOptionState) => {
    if (option.disabled || isCreating) return;
    setMenuOpen(false);

    if (option.key === "MANUAL") {
      onOpenManualMatch(court.id);
      return;
    }

    onGenerateMatch(
      court.id,
      option.key === "BEST" ? undefined : option.key
    );
  };

  return (
    <div className={styles.courtMenu}>
      <button
        className={styles.courtTrigger}
        type="button"
        aria-label={`Match options for ${courtName}`}
        aria-expanded={menuOpen}
        aria-haspopup="dialog"
        disabled={isCreating}
        onClick={() => setMenuOpen((open) => !open)}
      >
        {isCreating ? "Creating..." : "Match options"}
        <ChevronDown aria-hidden="true" size={16} />
      </button>
      <Sheet
        open={menuOpen}
        title={`Create on ${courtName}`}
        onClose={() => setMenuOpen(false)}
      >
        <div className="court-action-list">
          {options.map((option) => (
            <button
              className={`court-action-row ${styles.option}`}
              key={option.key}
              type="button"
              disabled={option.disabled || isCreating}
              onClick={() => handleOption(option)}
            >
              <span>{option.label}</span>
              {option.detail ? <small>{option.detail}</small> : null}
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  );
}
