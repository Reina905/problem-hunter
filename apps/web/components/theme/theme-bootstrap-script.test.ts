// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { THEME_BOOTSTRAP_SCRIPT } from "./theme-bootstrap-script";

function run(): void {
  // Test-only: executes the fixed, trusted bootstrap constant inside jsdom.
  // eslint-disable-next-line no-new-func, no-restricted-syntax
  new Function(THEME_BOOTSTRAP_SCRIPT)();
}

function stubSystem(dark: boolean): void {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: dark && q.includes("dark") }));
  window.matchMedia = globalThis.matchMedia;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.colorScheme = "";
});

describe("theme bootstrap script", () => {
  it("applies a stored theme over the system value", () => {
    stubSystem(true);
    window.localStorage.setItem("ph-theme", "light");
    run();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("ignores an invalid stored value and follows the system", () => {
    stubSystem(true);
    window.localStorage.setItem("ph-theme", "purple");
    run();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("does not throw when localStorage is unavailable", () => {
    stubSystem(false);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(run).not.toThrow();
    expect(document.documentElement.dataset.theme).toBe("light");
    vi.restoreAllMocks();
  });
});
