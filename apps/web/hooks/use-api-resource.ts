"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { networkClientError, type ClientError } from "../lib/client-error";

/** Structurally identical to the Api_Client result, so this hook does not import the client. */
export type ApiResourceResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ClientError };

export type ResourceState<T> =
  | { readonly status: "loading" }
  | { readonly status: "empty"; readonly data: T }
  | { readonly status: "success"; readonly data: T }
  | { readonly status: "error"; readonly error: ClientError };

export interface UseApiResourceOptions<T> {
  /** Identifies the resource; a change aborts the running load and starts a new one. */
  readonly key: string;
  readonly isEmpty?: (data: T) => boolean;
  readonly enabled?: boolean;
}

const LOADING: ResourceState<never> = { status: "loading" };

/**
 * Holds the four view states of one API resource. Aborts on unmount and on a key
 * change, ignores a result that arrives after its activation ended, and runs
 * `load` once per `retry()` call (Requirement 31.4).
 */
export function useApiResource<T>(
  load: (signal: AbortSignal) => Promise<ApiResourceResult<T>>,
  options: UseApiResourceOptions<T>,
): { readonly state: ResourceState<T>; readonly retry: () => void } {
  const { key, isEmpty, enabled = true } = options;
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{
    readonly key: string;
    readonly attempt: number;
    readonly state: ResourceState<T>;
  } | null>(null);

  // Latest callbacks are read inside the effect without re-running it.
  const loadRef = useRef(load);
  const isEmptyRef = useRef(isEmpty);
  useEffect(() => {
    loadRef.current = load;
    isEmptyRef.current = isEmpty;
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const controller = new AbortController();
    const activation = { key, attempt };
    loadRef
      .current(controller.signal)
      .then(
        (result): ResourceState<T> => {
          if (!result.ok) {
            return { status: "error", error: result.error };
          }
          const empty = isEmptyRef.current?.(result.value) === true;
          return empty
            ? { status: "empty", data: result.value }
            : { status: "success", data: result.value };
        },
        (): ResourceState<T> => ({ status: "error", error: networkClientError() }),
      )
      .then((state) => {
        if (!controller.signal.aborted) {
          setSettled({ ...activation, state });
        }
      });
    return () => controller.abort();
  }, [key, attempt, enabled]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  const state: ResourceState<T> =
    enabled && settled !== null && settled.key === key && settled.attempt === attempt
      ? settled.state
      : LOADING;
  return { state, retry };
}
