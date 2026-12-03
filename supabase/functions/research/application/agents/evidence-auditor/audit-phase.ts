import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type { EvidenceStore } from "../../ports/evidence-store.ts";
import type { FindingsStore } from "../../ports/findings-store.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import type { AgentRuntime } from "../shared/agent-runtime.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";

export type EvidenceAuditCheckpoint = Extract<StageCheckpoint, { stage: "evidence_audit" }>;

/** Ports the evidence audit needs besides the stage services. Handlers read no environment variable. */
export interface EvidenceAuditPorts {
  readonly checkpoints: CheckpointStore;
  readonly findings: FindingsStore;
  readonly evidence: EvidenceStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}

/** What every audit phase receives. The runtime and the limitation tally are shared by all phases. */
export interface AuditPhaseInput {
  readonly context: StageContext;
  readonly ports: EvidenceAuditPorts;
  readonly settings: AgentSettings;
  readonly runtime: AgentRuntime;
  readonly checkpoint: EvidenceAuditCheckpoint;
}

/** `continue`: the deadline guard refused an operation and the attempt must yield. */
export interface AuditPhaseResult {
  readonly status: "continue" | "done";
  /** The last checkpoint persisted by the phase. */
  readonly checkpoint: EvidenceAuditCheckpoint;
}

export type AuditPhase = (input: AuditPhaseInput) => Promise<AuditPhaseResult>;
