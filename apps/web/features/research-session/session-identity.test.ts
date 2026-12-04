import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, Identity } from "../../lib/api-client.ts";
import { toClientError } from "../../lib/client-error.ts";
import { makeHintStore } from "../../lib/hint-store.ts";
import {
  clearRememberedIdentities,
  pickIdentity,
  requestWithSessionIdentity,
} from "./session-identity.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-01-01T00:00:00.000Z");
const FUTURE = "2026-01-02T00:00:00.000Z";

afterEach(clearRememberedIdentities);

function newHints() {
  return makeHintStore(null, () => NOW);
}
function fail(status: number): ApiResult<string> {
  return { ok: false, error: toClientError(status, null, null, "research-status") };
}
const ok: ApiResult<string> = { ok: true, value: "x" };

describe("pickIdentity", () => {
  it("follows the hint kind", () => {
    const hints = newHints();
    hints.record({
      sessionId: SESSION,
      kind: "anonymous",
      anonymousExpiresAt: FUTURE,
      recordedAt: NOW,
    });
    expect(pickIdentity(SESSION, hints, true)).toBe("anonymous");
    hints.convertToUser(SESSION);
    expect(pickIdentity(SESSION, hints, false)).toBe("user");
  });

  it("uses user when signed in and anonymous otherwise, without a hint", () => {
    const hints = newHints();
    expect(pickIdentity(SESSION, hints, true)).toBe("user");
    expect(pickIdentity(SESSION, hints, false)).toBe("anonymous");
  });
});

describe("requestWithSessionIdentity", () => {
  it.each([401, 404])("repeats once as anonymous after %i when no hint exists", async (status) => {
    const send = vi.fn<(identity: Identity) => Promise<ApiResult<string>>>();
    send.mockResolvedValueOnce(fail(status)).mockResolvedValueOnce(ok);
    const result = await requestWithSessionIdentity(SESSION, send, newHints(), true);
    expect(result.ok).toBe(true);
    expect(send.mock.calls.map(([identity]) => identity)).toEqual(["user", "anonymous"]);
    // The identity that succeeded is remembered.
    expect(pickIdentity(SESSION, newHints(), true)).toBe("anonymous");
  });

  it("repeats only once", async () => {
    const send = vi.fn<(identity: Identity) => Promise<ApiResult<string>>>(() =>
      Promise.resolve(fail(404)),
    );
    const result = await requestWithSessionIdentity(SESSION, send, newHints(), true);
    expect(result.ok).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not repeat when a hint exists, when anonymous, or on other errors", async () => {
    const hints = newHints();
    hints.record({ sessionId: SESSION, kind: "user", recordedAt: NOW });
    const sendHint = vi.fn(() => Promise.resolve(fail(401)));
    await requestWithSessionIdentity(SESSION, sendHint, hints, true);
    expect(sendHint).toHaveBeenCalledTimes(1);

    const sendAnon = vi.fn(() => Promise.resolve(fail(404)));
    await requestWithSessionIdentity(
      "22222222-2222-4222-8222-222222222222",
      sendAnon,
      newHints(),
      false,
    );
    expect(sendAnon).toHaveBeenCalledTimes(1);

    const sendServer = vi.fn(() => Promise.resolve(fail(500)));
    await requestWithSessionIdentity(
      "33333333-3333-4333-8333-333333333333",
      sendServer,
      newHints(),
      true,
    );
    expect(sendServer).toHaveBeenCalledTimes(1);
  });

  it("switches identity after a completed save", async () => {
    const hints = newHints();
    hints.record({
      sessionId: SESSION,
      kind: "anonymous",
      anonymousExpiresAt: FUTURE,
      recordedAt: NOW,
    });
    const send = vi.fn((_identity: Identity) => Promise.resolve(ok));
    await requestWithSessionIdentity(SESSION, send, hints, true);
    hints.convertToUser(SESSION);
    await requestWithSessionIdentity(SESSION, send, hints, true);
    expect(send.mock.calls.map(([identity]) => identity)).toEqual(["anonymous", "user"]);
  });
});

describe("pickIdentity for exports", () => {
  it("never repeats: it is a pure choice that prefers the last success", async () => {
    const hints = newHints();
    await requestWithSessionIdentity(SESSION, () => Promise.resolve(ok), hints, true);
    expect(pickIdentity(SESSION, hints, true)).toBe("user");
    expect(pickIdentity(SESSION, hints, true)).toBe("user");
  });
});
