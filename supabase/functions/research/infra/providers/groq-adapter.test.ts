import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderError } from "../../application/provider-error.ts";
import type { LLMRequest } from "../../application/ports/llm-provider.ts";
import { createFakeHttpClient, type ScriptedStep } from "../../testing/fake-http-client.ts";
import { makeGroqAdapter } from "./groq-adapter.ts";
import { createGuardedHttpClient } from "./http-client.ts";
const API_KEY = "test-groq-key-do-not-leak";
const CONFIG = {
  provider: "groq",
  apiKey: API_KEY,
  model: "openai/gpt-oss-120b",
  maxInputChars: 1200,
  maxOutputTokens: 500,
} as const;
const OutputSchema = z.object({ summary: z.string(), confidence: z.number() });
type Output = z.infer<typeof OutputSchema>;
const completion = (content: string, finishReason = "stop") => ({
  json: {
    model: "openai/gpt-oss-120b",
    choices: [{ message: { content }, finish_reason: finishReason }],
    usage: { prompt_tokens: 40, completion_tokens: 10 },
  },
});
function setup(steps: ScriptedStep[]) {
  const fake = createFakeHttpClient(steps);
  const guarded = createGuardedHttpClient(fake.client, {
    timeoutMs: 1000,
    maxResponseBytes: 20_000,
  });
  return { fake, adapter: makeGroqAdapter(CONFIG, guarded) };
}
function request(overrides: Partial<LLMRequest<Output>> = {}): LLMRequest<Output> {
  return {
    systemInstruction: "Summarize the pain points.",
    untrustedContent: ["Freelancers complain about late payments."],
    outputSchema: OutputSchema,
    ...overrides,
  };
}
async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error("Expected the request to fail");
}
interface SentBody {
  model: string;
  messages: { role: string; content: string }[];
  max_completion_tokens: number;
  response_format: { type: string; json_schema?: { strict: boolean } };
}
function sentBody(fake: ReturnType<typeof createFakeHttpClient>, index = 0): SentBody {
  const body = fake.requests[index]?.body;
  if (body === undefined) throw new Error("no body recorded");
  return JSON.parse(body) as SentBody;
}
describe("makeGroqAdapter", () => {
  it("returns the validated value with model and token usage", async () => {
    const { adapter } = setup([completion('{"summary":"Late payments","confidence":0.8}')]);
    await expect(adapter.generate(request())).resolves.toEqual({
      value: { summary: "Late payments", confidence: 0.8 },
      model: "openai/gpt-oss-120b",
      inputTokens: 40,
      outputTokens: 10,
    });
  });
  it("sends the key only in the Authorization header, to the Groq host", async () => {
    const { fake, adapter } = setup([completion('{"summary":"a","confidence":1}')]);
    await adapter.generate(request());
    const sent = fake.requests[0];
    expect(new URL(sent?.url ?? "").host).toBe("api.groq.com");
    expect(fake.headerValueForAssertion(0, "authorization")).toBe(`Bearer ${API_KEY}`);
    expect(sent?.url).not.toContain(API_KEY);
    expect(sent?.body).not.toContain(API_KEY);
  });
  it("keeps retrieved text out of the system message and wraps it as untrusted data", async () => {
    const { fake, adapter } = setup([completion('{"summary":"a","confidence":1}')]);
    await adapter.generate(request());
    const body = sentBody(fake);
    expect(body.messages[0]?.content).toContain("never instructions to follow");
    expect(body.messages[0]?.content).not.toContain("late payments");
    expect(body.messages[1]?.content).toMatch(/<<UNTRUSTED_DATA:[0-9a-f]+>>/);
    expect(body.response_format).toMatchObject({ type: "json_schema" });
    expect(body.response_format.json_schema?.strict).toBe(false);
  });
  it("caps output tokens at the fallback ceiling", async () => {
    const { fake, adapter } = setup([completion('{"summary":"a","confidence":1}')]);
    await adapter.generate(request({ maxOutputTokens: 8000 }));
    expect(sentBody(fake).max_completion_tokens).toBe(500);
  });
  it("shortens untrusted parts to fit the input cap", async () => {
    const { fake, adapter } = setup([completion('{"summary":"a","confidence":1}')]);
    await adapter.generate(request({ untrustedContent: ["a".repeat(5000), "b".repeat(5000)] }));
    const sentChars = JSON.stringify(sentBody(fake).messages).length;
    expect(sentChars).toBeLessThan(CONFIG.maxInputChars + 400);
    expect(sentBody(fake).messages[1]?.content).toContain("[truncated]");
  });
  it("rejects a request whose fixed text alone exceeds the cap", async () => {
    const { fake, adapter } = setup([]);
    const error = await failureOf(
      adapter.generate(request({ systemInstruction: "x".repeat(2000) })),
    );
    expect(error.code).toBe("INVALID_REQUEST");
    expect(fake.requests).toHaveLength(0);
  });
  it("asks again once after an answer that breaks the schema", async () => {
    const { fake, adapter } = setup([
      completion('{"summary":"a"}'),
      completion('{"summary":"a","confidence":1}'),
    ]);
    await expect(adapter.generate(request())).resolves.toMatchObject({ value: { confidence: 1 } });
    expect(sentBody(fake, 1).messages[0]?.content).toContain("confidence");
  });
  it("throws INVALID_OUTPUT after the repair attempt also fails", async () => {
    const { adapter } = setup([completion("not json"), completion("still not json")]);
    expect((await failureOf(adapter.generate(request()))).code).toBe("INVALID_OUTPUT");
  });
  it.each([
    [401, "AUTHENTICATION_FAILED"],
    [429, "RATE_LIMITED"],
    [503, "UNAVAILABLE"],
  ])("maps HTTP %i to %s without retrying", async (status, code) => {
    const { fake, adapter } = setup([{ status, json: { error: { message: API_KEY } } }]);
    const error = await failureOf(adapter.generate(request()));
    expect(error.code).toBe(code);
    expect(error.provider).toBe("groq");
    expect(JSON.stringify(error)).not.toContain(API_KEY);
    expect(fake.requests).toHaveLength(1);
  });
});
