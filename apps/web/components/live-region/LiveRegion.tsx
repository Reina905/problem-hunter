export interface LiveRegionProps {
  /** The text to announce. Changing it announces the new text; empty announces nothing. */
  readonly message: string;
  /** `polite` waits for the user to pause; `assertive` interrupts (form errors only). */
  readonly politeness?: "polite" | "assertive";
  readonly className?: string;
}

/**
 * A region that is always mounted so assistive technology registers it before
 * its text changes. `role="status"` is polite, `role="alert"` is assertive.
 */
export function LiveRegion({ message, politeness = "polite", className }: LiveRegionProps) {
  return (
    <div
      role={politeness === "assertive" ? "alert" : "status"}
      aria-live={politeness}
      aria-atomic="true"
      className={className}
    >
      {message}
    </div>
  );
}
