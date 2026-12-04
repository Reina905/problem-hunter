// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { networkClientError } from "../lib/client-error";
import { useApiResource, type ApiResourceResult } from "./use-api-resource";

afterEach(cleanup);

interface Deferred {
  readonly signal: AbortSignal;
  resolve(result: ApiResourceResult<string[]>): void;
}

function setup(options: { key?: string; enabled?: boolean } = {}) {
  const calls: Deferred[] = [];
  const load = vi.fn((signal: AbortSignal) => {
    return new Promise<ApiResourceResult<string[]>>((resolve) => {
      calls.push({ signal, resolve });
    });
  });
  function View(props: { resourceKey: string }) {
    const { state, retry } = useApiResource(load, {
      key: props.resourceKey,
      isEmpty: (data) => data.length === 0,
      enabled: options.enabled,
    });
    return (
      <div>
        <p data-testid="state">
          {state.status === "success" || state.status === "empty"
            ? `${state.status}:${state.data.join(",")}`
            : state.status === "error"
              ? `error:${state.error.kind}`
              : "loading"}
        </p>
        <button onClick={retry}>retry</button>
      </div>
    );
  }
  return { calls, load, View, key: options.key ?? "a" };
}

const text = () => screen.getByTestId("state").textContent;

describe("useApiResource", () => {
  it("is loading, then success", async () => {
    const { calls, View, key } = setup();
    render(<View resourceKey={key} />);
    expect(text()).toBe("loading");
    await act(async () => calls[0]!.resolve({ ok: true, value: ["x"] }));
    expect(text()).toBe("success:x");
  });

  it("reports empty through isEmpty", async () => {
    const { calls, View, key } = setup();
    render(<View resourceKey={key} />);
    await act(async () => calls[0]!.resolve({ ok: true, value: [] }));
    expect(text()).toBe("empty:");
  });

  it("reports a client error", async () => {
    const { calls, View, key } = setup();
    render(<View resourceKey={key} />);
    await act(async () => calls[0]!.resolve({ ok: false, error: networkClientError() }));
    expect(text()).toBe("error:network");
  });

  it("runs load once per retry() activation and returns to loading", async () => {
    const { calls, load, View, key } = setup();
    render(<View resourceKey={key} />);
    await act(async () => calls[0]!.resolve({ ok: false, error: networkClientError() }));
    fireEvent.click(screen.getByText("retry"));
    expect(load).toHaveBeenCalledTimes(2);
    expect(text()).toBe("loading");
    await act(async () => calls[1]!.resolve({ ok: true, value: ["y"] }));
    expect(text()).toBe("success:y");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("aborts on unmount", () => {
    const { calls, View, key } = setup();
    const { unmount } = render(<View resourceKey={key} />);
    unmount();
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  it("aborts on key change and ignores the late result of the old key", async () => {
    const { calls, View } = setup();
    const { rerender } = render(<View resourceKey="a" />);
    rerender(<View resourceKey="b" />);
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(text()).toBe("loading");
    await act(async () => calls[0]!.resolve({ ok: true, value: ["old"] }));
    expect(text()).toBe("loading");
    await act(async () => calls[1]!.resolve({ ok: true, value: ["new"] }));
    expect(text()).toBe("success:new");
  });

  it("does not load while disabled", () => {
    const { load, View, key } = setup({ enabled: false });
    render(<View resourceKey={key} />);
    expect(load).not.toHaveBeenCalled();
    expect(text()).toBe("loading");
  });
});
