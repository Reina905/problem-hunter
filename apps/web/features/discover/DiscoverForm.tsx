"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { makeApiClient, type ApiClient } from "../../lib/api-client";
import { makeHintStore, type HintStore } from "../../lib/hint-store";
import { publicWebEnv } from "../../lib/public-env";
import { useAuth } from "../auth/AuthProvider";
import { requestWithSessionIdentity } from "../research-session/session-identity.ts";
import {
  DISCOVER_EXAMPLE,
  DISCOVER_PLACEHOLDERS,
  FORM_VALIDATION_MESSAGE,
  findKnownResearchId,
  orderedLanguageCodes,
  submitResearch,
  validateDiscoverValues,
  type DiscoverField,
  type FieldMessages,
} from "./discover-model";
import { LanguageMultiselect } from "./LanguageMultiselect";
import { RegionCombobox } from "./RegionCombobox";
import "./discover.css";

export interface DiscoverFormProps {
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
  /**
   * A research the owner just stopped. Its configuration prefills the empty form, so the
   * owner can adjust it and start again. Read from the backend, never from storage or the URL.
   */
  readonly fromSessionId?: string;
}

interface FailureState {
  readonly message: string;
  readonly activeResearchId: string | null;
  readonly activeResearchLimit: boolean;
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The Discover a Problem form (Requirement 8). Entered values live only in
 * component state: no storage, cookie, or URL receives them (8.12).
 */
export function DiscoverForm({ api, hints, fromSessionId }: DiscoverFormProps) {
  const ids = useId();
  const router = useRouter();
  const { signedIn, getAccessToken } = useAuth();
  const [region, setRegion] = useState("");
  const [audience, setAudience] = useState("");
  const [industry, setIndustry] = useState("");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [messages, setMessages] = useState<FieldMessages>({});
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<FailureState | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const regionRef = useRef<HTMLInputElement>(null);
  const audienceRef = useRef<HTMLInputElement>(null);
  const languagesRef = useRef<HTMLDivElement>(null);
  const industryRef = useRef<HTMLInputElement>(null);

  const apiClient = useMemo(
    () =>
      api ??
      makeApiClient({
        fetch: (...args) => fetch(...args),
        getAccessToken,
        env: publicWebEnv,
      }),
    [api, getAccessToken],
  );
  const hintStore = useMemo(
    () => hints ?? makeHintStore(typeof window === "undefined" ? null : safeStorage(), Date.now),
    [hints],
  );

  // Prefill once from the stopped research. A failed read leaves the form empty.
  useEffect(() => {
    if (fromSessionId === undefined) return;
    let current = true;
    void requestWithSessionIdentity(
      fromSessionId,
      (identity) => apiClient.getStatus(fromSessionId, identity),
      hintStore,
      signedIn,
    ).then((result) => {
      if (!current || !result.ok) return;
      const configuration = result.value.session.configuration;
      setRegion(configuration.region);
      setAudience(configuration.audience);
      setIndustry(configuration.industry ?? "");
      setSelected(configuration.languages);
    });
    return () => {
      current = false;
    };
    // Runs for the session named in the link only; later edits are the visitor's.
  }, [fromSessionId]);

  function focusField(field: DiscoverField): void {
    const target = {
      region: regionRef,
      audience: audienceRef,
      languages: languagesRef,
      industry: industryRef,
    }[field];
    target.current?.focus();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting.current) return;
    setFailure(null);

    const validation = validateDiscoverValues({
      region,
      audience,
      industry,
      languages: orderedLanguageCodes(new Set(selected)),
    });
    if (!validation.ok) {
      setMessages(validation.messages);
      setFormMessage(FORM_VALIDATION_MESSAGE);
      focusField(validation.firstFailingField);
      return;
    }
    setMessages({});
    setFormMessage(null);

    submitting.current = true;
    setPending(true);
    try {
      const outcome = await submitResearch(validation.configuration, {
        api: apiClient,
        hints: hintStore,
        identity: signedIn ? "user" : "anonymous",
        now: Date.now,
      });
      if (outcome.kind === "created") {
        // The hint is already recorded. Entered values stay in state until the page unmounts.
        router.push(`/research/${outcome.sessionId}`);
        return;
      }
      setFailure({
        message: outcome.message,
        activeResearchLimit: outcome.activeResearchLimit,
        activeResearchId: outcome.activeResearchLimit
          ? findKnownResearchId(typeof window === "undefined" ? null : safeStorage(), hintStore)
          : null,
      });
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function fillExample(): void {
    setRegion(DISCOVER_EXAMPLE.region);
    setAudience(DISCOVER_EXAMPLE.audience);
    setSelected(DISCOVER_EXAMPLE.languages);
    setIndustry(DISCOVER_EXAMPLE.industry);
    setMessages({});
    setFormMessage(null);
    setFailure(null);
  }

  const regionError = `${ids}-region-error`;
  const audienceError = `${ids}-audience-error`;
  const languagesError = `${ids}-languages-error`;
  const industryError = `${ids}-industry-error`;

  return (
    <form
      className="discover-form"
      onSubmit={(event) => void onSubmit(event)}
      noValidate
      aria-busy={pending}
    >
      <div className="discover-example">
        <p>Not sure where to start? Fill the form with an example and run it.</p>
        <button
          type="button"
          className="discover-example-button"
          onClick={fillExample}
          disabled={pending}
        >
          Try an example
        </button>
      </div>

      <RegionCombobox
        id={`${ids}-region`}
        value={region}
        onChange={setRegion}
        inputRef={regionRef}
        errorId={regionError}
        errorMessage={messages.region}
      />

      <div className="discover-field">
        <label htmlFor={`${ids}-audience`}>Audience</label>
        <input
          ref={audienceRef}
          id={`${ids}-audience`}
          type="text"
          autoComplete="off"
          placeholder={DISCOVER_PLACEHOLDERS.audience}
          value={audience}
          onChange={(event) => setAudience(event.target.value)}
          aria-required="true"
          aria-invalid={messages.audience !== undefined ? true : undefined}
          aria-describedby={messages.audience !== undefined ? audienceError : undefined}
        />
        {messages.audience !== undefined ? <p id={audienceError}>{messages.audience}</p> : null}
      </div>

      <LanguageMultiselect
        id={`${ids}-languages`}
        selected={selected}
        onChange={setSelected}
        comboboxRef={languagesRef}
        errorId={languagesError}
        errorMessage={messages.languages}
      />

      <div className="discover-field">
        <label htmlFor={`${ids}-industry`}>Industry (optional)</label>
        <input
          ref={industryRef}
          id={`${ids}-industry`}
          type="text"
          autoComplete="off"
          placeholder={DISCOVER_PLACEHOLDERS.industry}
          value={industry}
          onChange={(event) => setIndustry(event.target.value)}
          aria-invalid={messages.industry !== undefined ? true : undefined}
          aria-describedby={messages.industry !== undefined ? industryError : undefined}
        />
        {messages.industry !== undefined ? <p id={industryError}>{messages.industry}</p> : null}
      </div>

      {formMessage !== null ? <p role="alert">{formMessage}</p> : null}
      {failure !== null ? (
        <div role="alert" className="discover-failure">
          <p>{failure.message}</p>
          {failure.activeResearchLimit && failure.activeResearchId !== null ? (
            <Link href={`/research/${failure.activeResearchId}`}>Open your active research</Link>
          ) : null}
        </div>
      ) : null}

      <button type="submit" disabled={pending} className="discover-submit">
        {pending ? "Starting research…" : "Discover a problem"}
      </button>
    </form>
  );
}
