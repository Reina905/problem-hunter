import { readFileSync } from "node:fs";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import { makeTavilyExtractionAdapter } from "../../infra/providers/tavily-extraction-adapter.ts";
import { createGuardedHttpClient } from "../../infra/providers/http-client.ts";
import { createFakeHttpClient } from "../fake-http-client.ts";
import { InMemoryExtractionProvider } from "../in-memory-extraction-provider.ts";
import {
  CONTRACT_EXTRACTION_URL,
  runExtractionProviderContractSuite,
  type ExtractionContractScript,
} from "./extraction-provider.contract.ts";
import {
  CONTRACT_MAX_RESPONSE_BYTES,
  CONTRACT_TIMEOUT_MS,
  failureStep,
} from "./http-failure-steps.ts";

function fixture(name: string): unknown {
  const url = new URL(`../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

const API_KEY = "contract-tavily-extract-key-do-not-leak";

const CONFIG: ProviderConfiguration = {
  llm: { provider: "gemini", apiKey: "unused-llm-key", model: "test-model", timeoutMs: 1000 },
  search: { provider: "tavily", apiKey: API_KEY, timeoutMs: 1000 },
  extraction: { timeoutMs: 1000, maxContentChars: 1000 },
  economicData: { timeoutMs: 1000 },
  maxResponseBytes: 1_000_000,
  llmMaxInputChars: 1000,
  llmMaxOutputTokens: 100,
};

// Double: scripted content and injected failures, no Fake_HTTP_Client.
runExtractionProviderContractSuite((script: ExtractionContractScript) => {
  const provider = new InMemoryExtractionProvider();
  if (script.kind === "success") {
    provider.setDefault({
      url: CONTRACT_EXTRACTION_URL,
      host: new URL(CONTRACT_EXTRACTION_URL).hostname,
      text: "Freelancers report that chasing late invoices takes hours every month.",
      contentHash: "a".repeat(64),
      truncated: false,
      provider: "tavily",
      extractedAt: "2025-06-01T12:00:00.000Z",
    });
  } else {
    provider.failWith(script.code);
  }
  return { provider, credentials: [] };
});

// Adapter: Tavily_Extraction_Adapter over the guarded client over the Fake_HTTP_Client.
// INVALID_OUTPUT is an LLM-only code, so no HTTP script produces it here.
runExtractionProviderContractSuite(
  (script: ExtractionContractScript) => {
    const step =
      script.kind === "success"
        ? { json: fixture("tavily-extract-success") }
        : failureStep(script.code, {
            invalidResponseBody: fixture("tavily-extract-schema-mismatch"),
            contentBlockedBody: fixture("tavily-extract-failed-result"),
          });
    const fake = createFakeHttpClient([step]);
    const guarded = createGuardedHttpClient(fake.client, {
      timeoutMs: CONTRACT_TIMEOUT_MS,
      maxResponseBytes: CONTRACT_MAX_RESPONSE_BYTES,
    });
    return {
      provider: makeTavilyExtractionAdapter(CONFIG, guarded),
      credentials: [API_KEY],
      outboundCallCount: () => fake.requests.length,
    };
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
      "INVALID_REQUEST",
      "CONTENT_BLOCKED",
    ],
  },
);
