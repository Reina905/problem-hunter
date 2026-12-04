import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  MAX_LANGUAGES,
  moveHighlight,
  normalizeForSearch,
  rankRegions,
  reduceRegionKey,
  toggleLanguage,
  typeAheadMatch,
  type RegionState,
} from "./combobox-model.ts";
import { DISCOVER_LANGUAGES } from "./languages.ts";
import { REGION_LIST } from "./regions.ts";

const codes = DISCOVER_LANGUAGES.map((language) => language.code);

describe("normalizeForSearch", () => {
  it("folds case, diacritics, and whitespace", () => {
    expect(normalizeForSearch("  MÉXICO  ")).toBe("mexico");
    expect(normalizeForSearch("New   \t Zealand")).toBe("new zealand");
  });
});

describe("rankRegions (Requirement 40.3, Property 14)", () => {
  it("returns the whole list for an empty or blank query", () => {
    expect(rankRegions("", REGION_LIST)).toBe(REGION_LIST);
    expect(rankRegions("   ", REGION_LIST)).toBe(REGION_LIST);
  });

  it("orders prefix, then word-start, then other containment, in list order", () => {
    const labels = rankRegions("a", REGION_LIST).map((entry) => entry.label);
    const prefixCount = labels.filter((l) => normalizeForSearch(l).startsWith("a")).length;
    expect(labels.slice(0, prefixCount).every((l) => normalizeForSearch(l).startsWith("a"))).toBe(
      true,
    );
    const asia = rankRegions("asia", REGION_LIST).map((entry) => entry.label);
    expect(asia[0]).toBe("South Asia");
    expect(asia[1]).toBe("East and Southeast Asia");
  });

  it("places a word-start match before a mid-word match", () => {
    // "Asia" starts a word in both Asian regions; "as" sits mid-word in "Middle East".
    const ranked = rankRegions("as", REGION_LIST).map((entry) => entry.label);
    expect(ranked).toEqual(["South Asia", "East and Southeast Asia", "Middle East"]);
    // A prefix match comes before a word-start match.
    expect(rankRegions("east", REGION_LIST).map((entry) => entry.label)).toEqual([
      "East and Southeast Asia",
      "Middle East",
    ]);
  });

  it("folds case and diacritics identically", () => {
    const expected = rankRegions("oceania", REGION_LIST);
    expect(expected.map((e) => e.label)).toEqual(["Oceania"]);
    expect(rankRegions("OCÉANIA", REGION_LIST)).toEqual(expected);
    expect(rankRegions("  océania ", REGION_LIST)).toEqual(expected);
  });

  it("returns nothing for text that matches no entry", () => {
    expect(rankRegions("Patagonia", REGION_LIST)).toEqual([]);
    expect(rankRegions("x".repeat(200), REGION_LIST)).toEqual([]);
  });

  it("is total and only returns containing entries for any text", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (query) => {
        const result = rankRegions(query, REGION_LIST);
        const needle = normalizeForSearch(query);
        for (const entry of result) {
          expect(normalizeForSearch(entry.label).includes(needle)).toBe(true);
        }
        expect(rankRegions(query.toUpperCase(), REGION_LIST).length).toBeGreaterThanOrEqual(0);
      }),
    );
  });
});

describe("moveHighlight (Property 14)", () => {
  it("does not wrap at either end", () => {
    expect(moveHighlight(4, 5, "ArrowDown")).toBe(4);
    expect(moveHighlight(0, 5, "ArrowUp")).toBe(0);
  });

  it("starts at the first or last entry from no highlight", () => {
    expect(moveHighlight(null, 5, "ArrowDown")).toBe(0);
    expect(moveHighlight(null, 5, "ArrowUp")).toBe(4);
    expect(moveHighlight(2, 5, "Home")).toBe(0);
    expect(moveHighlight(2, 5, "End")).toBe(4);
  });

  it("returns null for an empty list", () => {
    expect(moveHighlight(null, 0, "ArrowDown")).toBeNull();
    expect(moveHighlight(3, 0, "End")).toBeNull();
  });

  it("stays null or inside [0, count) for any key sequence", () => {
    const keys = fc.constantFrom("ArrowDown", "ArrowUp", "Home", "End" as const);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.array(keys, { maxLength: 40 }),
        (count, seq) => {
          let current: number | null = null;
          for (const key of seq) {
            current = moveHighlight(current, count, key);
            if (current !== null) {
              expect(current).toBeGreaterThanOrEqual(0);
              expect(current).toBeLessThan(count);
            }
          }
        },
      ),
    );
  });
});

