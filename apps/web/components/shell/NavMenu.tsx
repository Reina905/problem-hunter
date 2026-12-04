"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../icons/Icon";

export const NAV_MENU_ID = "nav-menu-panel";

/**
 * Below 768 px the nav items collapse into a panel opened by a toggle button
 * (Requirement 6.5). Escape closes it and returns focus to the toggle. Above
 * 768 px CSS shows the panel inline and hides the toggle.
 */
export function NavMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggleRef.current?.focus();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        className="nav-menu-toggle"
        aria-expanded={open}
        aria-controls={NAV_MENU_ID}
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon id={open ? "close" : "menu"} />
      </button>
      <div id={NAV_MENU_ID} className="nav-menu-panel" data-open={open}>
        {children}
      </div>
    </>
  );
}
