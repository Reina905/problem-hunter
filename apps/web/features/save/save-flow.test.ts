import { describe, expect, it, vi } from "vitest";
import type { ApiClient, ApiResult } from "../../lib/api-client";
import type { ClientError } from "../../lib/client-error";
import { makeHintStore, type OwnershipHint } from "../../lib/hint-store";
import { runSave, SAVE_MESSAGES } from "./save-flow";

const ID = "11111111-1111-4111-8111-111111111111";
const err = (kind: ClientError["kind"], extra: Partial<ClientError> = {}): ApiResult<never> => ({
  ok: false,
  error: { kind, message: "x", ...extra },
});
const anon: OwnershipHint = {
  sessionId: ID,
  kind: "anonymous",
  anonymousExpiresAt: "2999-01-01T00:00:00Z",
  recordedAt: 1,
};

function setup(results: ApiResult<unknown>[], hint: OwnershipHint | null = anon) {
  const storage = new Map<string, string>();
  const fake = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  } as unknown as Storage;
  const hints = makeHintStore(fake, () => 2);
  if (hint) hints.record(hint);
  hints.setPendingSave(ID);
  const saveResearch = vi.fn();
  results.forEach((r) => saveResearch.mockResolvedValueOnce(r));
  const clearCredential = vi.fn().mockResolvedValue({ ok: true, value: null });
  const api = { saveResearch, clearCredential } as unknown as ApiClient;
  return { hints, api, saveResearch, clearCredential, hint };
}

describe("runSave", () => {
  it("saved: converts the hint, clears the Pending_Save and the credential", async () => {
    const s = setup([{ ok: true, value: {} }]);
    expect(await runSave(ID, s)).toBe("saved");
    expect(s.hints.get(ID)?.kind).toBe("user");
    expect(s.hints.getPendingSave()).toBeNull();
    expect(s.clearCredential).toHaveBeenCalledTimes(1);
  });

  it("saved without a hint records a user hint and does not clear the credential", async () => {
    const s = setup([{ ok: true, value: {} }], null);
    expect(await runSave(ID, s)).toBe("saved");
    expect(s.hints.get(ID)?.kind).toBe("user");
    expect(s.clearCredential).not.toHaveBeenCalled();
  });

  it("cannot_save_here: deletes the hint and the Pending_Save", async () => {
    const s = setup([err("not_found")]);
    expect(await runSave(ID, s)).toBe("cannot_save_here");
    expect(s.hints.get(ID)).toBeNull();
    expect(s.hints.getPendingSave()).toBeNull();
  });

  it("anonymous_access_expired: deletes the Pending_Save only", async () => {
    const s = setup([err("authentication", { anonymousAccessExpired: true })]);
    expect(await runSave(ID, s)).toBe("anonymous_access_expired");
    expect(s.hints.getPendingSave()).toBeNull();
    expect(s.saveResearch).toHaveBeenCalledTimes(1);
  });

  it("repeats once for a user hint after an expired credential", async () => {
    const user: OwnershipHint = { sessionId: ID, kind: "user", recordedAt: 1 };
    const s = setup(
      [err("authentication", { anonymousAccessExpired: true }), { ok: true, value: {} }],
      user,
    );
    expect(await runSave(ID, s)).toBe("saved");
    expect(s.saveResearch).toHaveBeenCalledTimes(2);
  });

  it("already_saved: converts the hint like a save and clears the Pending_Save", async () => {
    const s = setup([err("server", { alreadySaved: true })]);
    expect(await runSave(ID, s)).toBe("already_saved");
    expect(SAVE_MESSAGES.already_saved).toBe("This project was already saved.");
    expect(s.hints.get(ID)?.kind).toBe("user");
    expect(s.hints.getPendingSave()).toBeNull();
    expect(s.clearCredential).toHaveBeenCalledTimes(1);
  });
  it("sign_in_again: keeps the Pending_Save", async () => {
    const s = setup([err("authentication")]);
    expect(await runSave(ID, s)).toBe("sign_in_again");
    expect(s.hints.getPendingSave()).not.toBeNull();
    expect(s.hints.get(ID)?.kind).toBe("anonymous");
  });

  it("failed: keeps hint and Pending_Save, with no retry", async () => {
    const s = setup([err("server")]);
    expect(await runSave(ID, s)).toBe("failed");
    expect(s.hints.getPendingSave()).not.toBeNull();
    expect(s.saveResearch).toHaveBeenCalledTimes(1);
  });

  it("has a message for every outcome", () => {
    expect(SAVE_MESSAGES.saved).toBe("Saved");
    expect(Object.keys(SAVE_MESSAGES)).toHaveLength(6);
  });
});
