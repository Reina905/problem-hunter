export interface CredentialGenerator {
  /** Returns a new credential with at least 256 bits of entropy. */
  generate(): string;
}
