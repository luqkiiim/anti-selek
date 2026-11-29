export function clubInvitePath(clubId: string): string {
  return `/join/${encodeURIComponent(clubId)}`;
}

export function clubInviteTitle(clubName?: string): string {
  return clubName ? `Join ${clubName.trim().replace(/\s+/g, " ")} on antiselek.com` : "Club invite on antiselek.com";
}

export function isClubInviteId(clubId: string): boolean {
  return !!clubId.trim() && clubId.length <= 100 && clubId !== "." && clubId !== ".." && !/[\/\\]/.test(clubId);
}

export function getClubInviteId({ pathname, searchParams }: URL): string {
  if (pathname === "/") return searchParams.get("join")?.trim() || "";

  const match = pathname.match(/^\/join\/([^/]+)\/?$/);
  if (!match) return "";
  try {
    const clubId = decodeURIComponent(match[1]);
    return isClubInviteId(clubId) ? clubId : "";
  } catch {
    return "";
  }
}

export function parseClubInviteInput(value: string): string {
  const text = value.trim();
  // A single-line input can remove the newline before a pasted invite URL.
  const url = text.match(/https?:\/\/\S+$/i)?.[0];
  if (!url && !/[/?]/.test(text)) return text;

  try {
    return getClubInviteId(new URL(url ?? text, "https://antiselek.com"));
  } catch {
    return "";
  }
}
