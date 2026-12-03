export interface CredentialHasher {
  hash(credential: string): Promise<string>;
}
