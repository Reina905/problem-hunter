// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DISCOVER_PLACEHOLDERS } from "./discover-model";
import { LANGUAGE_CAP_MESSAGE, LanguageMultiselect } from "./LanguageMultiselect";
import { DISCOVER_LANGUAGES } from "./languages";

let latest: readonly string[] = [];

function Harness({ initial = [], error }: { initial?: readonly string[]; error?: string }) {
  const [selected, setSelected] = useState<readonly string[]>(initial);
  latest = selected;
  return (
    <form>
      <LanguageMultiselect
        id="languages"
        selected={selected}
        onChange={setSelected}
        errorId="languages-error"
        errorMessage={error}
      />
      <button type="button">After</button>
    </form>
  );
}

const LAST = DISCOVER_LANGUAGES[DISCOVER_LANGUAGES.length - 1]?.name ?? "";
const combobox = () => screen.getByRole("combobox", { name: "Languages" });
const option = (name: string) => screen.getByRole("option", { name });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  latest = [];
});

describe("LanguageMultiselect", () => {
  it("is a select-only combobox with the placeholder while empty", () => {
    render(<Harness />);
    const box = combobox();
    expect(box.tabIndex).toBe(0);
    expect(box.getAttribute("aria-haspopup")).toBe("listbox");
    expect(box.getAttribute("aria-expanded")).toBe("false");
    expect(box.textContent).toContain(DISCOVER_PLACEHOLDERS.languages);
  });

  it.each(["Enter", " ", "ArrowDown", "ArrowUp"])(
    "opens on %j with the first option highlighted",
    (key) => {
      render(<Harness />);
      fireEvent.keyDown(combobox(), { key });
      const listbox = screen.getByRole("listbox");
      expect(listbox.getAttribute("aria-multiselectable")).toBe("true");
      expect(combobox().getAttribute("aria-controls")).toBe(listbox.id);
      expect(combobox().getAttribute("aria-activedescendant")).toBe(
        screen.getAllByRole("option")[0]?.id,
      );
    },
  );

  it("highlights the first selected option on open", () => {
    render(<Harness initial={["es", "fr"]} />);
    fireEvent.keyDown(combobox(), { key: "ArrowDown" });
    expect(combobox().getAttribute("aria-activedescendant")).toBe(option("Spanish").id);
  });

  it("moves without wrapping, jumps with Home and End, and toggles with Enter and Space", () => {
    render(<Harness />);
    const box = combobox();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.getAttribute("aria-activedescendant")).toBe(option("English").id);
    fireEvent.keyDown(box, { key: "End" });
    expect(box.getAttribute("aria-activedescendant")).toBe(option(LAST).id);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.getAttribute("aria-activedescendant")).toBe(option(LAST).id);
    fireEvent.keyDown(box, { key: "Home" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(latest).toEqual(["es"]);
    expect(box.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(box, { key: " " });
    expect(latest).toEqual([]);
  });

  it("highlights by type-ahead within the 500 ms window", () => {
    vi.useFakeTimers();
    render(<Harness />);
    const box = combobox();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "p" });
    expect(box.getAttribute("aria-activedescendant")).toBe(option("Portuguese").id);
    act(() => void vi.advanceTimersByTime(100));
    fireEvent.keyDown(box, { key: "o" });
    fireEvent.keyDown(box, { key: "l" });
    expect(box.getAttribute("aria-activedescendant")).toBe(option("Polish").id);
  });

  it("closes on Escape keeping focus, and on Tab", () => {
    render(<Harness />);
    const box = combobox();
    box.focus();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.getAttribute("aria-expanded")).toBe("false");
  });

  it("selects by pointer, announces the count, and keeps focus on the control", () => {
    render(<Harness />);
    const box = combobox();
    box.focus();
    fireEvent.click(box);
    expect(fireEvent.mouseDown(option("English"))).toBe(false);
    fireEvent.click(option("English"));
    expect(option("English").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("English selected. 1 of 5 languages chosen.")).toBeTruthy();
    expect(document.activeElement).toBe(box);
  });

  it("caps at five, disables the others, and announces the cap", () => {
    render(<Harness initial={["en", "es", "pt", "fr", "de"]} />);
    fireEvent.click(combobox());
    expect(option("Italian").getAttribute("aria-disabled")).toBe("true");
    expect(option("English").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(option("Italian"));
    expect(latest).toEqual(["en", "es", "pt", "fr", "de"]);
    expect(screen.getByText(LANGUAGE_CAP_MESSAGE)).toBeTruthy();
  });

  it("returns codes in list order whatever the selection order", () => {
    render(<Harness />);
    fireEvent.click(combobox());
    fireEvent.click(option("French"));
    fireEvent.click(option("English"));
    expect(latest).toEqual(["en", "fr"]);
  });

  it("removes a language through its chip button", () => {
    render(<Harness initial={["en", "es"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Spanish" }));
    expect(latest).toEqual(["en"]);
    expect(screen.getByText("Spanish removed. 1 of 5 languages chosen.")).toBeTruthy();
    expect(document.activeElement).toBe(combobox());
    expect(combobox().textContent).not.toContain(DISCOVER_PLACEHOLDERS.languages);
  });

  it("closes on an outside press and when focus leaves", () => {
    render(<Harness />);
    const box = combobox();
    box.focus();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.mouseDown(document.body);
    expect(box.getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.blur(box, { relatedTarget: screen.getByRole("button", { name: "After" }) });
    expect(box.getAttribute("aria-expanded")).toBe("false");
  });

  it("lists every language as an option", () => {
    render(<Harness />);
    fireEvent.click(combobox());
    expect(screen.getAllByRole("option")).toHaveLength(DISCOVER_LANGUAGES.length);
  });

  it("references the error through aria-describedby and sets aria-invalid", () => {
    render(<Harness error="Choose at least one language." />);
    expect(combobox().getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(combobox().getAttribute("aria-describedby") ?? "")?.textContent,
    ).toBe("Choose at least one language.");
  });
});
