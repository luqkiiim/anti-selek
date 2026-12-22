import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";

const ease = [0.32, 0, 0.18, 1] as const;

export function CourtHandoffStatus({ message }: { message?: string }) {
  const reduced = useReducedMotion();
  return (
    <div className="court-handoff-status" role="status">
      <AnimatePresence initial={false}>
        {message && (
          <motion.div
            style={{ overflow: "hidden" }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.24, ease }}
          >
            <span>{message}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

type CourtChange = "initial" | "created" | "scored";

function CourtPanel({ children, court }: { children: ReactNode; court?: CourtChange }) {
  const present = useIsPresent();
  // Begin the crossfade before the empty court finishes expanding.
  const entering = court === "created"
    ? { duration: 0.46, delay: 0.28, ease }
    : { duration: 0.26, delay: 0.42, ease };
  return (
    <motion.div
      className="court-panel"
      inert={!present}
      aria-hidden={!present || undefined}
      initial={{ opacity: 0, visibility: "hidden", y: court === "created" ? 6 : 0 }}
      animate={{
        opacity: 1, visibility: "visible", y: 0,
        transition: entering,
      }}
      exit={{
        opacity: 0, scale: court ? 0.96 : 1,
        transition: { duration: 0.22, delay: 0.26, ease },
      }}
    >
      {children}
    </motion.div>
  );
}

// Stack both panels in flow until the resize starts. Taking the outgoing
// panel out of flow before measuring clamps scrollTop on the last court.
export function CourtTransition({ revision, court, children }: {
  revision: string;
  court?: CourtChange;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const canAnimate = !reduced && typeof Element !== "undefined" && !!Element.prototype.animate;
  useLayoutEffect(() => {
    const node = container.current;
    const outgoing = node?.querySelector<HTMLElement>(":scope > [inert]");
    const incoming = node?.querySelector<HTMLElement>(":scope > .court-panel:not([inert])");
    if (!node || !outgoing || !incoming || reduced) return;
    // All affected rows must resize together. Otherwise the toolbar first
    // pushes the next court down before the saved court pulls it back up.
    const from = outgoing.getBoundingClientRect().height;
    const to = incoming.getBoundingClientRect().height;
    if (from === to) return;
    const resize = node.animate([{ height: from + "px" }, { height: to + "px" }], {
      delay: 340, duration: 420, easing: `cubic-bezier(${ease})`, fill: "backwards",
    });
    return () => resize.cancel();
  }, [revision, reduced]);

  return (
    <div ref={container} className={court ? "court-content" : "court-extras"} data-court-change={court}>
      <AnimatePresence initial={false}>
        <CourtPanel key={canAnimate ? revision : ""} court={court}>
          {children}
        </CourtPanel>
      </AnimatePresence>
    </div>
  );
}
