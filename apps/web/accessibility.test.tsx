// @vitest-environment jsdom
/**
 * Accessibility component tests (Requirement 30.1 to 30.5, 30.8). Every query is
 * by role and accessible name (or label text); no test identifiers are used.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  ResearchCreateClientResponse,
  OpportunityCard as Card,
} from "@problem-hunter/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./lib/api-client";
import { makeHintStore } from "./lib/hint-store";
import { STATUS_BADGES, STATUS_ORDER } from "./components/labels/label-tables";
import { StatusBadge } from "./components/labels/StatusBadge";
import { NavBar } from "./components/shell/NavBar";
import { AuthModal } from "./features/auth/AuthModal";
import { DiscoverForm } from "./features/discover/DiscoverForm";
import { OpportunityCard } from "./features/opportunities/OpportunityCard";
import { OpportunityExplorer } from "./features/opportunities/OpportunityExplorer";
import { ProgressExperience } from "./features/progress/ProgressExperience";
import type { ResearchProgress } from "./features/progress/use-research-progress";

const navigation = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));
const auth = vi.hoisted(() => ({
  status: "signed_out",
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("./features/auth/AuthProvider", () => ({ useAuth: () => auth }));

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const PAIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  navigation.pathname = "/";
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function headingLevels(root: ParentNode = document.body): number[] {
  return screen
    .getAllByRole("heading")
    .filter((heading) => root.contains(heading))
    .map((heading) => Number(heading.tagName.slice(1)));
}

function expectNoSkippedLevels(levels: readonly number[]): void {
  expect(levels[0]).toBe(1);
  levels.forEach((level, index) => {
    if (index > 0) expect(level - (levels[index - 1] as number)).toBeLessThanOrEqual(1);
  });
}

describe("Navigation", () => {
  it("is a named landmark whose controls all have accessible names", () => {
    render(<NavBar />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("link", { name: "Problem Hunter" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Discover" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Library" })).toBeTruthy();
    expect(within(nav).queryByRole("link", { name: "Discover a problem" })).toBeNull();
    // Icon-only controls (menu toggle, theme toggle) are named by their action.
    expect(within(nav).getByRole("button", { name: "Open menu" })).toBeTruthy();
    expect(
      within(nav).getByRole("button", { name: /^Switch to (dark|light) theme$/ }),
    ).toBeTruthy();
    within(nav)
      .getAllByRole("button")
      .forEach((button) =>
        expect(button.getAttribute("aria-label") ?? button.textContent).toBeTruthy(),
      );
  });

  it("marks the current page with aria-current", () => {
    navigation.pathname = "/discover";
    render(<NavBar />);
    expect(screen.getByRole("link", { name: "Discover" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getByRole("link", { name: "Library" }).getAttribute("aria-current")).toBeNull();
  });
});

describe("Discover_Form", () => {
  it("labels every control and exposes the languages as a labelled multiselect", () => {
    render(<DiscoverForm api={{} as ApiClient} hints={makeHintStore(null, () => 1)} />);
    expect(screen.getByRole("combobox", { name: "Region" }).getAttribute("aria-required")).toBe(
      "true",
    );
    expect(screen.getByRole("textbox", { name: "Audience" }).getAttribute("aria-required")).toBe(
      "true",
    );
    expect(screen.getByRole("textbox", { name: "Industry (optional)" })).toBeTruthy();
    const languages = screen.getByRole("combobox", { name: "Languages" });
    expect(languages.getAttribute("aria-haspopup")).toBe("listbox");
    fireEvent.click(languages);
    const listbox = screen.getByRole("listbox", { name: "Languages" });
    expect(listbox.getAttribute("aria-multiselectable")).toBe("true");
    expect(within(listbox).getAllByRole("option").length).toBeGreaterThan(1);
    expect(within(listbox).getByRole("option", { name: "Spanish" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discover a problem" })).toBeTruthy();
  });

  it("announces form errors through an alert and links each error to its field", () => {
    render(<DiscoverForm api={{} as ApiClient} hints={makeHintStore(null, () => 1)} />);
    fireEvent.click(screen.getByRole("button", { name: "Discover a problem" }));
    expect(screen.getByRole("alert").textContent).not.toBe("");
    const region = screen.getByRole("combobox", { name: "Region" });
    expect(region.getAttribute("aria-invalid")).toBe("true");
    const describedBy = region.getAttribute("aria-describedby") as string;
    expect(document.getElementById(describedBy)?.textContent).toBeTruthy();
  });

  it("marks the form busy while the research starts", async () => {
    const createResearch = vi.fn(() => new Promise(() => undefined));
    render(
      <DiscoverForm
        api={{ createResearch } as unknown as ApiClient}
        hints={makeHintStore(null, () => 1)}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Region" }), {
      target: { value: "Latin America" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Audience" }), {
      target: { value: "Nurses" },
    });
    fireEvent.click(screen.getByRole("combobox", { name: "Languages" }));
    fireEvent.click(screen.getByRole("option", { name: "Spanish" }));
    const submit = screen.getByRole("button", { name: "Discover a problem" });
    expect(submit.closest("form")?.getAttribute("aria-busy")).toBe("false");
    fireEvent.click(submit);
    const busy = await screen.findByRole("button", { name: "Starting research…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.closest("form")?.getAttribute("aria-busy")).toBe("true");
  });
});

describe("Auth_Modal", () => {
  function renderModal() {
    return render(
      <AuthModal
        open
        initialMode="signin"
        onClose={() => undefined}
        signIn={vi.fn()}
        signUp={vi.fn()}
      />,
    );
  }

  it("is a named modal dialog with labelled fields and a named close control", () => {
    renderModal();
    const dialog = screen.getByRole("dialog", { name: "Sign in" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(within(dialog).getByRole("heading", { name: "Sign in", level: 2 })).toBeTruthy();
    expect(within(dialog).getByRole("textbox", { name: "Email" })).toBeTruthy();
    expect(within(dialog).getByLabelText("Password")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Create an account instead" })).toBeTruthy();
  });

  it("moves focus into the dialog and links field errors to their inputs", () => {
    renderModal();
    const dialog = screen.getByRole("dialog", { name: "Sign in" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in" }));
    const email = within(dialog).getByRole("textbox", { name: "Email" });
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const describedBy = email.getAttribute("aria-describedby") as string;
    expect(document.getElementById(describedBy)?.textContent).toBeTruthy();
  });
});

describe("Progress_Experience", () => {
  const STAGES = [
    "audience_research",
    "pain_discovery",
    "pain_validation",
    "market_research",
    "market_gap_analysis",
    "opportunity_generation",
    "opportunity_evaluation",
    "evidence_audit",
  ] as const;

  function view(status: string, stageIndex: number | null): ResearchCreateClientResponse {
    return {
      session: { id: SESSION, status },
      progress: {
        status,
        currentStageIndex: stageIndex,
        activeAgentType: null,
        stages: STAGES.map((stage, index) => ({
          stage,
          state:
            stageIndex === null
              ? "pending"
              : index + 1 < stageIndex
                ? "completed"
                : index + 1 === stageIndex
                  ? "running"
                  : "pending",
        })),
        sourcesFound: 0,
        sourcesReusedFromCache: 0,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    } as unknown as ResearchCreateClientResponse;
  }

  function progress(
    value: ResearchCreateClientResponse | null,
    announcement = "",
  ): ResearchProgress {
    return {
      view: value,
      pollState: null,
      announcement,
      retry: () => undefined,
      switchIdentityAfterSave: () => undefined,
    };
  }

  const build = (value: ResearchCreateClientResponse | null, announcement = "") => (
    <ProgressExperience
      sessionId={SESSION}
      progress={progress(value, announcement)}
      api={{ getResults: () => new Promise(() => undefined) } as never}
      hints={makeHintStore(null, () => 1)}
      signedIn={false}
    />
  );

  function liveRegions(): HTMLElement[] {
    return screen.getAllByRole("status").filter((el) => el.getAttribute("aria-atomic") === "true");
  }

  it("is a named section with a named ordered list and one current step", () => {
    render(build(view("pain_validation", 3)));
    expect(screen.getByRole("region", { name: "Research progress" })).toBeTruthy();
    const items = within(screen.getByRole("list", { name: "Research stages" })).getAllByRole(
      "listitem",
    );
    expect(items).toHaveLength(8);
    expect(items.filter((item) => item.getAttribute("aria-current") === "step")).toHaveLength(1);
  });

  it("shows the loading state as a busy, named status", () => {
    render(build(null));
    const loading = screen.getByRole("status", { name: "Loading research progress" });
    expect(loading.getAttribute("aria-busy")).toBe("true");
  });

  it("announces only changes of the announcement, not each poll", () => {
    const { rerender } = render(build(view("pending", null), "Research is waiting to start."));
    expect(liveRegions()).toHaveLength(1);
    const region = liveRegions()[0] as HTMLElement;
    expect(region.textContent).toBe("Research is waiting to start.");

    // A poll that delivers a new view object with the same announcement changes nothing.
    rerender(build(view("pending", null), "Research is waiting to start."));
    expect(liveRegions()[0]).toBe(region);
    expect(region.textContent).toBe("Research is waiting to start.");

    rerender(build(view("pain_discovery", 2), "Stage 2 of 8: Pain Discovery"));
    expect(liveRegions()[0]).toBe(region);
    expect(region.textContent).toBe("Stage 2 of 8: Pain Discovery");

    // The stage list and the source counts are not themselves live regions.
    const list = screen.getByRole("list", { name: "Research stages" });
    expect(region.contains(list)).toBe(false);
    expect(list.closest("[aria-live]")).toBeNull();
  });
});

describe("Opportunity_Card and Status_Badge", () => {
  const card: Card = {
    opportunityId: "00000000-0000-4000-8000-000000000001",
    painPointId: PAIN,
    painPointTitle: "Slow invoices",
    name: "InvoiceNudge",
    shortDescription: "Reminds clients to pay.",
    auditStatus: "verified",
    sourceIndicator: { sourceCount: 3, sourceTypes: ["community", "web"] },
  } as Card;

  it("exposes a named article, a named source link, and a See more link naming the opportunity", () => {
    render(<OpportunityCard sessionId={SESSION} card={card} preliminary={false} />);
    const article = screen.getByRole("article", { name: "InvoiceNudge" });
    expect(within(article).getByRole("heading", { name: "InvoiceNudge" })).toBeTruthy();
    expect(within(article).getByRole("img", { name: "Audit status: Verified" })).toBeTruthy();
    const sources = within(article).getByRole("link", {
      name: /^Sources for InvoiceNudge: 3 sources/,
    });
    expect(sources.getAttribute("href")).toContain(`/research/${SESSION}/evidence`);
    const more = within(article).getByRole("link", { name: "See more: InvoiceNudge" });
    expect(more.getAttribute("href")).toBe(
      `/research/${SESSION}/opportunities/${card.opportunityId}`,
    );
  });

  it("names every Status_Badge status in text, not by color alone", () => {
    for (const status of STATUS_ORDER) {
      const { unmount } = render(<StatusBadge status={status} />);
      expect(
        screen.getByRole("img", { name: `Audit status: ${STATUS_BADGES[status].text}` }),
      ).toBeTruthy();
      unmount();
    }
  });
});

describe("Opportunity_Explorer page structure", () => {
  const cards = [1, 2].map((n) => ({
    opportunityId: `00000000-0000-4000-8000-00000000000${n}`,
    painPointId: PAIN,
    painPointTitle: "Slow invoices",
    name: `Opportunity ${n}`,
    shortDescription: `Description ${n}`,
    auditStatus: "verified",
    sourceIndicator: { sourceCount: 1, sourceTypes: ["community"] },
  }));

  function api(result: unknown) {
    return {
      getResults: vi.fn().mockResolvedValue(result),
      getStatus: vi.fn().mockResolvedValue({
        ok: true,
        value: { session: { id: SESSION, status: "completed", isSaved: false } },
      }),
    } as unknown as ApiClient;
  }

  it("has one h1, no skipped heading levels, and a labelled filter", async () => {
    render(
      <OpportunityExplorer
        sessionId={SESSION}
        hints={makeHintStore(null, () => 1)}
        api={api({
          ok: true,
          value: {
            sessionId: SESSION,
            sessionStatus: "completed",
            resultsComplete: true,
            data: { opportunities: cards },
          },
        })}
      />,
    );
    await screen.findByRole("article", { name: "Opportunity 1" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expectNoSkippedLevels(headingLevels());
    expect(screen.getByRole("combobox", { name: "Audit status" })).toBeTruthy();
  });

  it("marks the loading state busy before the data arrives", async () => {
    render(
      <OpportunityExplorer
        sessionId={SESSION}
        hints={makeHintStore(null, () => 1)}
        api={api(new Promise(() => undefined))}
      />,
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("status").some((el) => el.getAttribute("aria-busy") === "true"),
      ).toBe(true),
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
});
