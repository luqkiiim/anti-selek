"use client";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import LiveSession from "@/components/product/LiveSession";
import SessionMatchHistory from "@/components/product/SessionMatchHistory";
import type { SessionData } from "@/components/session/sessionTypes";
import { AppShell, useAppLocation } from "./AppShell";
import { ProfileOverlay } from "./ProfileRoute";
import { backInApp, changeAppQuery, clubHref, getSessionTab, navigateApp, sessionHref } from "@/lib/appNavigation";
import { withCallbackUrl } from "@/lib/authCallback";
import { normalizeProductHref } from "@/lib/productNavigation";

export default function SessionRoute({ historyView = false }: { historyView?: boolean }) {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const { data: auth, status } = useSession();
  const href = useAppLocation();
  const normalizedHref = normalizeProductHref(href);
  useEffect(() => { if (normalizedHref !== href) navigateApp(router, normalizedHref, true); }, [href, normalizedHref, router]);
  const params = new URL(normalizedHref, "https://anti-selek.local").searchParams;
  const isGlobal = params.getAll("view").includes("global");
  const globalIds = params.getAll("clubId");
  const globalClubId = isGlobal ? globalIds[0] : undefined;
  const [session, setSession] = useState<SessionData | null>(null);
  const clubId = globalClubId ?? session?.clubId;
  const clubSessions = clubId ? clubHref(clubId, "sessions", isGlobal) : "/";
  function backToClub() {
    // Keep the originating club (including an interclub guest) when possible.
    // Direct links and session setup have no club screen to pop back to.
    const from = window.history.state?.antiSelekFrom;
    const previous = typeof from === "string" && from.startsWith("/club/") ? new URL(from, location.origin) : null;
    if (previous && /^\/club\/[^/]+$/.test(previous.pathname) &&
        ["club", "sessions"].includes(previous.searchParams.get("tab") ?? "club") &&
        !previous.searchParams.has("member")) {
      router.back();
      return;
    }
    const home = clubId ? clubHref(clubId, "club", isGlobal) : "/";
    navigateApp(router, session?.status === "COMPLETED" ? clubSessions : home, true);
  }
  useEffect(() => {
    if (status === "unauthenticated") router.replace(withCallbackUrl("/signin", href));
  }, [status, router, href]);
  if (status === "unauthenticated" || !auth?.user?.id) return <AppShell><div className="pc-app"><p role="status" className="route-loading">Loading session…</p></div></AppShell>;
  if (isGlobal && (params.getAll("view").length !== 1 || globalIds.length !== 1 || !globalClubId || globalClubId.trim() !== globalClubId || globalClubId.length > 100)) return <AppShell ready><div className="pc-app"><main className="pc-content"><p role="alert">This read-only session link needs a valid club.</p><button className="secondary" onClick={() => navigateApp(router, "/?chooser=1")}>Back to clubs</button></main></div></AppShell>;
  const screenKey = `${code}:${globalClubId ?? ""}`;
  const member = params.get("member");
  const openMember = (id: string, profileClubId: string | null) => navigateApp(router, changeAppQuery(href, { member: id, profileClubId }));
  return <AppShell>{historyView ? <div className="pc-app"><SessionMatchHistory key={screenKey} code={code} globalClubId={globalClubId} covered={!!member} onBack={() => backInApp(router, sessionHref(code, globalClubId))} onNavigate={href => navigateApp(router, href)} /></div> : <LiveSession
    key={screenKey} code={code} globalClubId={globalClubId} covered={!!member}
    activeTab={getSessionTab(params.get("tab"))}
    onTabChange={tab => navigateApp(router, changeAppQuery(href, { tab: tab.toLowerCase() }), true)}
    onSessionData={setSession}
    onOpenProfile={openMember}
    onHistory={() => navigateApp(router, `/session/${encodeURIComponent(code)}/history${globalClubId ? `?view=global&clubId=${encodeURIComponent(globalClubId)}` : ""}`)}
    onBack={backToClub}
    onEnded={async () => {}}
    onDeleted={async () => navigateApp(router, clubSessions, true)}
  />}{member && <ProfileOverlay playerId={member} clubId={params.get("profileClubId") ?? ""} globalView={!!globalClubId} onBack={() => backInApp(router, changeAppQuery(href, { member: null, profileClubId: null }))} onOpenMember={openMember} />}</AppShell>;
}
export function SessionHistoryRoute() { return <SessionRoute historyView />; }
