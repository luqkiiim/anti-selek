"use client";
import { useState } from "react";
import { CaretRight, Plus, Trash } from "@phosphor-icons/react";
import { type FeeCosts, initialCosts, SHUTTLES_PER_TUBE } from "@/lib/sessionFees";
import { useResource } from "../api";
import styles from "./fees.module.css";

export function readCosts(form: HTMLFormElement, previous = initialCosts): FeeCosts {
  const data = new FormData(form);
  const sen = (v: FormDataEntryValue | null) => Math.round(Number(v) * 100);
  if (data.has("customFee")) {
    // Keep previously saved expenses available if the host switches back.
    return {
      ...previous,
      tubeSize: SHUTTLES_PER_TUBE,
      rounding: "custom",
      custom: sen(data.get("customFee")),
    };
  }
  const amounts = data.getAll("expenseAmount");
  return {
    court: sen(data.get("courtFee")),
    price: sen(data.get("shuttleFee")),
    perTube: data.get("unit") === "tube",
    tubeSize: SHUTTLES_PER_TUBE,
    used: Number(data.get("shuttles")),
    rounding: Number(data.get("rounding")) as 0 | 50 | 100,
    custom: previous.custom,
    extras: data
      .getAll("expenseName")
      .map((label, i) => ({ label: String(label).trim(), amount: sen(amounts[i]) })),
  };
}
export function SetupFees() {
  const [opened, setOpened] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const defaults = useResource<Partial<FeeCosts>>(opened ? "/api/session-fees/preferences?defaults=1" : null);
  return (
    <details
      className="setup-options"
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary>
        <span>
          <strong>Session fees</strong>
          {enabled && <small>Enabled</small>}
        </span>
        <CaretRight size={18} />
      </summary>
      <div className="setup-options-content">
        <label className="setup-toggle">
          <span>
            <strong>Enable fees</strong>
          </span>
          <input
            name="enableFees"
            type="checkbox"
            disabled={!defaults.data && !defaults.error}
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span className="setup-switch" aria-hidden="true" />
        </label>
        {enabled && <CostFields costs={{ ...initialCosts, ...defaults.data }} setup />}
      </div>
    </details>
  );
}

const money = {
  type: "number",
  inputMode: "decimal",
  min: 0,
  max: 100000,
  step: 0.01,
  placeholder: "0.00",
} as const;

export function CostFields({ costs, setup = false }: { costs: FeeCosts; setup?: boolean }) {
  const [fixed, setFixed] = useState(costs.rounding === "custom");
  return (
    <div className={styles.fields}>
      <div role="group" aria-label="Pricing method" className={styles.tabs}>
        <button type="button" aria-pressed={!fixed} onClick={() => setFixed(false)}>
          Calculate expenses
        </button>
        <button type="button" aria-pressed={fixed} onClick={() => setFixed(true)}>
          Fixed fee
        </button>
      </div>
      <fieldset className={styles.fields} hidden={!fixed} disabled={!fixed}>
        <label>
          Fee per person (RM)
          <input {...money} name="customFee" required min={0.01} defaultValue={costs.custom / 100 || ""} />
        </label>
      </fieldset>
      <fieldset className={styles.fields} hidden={fixed} disabled={fixed}>
        <ExpenseFields costs={costs} setup={setup} />
      </fieldset>
    </div>
  );
}

function ExpenseFields({ costs, setup }: { costs: FeeCosts; setup: boolean }) {
  const [tube, setTube] = useState(costs.perTube);
  const [extras, setExtras] = useState(() => costs.extras.map((item, id) => ({ ...item, id })));
  return (
    <>
      <label>
        Court rental (RM)
        <input name="courtFee" {...money} defaultValue={costs.court / 100 || ""} />
      </label>
      <div className={styles.pair}>
        <label>
          Shuttle price
          <select
            name="unit"
            defaultValue={tube ? "tube" : "each"}
            onChange={(e) => setTube(e.target.value === "tube")}
          >
            <option value="each">Per shuttle</option>
            <option value="tube">Per tube</option>
          </select>
        </label>
        <label>
          {tube ? "Tube" : "Shuttle"} cost (RM)
          <input name="shuttleFee" {...money} defaultValue={costs.price / 100 || ""} />
        </label>
      </div>
      {tube && <small className={styles.tubeNote}>{SHUTTLES_PER_TUBE} shuttles per tube</small>}
      {!setup && (
        <label>
          Shuttles used
          <input
            name="shuttles"
            type="number"
            inputMode="numeric"
            required
            min={0}
            max={999}
            defaultValue={costs.used}
          />
        </label>
      )}
      <label>
        Rounding
        <select
          name="rounding"
          defaultValue={costs.rounding === "custom" ? initialCosts.rounding : costs.rounding}
        >
          <option value="0">Nearest sen</option>
          <option value="50">Round up to RM 0.50</option>
          <option value="100">Round up to RM 1.00</option>
        </select>
      </label>
      {extras.map((item) => (
        <div className={styles.extra} key={item.id}>
          <label>
            Expense
            <input name="expenseName" required maxLength={60} pattern=".*\S.*" defaultValue={item.label} />
          </label>
          <label>
            Cost (RM)
            <input
              {...money}
              min={0.01}
              required
              name="expenseAmount"
              defaultValue={item.amount / 100 || ""}
            />
          </label>
          <button
            type="button"
            className="icon-button"
            aria-label="Remove expense"
            onClick={() => setExtras(extras.filter((x) => x.id !== item.id))}
          >
            <Trash size={18} />
          </button>
        </div>
      ))}
      {extras.length < 30 && (
        <button
          className="text-button"
          type="button"
          onClick={() => setExtras([...extras, { label: "", amount: 0, id: (extras.at(-1)?.id ?? -1) + 1 }])}
        >
          <Plus size={16} /> Add expense
        </button>
      )}
    </>
  );
}
