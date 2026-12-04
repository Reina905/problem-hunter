/**
 * Hint_Store: non-secret browser-side ownership hints and the Pending_Save.
 * It holds no credential. The server stays the only authority on ownership.
 * Stored values are validated with small hand-written type guards (DD12).
 */

export type OwnershipHint =
  | {
      readonly sessionId: string;
      readonly kind: "anonymous";
      readonly anonymousExpiresAt: string;
      readonly recordedAt: number;
    }
  | { readonly sessionId: string; readonly kind: "user"; readonly recordedAt: number };

export interface PendingSave {
  readonly sessionId: string;
  readonly createdAt: number;
}

export interface HintStore {
  /** Deletes the hint and returns null when its `anonymousExpiresAt` has passed. */
  get(sessionId: string): OwnershipHint | null;
  /** Upsert. Keeps at most 50 hints and drops the oldest by `recordedAt`. */
  record(hint: OwnershipHint): void;
  convertToUser(sessionId: string): { readonly lastAnonymousRemoved: boolean };
  /** Explicit deletion (for example after a 404). It never reports a credential clear. */
  delete(sessionId: string): { readonly lastAnonymousRemoved: boolean };
  pruneExpired(): { readonly lastAnonymousRemoved: boolean };
  hasAnonymous(): boolean;
  /** Deletes the Pending_Save when the hint of its session has expired. */
  getPendingSave(): PendingSave | null;
  setPendingSave(sessionId: string): void;
  clearPendingSave(): void;
  /** False when localStorage is unavailable or full. */
  readonly persistent: boolean;
}

export const OWNERSHIP_KEY = "ph-ownership";
export const PENDING_SAVE_KEY = "ph-pending-save";
export const MAX_HINTS = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

export function isOwnershipHint(value: unknown): value is OwnershipHint {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.sessionId) || !isFiniteNumber(value.recordedAt)) return false;
  if (value.kind === "user") return true;
  return (
    value.kind === "anonymous" &&
    typeof value.anonymousExpiresAt === "string" &&
    !Number.isNaN(Date.parse(value.anonymousExpiresAt))
  );
}

export function isPendingSave(value: unknown): value is PendingSave {
  return isRecord(value) && isNonEmptyString(value.sessionId) && isFiniteNumber(value.createdAt);
}

/** Builds only the allowed fields, so no unexpected stored property is carried over. */
function sanitizeHint(hint: OwnershipHint): OwnershipHint {
  return hint.kind === "anonymous"
    ? {
        sessionId: hint.sessionId,
        kind: "anonymous",
        anonymousExpiresAt: hint.anonymousExpiresAt,
        recordedAt: hint.recordedAt,
      }
    : { sessionId: hint.sessionId, kind: "user", recordedAt: hint.recordedAt };
}

function isExpired(hint: OwnershipHint, nowMs: number): boolean {
  return hint.kind === "anonymous" && Date.parse(hint.anonymousExpiresAt) <= nowMs;
}

