import type { Metadata } from "next";
import { notFound } from "next/navigation";
import HomeScreen from "@/components/product/HomeScreen";
import { clubInvitePath, clubInviteTitle, isClubInviteId } from "@/lib/clubInvite";
import { logError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";

type InvitePageProps = PageProps<"/join/[clubId]">;

function inviteMetadataOrigin(): URL {
  if (process.env.VERCEL_ENV === "production") {
    return new URL(process.env.APP_BASE_URL || "https://antiselek.com");
  }
  if (process.env.VERCEL_URL) return new URL(`https://${process.env.VERCEL_URL}`);
  return new URL(process.env.AUTH_URL || process.env.NEXTAUTH_URL || "http://localhost:3000");
}

export async function generateMetadata({ params }: InvitePageProps): Promise<Metadata> {
  const { clubId } = await params;
  let clubName: string | undefined;
  if (isClubInviteId(clubId)) {
    try {
      const club = await prisma.club.findUnique({
        where: { id: clubId, allowJoinRequests: true, isTutorial: false },
        select: { name: true },
      });
      clubName = club?.name;
    } catch (error) {
      logError("Club invite preview lookup failed", error);
    }
  }

  const title = clubInviteTitle(clubName);
  const description = "Request to join a club on Anti-Selek.";
  return {
    metadataBase: inviteMetadataOrigin(),
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      type: "website",
      title,
      description,
      siteName: "Anti-Selek",
      url: clubInvitePath(clubId),
      images: [{ url: "/apple-icon.png", width: 1024, height: 1024, alt: "Anti-Selek" }],
    },
  };
}

export default async function ClubInvitePage({ params }: InvitePageProps) {
  const { clubId } = await params;
  if (!isClubInviteId(clubId)) notFound();
  return <HomeScreen key={clubId} inviteClubId={clubId} />;
}
