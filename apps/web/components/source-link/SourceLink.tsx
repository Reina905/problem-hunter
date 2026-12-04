import { useId } from "react";
import {
  HttpUrlSchema,
  type SourceAccessibility,
  type SourceType,
} from "@problem-hunter/contracts";
import "../labels/labels.css";

export interface SourceLinkProps {
  readonly url: string;
  readonly sourceType: SourceType;
  readonly title: string | null;
  readonly publishedAt?: string | null;
  readonly collectedAt?: string;
  readonly accessibility?: SourceAccessibility;
}

export const SOURCE_TYPE_LABELS: Readonly<Record<SourceType, string>> = {
  community: "Community",
  tech_community: "Tech community",
  developer_issues: "Developer issues",
  reviews: "Reviews",
  web: "Web",
  official_statistics: "Official statistics",
};

const ACCESSIBILITY_LABELS: Readonly<Record<SourceAccessibility, string>> = {
  unchecked: "Not checked",
  accessible: "Accessible",
  inaccessible: "Inaccessible",
};

/** Returns the parsed URL only when it passes HttpUrlSchema and uses http or https. */
function parseSafeUrl(url: string): URL | null {
  if (!HttpUrlSchema.safeParse(url).success) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The only component that renders an external URL. All external values are
 * React text nodes. `URL.hostname` is already the ASCII (punycode) form, so a
 * look-alike domain is visible as `xn--...`.
 */
export function SourceLink(props: SourceLinkProps) {
  const descriptionId = useId();
  const parsed = parseSafeUrl(props.url);
  const typeLabel = SOURCE_TYPE_LABELS[props.sourceType];

  if (parsed === null) {
    return (
      <span className="source-link source-link-unlinked" dir="auto">
        <span className="source-link-text" dir="auto">
          {props.url}
        </span>
        <span className="source-link-meta"> {typeLabel}</span>
      </span>
    );
  }

  const host = parsed.hostname;
  const visibleText = props.title ?? host;
  const details = [
    `Full URL: ${props.url}`,
    props.accessibility ? `Access: ${ACCESSIBILITY_LABELS[props.accessibility]}` : null,
    props.publishedAt ? `Published: ${props.publishedAt}` : null,
    props.collectedAt ? `Collected: ${props.collectedAt}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(". ");

  return (
    <span className="source-link">
      <a
        href={parsed.href}
        target="_blank"
        rel="noopener noreferrer"
        aria-describedby={descriptionId}
        dir="auto"
      >
        {visibleText}
      </a>
      <span className="source-link-meta" dir="auto">
        {" "}
        {host} · {typeLabel}
      </span>
      <span id={descriptionId} className="visually-hidden">
        {details}
      </span>
    </span>
  );
}
