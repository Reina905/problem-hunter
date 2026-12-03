import { describe, expect, it } from "vitest";

import type { CredentialGenerator } from "../../application/ports/credential-generator.ts";

export interface CredentialGeneratorContractOptions {
  /** Minimum decoded entropy in bits. Defaults to 256. */
  readonly minEntropyBits?: number;
  /**
   * Whether successive credentials must differ. Defaults to true; set to
   * false only for a fixed-credential double.
   */
  readonly expectUnique?: boolean;
}

const URL_SAFE = /^[A-Za-z0-9_-]+$/;

/** Contract suite for any `CredentialGenerator` implementation. */
export function runCredentialGeneratorContractSuite(
  createGenerator: () => CredentialGenerator,
  options: CredentialGeneratorContractOptions = {},
): void {
  const minEntropyBits = options.minEntropyBits ?? 256;
  const expectUnique = options.expectUnique ?? true;

  describe("CredentialGenerator contract", () => {
    it("returns a non-empty URL-safe string", () => {
      const credential = createGenerator().generate();
      expect(credential.length).toBeGreaterThan(0);
      expect(credential).toMatch(URL_SAFE);
    });

    it(`carries at least ${minEntropyBits} bits once base64url-decoded`, () => {
      const credential = createGenerator().generate();
      // Each base64url character encodes 6 bits; whole decoded bytes only.
      const decodedBits = Math.floor((credential.length * 6) / 8) * 8;
      expect(decodedBits).toBeGreaterThanOrEqual(minEntropyBits);
    });

    if (expectUnique) {
      it("returns unique credentials across many calls", () => {
        const generator = createGenerator();
        const credentials = new Set<string>();
        const calls = 500;
        for (let i = 0; i < calls; i += 1) {
          credentials.add(generator.generate());
        }
        expect(credentials.size).toBe(calls);
      });
    }
  });
}
