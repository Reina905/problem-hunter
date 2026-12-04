// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, ApiResult } from "../../lib/api-client";
import type { ClientError, ClientErrorKind } from "../../lib/client-error";
import { CreateWithKiro } from "./CreateWithKiro";
import { DownloadOpportunityFile } from "./DownloadOpportunityFile";
import { EXPORT_MESSAGES, exportFailure, KIRO_NOTE } from "./export-messages";

const saveDownload = vi.hoisted(() => vi.fn());
vi.mock("../../lib/download", () => ({ saveDownload }));

const S = "11111111-1111-4111-8111-111111111111";
const O = "22222222-2222-4222-8222-222222222222";
const fail = (kind: ClientErrorKind, extra: Partial<ClientError> = {}): ApiResult<never> => ({
  ok: false,
  error: { kind, message: "server text", ...extra },
});
const file = { blob: new Blob(["x"]), filename: "a.zip" };

function makeApi(result: ApiResult<typeof file>) {
  const downloadKiroArchive = vi.fn().mockResolvedValue(result);
  const downloadOpportunityFile = vi.fn().mockResolvedValue(result);
  return {
    api: { downloadKiroArchive, downloadOpportunityFile } as unknown as ApiClient,
    downloadKiroArchive,
    downloadOpportunityFile,
  };
}

beforeEach(() => saveDownload.mockClear());
afterEach(cleanup);

describe("export messages", () => {
  it.each(Object.keys(EXPORT_MESSAGES) as (keyof typeof EXPORT_MESSAGES)[])(
    "fixed message for %s",
    (kind) => {
      expect(exportFailure({ kind, message: "server text" }, 0).message).toBe(
        EXPORT_MESSAGES[kind],
      );
    },
  );
  it("adds the reset time from Retry-After for limit_exceeded", () => {
    const f = exportFailure(
      { kind: "limit_exceeded", message: "m", retryAfterSeconds: 60 },
      1000,
      (t) => `T${t}`,
    );
    expect(f.disabledUntil).toBe(61_000);
    expect(f.message).toBe(`${EXPORT_MESSAGES.limit_exceeded} Try again after T61000.`);
  });
  it("shows the fixed limit message without a reset time otherwise", () => {
    expect(exportFailure({ kind: "limit_exceeded", message: "m" }, 0)).toEqual({
      message: EXPORT_MESSAGES.limit_exceeded,
      disabledUntil: null,
    });
  });
});

describe("CreateWithKiro", () => {
  it("sends one request, saves the file, announces, and shows the Kiro note", async () => {
    const { api, downloadKiroArchive } = makeApi({ ok: true, value: file });
    render(<CreateWithKiro api={api} sessionId={S} opportunityId={O} identity="anonymous" />);
    expect(screen.getByText(KIRO_NOTE)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create with Kiro" }));
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(saveDownload).toHaveBeenCalledWith(file));
    expect(downloadKiroArchive).toHaveBeenCalledTimes(1);
    expect(downloadKiroArchive).toHaveBeenCalledWith(S, O, "anonymous");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Kiro spec downloaded."),
    );
  });

  it.each(["not_complete", "not_found", "authentication", "timeout", "network", "server"] as const)(
    "announces the fixed message for %s and does not retry",
    async (kind) => {
      const { api, downloadKiroArchive } = makeApi(fail(kind));
      render(<CreateWithKiro api={api} sessionId={S} opportunityId={O} identity="user" />);
      fireEvent.click(screen.getByRole("button", { name: "Create with Kiro" }));
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe(EXPORT_MESSAGES[kind]),
      );
      expect(downloadKiroArchive).toHaveBeenCalledTimes(1);
      expect(saveDownload).not.toHaveBeenCalled();
      expect(
        (screen.getByRole("button", { name: "Create with Kiro" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    },
  );

  it("stays disabled until the reset time after limit_exceeded", async () => {
    vi.useFakeTimers();
    try {
      let clock = 1_000_000;
      const { api, downloadKiroArchive } = makeApi(
        fail("limit_exceeded", { retryAfterSeconds: 30 }),
      );
      render(
        <CreateWithKiro
          api={api}
          sessionId={S}
          opportunityId={O}
          identity="user"
          now={() => clock}
        />,
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Create with Kiro" }));
      });
      const button = screen.getByRole("button", { name: "Create with Kiro" }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(screen.getByRole("status").textContent).toContain("Try again after");
      fireEvent.click(button);
      expect(downloadKiroArchive).toHaveBeenCalledTimes(1);
      clock += 30_000;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(button.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("DownloadOpportunityFile", () => {
  it("downloads through saveDownload and announces", async () => {
    const { api, downloadOpportunityFile } = makeApi({ ok: true, value: file });
    render(
      <DownloadOpportunityFile api={api} sessionId={S} opportunityId={O} identity="anonymous" />,
    );
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(saveDownload).toHaveBeenCalledTimes(1));
    expect(downloadOpportunityFile).toHaveBeenCalledWith(S, O, "anonymous");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Opportunity file downloaded."),
    );
  });

  it("announces limit_exceeded without a reset time and keeps the button enabled", async () => {
    const { api } = makeApi(fail("limit_exceeded"));
    render(<DownloadOpportunityFile api={api} sessionId={S} opportunityId={O} identity="user" />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(EXPORT_MESSAGES.limit_exceeded),
    );
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(false);
  });
});
