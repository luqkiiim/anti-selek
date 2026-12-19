import type { ReactNode } from "react";
import { CaretRight } from "@phosphor-icons/react";

export function DisclosureSummary({ children }: { children: ReactNode }) {
  return (
    <summary className="disclosure-summary">
      {children}
      <CaretRight className="disclosure-chevron" size={18} aria-hidden="true" />
    </summary>
  );
}
