"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/** How long to wait for a route that loads its content asynchronously to render its `h1`. */
const H1_WAIT_MS = 10_000;

function focusElement(target: HTMLElement): void {
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: false });
}

/**
 * Moves focus to the page `h1` (or `main` when a page has none) after each
 * client navigation. When the route renders its `h1` later (a loading state
 * first), focus moves to the `h1` once it appears, but only while focus is
 * still on `main`, so a user who already moved on is not interrupted. The
 * first render is skipped so the browser keeps its normal initial focus
 * (Requirement 30.3). Call once, from a component that stays mounted across routes.
 */
export function useRouteFocus(): void {
  const pathname = usePathname();
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (previous.current === null) {
      previous.current = pathname;
      return;
    }
    if (previous.current === pathname) return;
    previous.current = pathname;
    let observer: MutationObserver | null = null;
    let timer: number | null = null;
    // Wait one frame so the new route's content is in the document.
    const frame = window.requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>("main h1");
      if (heading !== null) {
        focusElement(heading);
        return;
      }
      const main = document.querySelector<HTMLElement>("main");
      if (main === null) return;
      focusElement(main);
      observer = new MutationObserver(() => {
        if (document.activeElement !== main) {
          observer?.disconnect();
          return;
        }
        const late = document.querySelector<HTMLElement>("main h1");
        if (late === null) return;
        observer?.disconnect();
        focusElement(late);
      });
      observer.observe(main, { childList: true, subtree: true });
      timer = window.setTimeout(() => observer?.disconnect(), H1_WAIT_MS);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [pathname]);
}
