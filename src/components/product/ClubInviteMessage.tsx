"use client";

import { useEffect, useRef, useState } from "react";
import { clubInvitePath, clubInviteTitle } from "@/lib/clubInvite";
import { ErrorText } from "./Primitives";

type CopyTarget = "message" | "link";

export function ClubInviteMessage({ clubId, clubName, requiresCode }: {
  clubId: string;
  clubName: string;
  requiresCode: boolean;
}) {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const link = origin + clubInvitePath(clubId);
  const message = `${clubInviteTitle(clubName)}\n${link}`;
  const messageField = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<CopyTarget | null>(null);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(null), 2500);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  async function copy(target: CopyTarget) {
    setCopying(true);
    setCopied(null);
    setError("");
    try {
      await navigator.clipboard.writeText(target === "message" ? message : link);
      setCopied(target);
    } catch {
      const field = messageField.current;
      field?.focus();
      field?.setSelectionRange(target === "message" ? 0 : message.length - link.length, message.length);
      setError("Couldn’t copy automatically. Copy the selected text.");
    } finally {
      setCopying(false);
    }
  }

  return <>
    <textarea ref={messageField} className="club-invite-message" aria-label="Invite message" readOnly rows={3} value={message} />
    {requiresCode && <p className="muted">Share the club join code separately.</p>}
    <ErrorText error={error} />
    <button type="button" className="primary" disabled={copying} onClick={() => void copy("message")}>
      {copied === "message" ? "Copied" : "Copy invite message"}
    </button>
    <button type="button" className="secondary" disabled={copying} onClick={() => void copy("link")}>
      {copied === "link" ? "Copied" : "Copy link"}
    </button>
    <span className="sr-only" role="status">
      {copied === "message" ? "Invite message copied" : copied === "link" ? "Invite link copied" : ""}
    </span>
  </>;
}
