import type { SessionStatus } from "@problem-hunter/contracts";
import type { ResearchConfiguration } from "./configuration.ts";
import type { FailureRecord } from "./failure.ts";
import type { Owner } from "./owner.ts";

export interface ResearchSession {
  readonly id: string;
  readonly owner: Owner;
  readonly configuration: ResearchConfiguration;
  readonly scope: "standard";
  readonly status: SessionStatus;
  readonly failure: FailureRecord | null;
  readonly isSaved: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Persisted shape used to rebuild a session; validated on restore. */
export interface ResearchSessionSnapshot {
  readonly id: string;
  readonly owner: Owner;
  readonly configuration: ResearchConfiguration;
  readonly scope: "standard";
  readonly status: SessionStatus;
  readonly failure: FailureRecord | null;
  readonly isSaved: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * A Failure_Record exists if and only if the status is `failed`.
 * Throws on either violating shape.
 */
export function assertFailureInvariant(status: SessionStatus, failure: FailureRecord | null): void {
  if (status === "failed" && failure === null) {
    throw new Error("Invariant violated: a failed session requires a failure record.");
  }
  if (status !== "failed" && failure !== null) {
    throw new Error("Invariant violated: only a failed session may carry a failure record.");
  }
}

export function createResearchSession(input: {
  readonly id: string;
  readonly owner: Owner;
  readonly configuration: ResearchConfiguration;
  readonly now: Date;
}): ResearchSession {
  return {
    id: input.id,
    owner: input.owner,
    configuration: input.configuration,
    scope: "standard",
    status: "pending",
    failure: null,
    isSaved: false,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function restoreResearchSession(snapshot: ResearchSessionSnapshot): ResearchSession {
  assertFailureInvariant(snapshot.status, snapshot.failure);
  return {
    id: snapshot.id,
    owner: snapshot.owner,
    configuration: snapshot.configuration,
    scope: snapshot.scope,
    status: snapshot.status,
    failure: snapshot.failure,
    isSaved: snapshot.isSaved,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
  };
}
