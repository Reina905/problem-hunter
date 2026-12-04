"use client";

import type { ReactNode } from "react";
import { useReveal } from "../../hooks/use-reveal";

/** Client island: content renders in its final state without JavaScript; the hook only adds the reveal effect. */
export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useReveal<HTMLDivElement>();
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
