export type Owner =
  | { readonly kind: "user"; readonly userId: string }
  | { readonly kind: "anonymous"; readonly anonymousSessionId: string };

export function sameOwner(a: Owner, b: Owner): boolean {
  if (a.kind === "user" && b.kind === "user") return a.userId === b.userId;
  if (a.kind === "anonymous" && b.kind === "anonymous") {
    return a.anonymousSessionId === b.anonymousSessionId;
  }
  return false;
}
