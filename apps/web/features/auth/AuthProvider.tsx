"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { makeApiClient, type ApiClient } from "../../lib/api-client";
import { makeHintStore, type HintStore } from "../../lib/hint-store";
import { publicWebEnv } from "../../lib/public-env";
import { getBrowserSupabase, type BrowserSupabase } from "../../lib/supabase-client";
import { classifyAuthError, type AuthErrorCategory } from "./auth-errors";
import { runSave } from "../save/save-flow";
import { AuthModal } from "./AuthModal";

export type AuthMode = "signup" | "signin" | "reset";
export type AuthStatus = "loading" | "signed_in" | "signed_out" | "unavailable";
export type AuthResult =
  | { readonly ok: true; readonly outcome: "signed_in" | "confirmation_required" }
  | { readonly ok: false; readonly category: AuthErrorCategory };

/** Events that other features (for example the Realtime_Subscription) react to. */
export type AuthEvent =
  | { readonly type: "token_refreshed"; readonly accessToken: string }
  | { readonly type: "signed_out" };

export interface AuthContextValue {
  readonly status: AuthStatus;
  readonly signedIn: boolean;
  readonly getAccessToken: () => Promise<string | null>;
  readonly signUp: (email: string, password: string) => Promise<AuthResult>;
  readonly signIn: (email: string, password: string) => Promise<AuthResult>;
  readonly signOut: () => Promise<void>;
  /** Sends a reset link. Resolves ok whether or not the account exists, so nothing leaks. */
  readonly requestPasswordReset: (email: string) => Promise<AuthResult>;
  /** Sets a new password for the signed-in (or recovering) user. */
  readonly updatePassword: (password: string) => Promise<AuthResult>;
  readonly openAuthModal: (mode?: AuthMode) => void;
  /** Returns the function that removes the listener. */
  readonly onAuthEvent: (listener: (event: AuthEvent) => void) => () => void;
}

const unavailableAuth: AuthContextValue = {
  status: "unavailable",
  signedIn: false,
  getAccessToken: () => Promise.resolve(null),
  signUp: () => Promise.resolve({ ok: false, category: "other" }),
  signIn: () => Promise.resolve({ ok: false, category: "other" }),
  signOut: () => Promise.resolve(),
  requestPasswordReset: () => Promise.resolve({ ok: false, category: "other" }),
  updatePassword: () => Promise.resolve({ ok: false, category: "other" }),
  openAuthModal: () => undefined,
  onAuthEvent: () => () => undefined,
};

const AuthContext = createContext<AuthContextValue>(unavailableAuth);

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

/** Query parameters that the authentication redirect may leave in the address bar. */
const REDIRECT_PARAMS = ["code", "error", "error_code", "error_description"] as const;

/** Removes redirect parameters and any fragment, without reading or logging them (Requirement 22.10). */
export function cleanAuthRedirectFromUrl(
  location: Pick<Location, "pathname" | "search" | "hash">,
  history: Pick<History, "replaceState" | "state">,
): void {
  const params = new URLSearchParams(location.search);
  const hasParam = REDIRECT_PARAMS.some((name) => params.has(name));
  if (!hasParam && location.hash === "") return;
  for (const name of REDIRECT_PARAMS) params.delete(name);
  const rest = params.toString();
  history.replaceState(
    history.state,
    "",
    rest === "" ? location.pathname : `${location.pathname}?${rest}`,
  );
}

export interface AuthProviderProps {
  readonly children: ReactNode;
  /** Test seams. The defaults use the browser modules. */
  readonly supabase?: BrowserSupabase | null;
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

const RESET_PASSWORD_PATH = "/reset-password";

/** Completes the Pending_Save with the shared save flow (Requirement 22.8, DD26). */
async function completePendingSave(api: ApiClient, hints: HintStore): Promise<void> {
  const pending = hints.getPendingSave();
  if (pending === null) return;
  await runSave(pending.sessionId, { api, hints, hint: hints.get(pending.sessionId) });
}

export function AuthProvider({ children, supabase, api, hints }: AuthProviderProps) {
  const client = useMemo(
    () => (supabase !== undefined ? supabase : getBrowserSupabase()),
    [supabase],
  );
  const [status, setStatus] = useState<AuthStatus>(client === null ? "unavailable" : "loading");
  const [modal, setModal] = useState<{ readonly mode: AuthMode } | null>(null);
  const listeners = useRef(new Set<(event: AuthEvent) => void>());
  const saving = useRef(false);

  const getAccessToken = useCallback(async (): Promise<string | null> => {
    if (client === null) return null;
    try {
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    } catch {
      return null;
    }
  }, [client]);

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

  const emit = useCallback((event: AuthEvent) => {
    listeners.current.forEach((listener) => listener(event));
  }, []);

  useEffect(() => {
    if (client === null) return;
    let active = true;

    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === "SIGNED_IN") {
        setStatus("signed_in");
        // Defer: supabase-js must not be called from inside its own callback.
        setTimeout(() => {
          if (!active || saving.current) return;
          saving.current = true;
          void completePendingSave(apiClient, hintStore)
            .catch(() => undefined)
            .finally(() => {
              saving.current = false;
            });
        }, 0);
      } else if (event === "PASSWORD_RECOVERY") {
        // The reset link signs the visitor in with a recovery session. When Supabase sent them
        // to another page (its Site URL, for example), bring them to the form that sets the
        // new password instead of leaving them on a page where nothing happens.
        setStatus("signed_in");
        if (window.location.pathname !== RESET_PASSWORD_PATH) {
          window.location.assign(RESET_PASSWORD_PATH);
        }
      } else if (event === "TOKEN_REFRESHED") {
        if (session !== null) {
          client.realtime.setAuth(session.access_token);
          emit({ type: "token_refreshed", accessToken: session.access_token });
        }
      } else if (event === "SIGNED_OUT") {
        // Hints and the Anonymous_Cookie stay unchanged (Requirements 9.9, 22.11).
        client.realtime.setAuth(null);
        setStatus("signed_out");
        emit({ type: "signed_out" });
      }
    });

