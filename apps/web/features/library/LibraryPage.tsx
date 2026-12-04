"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { LibraryPage as LibraryPageData, SessionView } from "@problem-hunter/contracts";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { PageHeading } from "../../components/shell/PageHeading";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import { useAppServices } from "../../hooks/use-app-services";
import type { ApiClient } from "../../lib/api-client";
import type { ClientError } from "../../lib/client-error";
import type { HintStore } from "../../lib/hint-store";
import { useAuth } from "../auth/AuthProvider";
import { isTerminalStatus, STAGE_LABELS } from "../progress/progress-model";
import "./library.css";

export const LIBRARY_PAGE_SIZE = 12;

type LibraryTab = "saved" | "all";

const TABS: readonly { readonly id: LibraryTab; readonly label: string }[] = [
  { id: "saved", label: "Saved" },
  { id: "all", label: "All research" },
];

export interface LibraryPageProps {
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

/** Calendar date in UTC, so the text does not depend on the viewer's time zone. */
function formatDate(iso: string): string {
  return iso.slice(0, 10);
}

export const DELETE_TITLE = "Delete this research?";
export const deleteMessage = (audience: string): string =>
  `"${audience}" and everything it found (problems, opportunities, evidence, and sources) will be deleted permanently. This cannot be undone. Files you already downloaded are not affected.`;

function LibraryEntry({
  session,
  onDelete,
}: {
  readonly session: SessionView;
  readonly onDelete: (session: SessionView) => void;
}) {
  const { audience, region, industry, languages } = session.configuration;
  return (
    <li className="library-entry">
      <h3>
        <Link href={`/research/${session.id}`}>{audience}</Link>
      </h3>
      <dl>
        <dt>Region</dt>
        <dd>{region}</dd>
        {industry !== undefined ? (
          <>
            <dt>Industry</dt>
            <dd>{industry}</dd>
          </>
        ) : null}
        <dt>Languages</dt>
        <dd>{languages.join(", ")}</dd>
        <dt>Status</dt>
        <dd>{STAGE_LABELS[session.status]}</dd>
        <dt>Saved</dt>
        <dd>{session.isSaved ? "Saved" : "Not saved"}</dd>
        <dt>Created</dt>
        <dd>
          <time dateTime={session.createdAt}>{formatDate(session.createdAt)}</time>
        </dd>
      </dl>
      {/* A running research cannot be deleted; the backend refuses it too. */}
      {isTerminalStatus(session.status) ? (
        <button
          type="button"
          className="library-delete"
          aria-label={`Delete research: ${audience}`}
          onClick={() => onDelete(session)}
        >
          Delete
        </button>
      ) : null}
    </li>
  );
}

interface MoreState {
  readonly items: readonly SessionView[];
  /** Cursor of the next page to fetch; replaces the first page's cursor once set. */
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly error: ClientError | null;
}

function TabPanel({ tab, api }: { readonly tab: LibraryTab; readonly api: ApiClient }) {
  const { state, retry } = useApiResource<LibraryPageData>(
    (signal) =>
      api.listLibrary(
        { limit: LIBRARY_PAGE_SIZE, ...(tab === "saved" ? { saved: true as const } : {}) },
        signal,
      ),
    { key: tab, isEmpty: (page) => page.items.length === 0 },
  );
  const [more, setMore] = useState<MoreState | null>(null);
  const loadingMore = useRef(false);
  /** Ids deleted on this page, hidden without reloading the list. */
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<SessionView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function confirmDelete(): Promise<void> {
    if (pendingDelete === null || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    const result = await api.deleteResearch(pendingDelete.id);
    setDeleting(false);
    if (!result.ok) {
      setDeleteError(result.error.message);
      return;
    }
    const id = pendingDelete.id;
    setDeleted((current) => new Set([...current, id]));
    setPendingDelete(null);
  }

  // A new first page (tab change or retry) discards the appended pages.
  useEffect(() => {
    setMore(null);
    loadingMore.current = false;
  }, [state]);

  if (state.status === "loading") {
    return <ViewState state="loading" label="Loading your research" variant="cards" />;
  }
  if (state.status === "error") {
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  if (state.status === "empty") {
    return (
      <ViewState
        state="empty"
        title={tab === "saved" ? "No saved research yet" : "No research yet"}
        explanation={
          tab === "saved"
            ? "Research you save appears here."
            : "Research you start while signed in appears here."
        }
        next={{ label: "Discover a problem", href: "/discover" }}
      />
    );
  }

  const items = [...state.data.items, ...(more?.items ?? [])].filter(
    (session) => !deleted.has(session.id),
  );
  const nextCursor = more !== null ? more.nextCursor : state.data.nextCursor;

  function loadMore(): void {
    if (nextCursor === null || loadingMore.current) return;
    loadingMore.current = true;
    const base = more;
    setMore({
      items: base?.items ?? [],
      nextCursor,
      loading: true,
      error: null,
    });
    void api
      .listLibrary(
        {
          limit: LIBRARY_PAGE_SIZE,
          cursor: nextCursor,
          ...(tab === "saved" ? { saved: true as const } : {}),
        },
        undefined,
      )
      .then((result) => {
        loadingMore.current = false;
        setMore((current) => {
          const previous = current?.items ?? [];
          return result.ok
            ? {
                items: [...previous, ...result.value.items],
                nextCursor: result.value.nextCursor,
                loading: false,
                error: null,
              }
            : { items: previous, nextCursor, loading: false, error: result.error };
        });
      });
  }

  return (
    <>
      {items.length === 0 ? (
        <ViewState
          state="empty"
          title={tab === "saved" ? "No saved research left" : "No research left"}
          explanation="The research you deleted is gone. Start a new one at any time."
          next={{ label: "Discover a problem", href: "/discover" }}
        />
      ) : (
        <ul className="library-list">
          {items.map((session) => (
            <LibraryEntry
              key={session.id}
              session={session}
              onDelete={(target) => {
                setDeleteError(null);
                setPendingDelete(target);
              }}
            />
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title={DELETE_TITLE}
        message={pendingDelete === null ? "" : deleteMessage(pendingDelete.configuration.audience)}
        confirmLabel="Delete permanently"
        busyLabel="Deleting…"
        cancelLabel="Keep it"
        destructive
        busy={deleting}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
      {more?.error != null ? <p role="alert">{more.error.message}</p> : null}
      {nextCursor !== null ? (
        <button type="button" onClick={loadMore} disabled={more?.loading === true}>
          {more?.loading === true ? "Loading more" : "Load more"}
        </button>
      ) : null}
    </>
  );
}

/**
 * The Personal Library (Requirement 24.10 to 24.13). No rename. A finished research can be
 * deleted permanently after one confirmation.
 */
export function LibraryPage({ api, hints }: LibraryPageProps) {
  const services = useAppServices({ api, hints });
  const { status, signedIn, openAuthModal } = useAuth();
  const [tab, setTab] = useState<LibraryTab>("saved");
  const tabRefs = useRef<Record<LibraryTab, HTMLButtonElement | null>>({ saved: null, all: null });

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next: LibraryTab = tab === "saved" ? "all" : "saved";
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  let body;
  if (status === "loading") {
    body = <ViewState state="loading" label="Checking your sign-in" />;
  } else if (!signedIn) {
    body = (
      <section className="library-signin" aria-label="Sign in">
        <h2>Keep every research in one place</h2>
        <p>Sign in to see your research library. New here? Create a free account.</p>
        <div className="library-signin-actions">
          <button
            type="button"
            className="library-signin-primary"
            onClick={() => openAuthModal("signin")}
          >
            Sign in
          </button>
          <button
            type="button"
            className="library-signin-secondary"
            onClick={() => openAuthModal("signup")}
          >
            Create account
          </button>
        </div>
      </section>
    );
  } else {
    body = (
      <>
        <div role="tablist" aria-label="Library views">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              ref={(element) => {
                tabRefs.current[id] = element;
              }}
              type="button"
              role="tab"
              id={`library-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="library-panel"
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={onTabKeyDown}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="library-panel" aria-labelledby={`library-tab-${tab}`}>
          <TabPanel key={tab} tab={tab} api={services.api} />
        </div>
      </>
    );
  }

  return (
    <div className="page-shell library-page">
      <section className="page-hero" data-surface="dark">
        <span className="page-eyebrow">Your workspace</span>
        <PageHeading>Your research library</PageHeading>
        <p>Every research you saved, with its problems, opportunities, and evidence.</p>
      </section>
      <div className="page-card page-card-wide">{body}</div>
    </div>
  );
}
