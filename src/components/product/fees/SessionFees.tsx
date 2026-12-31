"use client";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CaretRight,
  Check,
  Minus,
  Plus,
  Receipt,
  ArrowClockwise,
  PencilSimple,
  ShareNetwork,
} from "@phosphor-icons/react";
import { calculateFees, rm, type FeeSnapshot, type FeeChange, type Bill } from "@/lib/sessionFees";
import type { SessionData } from "@/components/session/sessionTypes";
import { api, useAction, useResource } from "../api";
import { CostFields, readCosts } from "./CostFields";
import { FeeShare } from "./FeeShare";
import styles from "./fees.module.css";

type Page = "main" | "edit" | "split" | "share" | "early" | "payment" | "reopen";
type Totals = ReturnType<typeof calculateFees>;
type Row = Totals["rows"][number];
type Save = (change: FeeChange) => void;

export function SessionFees({ session }: { session: SessionData }) {
  const endpoint = "/api/sessions/" + encodeURIComponent(session.code) + "/fees";
  const [open, setOpen] = useState(
    () => session.status === "COMPLETED" && typeof location !== "undefined" && location.hash === "#fees",
  );
  const resource = useResource<FeeSnapshot>(endpoint, {
    refreshKey: session.players.map((p) => p.userId).join(","),
  });
  const snapshot = resource.data;
  const totals = snapshot && calculateFees(snapshot.bill);
  function close() {
    setOpen(false);
    if (location.hash === "#fees")
      history.replaceState(history.state, "", location.pathname + location.search);
  }
  return (
    <>
      <button
        className={styles.entry}
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          void resource.refresh().catch(() => {});
        }}
      >
        <Receipt size={22} />
        <span>
          <strong>
            {session.status === "COMPLETED" && !snapshot?.revision ? "Set session fees" : "Session fees"}
          </strong>
          {snapshot?.revision && totals ? (
            <small>
              {totals.share ? rm(totals.share) + " per person · " : ""}
              {snapshot.bill.finalised && !totals.unpaid
                ? "All paid"
                : totals.share
                  ? totals.payable - totals.unpaid + "/" + totals.payable + " paid"
                  : "Estimated"}
            </small>
          ) : null}
        </span>
        <CaretRight size={17} />
      </button>
      {open && <FeeDialog session={session} resource={resource} endpoint={endpoint} close={close} />}
    </>
  );
}

