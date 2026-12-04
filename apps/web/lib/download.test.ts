// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  filenameFromContentDisposition,
  hasContentType,
  safeDownloadFilename,
  saveDownload,
} from "./download.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("safeDownloadFilename", () => {
  it.each([
    ["idea-1.md", "markdown", "idea-1.md"],
    ["kiro-spec.zip", "zip", "kiro-spec.zip"],
    ["Idea.md", "markdown", "opportunity.md"],
    ["a_b.md", "markdown", "opportunity.md"],
    ["../x.md", "markdown", "opportunity.md"],
    ["x.zip", "markdown", "opportunity.md"],
    ["x.md", "zip", "kiro-spec.zip"],
    [`${"a".repeat(49)}.md`, "markdown", "opportunity.md"],
    ["", "zip", "kiro-spec.zip"],
    [null, "zip", "kiro-spec.zip"],
  ] as const)("%s as %s gives %s", (candidate, kind, expected) => {
    expect(safeDownloadFilename(candidate, kind)).toBe(expected);
  });

  it("accepts exactly 48 base characters", () => {
    const name = `${"a".repeat(48)}.md`;
    expect(safeDownloadFilename(name, "markdown")).toBe(name);
  });
});

describe("header parsing", () => {
  it("reads quoted and bare filenames", () => {
    expect(filenameFromContentDisposition('attachment; filename="a-b.md"')).toBe("a-b.md");
    expect(filenameFromContentDisposition("attachment; filename=a-b.md")).toBe("a-b.md");
    expect(filenameFromContentDisposition("attachment")).toBeNull();
    expect(filenameFromContentDisposition(null)).toBeNull();
  });

  it("compares the media type only", () => {
    expect(hasContentType("Text/Markdown; charset=utf-8", "markdown")).toBe(true);
    expect(hasContentType("application/zip", "zip")).toBe(true);
    expect(hasContentType("text/markdownx", "markdown")).toBe(false);
    expect(hasContentType(null, "zip")).toBe(false);
  });
});

describe("saveDownload", () => {
  it("clicks a hidden download link and revokes the object URL afterwards", () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:test");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const clicked: Array<{ href: string; download: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ href: this.href, download: this.download });
    });

    saveDownload({ blob: new Blob(["x"]), filename: "my-idea.md" });

    expect(clicked).toEqual([{ href: "blob:test", download: "my-idea.md" }]);
    expect(document.querySelector("a")).toBeNull();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test");
  });

  it("uses a fixed fallback name when the filename is unsafe", () => {
    vi.useFakeTimers();
    Object.assign(URL, { createObjectURL: () => "blob:t", revokeObjectURL: vi.fn() });
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    saveDownload({ blob: new Blob(["x"]), filename: "../evil.zip" });
    expect(names).toEqual(["kiro-spec.zip"]);
  });
});
