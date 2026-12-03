import type { ProgressView } from "@problem-hunter/contracts";
import type { ResearchSession } from "../../domain/research-session.ts";
import type { JobSummary } from "./job-repository.ts";
import type { StageAgentType } from "./stage-scheduler.ts";

export interface ProgressViewInput {
  readonly session: ResearchSession;
  readonly jobs: readonly JobSummary[];
  /** Number of Pool_Sources of the session. */
  readonly sourcesFound: number;
  /** Number of those Pool_Sources marked as reused from the cache. */
  readonly sourcesReusedFromCache: number;
  /** The agent that executes each stage, from the HandlerRegistry. */
  readonly agentByStage: Readonly<Partial<Record<string, StageAgentType>>>;
}

/** Reads the stored state a ProgressView is derived from. Null when the session does not exist. */
export interface ProgressStateReader {
  read(sessionId: string): Promise<ProgressState | null>;
}

export interface ProgressState extends ProgressViewInput {
  readonly session: ResearchSession;
}

/** Delivers one validated ProgressView to the session's private channel. */
export interface ProgressPublisher {
  publish(sessionId: string, view: ProgressView): Promise<void>;
}

export interface ProgressReporter {
  /**
   * Derives the progress view from stored state and publishes it for a registered
   * owner. Does nothing for an anonymous owner.
   */
  reportStatusChanged(sessionId: string): Promise<void>;
  /** Rate-limited to one publish per configured minimum interval per session. */
  reportCountersChanged(sessionId: string): Promise<void>;
}
