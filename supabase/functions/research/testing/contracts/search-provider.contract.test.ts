import { InMemorySearchProvider } from "../in-memory-search-provider.ts";
import { createFakeHttpClient } from "../fake-http-client.ts";
import { tavilySearchSchemaMismatch } from "../fixtures/tavily-search-schema-mismatch.ts";
import { createGuardedHttpClient } from "../../infra/providers/http-client.ts";
import { makeTavilySearchAdapter } from "../../infra/providers/tavily-search-adapter.ts";
import {
  runSearchProviderContractSuite,
  type SearchContractScript,
} from "./search-provider.contract.ts";
import {
  CONTRACT_MAX_RESPONSE_BYTES,
  CONTRACT_TIMEOUT_MS,
  failureStep,
} from "./http-failure-steps.ts";

const API_KEY = "contract-tavily-search-key-do-not-leak";
const RETRIEVED_AT = "2025-06-01T12:00:00.000Z";

// Double: scripted results and injected failures, no Fake_HTTP_Client.
runSearchProviderContractSuite((script: SearchContractScript) => {
  const provider = new InMemorySearchProvider();
  if (script.kind === "results") {
    provider.setDefault(
      script.results.map((hit) => ({
        url: hit.url,
        host: new URL(hit.url).hostname,
        title: hit.title,
        snippet: hit.snippet,
        sourceType: "web",
        provider: "tavily",
        retrievedAt: RETRIEVED_AT,
      })),
    );
  } else {
    provider.failWith(script.code);
  }
  return { provider, credentials: [] };
});

// Adapter: Tavily_Search_Adapter over the guarded client over the Fake_HTTP_Client.
runSearchProviderContractSuite((script: SearchContractScript) => {
  const step =
    script.kind === "results"
      ? {
          json: {
            query: "freelancer late invoices",
            response_time: 0.5,
            results: script.results.map((hit, index) => ({
              title: hit.title,
              url: hit.url,
              content: hit.snippet,
              score: 0.9 - index / 10,
            })),
          },
        }
      : failureStep(script.code, { invalidResponseBody: tavilySearchSchemaMismatch });
  const fake = createFakeHttpClient([step]);
  const guarded = createGuardedHttpClient(fake.client, {
    timeoutMs: CONTRACT_TIMEOUT_MS,
    maxResponseBytes: CONTRACT_MAX_RESPONSE_BYTES,
  });
  return {
    provider: makeTavilySearchAdapter(
      { provider: "tavily", apiKey: API_KEY, timeoutMs: 1000 },
      guarded,
    ),
    credentials: [API_KEY],
    outboundCallCount: () => fake.requests.length,
  };
});