export function makeHintStore(storage: Storage | null, now: () => number): HintStore {
  let memoryMode = storage === null;
  let memoryHints: OwnershipHint[] = [];
  let memoryPending: PendingSave | null = null;

  function readHints(): OwnershipHint[] {
    if (memoryMode || storage === null) return memoryHints;
    try {
      const raw = storage.getItem(OWNERSHIP_KEY);
      if (raw === null) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const seen = new Set<string>();
      const hints: OwnershipHint[] = [];
      for (const item of parsed) {
        if (isOwnershipHint(item) && !seen.has(item.sessionId)) {
          seen.add(item.sessionId);
          hints.push(sanitizeHint(item));
        }
      }
      return hints;
    } catch {
      // Unreadable or malformed JSON counts as empty and is overwritten on the next write.
      return [];
    }
  }

  function readPending(): PendingSave | null {
    if (memoryMode || storage === null) return memoryPending;
    try {
      const raw = storage.getItem(PENDING_SAVE_KEY);
      if (raw === null) return null;
      const parsed: unknown = JSON.parse(raw);
      return isPendingSave(parsed)
        ? { sessionId: parsed.sessionId, createdAt: parsed.createdAt }
        : null;
    } catch {
      return null;
    }
  }

  /** Switches to memory for the page lifetime when storage throws (unavailable, blocked, full). */
  function writeHints(hints: OwnershipHint[], pending: PendingSave | null): void {
    if (!memoryMode && storage !== null) {
      try {
        storage.setItem(OWNERSHIP_KEY, JSON.stringify(hints));
        if (pending === null) storage.removeItem(PENDING_SAVE_KEY);
        else storage.setItem(PENDING_SAVE_KEY, JSON.stringify(pending));
        return;
      } catch {
        memoryMode = true;
      }
    }
    memoryHints = hints;
    memoryPending = pending;
  }

  function hasAnonymousIn(hints: readonly OwnershipHint[]): boolean {
    return hints.some((hint) => hint.kind === "anonymous");
  }

  /** Pending_Save is deleted when the hint of its session has expired (Requirement 9.11). */
  function pendingAfterExpiry(
    pending: PendingSave | null,
    expiredIds: ReadonlySet<string>,
  ): PendingSave | null {
    return pending !== null && expiredIds.has(pending.sessionId) ? null : pending;
  }

  function prune(): { hints: OwnershipHint[]; lastAnonymousRemoved: boolean; changed: boolean } {
    const hints = readHints();
    const nowMs = now();
    const kept = hints.filter((hint) => !isExpired(hint, nowMs));
    const removedAnonymous = kept.length !== hints.length;
    if (removedAnonymous) {
      const expiredIds = new Set(
        hints.filter((hint) => isExpired(hint, nowMs)).map((hint) => hint.sessionId),
      );
      writeHints(kept, pendingAfterExpiry(readPending(), expiredIds));
    }
    return {
      hints: kept,
      lastAnonymousRemoved: removedAnonymous && !hasAnonymousIn(kept),
      changed: removedAnonymous,
    };
  }

  return {
    get(sessionId) {
      const { hints } = prune();
      return hints.find((hint) => hint.sessionId === sessionId) ?? null;
    },

    record(hint) {
      const { hints } = prune();
      const next = [
        ...hints.filter((existing) => existing.sessionId !== hint.sessionId),
        sanitizeHint(hint),
      ];
      // Cap eviction never reports a credential clear (Requirement 9.4).
      const capped =
        next.length > MAX_HINTS
          ? [...next].sort((a, b) => a.recordedAt - b.recordedAt).slice(next.length - MAX_HINTS)
          : next;
      writeHints(capped, readPending());
    },

    convertToUser(sessionId) {
      const { hints } = prune();
      const current = hints.find((hint) => hint.sessionId === sessionId);
      if (current === undefined) return { lastAnonymousRemoved: false };
      const converted: OwnershipHint = { sessionId, kind: "user", recordedAt: now() };
      const next = hints.map((hint) => (hint.sessionId === sessionId ? converted : hint));
      writeHints(next, readPending());
      return { lastAnonymousRemoved: current.kind === "anonymous" && !hasAnonymousIn(next) };
    },

    delete(sessionId) {
      const { hints } = prune();
      const next = hints.filter((hint) => hint.sessionId !== sessionId);
      const pending = readPending();
      if (next.length !== hints.length || pending?.sessionId === sessionId) {
        writeHints(next, pending?.sessionId === sessionId ? null : pending);
      }
      // Only conversion or expiry reports a credential clear (Requirement 9.10).
      return { lastAnonymousRemoved: false };
    },

    pruneExpired() {
      const { lastAnonymousRemoved } = prune();
      return { lastAnonymousRemoved };
    },

    hasAnonymous() {
      return hasAnonymousIn(prune().hints);
    },

    getPendingSave() {
      prune();
      return readPending();
    },

    setPendingSave(sessionId) {
      const { hints } = prune();
      writeHints(hints, { sessionId, createdAt: now() });
    },

    clearPendingSave() {
      if (readPending() === null) return;
      writeHints(prune().hints, null);
    },

    get persistent() {
      return !memoryMode;
    },
  };
}
