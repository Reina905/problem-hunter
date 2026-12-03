/**
 * Port_Contract_Suite for `LLMProvider`.
 *
 * Factory interface (shared shape with the other provider suites):
 *
 *   factory(script) => LLMContractHarness | Promise<LLMContractHarness>
 *
 * - `script` tells the implementation how the NEXT `generate` call must behave:
 *     { kind: "output", output }   the provider produces `output` as its raw model output.
 *                                  The suite's Output_Schema decides whether it is valid.
 *     { kind: "failure", code }    the provider fails the way `code` describes
 *                                  (a double injects it, an HTTP-driven Adapter scripts the
 *                                  matching status, timeout, network failure, or body).
 * - The factory is called once per case, so every harness is fresh.
 * - `harness.provider` is the implementation under test.
 * - `harness.credentials` lists every secret value the implementation was configured with.
 *   The suite asserts none of them appears in any error surface. Doubles may pass `[]`.
 * - `harness.outboundCallCount` is optional. When present, the suite asserts that rejected
 *   requests made no outbound call.
 *
 * The suite uses only the port, so it runs unchanged against the in-memory double
 * and against the Gemini Adapter driven by the Fake_HTTP_Client.
 * It is not a test file: a `*.test.ts` file (task 9.5) invokes it.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LLMProvider, LLMRequest } from "../../application/ports/llm-provider.ts";
import { ProviderError, type ProviderErrorCode } from "../../application/provider-error.ts";

export type LLMContractScript =
  | { readonly kind: "output"; readonly output: unknown }
  | { readonly kind: "failure"; readonly code: ProviderErrorCode };

export interface LLMContractHarness {
  readonly provider: LLMProvider;
  readonly credentials: readonly string[];
  readonly outboundCallCount?: () => number;
}

export type LLMContractFactory = (
  script: LLMContractScript,
) => LLMContractHarness | Promise<LLMContractHarness>;

export interface LLMContractOptions {
  /** Failure codes the implementation can script. INVALID_REQUEST is covered by input validation, INVALID_OUTPUT by the invalid-output case. */
  readonly failureCodes?: readonly ProviderErrorCode[];
}

const DEFAULT_FAILURE_CODES: readonly ProviderErrorCode[] = [
  "AUTHENTICATION_FAILED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
  "RESPONSE_TOO_LARGE",
  "INVALID_RESPONSE",
  "CONTENT_BLOCKED",
];

const RETRYABLE_CODES: ReadonlySet<ProviderErrorCode> = new Set([
  "RATE_LIMITED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
]);

const OutputSchema = z.object({ summary: z.string().min(1) }).strict();
const validOutput = { summary: "Freelancers lose time chasing late invoices." };

function buildRequest(
  overrides: Partial<Omit<LLMRequest, "outputSchema">> = {},
): LLMRequest<z.infer<typeof OutputSchema>> {
  return {
    systemInstruction: "Summarize the supplied material as JSON.",
    untrustedContent: ["Retrieved post: invoices are paid late."],
    outputSchema: OutputSchema,
    ...overrides,
  };
}

function errorSurfaces(error: ProviderError): string[] {
  return [error.message, String(error), error.stack ?? "", JSON.stringify(error)];
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

export function runLLMProviderContractSuite(
  factory: LLMContractFactory,
  options: LLMContractOptions = {},
): void {
  const failureCodes = options.failureCodes ?? DEFAULT_FAILURE_CODES;

  describe("LLMProvider contract", () => {
    describe("input validation", () => {
      const invalidRequests: ReadonlyArray<
        readonly [string, Partial<Omit<LLMRequest, "outputSchema">>]
      > = [
        ["empty system instruction", { systemInstruction: "" }],
        [
          "more than 50 untrusted parts",
          { untrustedContent: Array.from({ length: 51 }, () => "x") },
        ],
        ["temperature above 2", { temperature: 2.5 }],
        ["negative temperature", { temperature: -0.1 }],
        ["zero output tokens", { maxOutputTokens: 0 }],
        ["non-integer output tokens", { maxOutputTokens: 1.5 }],
      ];

      for (const [label, overrides] of invalidRequests) {
        it(`rejects ${label} with INVALID_REQUEST and makes no outbound call`, async () => {
          const harness = await factory({ kind: "output", output: validOutput });
          const error = await capture(harness.provider.generate(buildRequest(overrides)));
          expect(error).toBeInstanceOf(ProviderError);
          expect((error as ProviderError).code).toBe("INVALID_REQUEST");
          expect((error as ProviderError).retryable).toBe(false);
          if (harness.outboundCallCount) expect(harness.outboundCallCount()).toBe(0);
        });
      }
    });

    describe("normalized output", () => {
      it("returns a value that satisfies the request Output_Schema and a model name", async () => {
        const harness = await factory({ kind: "output", output: validOutput });
        const response = await harness.provider.generate(buildRequest());
        expect(OutputSchema.safeParse(response.value).success).toBe(true);
        expect(response.value).toEqual(validOutput);
        expect(typeof response.model).toBe("string");
        expect(response.model.length).toBeGreaterThan(0);
        for (const tokens of [response.inputTokens, response.outputTokens]) {
          if (tokens !== undefined) {
            expect(Number.isInteger(tokens)).toBe(true);
            expect(tokens).toBeGreaterThanOrEqual(0);
          }
        }
      });

      it("accepts a request with no untrusted content", async () => {
        const harness = await factory({ kind: "output", output: validOutput });
        const response = await harness.provider.generate(buildRequest({ untrustedContent: [] }));
        expect(response.value).toEqual(validOutput);
      });

      it("rejects output that fails the Output_Schema with INVALID_OUTPUT and never returns it", async () => {
        const secretLookingText = "UNTRUSTED-MODEL-TEXT-1f9e";
        const harness = await factory({
          kind: "output",
          output: { unexpected: secretLookingText },
        });
        const error = await capture(harness.provider.generate(buildRequest()));
        expect(error).toBeInstanceOf(ProviderError);
        const providerError = error as ProviderError;
        expect(providerError.code).toBe("INVALID_OUTPUT");
        expect(providerError.retryable).toBe(false);
        for (const surface of errorSurfaces(providerError)) {
          expect(surface).not.toContain(secretLookingText);
        }
      });
    });

    describe("error normalization", () => {
      for (const code of failureCodes) {
        it(`normalizes a ${code} failure to ProviderError without credentials`, async () => {
          const harness = await factory({ kind: "failure", code });
          const error = await capture(harness.provider.generate(buildRequest()));
          expect(error).toBeInstanceOf(ProviderError);
          const providerError = error as ProviderError;
          expect(providerError.code).toBe(code);
          expect(providerError.provider).toBe("gemini");
          expect(providerError.operation.length).toBeGreaterThan(0);
          expect(providerError.retryable).toBe(RETRYABLE_CODES.has(code));
          for (const credential of harness.credentials) {
            expect(credential.length).toBeGreaterThan(0);
            for (const surface of errorSurfaces(providerError)) {
              expect(surface).not.toContain(credential);
            }
          }
        });
      }
    });
  });
}
