"use client";

import { useEffect, useRef, useState } from "react";
import type {
  EvidenceClass,
  EvidencePage,
  EvidenceView,
  ExcerptOrigin,
  SourceAccessibility,
  Stance,
} from "@problem-hunter/contracts";
import { Icon, type IconId } from "../../components/icons/Icon";
import { KindMarker } from "../../components/labels/KindMarker";
import { ResearchPageShell } from "../../components/shell/ResearchPageShell";
import { SourceLink } from "../../components/source-link/SourceLink";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import { useAppServices } from "../../hooks/use-app-services";
import type { ApiClient } from "../../lib/api-client";
import type { ClientError } from "../../lib/client-error";
import { isUuid } from "../../lib/ids.ts";
import type { HintStore } from "../../lib/hint-store";
import { useAuth } from "../auth/AuthProvider";
import { SessionGate } from "../research-session/SessionGate";
import { requestWithSessionIdentity } from "../research-session/session-identity.ts";
import {
  EVIDENCE_PAGE_SIZE,
  FILTER_DESCRIPTIONS,
  filterParams,
  parseEvidenceFilter,
  type RawQuery,
} from "./evidence-query.ts";

export interface StanceMarkerEntry {
  readonly label: string;
  readonly icon: IconId;
  readonly border: "solid" | "dashed";
  readonly borderWidthPx: number;
}

/**
 * Supporting and contradicting evidence differ by text, icon shape, and border
 * style. Both borders use `--color-kind-border` (at least 3:1 in both Themes)
 * and are at least 2 px wide (Requirement 19.3).
 */
export const STANCE_MARKERS: Readonly<Record<Stance, StanceMarkerEntry>> = Object.freeze({
  supports: Object.freeze({
    label: "Supports",
    icon: "check-circle",
    border: "solid",
    borderWidthPx: 2,
  }),
  contradicts: Object.freeze({
    label: "Contradicts",
    icon: "octagon-cross",
    border: "dashed",
    borderWidthPx: 3,
  }),
});

const ORIGIN_LABELS: Readonly<Record<ExcerptOrigin, string>> = {
  extracted_content: "Extracted content",
  search_snippet: "Search snippet",
};

const CLASS_LABELS: Readonly<Record<EvidenceClass, string>> = {
  direct: "Direct evidence",
  commercial: "Commercial evidence",
  contextual: "Contextual evidence",
};

const ACCESS_LABELS: Readonly<Record<SourceAccessibility, string>> = {
  unchecked: "Not checked",
  accessible: "Accessible",
  inaccessible: "Inaccessible",
};

function StanceMarker({ stance }: { readonly stance: Stance }) {
  const entry = STANCE_MARKERS[stance];
  return (
    <span
      className="evidence-stance"
      data-stance={stance}
      data-icon={entry.icon}
      data-border={entry.border}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "0.35em",
        padding: "0.1em 0.5em",
        borderWidth: `${entry.borderWidthPx}px`,
        borderStyle: entry.border,
        borderColor: "var(--color-kind-border)",
        borderRadius: "0.375rem",
      }}
    >
      <Icon id={entry.icon} size={16} />
      <span>{entry.label}</span>
    </span>
  );
}

function EvidenceItem({ item }: { readonly item: EvidenceView }) {
  const { source } = item;
  return (
    <li className="evidence-item" data-stance={item.stance ?? "none"}>
      <p>
        <KindMarker kind="fact" /> <span>Quoted from source</span>
      </p>
      {item.stance !== undefined ? (
        <p>
          <StanceMarker stance={item.stance} />
        </p>
      ) : null}
      <blockquote dir="auto">{item.excerpt}</blockquote>
      <dl>
        <dt>Excerpt origin</dt>
        <dd>{ORIGIN_LABELS[item.excerptOrigin]}</dd>
        <dt>Evidence class</dt>
        <dd>{CLASS_LABELS[item.evidenceClass]}</dd>
        <dt>Source access</dt>
        <dd>{ACCESS_LABELS[source.accessibility]}</dd>
        {source.publishedAt !== null ? (
          <>
            <dt>Published</dt>
            <dd>
              <time dateTime={source.publishedAt}>{source.publishedAt.slice(0, 10)}</time>
            </dd>
          </>
        ) : null}
        <dt>Collected</dt>
        <dd>
          <time dateTime={source.collectedAt}>{source.collectedAt.slice(0, 10)}</time>
        </dd>
        <dt>Source</dt>
        <dd>
          <SourceLink
            url={source.url}
            sourceType={source.sourceType}
            title={source.title}
            publishedAt={source.publishedAt}
            collectedAt={source.collectedAt}
            accessibility={source.accessibility}
          />
        </dd>
      </dl>
    </li>
  );
}

