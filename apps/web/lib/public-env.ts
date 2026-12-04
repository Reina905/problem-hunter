import { parsePublicWebEnv, type PublicWebEnvResult } from "@problem-hunter/contracts";

/**
 * Public configuration, validated once at module load (Requirement 29.3, DD16).
 *
 * The two `process.env.NEXT_PUBLIC_*` reads are literal so that Next.js inlines
 * them into the client and server bundles at build time. Do not replace them
 * with a dynamic lookup. On failure only variable names are available, never
 * values.
 */
export const publicWebEnv: PublicWebEnvResult = parsePublicWebEnv({
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
});

export type { PublicWebEnvResult };
