"use client";

import { EllipsisVertical, Settings2 } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import {
  getBalanceMetricLabel,
  getMatchmakingStyleLabel,
  getPairingModeLabel,
  getSessionSettings,
} from "@/lib/sessionSettings";
import { getCourtDisplayLabel } from "@/lib/courtLabels";
import type { SessionData } from "@/components/session/sessionTypes";
import styles from "./SessionStandbyView.module.css";
import { SessionDetailsSummary } from "@/components/session/SessionDetailsSummary";
import { Share2 } from "lucide-react";

export interface SessionStandbyViewProps {
  fees?: React.ReactNode;
  session: SessionData;
  canManage: boolean;
  canManagePlayers?: boolean;
  startBlocked?: boolean;
  busy: boolean;
  onSettings: () => void;
  onShare?: () => void;
  onManagePlayers: () => void;
  canOpenOptions?: (player: SessionData["players"][number]) => boolean;
  onPlayerOptions?: (player: SessionData["players"][number]) => void;
  onStart: () => void;
  onOpenMember?: (memberId: string) => void;
  profileMemberIds?: ReadonlySet<string> | readonly string[];
}

function includesProfileMember(
  ids: SessionStandbyViewProps["profileMemberIds"],
  memberId: string
) {
  if (!ids) return false;
  return "has" in ids ? ids.has(memberId) : ids.includes(memberId);
}

export function SessionStandbyView({
  session,
  fees,
  canManage,
  canManagePlayers = canManage,
  startBlocked = false,
  busy,
  onSettings,
  onShare,
  onManagePlayers,
  canOpenOptions,
  onPlayerOptions,
  onStart,
  onOpenMember,
  profileMemberIds,
}: SessionStandbyViewProps) {
  const settings = getSessionSettings(session);
  const players = [...session.players].sort((left, right) =>
    left.user.name.localeCompare(right.user.name, undefined, {
      sensitivity: "base",
    })
  );
  const courts = [...session.courts].sort(
    (left, right) => left.courtNumber - right.courtNumber
  );
  const pendingClub = session.clubs?.find(club => club.status !== "ACCEPTED");

  return (
    <div className={styles.container}>
      <section className={styles.setupCard} aria-labelledby="standby-setup-title">
        <div className={styles.setupHeader}>
          <div className={styles.setupTitleGroup}>
            <span className={styles.status}>Not started</span>
            <h2 id="standby-setup-title" className={styles.setupTitle}>
              Session setup
            </h2>
          </div>
          {canManage ? (
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Review session settings"
              title="Review session settings"
              onClick={onSettings}
              disabled={busy}
            >
              <Settings2 aria-hidden="true" size={20} strokeWidth={1.8} />
            </button>
          ) : null}
        </div>

        <div className={styles.settingsSummary} aria-label="Current session settings">
          <span>{getMatchmakingStyleLabel(settings.matchmakingStyle)}</span>
          <span className={styles.summaryDivider} aria-hidden="true">·</span>
          <span>{getBalanceMetricLabel(settings.balanceMetric)}</span>
          <span className={styles.summaryDivider} aria-hidden="true">·</span>
          <span>{getPairingModeLabel(settings.pairingMode)}</span>
          <span className={styles.summaryDivider} aria-hidden="true">·</span>
          <span>Player groups {session.poolsEnabled ? "on" : "off"}</span>
        </div>

        <div className={styles.courtsSummary}>
          <span className={styles.summaryLabel}>
            {courts.length} {courts.length === 1 ? "court" : "courts"}
          </span>
          {courts.length > 0 ? (
            <ul className={styles.courtList} aria-label="Session courts">
              {courts.map((court) => (
                <li key={court.id} className={styles.courtChip}>
                  {getCourtDisplayLabel(court)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <SessionDetailsSummary session={session} />
        {onShare && <button type="button" className={styles.shareButton} onClick={onShare}><Share2 size={17} aria-hidden="true" />Share session</button>}
      </section>

      <section className={styles.rosterCard} aria-labelledby="standby-players-title">
        <div className={styles.rosterHeader}>
          <div className={styles.rosterHeading}>
            <h2 id="standby-players-title" className={styles.rosterTitle}>
              Players
            </h2>
            <span className={styles.playerCount}>
              {players.length} {players.length === 1 ? "player" : "players"}
            </span>
          </div>
          {canManagePlayers ? (
            <button
              type="button"
              className={styles.manageButton}
              onClick={onManagePlayers}
              disabled={busy}
            >
              Manage players
            </button>
          ) : null}
        </div>

        {fees}
        {players.length > 0 ? (
          <ul className={styles.playerList}>
            {players.map((player) => {
              const canOpenProfile =
                !player.isGuest &&
                !!onOpenMember &&
                includesProfileMember(profileMemberIds, player.userId);
              const details = [
                player.isGuest ? "Guest" : null,
                player.isPaused ? "On break" : player.skipNextMatchAt ? "Skipping next" : null,
              ].filter(Boolean);
              const summary = (
                <>
                  <Avatar
                    name={player.user.name}
                    avatarUrl={player.user.avatarUrl}
                    size="sm"
                    className={styles.avatar}
                    fallbackClassName={styles.avatarFallback}
                  />
                  <span className={styles.playerText}>
                    <span className={styles.playerName}>{player.user.name}</span>
                    {details.length > 0 ? (
                      <span className={styles.playerDetails}>
                        {details.map((detail) => (
                          <span
                            className={
                              detail !== "Guest"
                                ? styles.pausedTag
                                : styles.guestTag
                            }
                            key={detail}
                          >
                            {detail}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                </>
              );

              return (
                <li className={styles.playerItem} key={player.userId}>
                  {canOpenProfile ? (
                    <button
                      type="button"
                      className={styles.playerProfileButton}
                      aria-label={`Open ${player.user.name}'s profile`}
                      onClick={() => onOpenMember?.(player.userId)}
                    >
                      {summary}
                    </button>
                  ) : (
                    <div className={styles.playerRow}>{summary}</div>
                  )}
                  {onPlayerOptions && canOpenOptions?.(player) && (
                    <button className="icon-button" aria-label={`Options for ${player.user.name}`}
                      aria-haspopup="dialog" disabled={busy} onClick={() => onPlayerOptions(player)}>
                      <EllipsisVertical size={19} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={styles.emptyRoster}>No players yet</p>
        )}
      </section>

      <div className={styles.startArea}>
        {pendingClub && <p className={styles.waitingMessage} role="status">{pendingClub.status === "REJECTED" ? `${pendingClub.name} declined the invitation` : pendingClub.status === "CANCELLED" ? "Invitation cancelled" : pendingClub.status === "WITHDRAWN" ? `${pendingClub.name} withdrew` : `Waiting for ${pendingClub.name} to approve`}</p>}
        {canManage ? (
          <button
            type="button"
            className={styles.startButton}
            onClick={onStart}
            disabled={busy || !!pendingClub || startBlocked}
          >
            {busy ? "Starting…" : "Start session"}
          </button>
        ) : (
          <p className={styles.waitingMessage} role="status">
            Waiting for the host to start
          </p>
        )}
      </div>
    </div>
  );
}