interface MoreState {
  readonly items: readonly EvidenceView[];
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly error: ClientError | null;
}

export interface EvidenceExplorerProps {
  readonly sessionId: string;
  /** The page query string. */
  readonly query: RawQuery;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

function EvidenceList({
  sessionId,
  query,
  api,
  hints,
}: {
  readonly sessionId: string;
  readonly query: RawQuery;
  readonly api: ApiClient;
  readonly hints: HintStore;
}) {
  const { signedIn } = useAuth();
  const filter = parseEvidenceFilter(query);
  const filterKey = filter === null ? "all" : `${filter.key}:${filter.id}`;
  const params = { sessionId, ...filterParams(filter), limit: EVIDENCE_PAGE_SIZE };
  const { state, retry } = useApiResource<EvidencePage>(
    async (signal) => {
      const result = await requestWithSessionIdentity(
        sessionId,
        (identity) => api.getResults("evidence", params, identity, signal),
        hints,
        signedIn,
      );
      return result.ok ? { ok: true, value: result.value.data } : result;
    },
    { key: `${sessionId}|${filterKey}`, isEmpty: (page) => page.items.length === 0 },
  );
  const [more, setMore] = useState<MoreState | null>(null);
  const loadingMore = useRef(false);

  // A new first page (filter change or retry) discards the appended pages.
  useEffect(() => {
    setMore(null);
    loadingMore.current = false;
  }, [state]);

  if (state.status === "loading") {
    return <ViewState state="loading" label="Loading evidence" variant="rows" />;
  }
  if (state.status === "error") {
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  if (state.status === "empty") {
    return (
      <ViewState
        state="empty"
        title="No evidence to show"
        explanation={
          filter === null
            ? "This research holds no evidence records."
            : "No evidence records are linked to this item."
        }
        next={{ label: "Back to the results", href: `/research/${sessionId}` }}
      />
    );
  }

  const items = [...state.data.items, ...(more?.items ?? [])];
  const nextCursor = more !== null ? more.nextCursor : state.data.nextCursor;

  function loadMore(): void {
    if (nextCursor === null || loadingMore.current) return;
    loadingMore.current = true;
    const previous = more?.items ?? [];
    setMore({ items: previous, nextCursor, loading: true, error: null });
    void requestWithSessionIdentity(
      sessionId,
      (identity) => api.getResults("evidence", { ...params, cursor: nextCursor }, identity),
      hints,
      signedIn,
    ).then((result) => {
      loadingMore.current = false;
      setMore((current) => {
        const base = current?.items ?? previous;
        return result.ok
          ? {
              items: [...base, ...result.value.data.items],
              nextCursor: result.value.data.nextCursor,
              loading: false,
              error: null,
            }
          : { items: base, nextCursor, loading: false, error: result.error };
      });
    });
  }

  return (
    <>
      {filter !== null ? <p>{FILTER_DESCRIPTIONS[filter.key]}</p> : null}
      <ul className="evidence-list">
        {items.map((item) => (
          <EvidenceItem key={item.evidenceId} item={item} />
        ))}
      </ul>
      {more?.error != null ? <p role="alert">{more.error.message}</p> : null}
      {nextCursor !== null ? (
        <button type="button" onClick={loadMore} disabled={more?.loading === true}>
          {more?.loading === true ? "Loading more" : "Load more"}
        </button>
      ) : null}
    </>
  );
}

const EVIDENCE_SUBTITLE =
  "Every excerpt the agents collected, quoted as found, with the source it came from.";

/** The Evidence_Explorer (Requirements 19.1 to 19.5 and 19.7). */
export function EvidenceExplorer({ sessionId, query, api, hints }: EvidenceExplorerProps) {
  const services = useAppServices({ api, hints });
  if (!isUuid(sessionId)) {
    return (
      <ResearchPageShell
        className="evidence-explorer"
        eyebrow="Evidence"
        title="Evidence"
        subtitle={EVIDENCE_SUBTITLE}
      >
        <ViewState
          state="unavailable"
          title="Research not found"
          explanation="We could not find that, or you do not have access to it."
          next={{ label: "Discover a problem", href: "/discover" }}
        />
      </ResearchPageShell>
    );
  }
  return (
    <ResearchPageShell
      className="evidence-explorer"
      eyebrow="Evidence"
      title="Evidence"
      subtitle={EVIDENCE_SUBTITLE}
      back={{ href: `/research/${sessionId}`, label: "Back to the research" }}
    >
      <SessionGate sessionId={sessionId} api={services.api} hints={services.hints}>
        <EvidenceList
          sessionId={sessionId}
          query={query}
          api={services.api}
          hints={services.hints}
        />
      </SessionGate>
    </ResearchPageShell>
  );
}
