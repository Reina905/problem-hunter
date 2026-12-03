import { describe, expect, it } from "vitest";
import {
  PROVIDER_ERROR_CODES,
  ProviderError,
  type ProviderErrorCode,
} from "../../application/provider-error.ts";
import {
  ExtractedContentSchema,
  type ExtractionProvider,
} from "../../application/ports/extraction-provider.ts";

/** What the provider under test is scripted to do on its next call. */
export type ExtractionContractScript =
  { readonly kind: "success" } | { readonly kind: "failure"; readonly code: ProviderErrorCode };

export interface ExtractionContractSubject {
  readonly provider: ExtractionProvider;
  /** Credential values that must never appear in any error. Empty values are ignored. */
  readonly credentials: readonly string[];
  /** Optional. When present, the suite asserts that rejected requests made no outbound call. */
  readonly outboundCallCount?: () => number;
}

export type ExtractionProviderFactory = (
  script: ExtractionContractScript,
) => ExtractionContractSubject | Promise<ExtractionContractSubject>;

export interface ExtractionContractOptions {
  /** Failure codes the implementation can script. Defaults to every code except UNSAFE_URL. */
  readonly failureCodes?: readonly ProviderErrorCode[];
}

/** A URL the URL_Guard accepts; a scripted success must be for this URL. */
export const CONTRACT_EXTRACTION_URL = "https://example.com/blog/invoicing-pain";

const UNSAFE_URLS: readonly string[] = [
  "http://localhost/admin",
  "http://169.254.169.254/latest/meta-data/",
  "http://10.0.0.1/",
  "http://[::1]/",
  "ftp://example.com/file",
  "javascript:alert(1)",
  "https://user:pass@example.com/",
  `https://example.com/${"a".repeat(2100)}`,
];

const DEFAULT_FAILURE_CODES: readonly ProviderErrorCode[] = PROVIDER_ERROR_CODES.filter(
  (code) => code !== "UNSAFE_URL",
);

async function captureError(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to fail");
}

/** Contract suite for any `ExtractionProvider` implementation. */
export function runExtractionProviderContractSuite(
  createSubject: ExtractionProviderFactory,
  options: ExtractionContractOptions = {},
): void {
  const failureCodes = options.failureCodes ?? DEFAULT_FAILURE_CODES;
  describe("ExtractionProvider contract", () => {
    it("rejects a request with an unexpected field with INVALID_REQUEST", async () => {
      const { provider, outboundCallCount } = await createSubject({ kind: "success" });
      const error = await captureError(() =>
        provider.extract({ url: CONTRACT_EXTRACTION_URL, extra: true } as never),
      );
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).code).toBe("INVALID_REQUEST");
      if (outboundCallCount) expect(outboundCallCount()).toBe(0);
    });

    it.each(UNSAFE_URLS)("rejects the unsafe URL %# with UNSAFE_URL", async (url) => {
      const { provider, outboundCallCount } = await createSubject({ kind: "success" });
      const error = await captureError(() => provider.extract({ url }));
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).code).toBe("UNSAFE_URL");
      if (outboundCallCount) expect(outboundCallCount()).toBe(0);
    });

    it("returns content that satisfies the port schema", async () => {
      const { provider } = await createSubject({ kind: "success" });
      const content = await provider.extract({ url: CONTRACT_EXTRACTION_URL });
      expect(ExtractedContentSchema.safeParse(content).success).toBe(true);
      expect(content.url).toBe(CONTRACT_EXTRACTION_URL);
      expect(content.host).toBe("example.com");
    });

    it.each(failureCodes)("normalizes a %s failure to ProviderError", async (code) => {
      const { provider } = await createSubject({ kind: "failure", code });
      const error = await captureError(() => provider.extract({ url: CONTRACT_EXTRACTION_URL }));
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).code).toBe(code);
      expect((error as ProviderError).provider).toBe("tavily");
    });

    it.each(failureCodes)("exposes no credential in a %s error", async (code) => {
      const { provider, credentials } = await createSubject({ kind: "failure", code });
      const error = await captureError(() => provider.extract({ url: CONTRACT_EXTRACTION_URL }));
      const visible = [
        (error as Error).message,
        JSON.stringify(error),
        String((error as Error).stack ?? ""),
      ].join("\n");
      for (const credential of credentials.filter((value) => value.length > 0)) {
        expect(visible).not.toContain(credential);
      }
    });
  });
}
