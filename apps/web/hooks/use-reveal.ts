"use client";

import { useCallback } from "react";
import { REDUCED_MOTION_QUERY } from "./use-reduced-motion";

/**
 * Scroll reveal. Before the ref attaches (server render, no JavaScript) the
 * element carries no class and shows in its final state. On attach, and only
 * when motion is allowed, it gets `reveal-armed`; an IntersectionObserver then
 * adds `reveal-in` once and stops observing. Under reduced motion nothing is
 * added.
 */
export function useReveal<T extends Element>(): React.RefCallback<T> {
  return useCallback((element: T | null) => {
    if (!element) return;
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia(REDUCED_MOTION_QUERY).matches
    ) {
      return;
    }
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      element.classList.add("reveal-in");
      observer.disconnect();
    });
    element.classList.add("reveal-armed");
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
}
