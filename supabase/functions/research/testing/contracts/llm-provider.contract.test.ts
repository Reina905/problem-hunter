import { readFileSync } from "node:fs";
import { InMemoryLLMProvider } from "../in-memory-llm-provider.ts";
import { createFakeHttpClient } from "../fake-http-client.ts";
import { createGuardedHttpClient } from "../../infra/providers/http-client.ts";
import { makeGeminiAdapter } from "../../infra/providers/gemini-adapter.ts";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import { runLLMProviderContractSuite, type LLMContractScript } from "./llm-provider.contract.ts";
import {
  CONTRACT_MAX_RESPONSE_BYTES,
  CONTRACT_TIMEOUT_MS,
  failureStep,
} from "./http-failure-steps.ts";

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Record<string, unknown>;
}

const API_KEY = "contract-gemini-key-do-not-leak";

const CONFIG = {
  llm: { provider: "gemini", apiKey: API_KEY, model: "gemini-test-model", timeoutMs: 1000 },
  llmMaxInputChars: 100_000,
  llmMaxOutputTokens: 4096,
} as unknown as ProviderConfiguration;

// Double: scripted output and injected failures, no Fake_HTTP_Client.
runLLMProviderContractSuite(
  (script: LLMContractScript) => {
    const provider = new InMemoryLLMProvider();
    if (script.kind === "output") provider.script(script.output);
    else provider.failAlways(script.code);
    return { provider, credentials: [] };
  },
  {
    failureCodes: [
      "AUTHENTICATION_FAILED",
      "RATE_LIMITED",
      "QUOTA_EXCEEDED",
      "TIMEOUT",
      "NETWORK_ERROR",
      "UNAVAILABLE",
      "RESPONSE_TOO_LARGE",
      "INVALID_RESPONSE",
      "CONTENT_BLOCKED",
    ],
  },
);

// Adapter: Gemini_Adapter over the guarded client over the Fake_HTTP_Client.
runLLMProviderContractSuite((script: LLMContractScript) => {
  const success = fixture("gemini-success");
  const step =
    script.kind === "output"
      ? {
          json: {
            ...success,
            candidates: [
              {
                content: { role: "model", parts: [{ text: JSON.stringify(script.output) }] },
                finishReason: "STOP",
                index: 0,
              },
            ],
          },
        }
      : failureStep(script.code, {
          invalidResponseBody: fixture("gemini-schema-mismatch"),
          contentBlockedBody: fixture("gemini-blocked"),
        });
  // The adapter retries 503 and 429 twice, so those answers are scripted three times.
  const retried =
    script.kind === "failure" && ["UNAVAILABLE", "RATE_LIMITED"].includes(script.code);
  // An output that fails the Output_Schema is asked for once more, so outputs are scripted twice.
  const fake = createFakeHttpClient(
    retried ? [step, step, step] : script.kind === "output" ? [step, step] : [step],
  );
  const guarded = createGuardedHttpClient(fake.client, {
    timeoutMs: CONTRACT_TIMEOUT_MS,
    maxResponseBytes: CONTRACT_MAX_RESPONSE_BYTES,
  });
  return {
    provider: makeGeminiAdapter(CONFIG, guarded, { sleep: () => Promise.resolve() }),
    credentials: [API_KEY],
    outboundCallCount: () => fake.requests.length,
  };
});
