// Feature: evidence-and-opportunities, Property 11: Persistence is idempotent, session-scoped, and equal across implementations
import { InMemoryAgentRunRecorder } from "../in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../in-memory-findings-store.ts";
import { InMemoryResultsReader } from "../in-memory-results-reader.ts";
import { runAgentRunRecorderContractSuite } from "./agent-run-recorder.contract.ts";
import { runCheckpointStoreContractSuite } from "./checkpoint-store.contract.ts";
import type { ContractHarness } from "./contract-harness.ts";
import { runEvidenceStoreContractSuite } from "./evidence-store.contract.ts";
import { runFindingsStoreContractSuite } from "./findings-store.contract.ts";
import { runResultsReaderContractSuite } from "./results-reader.contract.ts";

/** In-memory half of Property 11: the harness wraps InMemoryEvidenceData and the doubles. */
function createInMemoryHarness(): ContractHarness {
  const data = new InMemoryEvidenceData();
  const agentRunRecorder = new InMemoryAgentRunRecorder(data);
  return {
    evidenceStore: new InMemoryEvidenceStore(data),
    findingsStore: new InMemoryFindingsStore(data),
    checkpointStore: new InMemoryCheckpointStore(data),
    agentRunRecorder,
    resultsReader: new InMemoryResultsReader(data),
    createSession: () => Promise.resolve(data.createSession()),
    seedSource: (sessionId, input) => Promise.resolve(data.seedSource(sessionId, input)),
    startRun: (sessionId, stage) => Promise.resolve(agentRunRecorder.start(sessionId, stage)),
    finishRun: (runId) => {
      agentRunRecorder.finish(runId);
      return Promise.resolve();
    },
    readRun: (runId) => Promise.resolve(agentRunRecorder.details(runId)),
    removeSession: (sessionId) => {
      data.removeSession(sessionId);
      return Promise.resolve();
    },
  };
}

runEvidenceStoreContractSuite(createInMemoryHarness);
runFindingsStoreContractSuite(createInMemoryHarness);
runCheckpointStoreContractSuite(createInMemoryHarness);
runAgentRunRecorderContractSuite(createInMemoryHarness);
runResultsReaderContractSuite(createInMemoryHarness);
