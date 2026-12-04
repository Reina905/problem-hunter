import type { ApiClient } from "../../lib/api-client.ts";
import type { HintStore, OwnershipHint } from "../../lib/hint-store.ts";

export type SaveOutcome =
  | "saved"
  | "already_saved"
  | "cannot_save_here"
  | "anonymous_access_expired"
  | "sign_in_again"
  | "failed";

export interface RunSaveDeps {
  readonly api: ApiClient;
  readonly hints: HintStore;
  readonly hint: OwnershipHint | null;
}

/**
 * Sends one `research-save` (Requirement 23.12 to 23.14). Success converts the
 * hint to `user`, clears the Pending_Save, and clears the credential when no
 * anonymous hint remains. A 404 deletes the hint and the Pending_Save. An
 * expired anonymous credential deletes the Pending_Save, except for a `user`
 * hint, where the request is repeated once because the proxy has already
 * cleared the cookie. A missing sign-in keeps the Pending_Save.
 */
export async function runSave(sessionId: string, deps: RunSaveDeps): Promise<SaveOutcome> {
  const { api, hints, hint } = deps;
  let result = await api.saveResearch(sessionId);
  if (!result.ok && result.error.anonymousAccessExpired === true && hint?.kind === "user") {
    result = await api.saveResearch(sessionId);
  }
  if (result.ok) {
    if (hints.get(sessionId) === null) {
      hints.record({ sessionId, kind: "user", recordedAt: Date.now() });
    }
    const { lastAnonymousRemoved } = hints.convertToUser(sessionId);
    hints.clearPendingSave();
    if (lastAnonymousRemoved) await api.clearCredential();
    return "saved";
  }
  const { error } = result;
  if (error.alreadySaved === true) {
    // The research is already in the library (for example a repeated click or a retry
    // after a lost response), so the browser's ownership hint becomes a user hint.
    if (hints.get(sessionId) === null) {
      hints.record({ sessionId, kind: "user", recordedAt: Date.now() });
    }
    const { lastAnonymousRemoved } = hints.convertToUser(sessionId);
    hints.clearPendingSave();
    if (lastAnonymousRemoved) await api.clearCredential();
    return "already_saved";
  }
  if (error.kind === "not_found") {
    hints.delete(sessionId);
    hints.clearPendingSave();
    return "cannot_save_here";
  }
  if (error.anonymousAccessExpired === true) {
    hints.clearPendingSave();
    return "anonymous_access_expired";
  }
  if (error.kind === "authentication") return "sign_in_again";
  return "failed";
}

export const SAVE_MESSAGES: Readonly<Record<SaveOutcome, string>> = {
  saved: "Saved",
  already_saved: "This project was already saved.",
  cannot_save_here: "This research cannot be saved from this browser.",
  anonymous_access_expired: "Your anonymous access to this research has expired.",
  sign_in_again: "Please sign in again to save this research.",
  failed: "We could not save this research. Try again.",
};
