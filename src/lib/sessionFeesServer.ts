import { COMMUNITY_OPERATOR_ROLES } from "@/lib/clubRoles";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import {
  calculateFees,
  initialCosts,
  SHUTTLES_PER_TUBE,
  type Bill,
  type FeeCosts,
  type FeeSnapshot,
  type FeeChange,
} from "./sessionFees";
import { SessionRouteError } from "@/app/api/sessions/sessionRouteShared";

const amount = z.int().min(0).max(10_000_000);
const shuttleCount = z.int().min(0).max(999);
const id = z.string().min(1).max(200);
export const costsSchema = z
  .strictObject({
    court: amount,
    price: amount,
    used: shuttleCount,
    perTube: z.boolean(),
    tubeSize: z.literal(SHUTTLES_PER_TUBE).default(SHUTTLES_PER_TUBE),
    rounding: z.union([z.literal(0), z.literal(50), z.literal(100), z.literal("custom")]),
    custom: amount,
    extras: z
      .array(z.strictObject({ label: z.string().trim().min(1).max(60), amount: amount.positive() }))
      .max(30),
  })
  .refine((c) => c.rounding !== "custom" || c.custom > 0);

export const changeSchema = z.object({
  revision: z.int().nonnegative(),
  roster: z.array(id),
  change: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("count"), used: shuttleCount }),
    z.strictObject({ type: z.literal("costs"), costs: costsSchema }),
    z.strictObject({ type: z.literal("split"), excluded: z.array(id), hostId: id.nullable() }),
    z.strictObject({ type: z.literal("payment"), id, total: z.int().min(0).max(20_000_000_000) }),
    z.strictObject({ type: z.literal("waive"), id }),
    z.strictObject({ type: z.literal("finalise") }),
    z.strictObject({ type: z.literal("reopen") }),
  ]),
});

type Roster = { playerId: string; player: { name: string } }[];
export function feeSnapshot(
  record: { revision: number; billJson: string } | null,
  players: Roster,
  defaultsJson?: string,
): FeeSnapshot {
  const bill: Bill = record
    ? JSON.parse(record.billJson)
    : {
        costs: { ...initialCosts, ...JSON.parse(defaultsJson ?? "{}"), tubeSize: SHUTTLES_PER_TUBE },
        players: [],
        hostId: null,
        finalised: false,
      };
  const roster = players.map((p) => p.playerId).sort();
  if (!bill.finalised) {
    // A paid player leaving the playing roster must remain visible in the bill.
    const byId = new Map(bill.players.map((p) => [p.id, p]));
    const retained = bill.players.filter(
      (p) => !roster.includes(p.id) && (p.payments.length || p.waived || p.id === bill.hostId),
    );
    bill.players = players
      .map(({ playerId, player }) => ({
        excluded: false,
        waived: 0,
        payments: [],
        ...byId.get(playerId),
        id: playerId,
        name: player.name,
      }))
      .concat(retained);
  }
  return { revision: record?.revision ?? 0, bill, roster };
}

export function changeBill(bill: Bill, change: FeeChange): Bill {
  if (bill.finalised && ["costs", "count", "split", "finalise"].includes(change.type)) {
    throw new SessionRouteError("Reopen fees before changing the split or costs.", 409);
  }
  const totals = calculateFees(bill);
  switch (change.type) {
    case "count":
      if (totals.fixed) throw new SessionRouteError("Switch to calculated expenses to count shuttles.", 400);
      return { ...bill, costs: { ...bill.costs, used: change.used } };
    case "costs":
      return { ...bill, costs: change.costs };
    case "split": {
      const { hostId, excluded } = change;
      const ids = new Set(bill.players.map((p) => p.id));
      if (excluded.some((id) => !ids.has(id)) || (hostId && (!ids.has(hostId) || excluded.includes(hostId)))) {
        throw new SessionRouteError("Check the selected players.", 400);
      }
      return { ...bill, hostId, players: bill.players.map((p) => ({ ...p, excluded: excluded.includes(p.id) })) };
    }
    case "finalise":
      if (!totals.count || !totals.share) throw new SessionRouteError("Add a fee and at least one player.", 400);
      if (!totals.fixed && bill.costs.used && !bill.costs.price)
        throw new SessionRouteError("Enter the shuttle price first.", 400);
      return { ...bill, finalised: true };
    case "reopen":
      return { ...bill, finalised: false };
    case "payment":
    case "waive": {
      const row = totals.rows.find((p) => p.id === change.id);
      if (!row) throw new SessionRouteError("Player not found.", 400);
      const players = bill.players.map((p) => {
        if (p.id !== change.id) return p;
        if (change.type === "waive") return { ...p, waived: p.waived ? 0 : row.due };
        if ((row.excluded || row.host) && change.total > row.received)
          throw new SessionRouteError("This player is outside the collection.", 400);
        if (change.total === row.received) return p;
        return { ...p, payments: [...p.payments, { total: change.total, at: new Date().toISOString() }] };
      });
      return { ...bill, players };
    }
  }
}

export async function rememberCosts(tx: Prisma.TransactionClient, userId: string, costs: FeeCosts) {
  const { price, perTube, rounding, custom } = costs;
  const defaultsJson = JSON.stringify({ price, perTube, rounding, custom });
  await tx.feePreferences.upsert({
    where: { userId },
    create: { userId, defaultsJson },
    update: { defaultsJson },
  });
}

export async function requireHost(db: Prisma.TransactionClient, userId: string, clubId: string | null) {
  const role =
    clubId &&
    (await db.clubAccess.findFirst({
      where: { userId, clubId, status: "ACTIVE", role: { in: [...COMMUNITY_OPERATOR_ROLES] } },
      select: { clubId: true },
    }));
  if (!role) throw new SessionRouteError("Only host club organisers can manage fees.", 403);
}
