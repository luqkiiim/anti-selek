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

function CourtPanel({ children, scored }: { children: ReactNode; scored: boolean }) {
  const present = useIsPresent();
  return (
    <motion.div
      className="court-panel"
      inert={!present}
      aria-hidden={!present || undefined}
      initial={{ opacity: 0, visibility: "hidden" }}
      animate={{ opacity: 1, visibility: "visible", transition: { duration: 0.26, delay: 0.42, ease } }}
      exit={{
        opacity: 0, scale: scored ? 0.96 : 1,
        transition: { duration: 0.22, delay: 0.26, ease },
      }}
    >
      {children}
    </motion.div>
  );
}

// Keep the outgoing panel for the fade only. The live panel sets the final
// height, so later refreshes and edits can reflow normally without a timer.
export function CourtTransition({ revision, scored = false, children }: {
  revision: string;
  scored?: boolean;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const canAnimate = !reduced && typeof Element !== "undefined" && !!Element.prototype.animate;
  useLayoutEffect(() => {
    const node = container.current;
    const outgoing = node?.querySelector<HTMLElement>(":scope > [inert]");
    if (!node || !outgoing || reduced) return;
    // All affected rows must resize together. Otherwise the toolbar first
    // pushes the next court down before the saved court pulls it back up.
    const from = outgoing.getBoundingClientRect().height;
    const to = node.getBoundingClientRect().height;
    if (from === to) return;
    const resize = node.animate([{ height: from + "px" }, { height: to + "px" }], {
      delay: 340, duration: 420, easing: `cubic-bezier(${ease})`, fill: "backwards",
    });
    return () => resize.cancel();
  }, [revision, reduced]);

  return (
    <div ref={container} className={scored ? "court-content" : "court-extras"}>
      <AnimatePresence initial={false}>
        <CourtPanel key={canAnimate ? revision : ""} scored={scored}>
          {children}
        </CourtPanel>
      </AnimatePresence>
    </div>
  );
}