function FeeDialog({
  session,
  resource,
  endpoint,
  close,
}: {
  session: SessionData;
  resource: ReturnType<typeof useResource<FeeSnapshot>>;
  endpoint: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const action = useAction();
  const [page, setPage] = useState<Page>("main");
  const [player, setPlayer] = useState("");
  const [filter, setFilter] = useState("All");
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const data = resource.data;
  const bill = data?.bill;
  const totals = bill && calculateFees(bill);
  const paymentRows = totals?.rows ?? [];
  if (bill?.finalised || page === "early") {
    paymentRows.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
    );
  }
  const row = paymentRows.find((p) => p.id === player);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function go(next: Page) {
    setPage(next);
    if (next === "early") setFilter("All");
    action.setError("");
    setCopied(false);
    setManual(false);
    if (dialog.current) dialog.current.scrollTop = 0;
  }
  const parentPage = !bill?.finalised && (page === "payment" || page === "share") ? "early" : "main";
  function back() {
    if (action.busy) return;
    if (page === "main") close();
    else go(parentPage);
  }
  function refresh() {
    void action.run(resource.refresh, () => go("main"));
  }
  const save: Save = (change) => {
    if (!data) return;
    void action.run(async () => {
      const updated = await api<FeeSnapshot>(endpoint, "PATCH", {
        revision: data.revision,
        roster: data.roster,
        change,
      });
      resource.update(() => updated);
      setCopied(false);
      if (change.type === "finalise" || change.type === "reopen") setFilter("All");
      if (page === "early") return;
      if (page !== "main" || change.type === "finalise" || change.type === "costs") go(parentPage);
    });
  };
  const editingFees = page === "edit" || (page === "main" && data?.revision === 0);
  const title = {
    main: "Session fees",
    edit: "Edit fees",
    early: "Early payments",
    split: totals?.fixed ? "Included players" : "Split fees",
    payment: row?.name || "Payment",
    reopen: "Reopen fees?",
    share: "Payment details",
  }[page];
  return (
    <dialog
      className={styles.dialog}
      ref={dialog}
      aria-label="Session fees"
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
    >
      <header>
        <button className="icon-button" onClick={back} disabled={action.busy} aria-label="Back">
          <ArrowLeft size={22} />
        </button>
        <h2>{title}</h2>
        <button
          className="icon-button"
          aria-label="Refresh fees"
          disabled={action.busy || page !== "main"}
          onClick={refresh}
        >
          <ArrowClockwise size={20} />
        </button>
      </header>
      {(action.error || resource.error) && (
        <div role="alert" className={styles.error}>
          {action.error || resource.error}{" "}
          <button className="text-button" onClick={refresh}>
            Refresh fees
          </button>
        </div>
      )}
      {!data || !bill || !totals ? (
        !resource.error && <p role="status">Loading fees…</p>
      ) : (
        <fieldset className={styles.body} disabled={action.busy || !!resource.error}>
          {page === "main" && !editingFees && (
            <>
              <div className={styles.hero}>
                <small>
                  {bill.finalised
                    ? totals.due
                      ? "Outstanding"
                      : "All paid"
                    : totals.fixed
                      ? "Fee per person"
                      : "Estimated per person"}
                </small>
                <strong>
                  {bill.finalised && !totals.due ? (
                    <Check size={35} weight="bold" />
                  ) : (
                    rm(bill.finalised ? totals.due : totals.share)
                  )}
                </strong>
                <span>
                  {bill.finalised
                    ? rm(totals.received) + " collected · " + rm(totals.expected) + " expected"
                    : rm(totals.total) +
                      " total · " +
                      totals.count +
                      (totals.count === 1 ? " player" : " players")}
                </span>
                {!bill.finalised && totals.received > 0 && <small>{rm(totals.received)} collected</small>}
                {bill.finalised && (
                  <progress
                    value={totals.expected ? totals.expected - totals.due : 1}
                    max={totals.expected || 1}
                    aria-label="Collection progress"
                  />
                )}
              </div>
              {bill.finalised ? (
                <details className={styles.card}>
                  <summary>
                    {rm(totals.share)} per person · {totals.count} players
                  </summary>
                  <Expenses bill={bill} totals={totals} />
                  <button className="text-button" onClick={() => go("reopen")}>
                    Edit finalised fees
                  </button>
                </details>
              ) : (
                <>
                  {!totals.fixed && (
                    <div className={styles.counter}>
                      <div>
                        <strong>Shuttlecocks</strong>
                        <small>
                          {bill.costs.price
                            ? rm(bill.costs.price) +
                              (bill.costs.perTube ? " / " + bill.costs.tubeSize : " each")
                            : "Price not set"}
                        </small>
                      </div>
                      <button
                        aria-label="One fewer shuttle"
                        disabled={!bill.costs.used}
                        onClick={() => save({ type: "count", used: bill.costs.used - 1 })}
                      >
                        <Minus size={18} />
                      </button>
                      {manual ? (
                        <input
                          className={styles.quantity}
                          aria-label="Shuttle count"
                          onFocus={(e) => e.currentTarget.select()}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={999}
                          required
                          autoFocus
                          defaultValue={bill.costs.used}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                          }}
                          onBlur={(e) => {
                            setManual(false);
                            if (!e.target.validity.valid)
                              action.setError("Enter a whole number from 0 to 999.");
                            else if (e.target.valueAsNumber !== bill.costs.used)
                              save({ type: "count", used: e.target.valueAsNumber });
                          }}
                        />
                      ) : (
                        <button
                          className={styles.quantity}
                          aria-label="Edit shuttle count"
                          onClick={() => setManual(true)}
                        >
                          {bill.costs.used}
                        </button>
                      )}
                      <button
                        aria-label="One more shuttle"
                        disabled={bill.costs.used >= 999}
                        onClick={() => save({ type: "count", used: bill.costs.used + 1 })}
                      >
                        <Plus size={18} />
                      </button>
                    </div>
                  )}
                  <div className={styles.card}>
                    <div className={styles.line}>
                      <h3>{totals.fixed ? "Fixed fee" : "Expenses"}</h3>
                      <button className="text-button" onClick={() => go("edit")}>
                        <PencilSimple size={16} /> Edit fees
                      </button>
                    </div>
                    <Expenses bill={bill} totals={totals} />
                    <button className={styles.link} onClick={() => go("split")}>
                      {totals.fixed
                        ? `Included players (${totals.count})`
                        : `Split between ${totals.count} players`}
                      <CaretRight size={17} />
                    </button>
                  </div>
                  <button
                    className="primary full"
                    disabled={!totals.share}
                    onClick={() => save({ type: "finalise" })}
                  >
                    Finalise fees
                  </button>
                  <button className="text-button full" onClick={() => go("early")}>
                    <Plus size={18} />
                    Record early payment
                  </button>
                </>
              )}
            </>
          )}
          {(page === "early" || (page === "main" && bill.finalised)) && (
            <>
              <div className={styles.collection}>
                <div className={styles.line}>
                  <h3>Payments</h3>
                  <strong>
                    {totals.share ? totals.payable - totals.unpaid : 0}/{totals.payable} paid
                  </strong>
                </div>
                {!bill.finalised && (
                  <small>
                    {rm(totals.received)} collected · {rm(totals.due)} due
                  </small>
                )}
                {totals.excess > 0 && <small>{rm(totals.excess)} extra received</small>}
                {bill.finalised && (
                  <div className={styles.tabs}>
                    {["All", "Unpaid", "Paid"].map((f) => (
                      <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                        {f}
                      </button>
                    ))}
                  </div>
                )}
                {paymentRows
                  .filter(
                    (p) =>
                      filter === "All" ||
                      (!p.host &&
                        !p.excluded &&
                        (filter === "Paid" ? !p.due && totals.share > 0 : p.due > 0)),
                  )
                  .map((p) => (
                    <PaymentRow
                      key={p.id}
                      p={p}
                      left={!data.roster.includes(p.id)}
                      share={totals.share}
                      save={save}
                      edit={() => {
                        setPlayer(p.id);
                        go("payment");
                      }}
                    />
                  ))}
                {(!paymentRows.length ||
                  (filter === "Unpaid" && !totals.unpaid) ||
                  (filter === "Paid" && (!totals.share || totals.unpaid === totals.payable))) && (
                  <p>No players to show</p>
                )}
              </div>
              <button className="secondary full" onClick={() => go("share")}>
                <ShareNetwork size={19} />
                Share payment details
              </button>
              {bill.finalised && totals.unpaid > 0 && (
                <button
                  className="text-button full"
                  onClick={() =>
                    void action.run(async () => {
                      await navigator.clipboard.writeText(
                        paymentRows
                          .filter((p) => p.due)
                          .map((p) => p.name + " · " + rm(p.due))
                          .join("\n"),
                      );
                      setCopied(true);
                    })
                  }
                >
                  {copied ? "Unpaid list copied" : "Copy unpaid list"}
                </button>
              )}
            </>
          )}
          {editingFees && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save({ type: "costs", costs: readCosts(e.currentTarget, bill.costs) });
              }}
            >
              <CostFields costs={bill.costs} />
              <button className="primary full">Save fees</button>
            </form>
          )}
          {page === "split" && <Split bill={bill} roster={data.roster} save={save} />}
          {page === "payment" && row && <PaymentEditor p={row} save={save} />}
          {page === "reopen" && (
            <>
              <p>Recalculate using the current roster. Recorded payments will be kept.</p>
              <button className="primary full" onClick={() => save({ type: "reopen" })}>
                Reopen fees
              </button>
              <button className="secondary full" onClick={back}>
                Cancel
              </button>
            </>
          )}
          {page === "share" && <FeeShare name={session.name} bill={bill} />}
        </fieldset>
      )}
    </dialog>
  );
}

