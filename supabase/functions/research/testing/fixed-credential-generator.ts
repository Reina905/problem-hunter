import type { CredentialGenerator } from "../application/ports/credential-generator.ts";

/**
 * Test double: a deterministic credential sequence. Not random; never use in
 * production. Credentials are 43 characters, the length of a base64url
 * encoding of 256 bits.
 */
export class FixedCredentialGenerator implements CredentialGenerator {
  private counter: number;

  constructor(start = 1) {
    this.counter = start;
  }

  generate(): string {
    return `test-credential-${(this.counter++).toString().padStart(27, "0")}`;
  }
}
