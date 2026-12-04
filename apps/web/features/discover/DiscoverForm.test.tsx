// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../lib/api-client";
import { toClientError, networkClientError } from "../../lib/client-error";
import { makeHintStore, type HintStore } from "../../lib/hint-store";
import { DiscoverForm } from "./DiscoverForm";
import {
  ACTIVE_RESEARCH_MESSAGE,
  DISCOVER_PLACEHOLDERS,
  RULE_MESSAGES,
  SUBMIT_ERROR_MESSAGE,
  validateDiscoverValues,
} from "./discover-model";
import { DISCOVER_LANGUAGES } from "./languages";

const push = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ signedIn: false }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ signedIn: auth.signedIn, getAccessToken: () => Promise.resolve(null) }),
}));

const SESSION_ID = "3f2b8c1e-6d4a-4b7e-9c10-5a1e2d3f4b5c";
const OTHER_ID = "4a3b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6c";
const EXPIRES = "2999-01-01T00:00:00.000Z";

type CreateResult = Awaited<ReturnType<ApiClient["createResearch"]>>;

function created(expires: string | undefined = EXPIRES): CreateResult {
  return {
    ok: true,
    value: { session: { id: SESSION_ID }, progress: {}, anonymousExpiresAt: expires },
  } as unknown as CreateResult;
}

function failed(error: ReturnType<typeof networkClientError>): CreateResult {
  return { ok: false, error };
}

function fakeApi(...results: Array<CreateResult | Promise<CreateResult>>) {
  const queue = [...results];
  const createResearch = vi.fn(() =>
    Promise.resolve(queue.shift() ?? failed(networkClientError())),
  );
  return { api: { createResearch } as unknown as ApiClient, createResearch };
}

function memoryHints(): HintStore {
  return makeHintStore(null, () => 1_000);
}

function fill(region: string, audience: string, language = "Spanish", industry?: string) {
  fireEvent.change(screen.getByLabelText("Region"), { target: { value: region } });
  fireEvent.change(screen.getByLabelText("Audience"), { target: { value: audience } });
  chooseLanguage(language);
  if (industry !== undefined) {
    fireEvent.change(screen.getByLabelText("Industry (optional)"), {
      target: { value: industry },
    });
  }
}

function chooseLanguage(name: string) {
  const combobox = screen.getByRole("combobox", { name: "Languages" });
  if (combobox.getAttribute("aria-expanded") !== "true") fireEvent.click(combobox);
  fireEvent.click(screen.getByRole("option", { name }));
}

const submit = () =>
  fireEvent.click(screen.getByRole("button", { name: /discover a problem|starting/i }));

beforeEach(() => {
  auth.signedIn = false;
  push.mockReset();
});
afterEach(() => cleanup());

describe("validateDiscoverValues", () => {
  const valid = {
    region: "Latin America",
    audience: "freelance designers",
    industry: "",
    languages: ["es"],
  };

  it("accepts valid values and drops an empty industry", () => {
    const result = validateDiscoverValues(valid);
    expect(result).toEqual({
      ok: true,
      configuration: {
        region: "Latin America",
        audience: "freelance designers",
        languages: ["es"],
      },
    });
  });

  it.each([
    ["too_short", { ...valid, audience: "a" }, "audience"],
    ["too_long", { ...valid, region: "r".repeat(101) }, "region"],
    ["forbidden_character", { ...valid, audience: "bad\u0007text" }, "audience"],
    ["too_few_languages", { ...valid, languages: [] }, "languages"],
    [
      "too_many_languages",
      { ...valid, languages: ["en", "es", "pt", "fr", "de", "it"] },
      "languages",
    ],
    ["invalid_language_code", { ...valid, languages: ["english"] }, "languages"],
    ["invalid_type", { ...valid, languages: [1] as unknown as string[] }, "languages"],
  ])("maps %s to its fixed message", (rule, values, field) => {
    const result = validateDiscoverValues(values);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.messages[field as "audience"]).toBe(RULE_MESSAGES[rule]);
      expect(result.firstFailingField).toBe(field);
    }
  });
});

