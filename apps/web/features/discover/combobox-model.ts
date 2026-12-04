import type { DiscoverLanguage } from "./languages.ts";
import type { RegionOption } from "./regions.ts";

/** Pure model of the Region_Combobox and Language_Multiselect (Requirement 40). No DOM. */

/** NFD, combining marks removed, lower case, whitespace collapsed and trimmed. */
export function normalizeForSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Requirement 40.3: containment filter in three stable groups. */
export function rankRegions(query: string, list: readonly RegionOption[]): readonly RegionOption[] {
  const needle = normalizeForSearch(query);
  if (needle === "") return list;
  const prefix: RegionOption[] = [];
  const wordStart: RegionOption[] = [];
  const other: RegionOption[] = [];
  for (const option of list) {
    const label = normalizeForSearch(option.label);
    if (!label.includes(needle)) continue;
    if (label.startsWith(needle)) prefix.push(option);
    else if (label.split(/[\s-]+/).some((word) => word.startsWith(needle))) wordStart.push(option);
    else other.push(option);
  }
  return [...prefix, ...wordStart, ...other];
}

export type Highlight = number | null;
export type HighlightKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

/** Moves the highlight inside `[0, count)` without wrapping. */
export function moveHighlight(current: Highlight, count: number, key: HighlightKey): Highlight {
  if (!Number.isInteger(count) || count <= 0) return null;
  const last = count - 1;
  const valid = current !== null && current >= 0 && current <= last ? current : null;
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return last;
    case "ArrowDown":
      return valid === null
        ? current !== null && current > last
          ? last
          : 0
        : Math.min(valid + 1, last);
    case "ArrowUp":
      return valid === null ? last : Math.max(valid - 1, 0);
  }
}

export interface RegionState {
  readonly text: string;
  readonly open: boolean;
  readonly highlight: Highlight;
}

export interface RegionKeyResult {
  readonly state: RegionState;
  readonly choose: RegionOption | null;
  readonly preventDefault: boolean;
}

/** Key table of Requirement 40.6. Enter prevents default only when it chooses an option. */
export function reduceRegionKey(
  state: RegionState,
  visible: readonly RegionOption[],
  key: string,
): RegionKeyResult {
  const unchanged: RegionKeyResult = { state, choose: null, preventDefault: false };
  switch (key) {
    case "ArrowDown": {
      if (!state.open) {
        return {
          state: { ...state, open: true, highlight: moveHighlight(null, visible.length, "Home") },
          choose: null,
          preventDefault: true,
        };
      }
      return {
        state: { ...state, highlight: moveHighlight(state.highlight, visible.length, "ArrowDown") },
        choose: null,
        preventDefault: true,
      };
    }
    case "ArrowUp": {
      if (!state.open) {
        return {
          state: { ...state, open: true, highlight: moveHighlight(null, visible.length, "End") },
          choose: null,
          preventDefault: true,
        };
      }
      return {
        state: { ...state, highlight: moveHighlight(state.highlight, visible.length, "ArrowUp") },
        choose: null,
        preventDefault: true,
      };
    }
    case "Enter": {
      const option =
        state.open && state.highlight !== null ? (visible[state.highlight] ?? null) : null;
      if (option === null) return unchanged;
      return {
        state: { text: option.label, open: false, highlight: null },
        choose: option,
        preventDefault: true,
      };
    }
    case "Escape":
    case "Tab":
      return state.open
        ? { state: { ...state, open: false, highlight: null }, choose: null, preventDefault: false }
        : unchanged;
    default:
      return unchanged;
  }
}

export const MAX_LANGUAGES = 5;

/**
 * Toggles one language. The result is duplicate-free and in list order. A sixth
 * distinct language leaves the selection unchanged and returns `blocked: true`.
 */
export function toggleLanguage(
  selected: readonly string[],
  code: string,
  list: readonly DiscoverLanguage[],
): { readonly selected: readonly string[]; readonly blocked: boolean } {
  const known = new Set(list.map((language) => language.code));
  const current = new Set(selected.filter((item) => known.has(item)));
  if (!known.has(code)) return { selected: ordered(current, list), blocked: false };
  if (current.has(code)) {
    current.delete(code);
    return { selected: ordered(current, list), blocked: false };
  }
  if (current.size >= MAX_LANGUAGES) return { selected: ordered(current, list), blocked: true };
  current.add(code);
  return { selected: ordered(current, list), blocked: false };
}

function ordered(codes: ReadonlySet<string>, list: readonly DiscoverLanguage[]): string[] {
  return list.filter((language) => codes.has(language.code)).map((language) => language.code);
}

/**
 * Index of the first option, scanning from `from` (inclusive) and wrapping once,
 * whose name starts with the typed buffer. The caller owns the 500 ms window.
 */
export function typeAheadMatch(
  buffer: string,
  list: readonly DiscoverLanguage[],
  from: number,
): number | null {
  const needle = normalizeForSearch(buffer);
  if (needle === "" || list.length === 0) return null;
  const start = Number.isInteger(from) ? ((from % list.length) + list.length) % list.length : 0;
  for (let step = 0; step < list.length; step += 1) {
    const index = (start + step) % list.length;
    const name = list[index]?.name;
    if (name !== undefined && normalizeForSearch(name).startsWith(needle)) return index;
  }
  return null;
}
