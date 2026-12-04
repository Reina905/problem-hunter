"use client";

import { useMediaQuery } from "./use-media-query";

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** True when the visitor asked for reduced motion (Reduced_Motion_Preference). */
export function useReducedMotion(): boolean {
  return useMediaQuery(REDUCED_MOTION_QUERY);
}
