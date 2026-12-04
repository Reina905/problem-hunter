// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMediaQuery } from "./use-media-query";
import { useReducedMotion } from "./use-reduced-motion";
import { useReveal } from "./use-reveal";

type ObserverCallback = (entries: Array<{ isIntersecting: boolean }>) => void;

let reduce = false;
let mediaListeners: Array<() => void> = [];
let observers: Array<{
  callback: ObserverCallback;
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}> = [];

beforeEach(() => {
  reduce = false;
  mediaListeners = [];
  observers = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("prefers-reduced-motion") ? reduce : false;
    },
    media: query,
    addEventListener: (_: string, listener: () => void) => mediaListeners.push(listener),
    removeEventListener: (_: string, listener: () => void) => {
      mediaListeners = mediaListeners.filter((l) => l !== listener);
    },
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(public callback: ObserverCallback) {
        observers.push(this);
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Probe() {
  const ref = useReveal<HTMLDivElement>();
  return <div data-testid="probe" ref={ref} />;
}

describe("useReveal", () => {
  it("adds no hidden state before the hook attaches", () => {
    const calls: string[] = [];
    function Before() {
      const ref = useReveal<HTMLDivElement>();
      return (
        <div
          ref={(node) => {
            if (node) calls.push(node.className);
            return ref(node);
          }}
        />
      );
    }
    render(<Before />);
    expect(calls[0]).toBe("");
  });

  it("arms after attach, then adds reveal-in once on intersect", () => {
    const { getByTestId } = render(<Probe />);
    const el = getByTestId("probe");
    expect(el.classList.contains("reveal-armed")).toBe(true);
    expect(el.classList.contains("reveal-in")).toBe(false);

    act(() => observers[0]!.callback([{ isIntersecting: false }]));
    expect(el.classList.contains("reveal-in")).toBe(false);

    act(() => observers[0]!.callback([{ isIntersecting: true }]));
    act(() => observers[0]!.callback([{ isIntersecting: true }]));
    expect(el.className.split(" ").filter((c) => c === "reveal-in")).toHaveLength(1);
    expect(observers[0]!.disconnect).toHaveBeenCalled();
  });

  it("adds no hidden state under prefers-reduced-motion: reduce", () => {
    reduce = true;
    const { getByTestId } = render(<Probe />);
    expect(getByTestId("probe").className).toBe("");
    expect(observers).toHaveLength(0);
  });
});

describe("useMediaQuery and useReducedMotion", () => {
  it("reflects the preference and updates on change", () => {
    reduce = true;
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(true);
    reduce = false;
    act(() => mediaListeners.forEach((l) => l()));
    expect(result.current).toBe(false);
  });

  it("returns false for a non-matching query", () => {
    const { result } = renderHook(() => useMediaQuery("(min-width: 900px)"));
    expect(result.current).toBe(false);
  });
});