describe("DiscoverForm", () => {
  it("prefills the form from a stopped research named by fromSessionId", async () => {
    const getStatus = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        session: {
          id: SESSION_ID,
          configuration: {
            region: "Latin America",
            audience: "Nurses",
            industry: "Healthcare",
            languages: ["es"],
          },
        },
      },
    });
    const api = { createResearch: vi.fn(), getStatus } as unknown as ApiClient;
    render(<DiscoverForm api={api} hints={memoryHints()} fromSessionId={SESSION_ID} />);
    await waitFor(() =>
      expect((screen.getByLabelText("Audience") as HTMLInputElement).value).toBe("Nurses"),
    );
    expect((screen.getByLabelText("Region") as HTMLInputElement).value).toBe("Latin America");
    expect((screen.getByLabelText("Industry (optional)") as HTMLInputElement).value).toBe(
      "Healthcare",
    );
    expect(getStatus).toHaveBeenCalledWith(SESSION_ID, "anonymous");
  });

  it("leaves the form empty when the stopped research cannot be read", async () => {
    const getStatus = vi.fn().mockResolvedValue({ ok: false, error: networkClientError() });
    const api = { createResearch: vi.fn(), getStatus } as unknown as ApiClient;
    render(<DiscoverForm api={api} hints={memoryHints()} fromSessionId={SESSION_ID} />);
    await waitFor(() => expect(getStatus).toHaveBeenCalled());
    expect((screen.getByLabelText("Audience") as HTMLInputElement).value).toBe("");
  });

  it("shows the four Field_Placeholders while the fields are empty", () => {
    const { api } = fakeApi();
    const { container } = render(<DiscoverForm api={api} hints={memoryHints()} />);
    expect((screen.getByLabelText("Region") as HTMLInputElement).placeholder).toBe(
      DISCOVER_PLACEHOLDERS.region,
    );
    expect((screen.getByLabelText("Audience") as HTMLInputElement).placeholder).toBe(
      DISCOVER_PLACEHOLDERS.audience,
    );
    expect((screen.getByLabelText("Industry (optional)") as HTMLInputElement).placeholder).toBe(
      DISCOVER_PLACEHOLDERS.industry,
    );
    expect(container.textContent).toContain(DISCOVER_PLACEHOLDERS.languages);
  });

  it("rejects a region that is not in the list, such as a country, and sends nothing", () => {
    const { api, createResearch } = fakeApi(created());
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Chile", "freelance designers");
    submit();
    expect(screen.getByText("Choose a region from the list.")).toBeTruthy();
    expect(createResearch).not.toHaveBeenCalled();
  });

  it("offers 18 languages and only the four fields", () => {
    expect(DISCOVER_LANGUAGES).toHaveLength(18);
    const { api } = fakeApi();
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
    expect(screen.getAllByRole("textbox")).toHaveLength(2);
    fireEvent.click(screen.getByRole("combobox", { name: "Languages" }));
    expect(screen.getAllByRole("option")).toHaveLength(18);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText(/scope|provider|source/i)).toBeNull();
  });

  it("shows messages with aria-invalid and aria-describedby, and focuses the first failing field", () => {
    const { api, createResearch } = fakeApi();
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    submit();
    const region = screen.getByLabelText("Region");
    const audience = screen.getByLabelText("Audience");
    for (const input of [region, audience]) {
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const describedBy = input.getAttribute("aria-describedby") ?? "";
      expect(document.getElementById(describedBy)?.textContent).toBe(RULE_MESSAGES.too_short);
    }
    const firstLanguage = screen.getByRole("combobox", { name: "Languages" });
    expect(firstLanguage.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(firstLanguage.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toBe(RULE_MESSAGES.too_few_languages);
    expect(document.activeElement).toBe(region);
    expect(createResearch).not.toHaveBeenCalled();
  });

  it("does not echo an entered value in any message", () => {
    const { api } = fakeApi();
    const { container } = render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "SecretAudience\u0007", "Spanish");
    submit();
    expect(container.textContent).not.toContain("SecretAudience");
    expect(screen.getByLabelText("Audience").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Audience"));
  });

  it("sends only the four fields as anonymous and omits an empty industry", async () => {
    const { api, createResearch } = fakeApi(created());
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("  latin   america ", "freelance   designers", "Spanish");
    submit();
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(createResearch).toHaveBeenCalledTimes(1);
    expect(createResearch).toHaveBeenCalledWith(
      { region: "Latin America", audience: "freelance designers", languages: ["es"] },
      "anonymous",
    );
  });

  it("sends the industry and the user identity when signed in", async () => {
    auth.signedIn = true;
    const { api, createResearch } = fakeApi(created(undefined));
    const hints = memoryHints();
    render(<DiscoverForm api={api} hints={hints} />);
    fill("Latin America", "freelance designers", "English", "Design");
    submit();
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/research/${SESSION_ID}`));
    expect(createResearch).toHaveBeenCalledWith(
      {
        region: "Latin America",
        audience: "freelance designers",
        industry: "Design",
        languages: ["en"],
      },
      "user",
    );
    expect(hints.get(SESSION_ID)?.kind).toBe("user");
  });

  it("records the anonymous hint before navigating", async () => {
    const { api } = fakeApi(created());
    const hints = memoryHints();
    let hintKnownAtNavigation: unknown = "unset";
    push.mockImplementation(() => {
      hintKnownAtNavigation = hints.get(SESSION_ID);
    });
    render(<DiscoverForm api={api} hints={hints} />);
    fill("Latin America", "freelance designers");
    submit();
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/research/${SESSION_ID}`));
    expect(hintKnownAtNavigation).toMatchObject({
      kind: "anonymous",
      sessionId: SESSION_ID,
      anonymousExpiresAt: EXPIRES,
    });
  });

  it("disables the submit control while pending and sends no second request", async () => {
    let release: (value: CreateResult) => void = () => undefined;
    const gate = new Promise<CreateResult>((resolve) => {
      release = resolve;
    });
    const { api, createResearch } = fakeApi(gate);
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "freelance designers");
    submit();
    const button = await screen.findByRole("button", { name: /starting research/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(button.closest("form") as HTMLFormElement);
    fireEvent.click(button);
    expect(createResearch).toHaveBeenCalledTimes(1);
    release(created());
    await waitFor(() => expect(push).toHaveBeenCalled());
  });

  it("repeats the request once after a cleared cookie (AUTHENTICATION_REQUIRED)", async () => {
    const auth401 = failed(toClientError(401, "AUTHENTICATION_REQUIRED", null, "research-create"));
    const { api, createResearch } = fakeApi(auth401, created());
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "freelance designers");
    submit();
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(createResearch).toHaveBeenCalledTimes(2);
  });

  it("repeats only once when the repeat also fails", async () => {
    const auth401 = failed(toClientError(401, "AUTHENTICATION_REQUIRED", null, "research-create"));
    const { api, createResearch } = fakeApi(auth401, auth401);
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "freelance designers");
    submit();
    await screen.findByText(SUBMIT_ERROR_MESSAGE);
    expect(createResearch).toHaveBeenCalledTimes(2);
  });

  it("tells the visitor an active research exists and links to the known one", async () => {
    const limit = failed(toClientError(429, "LIMIT_EXCEEDED", null, "research-create"));
    const { api } = fakeApi(limit);
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    } as unknown as Storage;
    const hints = makeHintStore(storage, () => 1_000);
    hints.record({ sessionId: OTHER_ID, kind: "user", recordedAt: 500 });
    vi.spyOn(window, "localStorage", "get").mockReturnValue(storage);
    render(<DiscoverForm api={api} hints={hints} />);
    fill("Latin America", "freelance designers");
    submit();
    await screen.findByText(ACTIVE_RESEARCH_MESSAGE);
    expect(screen.getByRole("link", { name: /active research/i }).getAttribute("href")).toBe(
      `/research/${OTHER_ID}`,
    );
    vi.restoreAllMocks();
  });

  it("shows the active-research message without a link when no research is known", async () => {
    const limit = failed(toClientError(429, "LIMIT_EXCEEDED", null, "research-create"));
    const { api } = fakeApi(limit);
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "freelance designers");
    submit();
    await screen.findByText(ACTIVE_RESEARCH_MESSAGE);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each([
    ["validation", failed(toClientError(400, "VALIDATION_FAILED", null, "research-create"))],
    ["network", failed(networkClientError())],
  ])("keeps the entered values after a %s failure and allows a retry", async (_name, result) => {
    const { api, createResearch } = fakeApi(result, created());
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "freelance designers", "Spanish", "Design");
    submit();
    await screen.findByText(SUBMIT_ERROR_MESSAGE);
    expect((screen.getByLabelText("Region") as HTMLInputElement).value).toBe("Latin America");
    expect((screen.getByLabelText("Audience") as HTMLInputElement).value).toBe(
      "freelance designers",
    );
    expect((screen.getByLabelText("Industry (optional)") as HTMLInputElement).value).toBe("Design");
    expect(screen.getByRole("button", { name: "Remove Spanish" })).toBeTruthy();
    const button = screen.getByRole("button", { name: "Discover a problem" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    submit();
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(createResearch).toHaveBeenCalledTimes(2);
  });

  it("keeps the values after an unexpected response", async () => {
    const { api } = fakeApi({
      ok: false,
      error: { kind: "unexpected_response", message: "x" },
    });
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "freelance designers");
    submit();
    await screen.findByText(SUBMIT_ERROR_MESSAGE);
    expect((screen.getByLabelText("Region") as HTMLInputElement).value).toBe("Latin America");
  });

  it("stores no entered value in localStorage, sessionStorage, or the URL", async () => {
    const { api } = fakeApi(created());
    render(<DiscoverForm api={api} hints={memoryHints()} />);
    fill("Latin America", "freelance designers", "Spanish", "Design");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.search).toBe("");
    submit();
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(push).toHaveBeenCalledWith(`/research/${SESSION_ID}`);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
});
