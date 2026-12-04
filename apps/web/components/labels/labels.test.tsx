// @vitest-environment jsdom
import { render, screen, cleanup } from "@testing-library/react";
import { AUDIT_STATUSES, CONTENT_KINDS } from "@problem-hunter/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { KindMarker } from "./KindMarker";
import { Legend } from "./Legend";
import { StatusBadge } from "./StatusBadge";
import { KIND_MARKERS, STATUS_BADGES } from "./label-tables.ts";

afterEach(cleanup);

// Property 10: Content_Kind and Audit_Status markers are fixed and pairwise distinct.
const FIXED_KINDS = {
  fact: ["Fact", "check-circle", "solid"],
  interpretation: ["Interpretation", "speech-bubble", "double"],
  estimate: ["AI estimate", "gauge", "dotted"],
  hypothesis: ["Hypothesis", "question-mark", "dashed"],
} as const;

const FIXED_STATUSES = {
  verified: ["Verified", "seal-check"],
  partially_supported: ["Partially Supported", "circle-half"],
  unsupported: ["Unsupported", "circle-dashed"],
  contradicted: ["Contradicted", "octagon-cross"],
  needs_review: ["Needs Review", "magnifier"],
} as const;

describe("KindMarker", () => {
  it.each(CONTENT_KINDS)("renders the fixed label, icon, and border of %s", (kind) => {
    const { container } = render(<KindMarker kind={kind} />);
    const [label, icon, border] = FIXED_KINDS[kind];
    const marker = container.querySelector<HTMLElement>(".kind");
    expect(marker?.dataset.kind).toBe(kind);
    expect(marker?.dataset.icon).toBe(icon);
    expect(marker?.dataset.border).toBe(border);
    expect(screen.getByText(label)).toBeTruthy();
    expect(marker?.querySelector("svg")?.getAttribute("data-icon")).toBe(icon);
    expect(marker?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(marker?.style.borderStyle).toBe(border);
    expect(parseInt(marker?.style.borderWidth ?? "0", 10)).toBeGreaterThanOrEqual(2);
  });

  it("has a table equal to the fixed one and pairwise distinct on label, icon, and border", () => {
    for (const kind of CONTENT_KINDS) {
      const entry = KIND_MARKERS[kind];
      expect([entry.label, entry.icon, entry.border]).toEqual([...FIXED_KINDS[kind]]);
      expect(entry.borderWidthPx).toBeGreaterThanOrEqual(2);
    }
    for (const field of ["label", "icon", "border"] as const) {
      const values = CONTENT_KINDS.map((kind) => KIND_MARKERS[kind][field]);
      expect(new Set(values).size).toBe(CONTENT_KINDS.length);
    }
  });
});

describe("StatusBadge", () => {
  it.each(AUDIT_STATUSES)(
    "renders the fixed text and icon of %s with a matching accessible name",
    (status) => {
      const { container } = render(<StatusBadge status={status} />);
      const [text, icon] = FIXED_STATUSES[status];
      expect(screen.getByText(text)).toBeTruthy();
      expect(container.querySelector("svg")?.getAttribute("data-icon")).toBe(icon);
      const badge = screen.getByRole("img", { name: new RegExp(text) });
      expect(badge.getAttribute("aria-label")).toBe(`Audit status: ${text}`);
    },
  );

  it("has a table equal to the fixed one and pairwise distinct on text and icon", () => {
    for (const status of AUDIT_STATUSES) {
      expect([STATUS_BADGES[status].text, STATUS_BADGES[status].icon]).toEqual([
        ...FIXED_STATUSES[status],
      ]);
    }
    for (const field of ["text", "icon"] as const) {
      const values = AUDIT_STATUSES.map((status) => STATUS_BADGES[status][field]);
      expect(new Set(values).size).toBe(AUDIT_STATUSES.length);
    }
  });

  it("renders exactly the status it receives, whatever its neighbours", () => {
    render(
      <>
        <StatusBadge status="contradicted" />
        <StatusBadge status="verified" />
      </>,
    );
    expect(screen.getAllByRole("img").map((el) => el.getAttribute("data-status"))).toEqual([
      "contradicted",
      "verified",
    ]);
  });
});

describe("Legend", () => {
  it("is a disclosure listing four kind markers and five status badges", () => {
    const { container } = render(<Legend />);
    expect(container.querySelector("details#legend")).not.toBeNull();
    expect(container.querySelectorAll(".kind")).toHaveLength(4);
    expect(container.querySelectorAll(".status-badge")).toHaveLength(5);
    expect(screen.getByText(/^The audit is an automated check/)).toBeTruthy();
  });
});
