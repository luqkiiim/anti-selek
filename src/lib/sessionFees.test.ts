import { describe, it, expect } from "vitest";
import { initialCosts, calculateFees, type Bill } from "./sessionFees";
import { changeBill, feeSnapshot } from "./sessionFeesServer";

const roster = ["Ali", "Kim", "Raj", "Lin"].map((playerId) => ({ playerId, player: { name: playerId } }));
const snapshot = (bill: Bill, players = roster) =>
  feeSnapshot({ revision: 1, billJson: JSON.stringify(bill) }, players).bill;
const start = () =>
  changeBill(feeSnapshot(null, roster).bill, {
    type: "costs",
    costs: { ...initialCosts, court: 6000, price: 10000, perTube: true, used: 3 },
  });

describe("session fee collection", () => {
  it("keeps payments and ignores unpriced shuttles on a fixed bill when the roster changes", () => {
    const early = changeBill(start(), { type: "payment", id: "Ali", total: 1500 });
    const fixed = changeBill(early, {
      type: "costs",
      costs: { ...early.costs, price: 0, rounding: "custom", custom: 1850 },
    });
    const split = changeBill(snapshot(fixed, roster.slice(0, 3)), {
      type: "split", hostId: "Kim", excluded: ["Raj"],
    });
    expect(() => changeBill(split, { type: "count", used: 4 })).toThrow(/shuttles/);
    const final = changeBill(split, { type: "finalise" });
    expect(calculateFees(final)).toMatchObject({
      share: 1850, total: 3700, expected: 1850, received: 1500, due: 350, difference: 0,
    });
    expect(changeBill(final, { type: "reopen" }).costs).toEqual(fixed.costs);
  });
  it("uses the full tube price, keeps the host contribution separate, and never nets one person's overpayment against another debt", () => {
    const split = changeBill(start(), { type: "split", hostId: "Kim", excluded: ["Raj"] });
    const paid = changeBill(split, { type: "payment", id: "Ali", total: 3000 });
    expect(calculateFees(paid)).toMatchObject({
      shuttles: 2500,
      share: 2900,
      contribution: 2900,
      difference: 200,
      received: 3000,
      due: 2900,
      expected: 5800,
      excess: 100,
    });
  });
  it("preserves early payments through departures, finalisation and a deliberate correction", () => {
    const early = changeBill(start(), { type: "payment", id: "Ali", total: 2200 });
    const left = snapshot(early, roster.slice(1));
    expect(calculateFees(left)).toMatchObject({ count: 4, received: 2200 });
    const final = changeBill(left, { type: "finalise" });
    expect(snapshot(final, roster.slice(2))).toEqual(final);
    expect(() => changeBill(final, { type: "costs", costs: initialCosts })).toThrow(/Reopen/);
    const edit = changeBill(changeBill(final, { type: "reopen" }), {
      type: "costs",
      costs: { ...final.costs, used: 6 },
    });
    expect(calculateFees(edit).rows.find((p) => p.id === "Ali")).toMatchObject({ received: 2200, due: 600 });
    const waived = changeBill(edit, { type: "waive", id: "Ali" });
    expect(calculateFees(waived)).toMatchObject({ received: 2200, due: 8400, difference: -400 });
  });
  it("rejects foreign players and empty final splits", () => {
    expect(() => changeBill(start(), { type: "payment", id: "someone else", total: 4400 })).toThrow();
    expect(() => changeBill(start(), { type: "split", excluded: [], hostId: "someone else" })).toThrow();
    expect(() => changeBill(feeSnapshot(null, []).bill, { type: "finalise" })).toThrow();
  });
});
