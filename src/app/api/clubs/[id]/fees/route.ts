import { prisma } from "@/lib/prisma";
import { calculateFees } from "@/lib/sessionFees";
import { feeSnapshot, requireHost } from "@/lib/sessionFeesServer";
import { feeRequest } from "@/app/api/session-fees/access";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return feeRequest(request, async (userId) => {
    const { id } = await params;
    await requireHost(prisma, userId, id);
    const sessions = await prisma.session.findMany({
      where: { clubId: id, status: "COMPLETED", isTest: false, fees: { isNot: null } },
      select: {
        code: true,
        fees: true,
        players: { select: { playerId: true, player: { select: { name: true } } } },
      },
    });
    return Object.fromEntries(
      sessions.map((session) => {
        const { bill } = feeSnapshot(session.fees, session.players);
        const { due, unpaid } = calculateFees(bill);
        return [session.code, { due, unpaid, finalised: bill.finalised }];
      }),
    );
  });
}
