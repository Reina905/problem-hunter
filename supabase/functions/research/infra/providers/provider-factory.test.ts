import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import type { HttpClient } from "./http-client.ts";
import { makeProviderFactory } from "./provider-factory.ts";

const CONFIG: ProviderConfiguration = {
  llm: { provider: "gemini", apiKey: "llm-secret-key", model: "gemini-test", timeoutMs: 11111 },
  search: { provider: "tavily", apiKey: "search-secret-key", timeoutMs: 22222 },
  extraction: { timeoutMs: 33333, maxContentChars: 1000 },
  economicData: { timeoutMs: 44444 },
  maxResponseBytes: 4096,
  llmMaxInputChars: 10000,
  llmMaxOutputTokens: 512,
};

interface Recorded {
  readonly url: string;
  readonly headers: Record<string, string>;
}

function recordingClient(requests: Recorded[]): HttpClient {
  return (url, init) => {
    requests.push({ url, headers: { ...(init?.headers as Record<string, string> | undefined) } });
    return Promise.resolve(
      new Response("{}", { status: 400, headers: { "content-type": "application/json" } }),
    );
  };
}

/** Runs one call per port; each is expected to fail on the scripted 400 (a status no adapter retries). */
async function callEveryPort(factory: ReturnType<typeof makeProviderFactory>): Promise<void> {
  const calls = [
    factory.llm.generate({
      systemInstruction: "s",
      untrustedContent: ["x"],
      outputSchema: z.object({}),
    }),
    factory.search.search({
      query: "q",
      sourceType: "web",
      maxResults: 1,
      searchDepth: "basic",
    }),
    factory.extraction.extract({ url: "https://example.com/page" }),
    factory.economicData.getIndicator({
      indicatorCode: "NY.GDP.PCAP.CD",
      codes: ["US"],
      startYear: 2020,
      endYear: 2021,
    }),
  ];
  await Promise.allSettled(calls);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("makeProviderFactory", () => {
  it("returns one implementation of each Provider_Port", () => {
    const factory = makeProviderFactory(CONFIG, recordingClient([]));
    expect(typeof factory.llm.generate).toBe("function");
    expect(typeof factory.search.search).toBe("function");
    expect(typeof factory.extraction.extract).toBe("function");
    expect(typeof factory.economicData.getIndicator).toBe("function");
  });

  it("gives each Adapter the timeout of its own provider operation", async () => {
    const delays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      handler: () => void,
      delay?: number,
    ) => {
      if (typeof delay === "number") delays.push(delay);
      return realSetTimeout(handler, delay);
    }) as typeof setTimeout);

    await callEveryPort(makeProviderFactory(CONFIG, recordingClient([])));

    for (const timeoutMs of [11111, 22222, 33333, 44444]) {
      expect(delays.filter((delay) => delay === timeoutMs)).toHaveLength(1);
    }
  });

  it("sends each credential only to its own provider", async () => {
    const requests: Recorded[] = [];
    await callEveryPort(makeProviderFactory(CONFIG, recordingClient(requests)));

    expect(requests).toHaveLength(4);
    for (const request of requests) {
      const host = new URL(request.url).hostname;
      const headerText = JSON.stringify(request.headers);
      const carriesLlm = headerText.includes(CONFIG.llm.apiKey);
      const carriesSearch = headerText.includes(CONFIG.search.apiKey);
      expect(request.url).not.toContain("secret-key");
      if (host === "generativelanguage.googleapis.com") {
        expect(carriesLlm).toBe(true);
        expect(carriesSearch).toBe(false);
      } else if (host === "api.tavily.com") {
        expect(carriesSearch).toBe(true);
        expect(carriesLlm).toBe(false);
      } else {
        expect(host).toBe("api.worldbank.org");
        expect(carriesLlm || carriesSearch).toBe(false);
      }
    }
  });
});
