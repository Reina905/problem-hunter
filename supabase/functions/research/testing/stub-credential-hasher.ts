import type { CredentialHasher } from "../application/ports/credential-hasher.ts";

/**
 * Test double: a deterministic, reversible-looking prefix "hash". It is NOT
 * the production hash and offers no security.
 */
export class StubCredentialHasher implements CredentialHasher {
  hash(credential: string): Promise<string> {
    return Promise.resolve(`stub-hash:${credential}`);
  }
}
