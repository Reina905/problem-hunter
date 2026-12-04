"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  type FocusEvent,
  type MouseEvent,
  type RefObject,
} from "react";

export interface ListboxPopupOptions {
  readonly open: boolean;
  /** Called when a pointer press lands outside, or focus leaves the control. */
  readonly onClose: () => void;
  /** Index of the highlighted option, or null. Scrolled into view when it changes. */
  readonly highlight: number | null;
}

export interface ListboxPopup {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly listboxId: string;
  /** Unique option id for an index. */
  readonly optionId: (index: number) => string;
  /** Spread on the container: closes the popup when focus leaves it. */
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  /** Spread on the popup and the chevron: a press must not move focus off the control. */
  readonly onMouseDown: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * Popup mechanics shared by the Region_Combobox and the Language_Multiselect
 * (Requirement 40.7, 40.15; DD28). It holds no selection rules.
 */
export function useListboxPopup({ open, onClose, highlight }: ListboxPopupOptions): ListboxPopup {
  const baseId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: Event): void {
      const container = containerRef.current;
      if (container !== null && event.target instanceof Node && !container.contains(event.target)) {
        onCloseRef.current();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  const optionId = useCallback((index: number) => `${baseId}-option-${index}`, [baseId]);

  useEffect(() => {
    if (!open || highlight === null) return;
    const element = document.getElementById(`${baseId}-option-${highlight}`);
    // jsdom has no scrollIntoView.
    if (element !== null && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  }, [open, highlight, baseId]);

  const onBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && containerRef.current?.contains(next)) return;
    onCloseRef.current();
  }, []);

  const onMouseDown = useCallback((event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
  }, []);

  return { containerRef, listboxId: `${baseId}-listbox`, optionId, onBlur, onMouseDown };
}
