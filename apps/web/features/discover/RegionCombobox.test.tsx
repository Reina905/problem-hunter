// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { DISCOVER_PLACEHOLDERS } from "./discover-model";
import { NO_REGION_MATCH_MESSAGE, RegionCombobox } from "./RegionCombobox";
import { REGION_LIST } from "./regions";

function Harness({ initial = "", error }: { initial?: string; error?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <form>
      <RegionCombobox
        id="region"
        value={value}
        onChange={setValue}
        errorId="region-error"
        errorMessage={error}
      />
      <button type="button">After</button>
    </form>
  );
}

const input = () => screen.getByRole("combobox", { name: "Region" }) as HTMLInputElement;

afterEach(() => cleanup());

describe("RegionCombobox", () => {
  it("carries the combobox attributes and the placeholder", () => {
    render(<Harness />);
    const box = input();
    expect(box.getAttribute("aria-autocomplete")).toBe("list");
    expect(box.getAttribute("aria-expanded")).toBe("false");
    expect(box.getAttribute("aria-activedescendant")).toBeNull();
    expect(box.placeholder).toBe(DISCOVER_PLACEHOLDERS.region);
    const chevron = screen.getByRole("button", { name: "Show regions" });
    expect(chevron.tabIndex).toBe(-1);
  });

  it("opens on ArrowDown, highlights options, and links aria-activedescendant", () => {
    render(<Harness />);
    const box = input();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.getAttribute("aria-expanded")).toBe("true");
    const listbox = screen.getByRole("listbox");
    expect(box.getAttribute("aria-controls")).toBe(listbox.id);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(REGION_LIST.length);
    expect(box.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.getAttribute("aria-activedescendant")).toBe(options[1]?.id);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
    expect(new Set(options.map((option) => option.id)).size).toBe(options.length);
    for (const option of options) expect(option.getAttribute("aria-selected")).toBe("false");
  });

  it("opens on ArrowUp with the last option highlighted", () => {
    render(<Harness />);
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    const options = screen.getAllByRole("option");
    expect(input().getAttribute("aria-activedescendant")).toBe(options.at(-1)?.id);
  });

  it("filters without case or diacritics and announces the match count", () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "AMÉRICA" } });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Latin America",
      "North America",
    ]);
    expect(screen.getByText(/regions? available/)).toBeTruthy();
  });

  it("chooses the highlighted option with Enter and prevents form submit only then", () => {
    render(<Harness />);
    const box = input();
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true);
    fireEvent.change(box, { target: { value: "lat" } });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
    expect(box.value).toBe("Latin America");
    expect(box.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on Escape keeping the text and the focus", () => {
    render(<Harness />);
    const box = input();
    box.focus();
    fireEvent.change(box, { target: { value: "eur" } });
    expect(box.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box.getAttribute("aria-expanded")).toBe("false");
    expect(box.value).toBe("eur");
    expect(document.activeElement).toBe(box);
  });

  it("closes on Tab without choosing the highlighted option", () => {
    render(<Harness />);
    const box = input();
    fireEvent.change(box, { target: { value: "eur" } });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.getAttribute("aria-expanded")).toBe("false");
    expect(box.value).toBe("eur");
  });

  it("keeps free text and shows the no-match status", () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "Zzyzx" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByText(NO_REGION_MATCH_MESSAGE)).toBeTruthy();
    expect(input().value).toBe("Zzyzx");
  });

  it("keeps focus on the input when an option or the chevron is pressed", () => {
    render(<Harness />);
    const box = input();
    box.focus();
    expect(fireEvent.mouseDown(screen.getByRole("button", { name: "Show regions" }))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Show regions" }));
    const option = screen.getAllByRole("option")[0] as HTMLElement;
    expect(fireEvent.mouseDown(option)).toBe(false);
    fireEvent.click(option);
    expect(box.value).toBe(REGION_LIST[0]?.label);
    expect(document.activeElement).toBe(box);
  });

  it("closes on an outside press and when focus leaves", () => {
    render(<Harness />);
    const box = input();
    box.focus();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.mouseDown(document.body);
    expect(box.getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.getAttribute("aria-expanded")).toBe("true");
    fireEvent.blur(box, { relatedTarget: screen.getByRole("button", { name: "After" }) });
    expect(box.getAttribute("aria-expanded")).toBe("false");
  });

  it("references the error through aria-describedby and sets aria-invalid", () => {
    render(<Harness error="Enter at least 2 characters." />);
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(input().getAttribute("aria-describedby") ?? "")?.textContent,
    ).toBe("Enter at least 2 characters.");
  });
});