function Expenses({ bill, totals }: { bill: Bill; totals: Totals }) {
  const { costs } = bill;
  if (costs.rounding === "custom") return null;
  return (
    <>
      <div className={styles.line}>
        Court rental <strong>{rm(costs.court)}</strong>
      </div>
      <div className={styles.line}>
        Shuttles × {costs.used}
        <strong>{rm(totals.shuttles)}</strong>
      </div>
      {costs.extras.map((item, i) => (
        <div className={styles.line} key={i}>
          {item.label}
          <strong>{rm(item.amount)}</strong>
        </div>
      ))}
      <div className={styles.line}>
        Total<strong>{rm(totals.total)}</strong>
      </div>
      {totals.contribution > 0 && (
        <div className={styles.line}>
          Host’s share<strong>{rm(totals.contribution)}</strong>
        </div>
      )}
      <div className={styles.line}>
        {costs.rounding ? "Round up to" : "Nearest sen"}
        <strong>{costs.rounding ? rm(costs.rounding) : ""}</strong>
      </div>
      {totals.count > 0 && !!totals.difference && (
        <div className={styles.line}>
          {totals.difference > 0 ? "Surplus" : "Shortfall"}
          <strong>{rm(Math.abs(totals.difference))}</strong>
        </div>
      )}
    </>
  );
}

