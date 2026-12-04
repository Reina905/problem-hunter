"use client";

import { useMemo } from "react";
import { useAuth } from "../features/auth/AuthProvider";
import { makeApiClient, type ApiClient } from "../lib/api-client";
import { makeHintStore, type HintStore } from "../lib/hint-store";
import { publicWebEnv } from "../lib/public-env";

export interface AppServices {
  readonly api: ApiClient;
  readonly hints: HintStore;
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The Api_Client and Hint_Store for a view. A view passes its `api` and `hints`
 * props (test seams) and gets them back unchanged; otherwise the browser
 * defaults are built once per token source.
 */
export function useAppServices(
  overrides: {
    readonly api?: ApiClient;
    readonly hints?: HintStore;
  } = {},
): AppServices {
  const { getAccessToken } = useAuth();
  const { api, hints } = overrides;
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
  return { api: apiClient, hints: hintStore };
}
