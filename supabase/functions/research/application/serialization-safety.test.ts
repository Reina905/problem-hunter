import { describe, expect, it } from "vitest";

import { makeTestHarness } from "../testing/test-harness.ts";
import { ApplicationError, ERROR_CODES, errorMapper } from "./errors.ts";
import { toSessionView } from "./session-view.ts";

// Serialization safety: nothing sensitive reaches JSON output.
// **Validates: Requirements 3.8, 7.8, 10.7, 13.4, 13.6, 16.6**

const SENSITIVE_CAUSE = "pg-password=hunter2 secret-stack-detail";
const REJECTED_AUDIENCE = "REJECTED-INPUT-MARKER-<script>";

function expectNone(json: string, forbidden: readonly string[]): void {
  for (const value of forbidden) {
    expect(value.length).toBeGreaterThan(0);
    expect(json).not.toContain(value);
  }
}

describe("serialization safety", () => {
  it("Session_View JSON omits credentials, hashes, owner ids, and failure causes", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();
    const hash = await h.hasher.hash(anon.credential);
    const userSession = await h.seedSession({ owner: { kind: "user", userId: "user-secret-77" } });
    const failed = await h.seedSession({
      owner: anon.owner,
      status: "failed",
      failure: { code: "internal_error", failedAtStatus: "pending" },
    });

    const views = [
      await h.getResearchStatus(anon.sessionId, anon.principal),
      toSessionView(userSession),
      toSessionView(failed),
    ];
    for (const view of views) {
      const json = JSON.stringify(view);
      expectNone(json, [
        anon.credential,
        hash,
        anon.anonymousSessionId,
        "user-secret-77",
        "userId",
        "anonymousSessionId",
        "owner",
        "cause",
        "stack",
      ]);
    }
  });

  it("ApiErrors and Application_Errors with sensitive causes serialize without leaks", () => {
    for (const code of ERROR_CODES) {
      const error = new ApplicationError(code, new Error(SENSITIVE_CAUSE));
      for (const json of [JSON.stringify(error), JSON.stringify(errorMapper(error))]) {
        expectNone(json, [SENSITIVE_CAUSE, "hunter2", "cause", "stack"]);
      }
    }
    const unknown = JSON.stringify(errorMapper(new Error(SENSITIVE_CAUSE)));
    expectNone(unknown, [SENSITIVE_CAUSE, "cause", "stack"]);
  });

  it("a failed validation does not echo the rejected input", async () => {
    const h = makeTestHarness();
    const bad = { audience: REJECTED_AUDIENCE, region: "", languages: [] };
    let thrown: unknown;
    try {
      await h.createResearchSession(bad, h.anonymousPrincipal());
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ApplicationError);
    expect((thrown as ApplicationError).code).toBe("VALIDATION_FAILED");
    expectNone(JSON.stringify(thrown), [REJECTED_AUDIENCE, "cause", "stack"]);
    expectNone(JSON.stringify(errorMapper(thrown)), [REJECTED_AUDIENCE, "cause", "stack"]);
  });

  it("create exposes the credential exactly once and nothing else repeats it", async () => {
    const h = makeTestHarness();
    const result = await h.createAnonymousSession();
    const hash = await h.hasher.hash(result.credential);

    const created = await h.getResearchStatus(result.sessionId, result.principal);
    expectNone(JSON.stringify(created), [result.credential, hash]);

    // A second create with the presented credential returns no new credential.
    const second = await h
      .createResearchSession(
        { audience: "Other audience", region: "Europe", languages: ["en"] },
        result.principal,
      )
      .catch((error: unknown) => error);
    const secondJson = JSON.stringify(second instanceof Error ? errorMapper(second) : second);
    expectNone(secondJson, [result.credential, hash]);
  });

  it("the creation result carries the credential once, outside the view", async () => {
    const h = makeTestHarness();
    const result = await h.createResearchSession(
      { audience: "Freelance designers", region: "Latin America", languages: ["en"] },
      h.anonymousPrincipal(),
    );
    const credential = result.anonymousCredential;
    expect(credential).toBeDefined();
    const json = JSON.stringify(result);
    expect(json.split(credential as string)).toHaveLength(2);
    expectNone(JSON.stringify(result.session), [credential as string]);
  });

  it("scheduler requests recorded by the doubles contain no credential or hash", async () => {
    const h = makeTestHarness();
    const created = await h.createAnonymousSession();
    const hash = await h.hasher.hash(created.credential);
    expect(h.scheduler.requests.length).toBeGreaterThan(0);
    expectNone(JSON.stringify(h.scheduler.requests), [created.credential, hash]);
  });
});
