/**
 * Who is calling. Resolved by presentation from verified credentials, never
 * from a request body. `anonymousCredential` is absent only before an
 * Anonymous_Session exists.
 */
export type Principal =
  | { readonly kind: "user"; readonly userId: string }
  | { readonly kind: "anonymous"; readonly anonymousCredential?: string }
  | { readonly kind: "system" };
