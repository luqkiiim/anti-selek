// All amounts are integer sen. Keep the full tube price until the total is known.
export const SHUTTLES_PER_TUBE = 12;

export type FeeCosts = {
  court: number;
  price: number;
  perTube: boolean;
  tubeSize: number;
  used: number;
  // Existing bills and host preferences store the fixed pricing method as "custom".
  rounding: 0 | 50 | 100 | "custom";
  custom: number;
  extras: { label: string; amount: number }[];
};
export const initialCosts: FeeCosts = {
  court: 0,
  price: 0,
  perTube: false,
  tubeSize: SHUTTLES_PER_TUBE,
  used: 0,
  rounding: 100,
  custom: 0,
  extras: [],
};
export type FeePlayer = {
  id: string;
  name: string;
  excluded: boolean;
  waived: number;
  payments: { total: number; at: string }[];
};
export type Bill = {
  costs: FeeCosts;
  players: FeePlayer[];
  hostId: string | null;
  finalised: boolean;
};
export type FeeSnapshot = {
  bill: Bill;
  revision: number;
  roster: string[];
};
export type PaymentDetails = { instructions: string; qrImage: string | null };
export type FeeSummary = { due: number; unpaid: number; finalised: boolean };
export type FeeChange =
  | { type: "costs"; costs: FeeCosts }
  | { type: "count"; used: number }
  | { type: "split"; excluded: string[]; hostId: string | null }
  | { type: "payment"; id: string; total: number }
  | { type: "waive"; id: string }
  | { type: "finalise" | "reopen" };

export function rm(sen: number) {
  return "RM " + (sen / 100).toFixed(2);
}

export function calculateFees(bill: Bill) {
  const { costs, players, hostId } = bill;
  const step = costs.rounding;
  const fixed = step === "custom";
  const count = players.filter((p) => !p.excluded).length;
  const shuttles = fixed ? 0 : Math.round((costs.price * costs.used) / (costs.perTube ? costs.tubeSize : 1));
  const total = fixed
    ? costs.custom * count
    : costs.extras.reduce((sum, item) => sum + item.amount, costs.court + shuttles);
  const share = !count
    ? 0
    : fixed
      ? costs.custom
      : step
        ? Math.ceil(total / (count * step)) * step
        : Math.round(total / count);
  const rows = players.map((p) => {
    const host = p.id === hostId && !p.excluded;
    const received = p.payments.at(-1)?.total ?? 0;
    const charge = host || p.excluded ? 0 : Math.max(0, share - p.waived);
    return {
      ...p,
      host,
      received,
      charge,
      due: Math.max(0, charge - received),
      extra: Math.max(0, received - charge),
    };
  });
  const payable = rows.filter((p) => !p.excluded && !p.host);
  const due = payable.reduce((sum, p) => sum + p.due, 0);
  const expected = payable.reduce((sum, p) => sum + p.charge, 0);
  const received = rows.reduce((sum, p) => sum + p.received, 0);
  const unpaid = payable.filter((p) => p.due > 0).length;
  const contribution = rows.some((p) => p.host) ? share : 0;
  return {
    fixed,
    estimated: !fixed && !bill.finalised,
    rows,
    count,
    shuttles,
    total,
    share,
    contribution,
    difference: fixed ? 0 : expected + contribution - total,
    expected,
    received,
    due,
    unpaid,
    payable: payable.length,
    excess: received - (expected - due),
  };
}
