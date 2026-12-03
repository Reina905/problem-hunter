import { describe, expect, it } from "vitest";

import type { CredentialHasher } from "../../application/ports/credential-hasher.ts";

/** Contract suite for any `CredentialHasher` implementation. */
export function runCredentialHasherContractSuite(createHasher: () => CredentialHasher): void {
  describe("CredentialHasher contract", () => {
    it("is deterministic for the same input", async () => {
      const hasher = createHasher();
      const first = await hasher.hash("credential-one");
      const second = await hasher.hash("credential-one");
      expect(second).toBe(first);
    });

    it("returns distinct hashes for distinct inputs", async () => {
      const hasher = createHasher();
      const inputs = Array.from({ length: 50 }, (_, index) => `credential-${index}`);
      const hashes = await Promise.all(inputs.map((input) => hasher.hash(input)));
      expect(new Set(hashes).size).toBe(inputs.length);
    });

    it("returns a non-empty output that differs from the input", async () => {
      const hasher = createHasher();
      const input = "credential-plain";
      const output = await hasher.hash(input);
      expect(output.length).toBeGreaterThan(0);
      expect(output).not.toBe(input);
    });
  });
}
