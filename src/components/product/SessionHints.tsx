"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Lightbulb, X } from "@phosphor-icons/react";
import "./session-help.css";

const tips = {
  players: "Tap a player to pause or skip a turn.",
  self: "Tap your name to pause or skip a turn.",
  court: "Tap a name to change who’s on court.",
  manual: "Pick teams in Match options → Manual.",
  queue: "Queue a match while all courts are busy.",
  recap: "Use Share recap to send the results to your group.",
};
export type Hint = keyof typeof tips;

// Keep browser preferences separate for people sharing a courtside device.
const changeEvent = "session-hints-changed";
function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(changeEvent, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(changeEvent, notify);
  };
}
const fallback = new Map<string, string>();
function useHints(userId: string) {
  const key = "pc-hints:" + userId;
  const read = useCallback(() => {
    if (fallback.has(key)) return fallback.get(key)!;
    try { return localStorage.getItem(key) ?? ""; }
    catch { return ""; }
  }, [key]);
  const saved = useSyncExternalStore(subscribe, read, () => "");
  const update = useCallback((flag?: string, enabled = true) => {
    const next = new Set<string>();
    if (flag) {
      for (const item of read().split(",")) if (item) next.add(item);
      if (enabled) next.add(flag);
      else next.delete(flag);
    }
    const value = [...next].join(",");
    try {
      localStorage.setItem(key, value);
      fallback.delete(key);
    } catch { fallback.set(key, value); }
    window.dispatchEvent(new Event(changeEvent));
  }, [key, read]);
  return { flags: saved.split(","), update };
}

export function SessionHint({ userId, hint }: { userId: string; hint: Hint }) {
  const { flags, update } = useHints(userId);
  // Leave the first hint in place while the user reads. Remember it on
  // subsequent visits, even when they moved on without tapping the close icon.
  const [showing, setShowing] = useState(false);
  const hidden = flags.includes("off") || (flags.includes(hint) && !showing);
  useEffect(() => {
    if (hidden || showing) return;
    const timer = window.setTimeout(() => {
      setShowing(true);
      update(hint);
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [hidden, hint, update, showing]);
  if (hidden) return null;
  return <aside className="session-tip">
    <Lightbulb size={18} aria-hidden="true" />
    <span>{tips[hint]}</span>
    <button type="button" aria-label="Dismiss hint" onClick={() => { setShowing(false); update(hint); }}>
      <X size={16} />
    </button>
  </aside>;
}

export function HintSettings({ userId }: { userId: string }) {
  const { flags, update } = useHints(userId);
  const [reset, setReset] = useState(false);
  const enabled = !flags.includes("off");
  return <div className="hint-preferences">
    <label>
      <input type="checkbox" checked={enabled} onChange={() => {
        setReset(false);
        update("off", enabled);
      }} />
      Session hints
    </label>
    <button type="button" disabled={reset} onClick={() => {
      update();
      setReset(true);
    }}>{reset ? "Hints reset" : "Reset hints"}</button>
  </div>;
}
