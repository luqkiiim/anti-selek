import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { SessionRouteError } from "../../sessions/sessionRouteShared";
import { feeRequest } from "../access";

const details = z.strictObject({
  instructions: z.string().trim().max(500),
  qrImage: z
    .string()
    .max(500000)
    .regex(/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/)
    .nullable(),
});

export async function GET(request: Request) {
  return feeRequest(request, async (userId) => {
    if (new URL(request.url).searchParams.has("defaults")) {
      const value = await prisma.feePreferences.findUnique({ where: { userId }, select: { defaultsJson: true } });
      return JSON.parse(value?.defaultsJson ?? "{}");
    }
    return (
      (await prisma.feePreferences.findUnique({
        where: { userId },
        select: { instructions: true, qrImage: true },
      })) ?? { instructions: "", qrImage: null }
    );
  });
}

export async function PATCH(request: Request) {
  return feeRequest(request, async (userId) => {
    const input = details.safeParse(await request.json().catch(() => null));
    if (!input.success)
      throw new SessionRouteError("Check your payment details or choose a smaller QR image.", 400);
    return prisma.feePreferences.upsert({
      where: { userId },
      create: { userId, ...input.data },
      update: input.data,
      select: { instructions: true, qrImage: true },
    });
  });
}
