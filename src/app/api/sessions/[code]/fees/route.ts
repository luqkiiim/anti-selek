import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { admissionTransaction } from "@/lib/clubAdmissions";
import { changeBill, changeSchema, feeSnapshot, rememberCosts, requireHost } from "@/lib/sessionFeesServer";
import { feeRequest } from "@/app/api/session-fees/access";
import { SessionRouteError } from "../../sessionRouteShared";

type Context = { params: Promise<{ code: string }> };

async function load(db: Prisma.TransactionClient, code: string, userId: string) {
  const session = await db.session.findUnique({ where: { code }, select: { id: true, clubId: true } });
  if (!session) throw new SessionRouteError("Session not found", 404);
  await requireHost(db, userId, session.clubId);
  const sessionId = session.id;
  const record = await db.sessionFees.findUnique({ where: { sessionId } });
  const players = await db.sessionPlayer.findMany({
    where: { sessionId },
    orderBy: { joinedAt: "asc" },
    select: { playerId: true, player: { select: { name: true } } },
  });
  const defaults = !record
    ? await db.feePreferences.findUnique({ where: { userId }, select: { defaultsJson: true } })
    : null;
  return { sessionId, snapshot: feeSnapshot(record, players, defaults?.defaultsJson) };
}

export async function GET(request: Request, { params }: Context) {
  return feeRequest(request, async (userId) => (await load(prisma, (await params).code, userId)).snapshot);
}

export async function PATCH(request: Request, { params }: Context) {
  return feeRequest(request, async (userId) => {
    const { code } = await params;
    const input = changeSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new SessionRouteError("Check the fee amounts and player details.", 400);
    const { revision, roster, change } = input.data;
    return admissionTransaction(prisma, async (tx) => {
      const { sessionId, snapshot } = await load(tx, code, userId);
      if (revision !== snapshot.revision || JSON.stringify(roster) !== JSON.stringify(snapshot.roster)) {
        throw new SessionRouteError("Fees or players changed. Refresh fees and check before trying again.", 409);
      }
      const bill = changeBill(snapshot.bill, change);
      const billJson = JSON.stringify(bill);
      if (revision) {
        await tx.sessionFees.update({
          where: { sessionId, revision },
          data: { revision: { increment: 1 }, billJson },
        });
      } else {
        await tx.sessionFees.create({ data: { sessionId, billJson } });
      }
      if (change.type === "costs") await rememberCosts(tx, userId, bill.costs);
      // Reopening brings in any players added after the split was locked.
      if (change.type === "reopen") return (await load(tx, code, userId)).snapshot;
      return { revision: revision + 1, roster, bill };
    });
  });
}
