"use client";

import type { ReactNode } from "react";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { useAuth } from "../auth/AuthProvider";
import { isActiveStatus } from "../progress/progress-model.ts";
import { AnonymousExpiryNotice } from "./AnonymousExpiryNotice";
import { requestWithSessionIdentity } from "./session-identity.ts";

export interface SessionGateProps {
  readonly sessionId: string;
  readonly api: Pick<ApiClient, "getStatus">;
  readonly hints: HintStore;
  readonly children: ReactNode;
}

/**
 * Wraps every research page except the session root. It reads `research-status`
 * once; while the session is active it shows a notice with a link to the
 * session and no data (Requirement 14.7, Decision D10). It also carries the
 * anonymous expiry notice, which belongs on every research page (Requirement 23.9).
 */
export function SessionGate({ sessionId, api, hints, children }: SessionGateProps) {
  const { signedIn, openAuthModal } = useAuth();
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) => api.getStatus(sessionId, identity, signal),
        hints,
        signedIn,
      ),
    { key: sessionId },
  );

  if (state.status === "loading") {
    return <ViewState state="loading" label="Checking the research status" />;
  }
  if (state.status === "error") {
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  const { session } = state.data;
  const notice = (
    <AnonymousExpiryNotice
      hint={hints.get(sessionId)}
      isSaved={session.isSaved}
      onRegister={() => {
        // Saves this research automatically once the visitor signs in or signs up.
        hints.setPendingSave(sessionId);
        openAuthModal("signup");
      }}
    />
  );
  if (isActiveStatus(session.status)) {
    return (
      <>
        {notice}
        <section className="session-gate-notice" aria-label="Research in progress">
          <h2>Research in progress</h2>
          <p>The research is still running, so there is nothing to explore here yet.</p>
          <p>
            <a href={`/research/${sessionId}`}>Follow the research progress</a>
          </p>
        </section>
      </>
    );
  }
  return (
    <>
      {notice}
      {children}
    </>
  );
}
