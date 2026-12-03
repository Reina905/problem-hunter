import type {
  AnonymousSessionRecord,
  AnonymousSessionRepository,
} from "../application/ports/anonymous-session-repository.ts";

/** Test double: in-memory anonymous sessions with failure injection. */
export class InMemoryAnonymousSessionRepository implements AnonymousSessionRepository {
  private readonly records = new Map<string, AnonymousSessionRecord>();
  private createError: unknown = null;
  private findError: unknown = null;

  /** Makes every subsequent `create` reject with `error`; pass `null` to clear. */
  failCreateWith(error: unknown): void {
    this.createError = error;
  }

  /** Makes every subsequent `findByCredentialHash` reject with `error`; pass `null` to clear. */
  failFindWith(error: unknown): void {
    this.findError = error;
  }

  create(record: AnonymousSessionRecord): Promise<void> {
    if (this.createError !== null) return Promise.reject(this.createError);
    if (this.records.has(record.credentialHash)) {
      return Promise.reject(new Error("duplicate credential hash"));
    }
    this.records.set(record.credentialHash, { ...record });
    return Promise.resolve();
  }

  findByCredentialHash(credentialHash: string): Promise<AnonymousSessionRecord | null> {
    if (this.findError !== null) return Promise.reject(this.findError);
    const record = this.records.get(credentialHash);
    return Promise.resolve(record ? { ...record } : null);
  }

  /** Inspection helper: all stored records. */
  all(): readonly AnonymousSessionRecord[] {
    return [...this.records.values()].map((record) => ({ ...record }));
  }
}
