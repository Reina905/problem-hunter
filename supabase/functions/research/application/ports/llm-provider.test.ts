import { describe, expect, it } from "vitest";

import { LLMRequestFieldsSchema } from "./llm-provider.ts";

describe("LLMRequestFieldsSchema", () => {
  const base = { systemInstruction: "Extract pain points.", untrustedContent: [] as string[] };

  it("accepts 0 and 50 untrusted parts", () => {
    expect(LLMRequestFieldsSchema.safeParse(base).success).toBe(true);
    const fifty = { ...base, untrustedContent: Array.from({ length: 50 }, (_, i) => `p${i}`) };
    expect(LLMRequestFieldsSchema.safeParse(fifty).success).toBe(true);
  });

  it("rejects 51 untrusted parts", () => {
    const fiftyOne = { ...base, untrustedContent: Array.from({ length: 51 }, (_, i) => `p${i}`) };
    expect(LLMRequestFieldsSchema.safeParse(fiftyOne).success).toBe(false);
  });
});
