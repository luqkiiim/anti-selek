"use client";
import { useState } from "react";
import { CaretRight } from "@phosphor-icons/react";
import { api, useAction, useResource } from "@/components/product/api";
import { ErrorText } from "@/components/product/Primitives";

type RemovedPlayer = { id: string; name: string };

export function RemovedPlayerAccounts({ clubId, onChanged }: { clubId: string; onChanged: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const endpoint = `/api/clubs/${encodeURIComponent(clubId)}`;
  const resource = useResource<{ players: RemovedPlayer[] }>(open ? `${endpoint}/removed-players` : null);
  const action = useAction(async () => { await resource.refresh(); await onChanged(); });
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<RemovedPlayer | null>(null);

  function disconnect(player: RemovedPlayer) {
    void action.run(async () => {
      await api(`${endpoint}/members/${encodeURIComponent(player.id)}/ownership-release`, "POST", { confirm: true });
      setPending(null);
      setNotice("Account disconnected. Open the original player and choose Invite player.");
    });
  }

  return (
    <section className="removed-players">
      <button type="button" className="disclosure-summary" aria-expanded={open} disabled={action.busy}
        onClick={() => { setOpen(!open); setPending(null); }}>
        Removed players<CaretRight className="disclosure-chevron" size={18} aria-hidden="true" />
      </button>
      {open && <div className="removed-list">
        <ErrorText error={resource.error || action.error} />
        {notice && <p role="status">{notice}</p>}
        {!resource.data && !resource.error && <p role="status">Loading removed players…</p>}
        {resource.data?.players.length === 0 && <p className="muted">No removed players have a connected account.</p>}
        {!!resource.data?.players.length && <p className="muted">
          Disconnect a removed player’s account to invite the correct profile. Its history and rating stay intact, and
          memberships in other clubs are unchanged.
        </p>}
        {resource.data?.players.map(player => (
          <div className="removed-player" key={player.id}>
            <strong>{player.name}</strong>
            {pending?.id === player.id ? (
              <div role="group" aria-label="Confirm account disconnect">
                <p>Disconnect the account from <strong>{player.name}</strong>? This local profile becomes unclaimed and keeps its history and rating. Other club profiles and memberships stay connected.</p>
                <div className="removed-actions">
                  <button type="button" className="secondary" disabled={action.busy} onClick={() => setPending(null)}>Cancel</button>
                  <button type="button" className="secondary danger-outline" disabled={action.busy} onClick={() => disconnect(player)}>
                    Confirm disconnect
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="secondary" disabled={action.busy} onClick={() => setPending(player)}>
                Disconnect account
              </button>
            )}
          </div>
        ))}
      </div>}
    </section>
  );
}