    client.auth
      .getSession()
      .then(({ data: sessionData }) => {
        if (!active) return;
        setStatus((current) =>
          current === "loading"
            ? sessionData.session === null
              ? "signed_out"
              : "signed_in"
            : current,
        );
      })
      .catch(() => {
        if (active) setStatus((current) => (current === "loading" ? "signed_out" : current));
      })
      .finally(() => {
        if (active) cleanAuthRedirectFromUrl(window.location, window.history);
      });

    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client, apiClient, hintStore, emit]);

  const signUp = useCallback(
    async (email: string, password: string): Promise<AuthResult> => {
      if (client === null) return { ok: false, category: "other" };
      try {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          // Constant same-origin path. No redirect target is read from any URL (Requirement 22.15).
          options: { emailRedirectTo: `${window.location.origin}/` },
        });
        if (error !== null) return { ok: false, category: classifyAuthError(error) };
        return { ok: true, outcome: data.session !== null ? "signed_in" : "confirmation_required" };
      } catch (error) {
        return { ok: false, category: classifyAuthError(error) };
      }
    },
    [client],
  );

  const signIn = useCallback(
    async (email: string, password: string): Promise<AuthResult> => {
      if (client === null) return { ok: false, category: "other" };
      try {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error !== null) return { ok: false, category: classifyAuthError(error) };
        return { ok: true, outcome: "signed_in" };
      } catch (error) {
        return { ok: false, category: classifyAuthError(error) };
      }
    },
    [client],
  );

  const signOut = useCallback(async (): Promise<void> => {
    if (client === null) return;
    try {
      await client.auth.signOut();
    } catch {
      // The SIGNED_OUT event, when it comes, resets the interface.
    }
  }, [client]);

  const requestPasswordReset = useCallback(
    async (email: string): Promise<AuthResult> => {
      if (client === null) return { ok: false, category: "other" };
      try {
        const { error } = await client.auth.resetPasswordForEmail(email, {
          // Constant same-origin path, like the sign-up redirect (Requirement 22.15).
          redirectTo: `${window.location.origin}${RESET_PASSWORD_PATH}`,
        });
        if (error !== null && classifyAuthError(error) === "network") {
          return { ok: false, category: "network" };
        }
        return { ok: true, outcome: "confirmation_required" };
      } catch (error) {
        return { ok: false, category: classifyAuthError(error) };
      }
    },
    [client],
  );

  const updatePassword = useCallback(
    async (password: string): Promise<AuthResult> => {
      if (client === null) return { ok: false, category: "other" };
      try {
        const { error } = await client.auth.updateUser({ password });
        if (error !== null) return { ok: false, category: classifyAuthError(error) };
        return { ok: true, outcome: "signed_in" };
      } catch (error) {
        return { ok: false, category: classifyAuthError(error) };
      }
    },
    [client],
  );

  const openAuthModal = useCallback((mode: AuthMode = "signin") => setModal({ mode }), []);
  const closeModal = useCallback(() => setModal(null), []);
  const onAuthEvent = useCallback((listener: (event: AuthEvent) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      signedIn: status === "signed_in",
      getAccessToken,
      signUp,
      signIn,
      signOut,
      requestPasswordReset,
      updatePassword,
      openAuthModal,
      onAuthEvent,
    }),
    [
      status,
      getAccessToken,
      signUp,
      signIn,
      signOut,
      requestPasswordReset,
      updatePassword,
      openAuthModal,
      onAuthEvent,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {modal !== null ? (
        <AuthModal
          open
          initialMode={modal.mode}
          onClose={closeModal}
          signUp={signUp}
          signIn={signIn}
          requestPasswordReset={requestPasswordReset}
        />
      ) : null}
    </AuthContext.Provider>
  );
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
