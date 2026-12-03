/**
 * Source_Handles (Requirements 9.5, 10.1). The map is built per request from the
 * pool, never from source text, so a forged handle in retrieved content cannot
 * change the mapping. Callers drop the map after the response is validated.
 */
export interface HandleMap<T extends { readonly canonicalUrl: string }> {
  /** Handles in ascending canonical-URL order. */
  readonly handles: readonly string[];
  readonly sources: ReadonlyMap<string, T>;
  handleOf(canonicalUrl: string): string | undefined;
}

const HANDLE_PATTERN = /^S\d{2,}$/;

function formatHandle(index: number): string {
  return `S${String(index + 1).padStart(2, "0")}`;
}

/** Assigns S01, S02, ... by ascending canonical URL (code-unit order). Duplicates share one handle. */
export function buildHandleMap<T extends { readonly canonicalUrl: string }>(
  sources: readonly T[],
): HandleMap<T> {
  const unique = new Map<string, T>();
  for (const source of sources) {
    if (!unique.has(source.canonicalUrl)) unique.set(source.canonicalUrl, source);
  }
  const urls = [...unique.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const byHandle = new Map<string, T>();
  const byUrl = new Map<string, string>();
  urls.forEach((url, index) => {
    const handle = formatHandle(index);
    byHandle.set(handle, unique.get(url) as T);
    byUrl.set(url, handle);
  });
  return {
    handles: [...byHandle.keys()],
    sources: byHandle,
    handleOf: (canonicalUrl) => byUrl.get(canonicalUrl),
  };
}

/** Exact, case-sensitive lookup. A handle the request did not supply yields undefined. */
export function resolveHandle<T extends { readonly canonicalUrl: string }>(
  map: HandleMap<T>,
  handle: string,
): T | undefined {
  if (!HANDLE_PATTERN.test(handle)) return undefined;
  return map.sources.get(handle);
}
