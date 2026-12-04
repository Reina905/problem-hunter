import { useId } from "react";
import "./logo.css";

/**
 * Problem Hunter mark: a gradient tile holding a hunting lens (a magnifier with a
 * crosshair) and a spark, meaning "find the problem, then the idea". Decorative: the
 * product name is always rendered as text next to it.
 */
export function LogoMark({ size = 28 }: { size?: number }) {
  const id = useId().replace(/:/g, "");
  const gradient = `ph-logo-${id}`;
  return (
    <svg
      className="logo-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="32" x2="32" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" className="logo-stop-1" />
          <stop offset="0.55" className="logo-stop-2" />
          <stop offset="1" className="logo-stop-3" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${gradient})`} />
      <g className="logo-glyph" fill="none" strokeLinecap="round" strokeWidth="2.2">
        <circle cx="14" cy="14" r="6.5" />
        <path d="M14 9.5v2.2M14 16.3v2.2M9.5 14h2.2M16.3 14h2.2" strokeWidth="1.8" />
        <path d="M18.8 18.8L24 24" strokeWidth="2.8" />
      </g>
      <path className="logo-spark" d="M24.5 5.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
    </svg>
  );
}

/** Mark plus the product name, used in the navigation bar and the footer. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="logo">
      <LogoMark size={size} />
      <span className="logo-text">Problem Hunter</span>
    </span>
  );
}
