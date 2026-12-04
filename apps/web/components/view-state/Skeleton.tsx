import "./skeleton.css";

export type SkeletonVariant = "cards" | "rows" | "page";

export interface SkeletonProps {
  readonly variant: SkeletonVariant;
  /** Number of cards or rows. Defaults: 3 cards, 5 rows. */
  readonly count?: number;
}

/**
 * Placeholder shapes that reserve the layout of the content being loaded (Requirement 46.11).
 * Purely decorative: hidden from assistive technology, which reads the loading text instead.
 * The shimmer stops under reduced motion.
 */
export function Skeleton({ variant, count }: SkeletonProps) {
  if (variant === "rows") {
    const rows = Array.from({ length: count ?? 5 }, (_, index) => index);
    return (
      <div className="skeleton skeleton-rows" aria-hidden="true" data-variant="rows">
        {rows.map((row) => (
          <span key={row} className="skeleton-row">
            <span className="skeleton-dot" />
            <span className="skeleton-line" data-width={row % 3} />
          </span>
        ))}
      </div>
    );
  }
  if (variant === "cards") {
    const cards = Array.from({ length: count ?? 3 }, (_, index) => index);
    return (
      <div className="skeleton skeleton-cards" aria-hidden="true" data-variant="cards">
        {cards.map((card) => (
          <span key={card} className="skeleton-card">
            <span className="skeleton-chip" />
            <span className="skeleton-title" />
            <span className="skeleton-line" data-width="0" />
            <span className="skeleton-line" data-width="1" />
            <span className="skeleton-pill" />
          </span>
        ))}
      </div>
    );
  }
  return (
    <div className="skeleton skeleton-page" aria-hidden="true" data-variant="page">
      <span className="skeleton-title" />
      <span className="skeleton-line" data-width="0" />
      <span className="skeleton-line" data-width="1" />
      <span className="skeleton-block" />
      <span className="skeleton-line" data-width="2" />
      <span className="skeleton-line" data-width="0" />
    </div>
  );
}
