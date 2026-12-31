import { auth } from "@/lib/auth";
import { isQuickAccessSession } from "@/lib/quickAccess";
import { isGlobalClubView } from "@/lib/globalClubViewer";
import { ClubAdmissionError } from "@/lib/clubAdmissions";
import { logError, safeErrorResponse } from "@/lib/errors";
import { rateLimit } from "@/lib/rateLimit";
import { SessionRouteError } from "../sessions/sessionRouteShared";

export async function feeRequest(request: Request, run: (userId: string) => Promise<unknown>) {
  try {
    const viewer = await auth();
    if (!viewer?.user?.id) throw new SessionRouteError("Not authenticated", 401);
    if (isQuickAccessSession(viewer) || isGlobalClubView(request))
      throw new SessionRouteError("Not authorised", 403);
    const limit = await rateLimit(request, "api:fees:" + request.method, { limit: 120, windowMs: 60_000 });
    if (limit) return limit;
    return Response.json(await run(viewer.user.id), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof SessionRouteError || error instanceof ClubAdmissionError) {
      return Response.json(
        { error: error.message },
        { status: error instanceof ClubAdmissionError ? error.statusCode : error.status },
      );
    }
    logError("Session fees", error);
    return safeErrorResponse();
  }
}