function Split({ bill, roster, save }: { bill: Bill; roster: string[]; save: Save }) {
  const [excluded, setExcluded] = useState(bill.players.filter((p) => p.excluded).map((p) => p.id));
  const [hostId, setHost] = useState(bill.hostId);
  const preview = calculateFees({
    ...bill,
    players: bill.players.map((p) => ({ ...p, excluded: excluded.includes(p.id) })),
    hostId,
  });
  return (
    <>
      <div className={styles.fields}>
        <label>
          Host who paid upfront
          <select value={hostId ?? ""} onChange={(e) => setHost(e.target.value || null)}>
            <option value="">Collect from everyone</option>
            {bill.players
              .filter((p) => !excluded.includes(p.id))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className={styles.card}>
        <h3>{preview.fixed ? "Include in fees" : "Include in split"}</h3>
        {bill.players.map((p) => (
          <label className={styles.link} key={p.id}>
            {p.name}
            {!roster.includes(p.id) ? " (left)" : ""}
            <input
              type="checkbox"
              checked={!excluded.includes(p.id)}
              onChange={(e) => {
                if (!e.target.checked && p.id === hostId) setHost(null);
                setExcluded(e.target.checked ? excluded.filter((id) => id !== p.id) : [...excluded, p.id]);
              }}
            />
          </label>
        ))}
      </div>
      <strong>
        {rm(preview.share)} each · {rm(preview.expected)} to collect
      </strong>
      <button className="primary full" onClick={() => save({ type: "split", excluded, hostId })}>
        {preview.fixed ? "Save players" : "Save split"}
      </button>
    </>
  );
}

function PaymentRow({
  p,
  left,
  share,
  save,
  edit,
}: {
  p: Row;
  left: boolean;
  share: number;
  save: Save;
  edit: () => void;
}) {
  const settled = !p.due && !!share;
  const previous = p.payments.at(-2)?.total ?? 0;
  const label = p.excluded
    ? "Excluded"
    : p.host
      ? "Host’s share"
      : p.waived
        ? "Waiver " + rm(p.waived)
        : p.due && p.received
          ? "Partial · " + rm(p.received) + " paid"
          : settled
            ? "Paid"
            : "Unpaid";
  return (
    <div className={styles.payment}>
      <button
        role="checkbox"
        aria-checked={settled && !p.host && !p.excluded}
        aria-label={(settled ? "Undo payment for " : "Mark paid for ") + p.name}
        disabled={p.excluded || p.host || !share || (!p.due && !p.received)}
        onClick={() =>
          save({ type: "payment", id: p.id, total: p.due ? p.charge : previous < p.charge ? previous : 0 })
        }
      >
        <span>{settled && !p.host && !p.excluded && <Check size={16} weight="bold" />}</span>
      </button>
      <button onClick={edit}>
        <span>
          <strong>{p.name}</strong>
          <small>
            {label}
            {left ? " · Left" : ""}
          </small>
        </span>
        <strong>
          {p.extra ? rm(p.extra) + " extra" : p.excluded ? "—" : rm(p.due || (p.host ? share : p.received))}
        </strong>
      </button>
    </div>
  );
}

function PaymentEditor({ p, save }: { p: Row; save: Save }) {
  return (
    <>
      <div className={styles.line}>
        Remaining <strong>{rm(p.due)}</strong>
      </div>
      <form
        className={styles.fields}
        onSubmit={(e) => {
          e.preventDefault();
          save({
            type: "payment",
            id: p.id,
            total: Math.round(Number(new FormData(e.currentTarget).get("received")) * 100),
          });
        }}
      >
        <label>
          Total received (RM)
          <input
            name="received"
            type="number"
            inputMode="decimal"
            min={0}
            step={0.01}
            max={p.host || p.excluded ? p.received / 100 : 200000000}
            required
            defaultValue={p.received / 100}
          />
        </label>
        <button className="primary full">Save payment</button>
      </form>
      {!p.host && !p.excluded && (p.due > 0 || p.waived > 0) && (
        <button className="secondary full" onClick={() => save({ type: "waive", id: p.id })}>
          {p.waived ? "Remove waiver" : "Waive remaining " + rm(p.due)}
        </button>
      )}
      {p.payments.length > 0 && (
        <div className={styles.card}>
          <h3>Payment history</h3>
          {p.payments.map((payment, i) => (
            <div className={styles.line} key={i}>
              <small>{new Date(payment.at).toLocaleString()}</small>
              <strong>{rm(payment.total - (p.payments[i - 1]?.total ?? 0))}</strong>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
