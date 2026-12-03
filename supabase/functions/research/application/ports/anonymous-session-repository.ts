export interface AnonymousSessionRecord {
  readonly id: string;
  readonly credentialHash: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface AnonymousSessionRepository {
  create(record: AnonymousSessionRecord): Promise<void>;
  findByCredentialHash(credentialHash: string): Promise<AnonymousSessionRecord | null>;
}
