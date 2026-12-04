"use client";

import { useEffect } from "react";

/**
 * Requests the standard browser leave confirmation while `active` is true
 * (Requirement 23.9). Browsers show their own fixed text; none is set here.
 */
export function useLeaveConfirmation(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      // Legacy browsers need a returnValue to show the prompt.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [active]);
}
