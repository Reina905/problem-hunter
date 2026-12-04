import type { ApiResult, Identity } from "../../lib/api-client.ts";
import type { HintStore } from "../../lib/hint-store.ts";

/**
 * Identity that last succeeded per session, for the page lifetime only.
 * It holds identities, never a credential or token (design: Session identity).
 */
const lastSuccess = new Map<string, Identity>();

export function rememberIdentity(sessionId: string, identity: Identity): void {
  lastSuccess.set(sessionId, identity);
}

/** Test and sign-out support: forgets every remembered identity. */
export function clearRememberedIdentities(): void {
  lastSuccess.clear();
}

/**
 * Chooses the Request_Identity of a session (Requirement 9.7). An Ownership_Hint
 * decides first. Without a hint, the identity that last succeeded wins, then
 * `user` when signed in, otherwise `anonymous`. It never repeats a request, so
 * exports use it directly (Requirement 10.10).
 */
export function pickIdentity(sessionId: string, hints: HintStore, signedIn: boolean): Identity {
  const hint = hints.get(sessionId);
  if (hint !== null) return hint.kind;
  const remembered = lastSuccess.get(sessionId);
  if (remembered !== undefined && (remembered === "anonymous" || signedIn)) return remembered;
  return signedIn ? "user" : "anonymous";
}

/**
 * Sends a read with the identity of the session. With no hint and a `user`
 * first choice, a single `authentication` or `not_found` failure is repeated
 * once as `anonymous`. Never use it for export requests.
 */
export async function requestWithSessionIdentity<T>(
  sessionId: string,
  send: (identity: Identity) => Promise<ApiResult<T>>,
  hints: HintStore,
  signedIn: boolean,
): Promise<ApiResult<T>> {
  const identity = pickIdentity(sessionId, hints, signedIn);
  const first = await send(identity);
  if (first.ok) {
    rememberIdentity(sessionId, identity);
    return first;
  }
  const canRepeat =
    identity === "user" &&
    hints.get(sessionId) === null &&
    (first.error.kind === "authentication" || first.error.kind === "not_found");
  if (!canRepeat) return first;
  const second = await send("anonymous");
  if (second.ok) rememberIdentity(sessionId, "anonymous");
  return second;
}
