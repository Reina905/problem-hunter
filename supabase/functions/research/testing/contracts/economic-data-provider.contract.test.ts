import { readFileSync } from "node:fs";
import { makeWorldBankAdapter } from "../../infra/providers/world-bank-adapter.ts";
import { createGuardedHttpClient } from "../../infra/providers/http-client.ts";
import { createFakeHttpClient } from "../fake-http-client.ts";
import { InMemoryEconomicDataProvider } from "../in-memory-economic-data-provider.ts";
import {
  CONTRACT_INDICATOR_REQUEST,
  runEconomicDataProviderContractSuite,
  type EconomicDataContractScript,
} from "./economic-data-provider.contract.ts";
import {
  CONTRACT_MAX_RESPONSE_BYTES,
  CONTRACT_TIMEOUT_MS,
  failureStep,
} from "./http-failure-steps.ts";

function fixture(name: string): unknown {
  const url = new URL(`../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

// Double: scripted observations and injected failures, no Fake_HTTP_Client.
runEconomicDataProviderContractSuite((script: EconomicDataContractScript) => {
  const provider = new InMemoryEconomicDataProvider();
  if (script.kind === "success") {
    provider.setDefault(
      CONTRACT_INDICATOR_REQUEST.codes.map((code) => ({
        indicatorCode: CONTRACT_INDICATOR_REQUEST.indicatorCode,
        indicatorName: "GDP per capita (current US$)",
        code,
        name: "Brazil",
        year: 2023,
        value: 10412.3,
        sourceType: "official_statistics",
        sourceUrl: "https://data.worldbank.org/indicator/NY.GDP.PCAP.CD",
        retrievedAt: "2025-06-01T12:00:00.000Z",
      })),
    );
  } else {
    provider.failWith(script.code);
  }
  return { provider, credentials: [] };
});

// Adapter: World_Bank_Adapter over the guarded client over the Fake_HTTP_Client.
// The adapter sends no credential, so `credentials` is empty. INVALID_OUTPUT and
// CONTENT_BLOCKED cannot occur for this keyless data source.
runEconomicDataProviderContractSuite(
  (script: EconomicDataContractScript) => {
    const step =
      script.kind === "success"
        ? { json: fixture("world-bank-success") }
        : failureStep(script.code, { invalidResponseBody: fixture("world-bank-schema-mismatch") });
    const fake = createFakeHttpClient([step]);
    const guarded = createGuardedHttpClient(fake.client, {
      timeoutMs: CONTRACT_TIMEOUT_MS,
      maxResponseBytes: CONTRACT_MAX_RESPONSE_BYTES,
    });
    return {
      provider: makeWorldBankAdapter(guarded),
      credentials: [],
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
    ],
  },
);
