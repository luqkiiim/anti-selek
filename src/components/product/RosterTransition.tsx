import { Children, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";

const resize = { duration: 0.42, delay: 0.08, ease: [0.32, 0, 0.18, 1] as const };

// Follow the bottom as the first break section opens, but only if the
// viewer was already there. Scrolling up immediately releases the list.
export function trackRosterBottom(heading: HTMLDivElement | null) {
  const content = heading?.closest(".pc-content--Players");
  const panel = content?.parentElement;
  if (!content || !panel || typeof ResizeObserver === "undefined") return;
  let bottom = panel.scrollHeight - panel.clientHeight;
  const resize = new ResizeObserver(() => {
    const next = panel.scrollHeight - panel.clientHeight;
    if (!panel.inert && bottom > 0 && next > bottom && Math.abs(panel.scrollTop - bottom) < 1) {
      panel.scrollTop = next;
    }
    bottom = next;
  });
  resize.observe(content);
  return () => resize.disconnect();
}

function RosterSlot({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <motion.div
      className="roster-slot"
      inert={!present}
      aria-hidden={!present || undefined}
      initial={{ gridTemplateRows: "0fr", opacity: 0 }}
      animate={{
        gridTemplateRows: "1fr", opacity: 1,
        transition: { gridTemplateRows: resize, opacity: { delay: 0.18, duration: 0.3 } },
      }}
      exit={{
        gridTemplateRows: "0fr", opacity: 0,
        transition: { gridTemplateRows: resize, opacity: { duration: 0.18 } },
      }}
    >
      <div>{children}</div>
    </motion.div>
  );
}

// Both lists exchange the same amount of space on the same frames. Keep
// departing rows in flow so the scroll position stays valid at the bottom.
export function RosterTransition({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  if (reduced || typeof Element === "undefined" || !Element.prototype.animate) return children;
  return (
    <AnimatePresence initial={false}>
      {Children.map(children, child => child && <RosterSlot>{child}</RosterSlot>)}
    </AnimatePresence>
  );
}
