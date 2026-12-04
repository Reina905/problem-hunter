import type { ReactNode } from "react";

/**
 * The single `h1` of a page. `tabIndex={-1}` lets `useRouteFocus` move focus
 * here after a client navigation (Requirement 30.3).
 */
export function PageHeading({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h1 tabIndex={-1} className={className} data-page-heading>
      {children}
    </h1>
  );
}
