import { beforeEach, describe, expect, it } from "vitest";
import type {
  AnonymousSessionRecord,
  AnonymousSessionRepository,
} from "../../application/ports/anonymous-session-repository.ts";
const record: AnonymousSessionRecord = {
  id: "anon-1",
  credentialHash: "hash-one",
  createdAt: new Date("2025-01-01T00:00:00.000Z"),
  expiresAt: new Date("2025-01-02T00:00:00.000Z"),
};
/** Contract suite for any `AnonymousSessionRepository` implementation. */
export function runAnonymousSessionRepositoryContractSuite(
  createRepository: () => AnonymousSessionRepository | Promise<AnonymousSessionRepository>,
): void {
  describe("AnonymousSessionRepository contract", () => {
    let repository: AnonymousSessionRepository;
    beforeEach(async () => {
      repository = await createRepository();
    });
    it("finds a created record by its credential hash", async () => {
      await repository.create(record);
      expect(await repository.findByCredentialHash("hash-one")).toEqual(record);
    });
    it("returns null for an unknown credential hash", async () => {
      expect(await repository.findByCredentialHash("unknown-hash")).toBeNull();
      await repository.create(record);
      expect(await repository.findByCredentialHash("unknown-hash")).toBeNull();
    });
  });
}
