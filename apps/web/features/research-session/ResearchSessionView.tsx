"use client";

import { useEffect, useState } from "react";
import { PageHeading } from "../../components/shell/PageHeading";
import { ViewState } from "../../components/view-state/ViewState";
import { useAppServices } from "../../hooks/use-app-services";
import { useLeaveConfirmation } from "../../hooks/use-leave-confirmation";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { isUuid } from "../../lib/ids";
import { getBrowserSupabase } from "../../lib/supabase-client";
import { useAuth } from "../auth/AuthProvider";
import { ProgressExperience, type ResultsResponse } from "../progress/ProgressExperience";
import { isActiveStatus, isTerminalStatus } from "../progress/progress-model.ts";
import {
  useResearchProgress,
  type UseResearchProgressOptions,
} from "../progress/use-research-progress";
import { ResultsDashboard } from "../results/ResultsDashboard";
import { AnonymousExpiryNotice } from "./AnonymousExpiryNotice";

export interface ResearchSessionViewProps {
  readonly sessionId: string;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
  readonly realtime?: UseResearchProgressOptions["realtime"];
  readonly runtime?: UseResearchProgressOptions["runtime"];
}

function Session({
  sessionId,
  api,
  hints,
  realtime,
  runtime,
}: Omit<ResearchSessionViewProps, "api" | "hints"> & {
  readonly api: ApiClient;
  readonly hints: HintStore;
}) {
  const { signedIn, getAccessToken, onAuthEvent, openAuthModal } = useAuth();
  const [accessToken, setAccessToken] = useState<string | null>(null);

  // The token only feeds Realtime; polling reads it through the Api_Client.
  useEffect(() => {
    if (!signedIn) {
      setAccessToken(null);
      return;
    }
    let current = true;
    void getAccessToken().then((token) => {
      if (current) setAccessToken(token);
    });
    const remove = onAuthEvent((event) => {
      if (event.type === "token_refreshed") setAccessToken(event.accessToken);
      else setAccessToken(null);
    });
    return () => {
      current = false;
      remove();
    };
  }, [signedIn, getAccessToken, onAuthEvent]);

  const progress = useResearchProgress({
    sessionId,
    api,
    hints,
    signedIn,
    accessToken,
    realtime: realtime === undefined ? (getBrowserSupabase()?.realtime ?? null) : realtime,
    ...(runtime === undefined ? {} : { runtime }),
  });
  const { view } = progress;

  // The one `research-results` response the Progress_Experience requests on the
  // change from an active to a terminal status (Requirement 13.12).
  const [handedOver, setHandedOver] = useState<ResultsResponse | null>(null);
  // True once this page saw the session active, so the Progress_Experience owns the request.
  const [sawActive, setSawActive] = useState(false);
  if (view !== null && isActiveStatus(view.progress.status) && !sawActive) setSawActive(true);

  const status = view?.progress.status ?? null;
  const terminal = status !== null && isTerminalStatus(status);
  const unavailable = progress.pollState?.phase === "unavailable";
  const isSaved = view?.session.isSaved ?? false;
  const hint = hints.get(sessionId);
  useLeaveConfirmation(status === "completed" && hint?.kind === "anonymous" && !isSaved);

  const dashboardProgress =
    view !== null && terminal && !unavailable && (handedOver !== null || !sawActive)
      ? view.progress
      : null;
  return (
    <>
      {view === null ? null : (
        <AnonymousExpiryNotice
          hint={hint}
          isSaved={isSaved}
          onRegister={() => openAuthModal("signup")}
        />
      )}
      {dashboardProgress !== null ? (
        <ResultsDashboard
          sessionId={sessionId}
          api={api}
          hints={hints}
          progress={dashboardProgress}
          {...(handedOver === null ? {} : { initialResponse: handedOver })}
        />
      ) : (
        <ProgressExperience
          sessionId={sessionId}
          progress={progress}
          api={api}
          hints={hints}
          signedIn={signedIn}
          onResults={setHandedOver}
        />
      )}
    </>
  );
}

/** The same header band as Discover and Library. */
function ResearchHero() {
  return (
    <section className="page-hero" data-surface="dark">
      <span className="page-eyebrow">Four agents, real sources</span>
      <PageHeading>Research</PageHeading>
      <p>Follow the agents while they research, then explore the problems they confirmed.</p>
    </section>
  );
}

/**
 * `/research/<sessionId>`: the Progress_Experience while the session is active,
 * then the Results_Dashboard in the same place without a reload (Requirement 13.7).
 */
export function ResearchSessionView({
  sessionId,
  api,
  hints,
  realtime,
  runtime,
}: ResearchSessionViewProps) {
  const services = useAppServices({ api, hints });
  if (!isUuid(sessionId)) {
    return (
      <div className="page-shell research-session">
        <ResearchHero />
        <div className="page-card page-card-wide">
          <ViewState
            state="unavailable"
            title="Research not found"
            explanation="We could not find that, or you do not have access to it."
            next={{ label: "Discover a problem", href: "/discover" }}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="page-shell research-session">
      <ResearchHero />
      <div className="page-card page-card-wide">
        <Session
          sessionId={sessionId}
          api={services.api}
          hints={services.hints}
          {...(realtime === undefined ? {} : { realtime })}
          {...(runtime === undefined ? {} : { runtime })}
        />
      </div>
    </div>
  );
}
