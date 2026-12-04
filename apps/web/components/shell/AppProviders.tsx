import type { ReactNode } from "react";
import { publicWebEnv } from "../../lib/public-env";

let reported = false;

/**
 * Server component. An invalid public configuration is a deployment problem, not something a
 * visitor can act on, so it is written to the server log (names only, never values) and the
 * page renders normally (Requirement 29.3).
 */
export function AppProviders({ children }: { children: ReactNode }) {
  if (!publicWebEnv.ok && !reported) {
    reported = true;
    console.error(
      JSON.stringify({
        event: "configuration_invalid",
        invalidNames: publicWebEnv.invalidNames,
      }),
    );
  }
  return <>{children}</>;
}
