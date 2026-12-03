import type {
  ScopeLimits,
  ScopeLimitsProvider,
} from "../application/ports/scope-limits-provider.ts";
import type { ResearchCoreSettings } from "../application/settings.ts";

/** Returns the limits captured from settings at construction; synchronous, no I/O. */
export function makeStaticScopeLimitsProvider(settings: ResearchCoreSettings): ScopeLimitsProvider {
  const limits: ScopeLimits = Object.freeze({ ...settings.scopeLimits });
  return { getLimits: () => limits };
}
