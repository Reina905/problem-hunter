import type { ContentKind } from "@problem-hunter/contracts";
import { Icon } from "../icons/Icon";
import { KIND_MARKERS } from "./label-tables.ts";
import "./labels.css";

export interface KindMarkerProps {
  readonly kind: ContentKind;
}

/** Renders the fixed Kind_Marker of one Content_Kind: icon, visible label, and border style. */
export function KindMarker({ kind }: KindMarkerProps) {
  const entry = KIND_MARKERS[kind];
  return (
    <span
      className="kind"
      data-kind={kind}
      data-icon={entry.icon}
      data-border={entry.border}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "0.35em",
        padding: "0.1em 0.5em",
        borderWidth: `${entry.borderWidthPx}px`,
        borderStyle: entry.border,
        borderColor: "var(--color-kind-border)",
        borderRadius: "0.375rem",
      }}
    >
      <Icon id={entry.icon} size={16} />
      <span>{entry.label}</span>
    </span>
  );
}
