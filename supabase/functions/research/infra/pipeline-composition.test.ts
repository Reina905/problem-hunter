import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { StageHandler } from "../application/ports/stage-handler.ts";
import { RESEARCH_STAGES } from "../domain/lifecycle.ts";
import { createFakeHttpClient } from "../testing/fake-http-client.ts";
import { makePipelineComposition } from "./pipeline-composition.ts";
import type { RpcClient } from "./supabase-client.ts";

/** Parses the documented `.env.example`, so the test also proves it is complete. */
function exampleEnv(): Record<string, string | undefined> {
  const path = fileURLToPath(new URL("../../../../.env.example", import.meta.url));
  const env: Record<string, string | undefined> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match?.[1] !== undefined) env[match[1]] = match[2] ?? "";
  }
  return env;
}

const rpcCalls: string[] = [];
const fakeClient: RpcClient = {
  rpc: (name) => {
    rpcCalls.push(name);
    return Promise.resolve({ data: null, error: null });
  },
};
const noSleep = (): Promise<void> => Promise.resolve();

function compose(env: Record<string, string | undefined>, handlers?: readonly StageHandler[]) {
  return makePipelineComposition(env, createFakeHttpClient().client, {
    client: fakeClient,
    sleep: noSleep,
    log: () => undefined,
    ...(handlers === undefined ? {} : { handlers }),
  });
}

describe("makePipelineComposition", () => {
  it("wires every collaborator from the documented environment without any I/O", () => {
    rpcCalls.length = 0;
    const composition = compose(exampleEnv());
    expect(Object.keys(composition.useCases).sort()).toEqual([
      "advanceResearchSession",
      "cancelResearchSession",
      "createResearchSession",
      "failResearchSession",
      "getResearchStatus",
      "saveResearchSession",
    ]);
    expect(typeof composition.runStageJob).toBe("function");
    expect(typeof composition.runRecoverySweep).toBe("function");
    expect(composition.settings.scopeLimits.maxConcurrency).toBeGreaterThan(0);
    expect(rpcCalls).toEqual([]);
  });

  it("registers no handlers by default, so every stage fails closed", () => {
    const { handlers } = compose(exampleEnv());
    for (const stage of RESEARCH_STAGES) expect(handlers.get(stage as never)).toBeNull();
  });

  it("rejects a partial handler set at composition time", () => {
    const only: StageHandler = {
      stage: "audience_research",
      agentType: "pain_hunter",
      execute: () => Promise.resolve("completed"),
    };
    expect(() => compose(exampleEnv(), [only])).toThrow(/Missing stage handlers/);
  });

  it("refuses to start when the lock TTL does not exceed the largest provider timeout", () => {
    const env = { ...exampleEnv(), LLM_TIMEOUT_MS: "60000", CACHE_LOCK_TTL_SECONDS: "60" };
    expect(() => compose(env)).toThrow(/CACHE_LOCK_TTL_SECONDS.*LLM_TIMEOUT_MS/);
    expect(() => compose({ ...env, CACHE_LOCK_TTL_SECONDS: "61" })).not.toThrow();
  });

  it("names the provider timeout that is actually the largest", () => {
    const env = {
      ...exampleEnv(),
      LLM_TIMEOUT_MS: "1000",
      EXTRACTION_TIMEOUT_MS: "95000",
      CACHE_LOCK_TTL_SECONDS: "90",
    };
    expect(() => compose(env)).toThrow(/EXTRACTION_TIMEOUT_MS/);
  });

  it("reports invalid variables by name only, never by value", () => {
    const secret = "short-secret-value";
    const env = { ...exampleEnv(), PIPELINE_WORKER_SECRET: secret };
    let message = "";
    try {
      compose(env);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("PIPELINE_WORKER_SECRET");
    expect(message).not.toContain(secret);
  });

  it("requires the Supabase URL and service-role key when no client is supplied", () => {
    const env = { ...exampleEnv(), SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined };
    expect(() => makePipelineComposition(env, createFakeHttpClient().client)).toThrow(
      /SUPABASE_URL.*SUPABASE_SERVICE_ROLE_KEY/,
    );
  });
});