describe("reduceRegionKey (Requirement 40.6)", () => {
  const visible = REGION_LIST.slice(0, 3);
  const closed: RegionState = { text: "ab", open: false, highlight: null };
  const open: RegionState = { text: "ab", open: true, highlight: 1 };

  it("ArrowDown opens on the first option when closed and moves next when open", () => {
    const opened = reduceRegionKey(closed, visible, "ArrowDown");
    expect(opened.state).toEqual({ text: "ab", open: true, highlight: 0 });
    expect(opened.preventDefault).toBe(true);
    expect(reduceRegionKey(open, visible, "ArrowDown").state.highlight).toBe(2);
  });

  it("ArrowUp opens on the last option when closed and moves previous when open", () => {
    expect(reduceRegionKey(closed, visible, "ArrowUp").state).toEqual({
      text: "ab",
      open: true,
      highlight: 2,
    });
    expect(reduceRegionKey(open, visible, "ArrowUp").state.highlight).toBe(0);
  });

  it("Enter chooses the highlighted option and prevents default", () => {
    const result = reduceRegionKey(open, visible, "Enter");
    expect(result.choose).toBe(visible[1]);
    expect(result.state).toEqual({ text: visible[1]?.label, open: false, highlight: null });
    expect(result.preventDefault).toBe(true);
  });

  it("Enter without a highlighted option or when closed lets the form submit", () => {
    for (const state of [{ ...open, highlight: null }, { ...closed }]) {
      const result = reduceRegionKey(state, visible, "Enter");
      expect(result.choose).toBeNull();
      expect(result.preventDefault).toBe(false);
      expect(result.state).toEqual(state);
    }
  });

  it("Escape and Tab close, keep the text, and never choose", () => {
    for (const key of ["Escape", "Tab"]) {
      const result = reduceRegionKey(open, visible, key);
      expect(result.state.open).toBe(false);
      expect(result.state.text).toBe("ab");
      expect(result.choose).toBeNull();
      expect(result.preventDefault).toBe(false);
    }
  });

  it("leaves Home, End, and printable keys to the input", () => {
    for (const key of ["Home", "End", "a"]) {
      const result = reduceRegionKey(open, visible, key);
      expect(result).toEqual({ state: open, choose: null, preventDefault: false });
    }
  });

  it("opens without a highlight when no option is visible", () => {
    expect(reduceRegionKey(closed, [], "ArrowDown").state).toEqual({
      text: "ab",
      open: true,
      highlight: null,
    });
  });
});

describe("toggleLanguage (Requirement 40.10, Property 14)", () => {
  it("selects in Language_List order whatever the click order", () => {
    let selected: readonly string[] = [];
    for (const code of ["ko", "en", "fr"])
      selected = toggleLanguage(selected, code, DISCOVER_LANGUAGES).selected;
    expect(selected).toEqual(["en", "fr", "ko"]);
  });

  it("blocks a sixth distinct language and leaves the selection unchanged", () => {
    const five = codes.slice(0, MAX_LANGUAGES);
    const result = toggleLanguage(five, codes[5] as string, DISCOVER_LANGUAGES);
    expect(result).toEqual({ selected: five, blocked: true });
  });

  it("still removes a language when five are selected", () => {
    const five = codes.slice(0, MAX_LANGUAGES);
    const result = toggleLanguage(five, "en", DISCOVER_LANGUAGES);
    expect(result.blocked).toBe(false);
    expect(result.selected).toHaveLength(4);
  });

  it("ignores an unknown code", () => {
    expect(toggleLanguage(["en"], "xx", DISCOVER_LANGUAGES)).toEqual({
      selected: ["en"],
      blocked: false,
    });
  });

  it("stays duplicate-free, capped, ordered, and reversible for any toggle sequence", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...codes), { maxLength: 60 }), (sequence) => {
        let selected: readonly string[] = [];
        for (const code of sequence) {
          const step = toggleLanguage(selected, code, DISCOVER_LANGUAGES);
          if (step.blocked) {
            expect(step.selected).toEqual(selected);
          } else {
            const back = toggleLanguage(step.selected, code, DISCOVER_LANGUAGES);
            if (!back.blocked) expect(back.selected).toEqual(selected);
          }
          selected = step.selected;
          expect(new Set(selected).size).toBe(selected.length);
          expect(selected.length).toBeLessThanOrEqual(MAX_LANGUAGES);
          const indexes = selected.map((code) => codes.indexOf(code));
          expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
        }
      }),
    );
  });
});

describe("typeAheadMatch (Requirement 40.9)", () => {
  it("finds the first option starting with the buffer", () => {
    expect(typeAheadMatch("s", DISCOVER_LANGUAGES, 0)).toBe(1);
    expect(typeAheadMatch("sw", DISCOVER_LANGUAGES, 0)).toBe(8);
  });

  it("continues after the current option and wraps", () => {
    expect(typeAheadMatch("s", DISCOVER_LANGUAGES, 2)).toBe(8);
    expect(typeAheadMatch("e", DISCOVER_LANGUAGES, 1)).toBe(0);
  });

  it("is case-insensitive and returns null for no match or an empty buffer", () => {
    expect(typeAheadMatch("KOR", DISCOVER_LANGUAGES, 0)).toBe(17);
    expect(typeAheadMatch("q", DISCOVER_LANGUAGES, 0)).toBeNull();
    expect(typeAheadMatch("", DISCOVER_LANGUAGES, 0)).toBeNull();
    expect(typeAheadMatch("e", [], 0)).toBeNull();
  });
});
