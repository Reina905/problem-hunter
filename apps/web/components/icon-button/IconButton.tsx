"use client";

import { useState, type KeyboardEvent } from "react";
import { Icon, type IconId } from "../icons/Icon";
import "./icon-button.css";

export interface IconButtonProps {
  readonly icon: IconId;
  /** Accessible name and Tooltip_Label text. */
  readonly label: string;
  /** Visible text label policy. Hidden labels stay in the accessibility tree. */
  readonly showLabelFrom?: "always" | "tablet-up" | "never";
  readonly onClick?: () => void;
  readonly ariaExpanded?: boolean;
  readonly ariaControls?: string;
  readonly className?: string;
}

/**
 * Button with an icon, a text label (visible or visually hidden, never removed),
 * and a Tooltip_Label equal to the name (Requirement 45). Escape hides the
 * tooltip without moving focus; pointer leave or blur re-arms it.
 */
export function IconButton({
  icon,
  label,
  showLabelFrom = "never",
  onClick,
  ariaExpanded,
  ariaControls,
  className,
}: IconButtonProps) {
  const [dismissed, setDismissed] = useState(false);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape") setDismissed(true);
  }

  return (
    <button
      type="button"
      className={className ? `icon-button ${className}` : "icon-button"}
      data-label-from={showLabelFrom}
      data-dismissed={dismissed ? "true" : undefined}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onPointerLeave={() => setDismissed(false)}
      onBlur={() => setDismissed(false)}
    >
      <Icon id={icon} />
      <span className="icon-button-label">{label}</span>
      <span role="tooltip" className="icon-button-tooltip" aria-hidden="true">
        {label}
      </span>
    </button>
  );
}
