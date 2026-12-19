"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorText, Sheet } from "@/components/product/Primitives";
import { DisclosureSummary } from "@/components/product/DisclosureSummary";
import "@/components/product/rating-adjustment.css";
import { useAdminAction } from "@/components/club-admin/useAdminAction";
import { adminApi } from "@/lib/adminClient";

type Entry = { id: string; beforeElo: number; afterElo: number; reason: string; actorName: string; createdAt: string };
type RatingSnapshot = { rating: number; history: Entry[] };
type RatingSave = { rating: number };

export function AdjustClubRating({ clubId, userId, name, onChanged }: { clubId: string; userId: string; name: string; onChanged?: (rating: number) => void }) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [current, setCurrent] = useState(0);
  const [rating, setRating] = useState("");
  const [reason, setReason] = useState("");
  const [history, setHistory] = useState<Entry[]>([]);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const readRevision = useRef(0);
  const activeRead = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const endpoint = `/api/clubs/${encodeURIComponent(clubId)}/members/${encodeURIComponent(userId)}/rating`;

  const loadRating = useCallback(async () => {
    const revision = ++readRevision.current;
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    setLoading(true);
    try {
      const data = await adminApi<RatingSnapshot>(endpoint, "GET", undefined, { signal: controller.signal });
      if (!mounted.current || revision !== readRevision.current) return;
      setCurrent(data.rating);
      setRating(String(data.rating));
      setHistory(data.history);
      setReady(true);
      setError("");
      return data;
    } catch (failure) {
      if (!mounted.current || revision !== readRevision.current) return;
      setError(failure instanceof Error ? failure.message : "Could not load rating");
      throw failure;
    } finally {
      if (activeRead.current === controller) activeRead.current = null;
      if (mounted.current && revision === readRevision.current) setLoading(false);
    }
  }, [endpoint]);

  const action = useAdminAction(loadRating);

  useEffect(() => {
    const revisionRef = readRevision;
    const activeReadRef = activeRead;
    mounted.current = true;
    return () => {
      mounted.current = false;
      revisionRef.current++;
      activeReadRef.current?.abort();
      activeReadRef.current = null;
    };
  }, []);

  function show() {
    if (action.uncertain || action.busy) return;
    setOpen(true);
    setReady(false);
    setReason("");
    setSuccess("");
    setError("");
    action.setError("");
    void loadRating().catch(() => {});
  }

  function close() {
    // A recovery read must finish so the action hook can clear uncertainty only
    // after it has successfully checked the server state.
    if (!action.refreshing) {
      readRevision.current++;
      activeRead.current?.abort();
      activeRead.current = null;
      setLoading(false);
    }
    setOpen(false);
  }

  function save() {
    if (!valid || action.busy || action.uncertain) return;
    setError("");
    void action.run(
      signal => adminApi<RatingSave>(endpoint, "POST", { rating: Number(rating), expectedRating: current, reason }, { signal }),
      saved => {
        setCurrent(saved.rating);
        setRating(String(saved.rating));
        setOpen(false);
        setSuccess("Rating updated");
        onChanged?.(saved.rating);
      },
    );
  }

  const valid = rating.trim() !== "" && Number.isInteger(Number(rating)) && Number(rating) >= 0 && Number(rating) <= 5000 && Number(rating) !== current && reason.trim().length > 0;
  const saving = action.busy;
  const recovery = action.uncertain || action.refreshWarning;
  const retry = (
    <button type="button" className="text-button" disabled={action.refreshing} onClick={() => void action.retryRefresh()}>
      {action.refreshing ? "Refreshing…" : action.uncertain ? "Refresh to check" : "Refresh details"}
    </button>
  );

  return <div className="rating-adjustment">
    <button type="button" className="secondary" aria-haspopup="dialog" disabled={saving || action.uncertain} onClick={show}>
      Adjust rating
    </button>
    {success && <p role="status">{success}</p>}
    {!open && recovery && <div role="status">
      <ErrorText error={action.error} />
      {action.refreshWarning && <p>{action.refreshWarning}</p>}
      {retry}
    </div>}
    <Sheet open={open} title="Adjust rating" onClose={close} busy={saving} fitVisualViewport
      footer={<div className="rating-actions">
        <button type="button" className="secondary" onClick={close}>Cancel</button>
        <button type="button" className="primary" disabled={!ready || loading || saving || action.uncertain || !valid} onClick={save}>
          {saving ? "Saving…" : "Save adjustment"}
        </button>
      </div>}>
      <div className="rating-editor">
        <div className="rating-player">
          <strong>{name}</strong>
          {ready && !loading && <span>Current rating: <strong>{current}</strong></span>}
        </div>
        <ErrorText error={action.error || error} />
        {action.refreshWarning && <p role="status">{action.refreshWarning}</p>}
        {action.uncertain && retry}
        {loading ? <p role="status">Loading rating…</p> : ready && <>
          <label className="field-label">New rating
            <input type="number" inputMode="numeric" min="0" max="5000" step="1" value={rating}
              disabled={saving || action.uncertain} onChange={e => setRating(e.target.value)} />
          </label>
          <label className="field-label">Reason
            <textarea maxLength={300} rows={2} value={reason} disabled={saving || action.uncertain} onChange={e => setReason(e.target.value)} />
          </label>
          {valid && <strong className="rating-preview">{current} → {Number(rating)}</strong>}
          <details>
            <DisclosureSummary>Adjustment history</DisclosureSummary>
            {history.length ? <ul>{history.map(entry => <li key={entry.id}>
              <strong>{entry.beforeElo} → {entry.afterElo}</strong>
              <p>{entry.reason}</p>
              <small>{entry.actorName} · {new Date(entry.createdAt).toLocaleString()}</small>
              <button type="button" className="text-button" disabled={saving || action.uncertain} onClick={() => {
                setRating(String(entry.beforeElo));
                setReason(`Restore previous rating from ${new Date(entry.createdAt).toLocaleDateString()}`);
              }}>Use previous rating</button>
            </li>)}</ul> : <p>No manual adjustments yet.</p>}
          </details>
        </>}
      </div>
    </Sheet>
  </div>;
}
