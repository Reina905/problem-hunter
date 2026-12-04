import { z } from "zod";
import { HttpUrlSchema } from "./results-view.ts";

/** Public (browser-visible) variables only. Never add a secret here. */
export const PublicWebEnvSchema = z
  .object({
    NEXT_PUBLIC_SUPABASE_URL: HttpUrlSchema,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).max(512),
  })
  .strict();
export type PublicWebEnv = z.infer<typeof PublicWebEnvSchema>;

export type PublicWebEnvResult =
  | { readonly ok: true; readonly env: PublicWebEnv }
  | { readonly ok: false; readonly invalidNames: readonly string[] };

/**
 * Returns a result instead of throwing so the Web_App can render a notice that
 * names the variable and no value. Only variable names are returned on failure.
 */
export function parsePublicWebEnv(raw: Record<string, string | undefined>): PublicWebEnvResult {
  const result = PublicWebEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: raw.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: raw.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  if (result.success) {
    return { ok: true, env: result.data };
  }
  const invalidNames = [
    ...new Set(
      result.error.issues.map((issue) =>
        issue.path.length > 0 ? issue.path.join(".") : "NEXT_PUBLIC_SUPABASE_URL",
      ),
    ),
  ];
  return { ok: false, invalidNames };
}
