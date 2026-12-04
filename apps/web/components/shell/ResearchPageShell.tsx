import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeading } from "./PageHeading";
import "./research-page.css";

export interface ResearchPageShellProps {
  /** Small chip above the heading. */
  readonly eyebrow: string;
  /** The page `h1`. */
  readonly title: ReactNode;
  readonly subtitle?: string;
  /** A link back to the page this one was reached from. */
  readonly back?: { readonly href: string; readonly label: string };
  /** Feature class kept on the outer element. */
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * The layout of every research page: the gradient header band shared with Discover and
 * Library, then one wide card with the page content.
 */
export function ResearchPageShell({
  eyebrow,
  title,
  subtitle,
  back,
  className,
  children,
}: ResearchPageShellProps) {
  return (
    <div className={`page-shell research-page${className === undefined ? "" : ` ${className}`}`}>
      <section className="page-hero" data-surface="dark">
        <span className="page-eyebrow">{eyebrow}</span>
        <PageHeading>{title}</PageHeading>
        {subtitle === undefined ? null : <p>{subtitle}</p>}
      </section>
      <div className="page-card page-card-wide research-page-body">
        {back === undefined ? null : (
          <p className="research-page-back">
            <Link href={back.href}>{back.label}</Link>
          </p>
        )}
        {children}
      </div>
    </div>
  );
}
