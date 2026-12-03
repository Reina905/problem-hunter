import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PROVIDER_ERROR_CODES } from "../application/provider-error.ts";
import { InMemoryLLMProvider } from "./in-memory-llm-provider.ts";

const schema = z.object({ a: z.number() });
const req = { systemInstruction: "s", untrustedContent: [] as string[], outputSchema: schema };

describe("InMemoryLLMProvider", () => {
  it("returns scripted output and records calls", async () => {
    const d = new InMemoryLLMProvider();
    d.script({ a: 1 });
    expect((await d.generate(req)).value).toEqual({ a: 1 });
    expect(d.calls).toHaveLength(1);
  });

  it("raises INVALID_OUTPUT for an invalid scripted output", async () => {
    const d = new InMemoryLLMProvider();
    d.script({ a: "x" });
    await expect(d.generate(req)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("raises INVALID_REQUEST for an invalid request", async () => {
    const d = new InMemoryLLMProvider();
    d.script({ a: 1 });
    await expect(d.generate({ ...req, systemInstruction: "" })).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it("injects every provider error code", async () => {
    const d = new InMemoryLLMProvider();
    for (const code of PROVIDER_ERROR_CODES) {
      d.failNext(code);
      await expect(d.generate(req)).rejects.toMatchObject({ code });
    }
  });
});
