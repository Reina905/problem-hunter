"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { requestWithSessionIdentity } from "../research-session/session-identity.ts";
import { PRELIMINARY_HEADING, PRELIMINARY_FROM_STAGE } from "./progress-model.ts";

export interface PreliminaryFindingsProps {
  readonly sessionId: string;
  /** Current stage; the request is sent once per change of this value, from stage 3. */
  readonly currentStageIndex: number;
  readonly api: Pick<ApiClient, "getResults">;
  readonly hints: HintStore;
  readonly signedIn: boolean;
}

type Titles =
  | { readonly kind: "idle" }
  | { readonly kind: "ok"; readonly titles: readonly string[] }
  | { readonly kind: "failed" };

/**
 * Lists the Pain_Point titles found so far (Requirement 13.8). Titles are text
 * only: no link, export, or Opportunity_Page action is offered (Decision D10).
 * The panel keeps the previous titles while a new request runs.
 */
export function PreliminaryFindings({
  sessionId,
  currentStageIndex,
  api,
  hints,
  signedIn,
}: PreliminaryFindingsProps) {
  const [result, setResult] = useState<Titles>({ kind: "idle" });
  const latest = useRef({ api, hints, signedIn });
  useEffect(() => {
    latest.current = { api, hints, signedIn };
  });

  const eligible = currentStageIndex >= PRELIMINARY_FROM_STAGE;
  useEffect(() => {
    if (!eligible) return;
    const controller = new AbortController();
    const { api: client, hints: store, signedIn: isSignedIn } = latest.current;
    void requestWithSessionIdentity(
      sessionId,
      (identity) =>
        client.getResults("research-results", { sessionId }, identity, controller.signal),
      store,
      isSignedIn,
    ).then(
      (response) => {
        if (controller.signal.aborted) return;
        setResult(
          response.ok
            ? {
                kind: "ok",
                titles: response.value.data.painPoints.map((entry) => entry.painPoint.title),
              }
            : { kind: "failed" },
        );
      },
      () => {
        if (!controller.signal.aborted) setResult({ kind: "failed" });
      },
    );
    return () => controller.abort();
  }, [sessionId, currentStageIndex, eligible]);

  if (!eligible) return null;
  return (
    <section className="preliminary-findings" aria-labelledby="preliminary-findings-heading">
      <h2 id="preliminary-findings-heading">{PRELIMINARY_HEADING}</h2>
      {result.kind === "ok" && result.titles.length > 0 ? (
        <ul>
          {result.titles.map((title, index) => (
            <li key={`${index}-${title}`}>{title}</li>
          ))}
        </ul>
      ) : result.kind === "ok" ? (
        <p>No problems have been found yet.</p>
      ) : result.kind === "failed" ? (
        <p>Preliminary findings could not be loaded right now. They will appear in the results.</p>
      ) : (
        <p>Looking for findings so far.</p>
      )}
    </section>
  );
}
