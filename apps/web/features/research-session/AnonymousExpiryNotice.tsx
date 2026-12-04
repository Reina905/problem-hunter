"use client";

import type { OwnershipHint } from "../../lib/hint-store";
import { remainingTimeText } from "../progress/progress-model.ts";
import "./anonymous-expiry-notice.css";
import { useAuth } from "../auth/AuthProvider";

export interface AnonymousExpiryNoticeProps {
  /** The Ownership_Hint of the session; the notice shows only for an `anonymous` hint. */
  readonly hint: OwnershipHint | null;
  /** True once the session was saved to an account. */
  readonly isSaved: boolean;
  /** Current time in ms; injected in tests. */
  readonly now?: number;
  /** Opens the registration dialog. */
  readonly onRegister?: () => void;
}

/**
 * Persistent notice for an anonymous-owned, unsaved session (Requirement 23.9).
 * The remaining time comes from the server value `anonymousExpiresAt`.
 */
export function AnonymousExpiryNotice({
  hint,
  isSaved,
  now,
  onRegister,
}: AnonymousExpiryNoticeProps) {
  const { signedIn } = useAuth();
  // Once signed in the notice has done its job: a pending save completes on sign-in, and the
  // Save action stays available on every opportunity.
  if (signedIn || isSaved || hint === null || hint.kind !== "anonymous") return null;
  const remaining = remainingTimeText(hint.anonymousExpiresAt, now ?? Date.now());
  return (
    <aside className="anonymous-expiry-notice" aria-label="Research retention">
      <p>
        This research is kept for {remaining}. After that it is lost unless you save it. Sign in or
        create an account to keep it, or download the opportunity file.
      </p>
      {onRegister === undefined ? null : (
        <button type="button" onClick={onRegister}>
          Sign in or create an account to save
        </button>
      )}
    </aside>
  );
}
