import { EVIDENCE_EXCERPT_CEILING } from "@problem-hunter/contracts";
import type { AuditStatus, SourceAccessibility } from "@problem-hunter/contracts";
import { deriveClaimStatus, type ClaimSupport } from "../../../domain/evidence/claim-status.ts";
import type { ExcerptJudgment } from "../../../domain/evidence/claim-status.ts";
import { verifyExcerpt } from "../../../domain/evidence/excerpt-verifier.ts";
import type { SourceEvidenceInput } from "../../../domain/evidence/source-independence.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import type { AuditBatch, AuditSourceRow, ClaimAuditRow } from "../../ports/evidence-store.ts";
import type {
  AnalysisDescriptor,
  StageContext,
  StageHandler,
  StageOutcome,
} from "../../ports/stage-handler.ts";
import { ProviderError } from "../../provider-error.ts";
import { isBudgetRefusal } from "../shared/degrade.ts";
import type { AgentSettings } from "../agent-settings.ts";
import {
  logDiscards,
  advanceCheckpoint,
  createAgentRuntime,
  initialCheckpoint,
  loadCheckpoint,
} from "../shared/agent-runtime.ts";
import type {
  AuditPhase,
  AuditPhaseInput,
  AuditPhaseResult,
  EvidenceAuditCheckpoint,
  EvidenceAuditPorts,
} from "./audit-phase.ts";
import { runOpportunityAuditPhase } from "./opportunity-audit.ts";
import { CLAIM_JUDGMENTS_DESCRIPTOR, CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION } from "./prompts.ts";
import { ClaimJudgmentsOutputSchema, MAX_JUDGMENTS_PER_OUTPUT } from "./schemas.ts";

const STAGE = "evidence_audit" as const;
/** Claims read per store call. */
const CLAIM_FETCH_LIMIT = 50;
/** Keeps one `applyAuditBatch` inside the AuditBatch schema bounds (100 sources, 200 claims). */
const MAX_CLAIMS_PER_BATCH = 25;
const MAX_SOURCES_PER_BATCH = 90;
/** Characters counted per pair for its handles and separators when sizing a request. */
const PAIR_OVERHEAD = 24;

export type {
  AuditPhase,
  AuditPhaseInput,
  AuditPhaseResult,
  EvidenceAuditCheckpoint,
  EvidenceAuditPorts,
} from "./audit-phase.ts";

/**
 * Evidence Auditor, stage `evidence_audit` (Requirements 20, 15.6; design DD11).
 * Composes the audit phases in order: claims (`runClaimAuditPhase`), then `opportunityPhase`,
 * which defaults to `runOpportunityAuditPhase` (task 11.3, `opportunity-audit.ts`). The stage
 * resolves `completed` only after both phases finish. A test may pass another phase.
 */
export function makeEvidenceAuditHandler(
  ports: EvidenceAuditPorts,
  settings: AgentSettings,
  opportunityPhase: AuditPhase = runOpportunityAuditPhase,
): StageHandler {
  return {
    stage: STAGE,
    agentType: "evidence_auditor",
    async execute(context: StageContext): Promise<StageOutcome> {
      const { sessionId, scopeLimits, attempt } = context;
      const loaded = await loadCheckpoint(ports.checkpoints, sessionId, STAGE);
      let checkpoint: EvidenceAuditCheckpoint =
        loaded !== null && loaded.stage === STAGE ? loaded : initialCheckpoint(STAGE);
      const runtime = createAgentRuntime({
        settings,
        clock: ports.clock,
        abortSignal: context.abortSignal,
        attempt,
        allotment: computeAllotments(scopeLimits).evidence_audit,
        checkpoint: loaded,
      });

      if (checkpoint.cursor.phase === "claims") {
        const result = await runClaimAuditPhase({ context, ports, settings, runtime, checkpoint });
        if (result.status === "continue") return "continue";
        checkpoint = result.checkpoint;
      }
      const result = await opportunityPhase({ context, ports, settings, runtime, checkpoint });
      if (result.status === "continue") return "continue";

      logDiscards(STAGE, runtime);

      const records = runtime.limitationRecords();
      if (records.length > 0) await ports.findings.recordLimitations(sessionId, STAGE, records);
      await ports.checkpoints.markComplete(sessionId, STAGE);
      return "completed";
    },
  };
}

/** Raw SHA-256 of UTF-8 text, as lower-case hex. Typed locally: the core tsconfig has no DOM lib. */
interface DigestRuntime {
  readonly crypto: {
    readonly subtle: { digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> };
  };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
}
async function sha256Hex(text: string): Promise<string> {
  const runtime = globalThis as unknown as DigestRuntime;
  const digest = await runtime.crypto.subtle.digest(
    "SHA-256",
    new runtime.TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What the auditor knows about one cited Pool_Source in this attempt. */
interface SourceState {
  readonly row: AuditSourceRow;
  readonly inPool: boolean;
  /** Content whose SHA-256 matches its stored hash (INT-3), else null. */
  readonly content: string | null;
  /** Content hash of trusted content, else "". */
  readonly hash: string;
  /** Accessibility as determined by this attempt, or null when it could not be determined. */
  readonly determined: "accessible" | "inaccessible" | null;
}

/** One distinct Evidence_Record of a Claim, with its links merged. */
interface EvidenceGroup {
  readonly evidenceId: string;
  readonly excerpt: string;
  readonly origin: "extracted_content" | "search_snippet";
  readonly source: AuditSourceRow;
  /** A `contradicts` link already exists for this evidence. */
  readonly hasContradictsLink: boolean;
}

function groupEvidence(claim: ClaimAuditRow): EvidenceGroup[] {
  const groups = new Map<string, EvidenceGroup>();
  for (const link of claim.links) {
    const existing = groups.get(link.evidenceId);
    const contradicts = link.stance === "contradicts";
    groups.set(link.evidenceId, {
      evidenceId: link.evidenceId,
      excerpt: link.excerpt,
      origin: link.excerptOrigin,
      source: link.source,
      hasContradictsLink: (existing?.hasContradictsLink ?? false) || contradicts,
    });
  }
  return [...groups.values()];
}

/** Estimated request size of a claim: its statement and every distinct excerpt. */
function claimSize(claim: ClaimAuditRow, groups: readonly EvidenceGroup[]): number {
  return (
    claim.statement.length +
    groups.reduce((sum, group) => sum + group.excerpt.length + PAIR_OVERHEAD, 0)
  );
}

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();
const handleOf = (prefix: "K" | "E", index: number): string =>
  `${prefix}${String(index + 1).padStart(2, "0")}`;

interface PairToJudge {
  readonly claimHandle: string;
  readonly evidenceHandle: string;
  readonly groupIndex: number;
}

interface ClaimWork {
  readonly claim: ClaimAuditRow;
  readonly groups: readonly EvidenceGroup[];
  /** Excerpt check per group; `unverifiable` means the content needed to check it is missing. */
  readonly checks: ("verified" | "failed" | "unverifiable")[];
  readonly verifiedSpans: string[];
  /** Judgment per group index. */
  readonly judgments: Map<number, ExcerptJudgment>;
  /** Pairs that were due for judgment but were not judged. */
  unjudged: number;
  /** Pairs that were due for judgment but were refused by the allotment or deadline. */
  refusedByAllotment: boolean;
}

/**
 * Claims phase (Requirements 20.1 to 20.7, 20.10, 20.11, 20.14; design DD11, INT-3).
 * Processes Claims in ascending `dedupe_key` order after the checkpoint cursor. Each batch
 * is persisted with `applyAuditBatch` together with its checkpoint. On completion it persists
 * the checkpoint with phase `opportunities`.
 */
export async function runClaimAuditPhase(input: AuditPhaseInput): Promise<AuditPhaseResult> {
  const { context, ports, settings, runtime } = input;
  const { sessionId, services, attempt } = context;
  let checkpoint = input.checkpoint;
  let fetchCursor = checkpoint.cursor.lastClaimKey;
  let fetchedAll = false;
  const buffer: ClaimAuditRow[] = [];
  const sourceStates = new Map<string, SourceState>();
  let originals: Map<string, string> | null = null;
  let deadlineHit = false;
  let yieldRequested = false;

  /** Gate for one provider operation. A refused deadline either yields or closes operations. */
  const allow = (kind: "extraction" | "analysis"): boolean => {
    if (deadlineHit) return false;
    const decision = runtime.begin(kind, kind === "extraction" ? "extractions" : "analyses");
    if (decision.ok) return true;
    if (decision.reason === "deadline") {
      deadlineHit = true;
      if (runtime.onWorkRemaining().outcome === "continue") yieldRequested = true;
    }
    return false;
  };

  const fillBuffer = async (): Promise<void> => {
    while (buffer.length < MAX_CLAIMS_PER_BATCH && !fetchedAll) {
      const rows = await ports.evidence.listClaimsForAudit(
        sessionId,
        fetchCursor,
        CLAIM_FETCH_LIMIT,
      );
      if (rows.length < CLAIM_FETCH_LIMIT) fetchedAll = true;
      const last = rows[rows.length - 1];
      if (last !== undefined) fetchCursor = last.dedupeKey;
      buffer.push(...rows);
    }
  };

  const resolveSource = async (row: AuditSourceRow): Promise<SourceState> => {
    const known = sourceStates.get(row.sourceId);
    if (known !== undefined) return known;
    const pooled = await services.researchPool.getByCanonicalUrl(sessionId, row.canonicalUrl);
    let state: SourceState;
    if (pooled === null || pooled.id !== row.sourceId) {
      state = { row, inPool: false, content: null, hash: "", determined: null };
    } else if (
      row.extractedContent !== null &&
      row.contentHash !== null &&
      (await sha256Hex(row.extractedContent)) === row.contentHash
    ) {
      state = {
        row,
        inPool: true,
        content: row.extractedContent,
        hash: row.contentHash,
        determined: "accessible",
      };
    } else {
      state = { row, inPool: true, content: null, hash: "", determined: null };
      if (allow("extraction")) {
        try {
          const extracted = await services.concurrencyLimiter.run(() =>
            services.extraction.extract({ url: pooled.originalUrl }),
          );
          if (
            extracted.text !== "" &&
            (await sha256Hex(extracted.text)) === extracted.contentHash
          ) {
            state = {
              row,
              inPool: true,
              content: extracted.text,
              hash: extracted.contentHash,
              determined: "accessible",
            };
          }
        } catch (error) {
          if (isBudgetRefusal(error)) {
            // No more pages can be read: the claim stays unverified (Needs Review), which
            // is the honest result. The audit goes on with the pages already read.
            if (runtime.limitations.count("allotment_exhausted") === 0) {
              runtime.limitations.add("allotment_exhausted");
            }
          } else {
            if (!(error instanceof ProviderError)) throw error;
            if (error.code === "CONTENT_BLOCKED") {
              state = { row, inPool: true, content: null, hash: "", determined: "inaccessible" };
            }
            // Any other Provider_Error leaves the accessibility `unchecked` (Requirement 20.3).
          }
        }
      }
    }
    sourceStates.set(row.sourceId, state);
    return state;
  };

  const loadOriginals = async (): Promise<Map<string, string>> => {
    if (originals !== null) return originals;
    // The original of equal content is the Pool_Source with the lowest canonical URL.
    const byHash = new Map<string, { canonicalUrl: string; id: string }>();
    for (const source of await services.researchPool.listSources(sessionId)) {
      if (source.contentHash === null) continue;
      const current = byHash.get(source.contentHash);
      if (current === undefined || source.canonicalUrl < current.canonicalUrl) {
        byHash.set(source.contentHash, { canonicalUrl: source.canonicalUrl, id: source.id });
      }
    }
    originals = new Map([...byHash].map(([hash, entry]) => [hash, entry.id]));
    return originals;
  };

  while (true) {
    await fillBuffer();
    if (buffer.length === 0) break;

    // 1. Form one batch whose estimated request fits LLM_MAX_INPUT_CHARS.
    const batch: ClaimAuditRow[] = [];
    const batchSources = new Set<string>();
    let size = 0;
    let pairs = 0;
    for (const claim of buffer) {
      const groups = groupEvidence(claim);
      const claimBytes = claimSize(claim, groups);
      const newSources = groups.filter((group) => !batchSources.has(group.source.sourceId));
      if (
        batch.length > 0 &&
        (batch.length >= MAX_CLAIMS_PER_BATCH ||
          size + claimBytes > settings.llmMaxInputChars ||
          pairs + groups.length > MAX_JUDGMENTS_PER_OUTPUT ||
          batchSources.size + newSources.length > MAX_SOURCES_PER_BATCH)
      ) {
        break;
      }
      batch.push(claim);
      groups.forEach((group) => batchSources.add(group.source.sourceId));
      size += claimBytes;
      pairs += groups.length;
    }
    buffer.splice(0, batch.length);

    // 2. Resolve each cited source: pool membership, trusted content, accessibility (INT-3).
    const works: ClaimWork[] = [];
    for (const claim of batch) {
      const groups = groupEvidence(claim);
      for (const group of groups) await resolveSource(group.source);
      works.push({
        claim,
        groups,
        checks: [],
        verifiedSpans: [],
        judgments: new Map(),
        unjudged: 0,
        refusedByAllotment: false,
      });
    }
    if (yieldRequested) return { status: "continue", checkpoint };

    // 3. Re-verify every stored Excerpt against the trusted content (Requirement 20.4).
    for (const work of works) {
      work.groups.forEach((group, index) => {
        const state = sourceStates.get(group.source.sourceId) as SourceState;
        if (!state.inPool) {
          work.checks[index] = "unverifiable";
          work.verifiedSpans[index] = group.excerpt;
        } else if (group.origin === "search_snippet") {
          // The pool keeps no snippet. The Excerpt was verified against its snippet when stored.
          work.checks[index] = "verified";
          work.verifiedSpans[index] = group.excerpt;
        } else if (state.content === null) {
          work.checks[index] = "unverifiable";
          work.verifiedSpans[index] = group.excerpt;
        } else {
          const verdict = verifyExcerpt({
            excerpt: group.excerpt,
            origin: "extracted_content",
            extractedContent: state.content,
            snippets: [],
            maxChars: EVIDENCE_EXCERPT_CEILING,
          });
          work.checks[index] = verdict.ok ? "verified" : "failed";
          work.verifiedSpans[index] = verdict.ok ? verdict.span : group.excerpt;
        }
      });
    }

    // 4. Judge the (claim, excerpt) pairs of the batch with one analysis.
    const toJudge: PairToJudge[] = [];
    const claimHandles = new Map<string, ClaimWork>();
    const evidenceHandles = new Map<string, number>();
    const parts: string[] = [];
    let requestChars = 0;
    works.forEach((work, claimIndex) => {
      const claimHandle = handleOf("K", claimIndex);
      claimHandles.set(claimHandle, work);
      const lines = [`[${claimHandle}] ${oneLine(work.claim.statement)}`];
      work.groups.forEach((group, groupIndex) => {
        // Only a verified Excerpt without a stored contradiction needs a judgment.
        if (work.checks[groupIndex] !== "verified") return;
        if (group.hasContradictsLink) {
          work.judgments.set(groupIndex, "contradicts");
          return;
        }
        const evidenceIndex = evidenceHandles.get(group.evidenceId) ?? evidenceHandles.size;
        const line = `[${handleOf("E", evidenceIndex)}] ${oneLine(group.excerpt)}`;
        if (
          toJudge.length >= MAX_JUDGMENTS_PER_OUTPUT ||
          requestChars + line.length > settings.llmMaxInputChars
        ) {
          work.unjudged += 1;
          return;
        }
        evidenceHandles.set(group.evidenceId, evidenceIndex);
        requestChars += line.length;
        lines.push(line);
        toJudge.push({
          claimHandle,
          evidenceHandle: handleOf("E", evidenceIndex),
          groupIndex,
        });
      });
      requestChars += lines[0]?.length ?? 0;
      parts.push(lines.join("\n"));
    });

    if (toJudge.length > 0) {
      if (allow("analysis")) {
        let response;
        try {
          response = await services.analyze(
            {
              systemInstruction: CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION,
              untrustedContent: parts,
              outputSchema: ClaimJudgmentsOutputSchema,
              temperature: 0,
            },
            toAnalysisDescriptor(),
          );
        } catch (error) {
          // Only a refused budget is tolerated here. A malformed answer or an outage still
          // fails the stage, so a broken audit is never reported as a clean one. Claims
          // that were not judged stay unverified (Needs Review).
          if (!isBudgetRefusal(error)) throw error;
          if (runtime.limitations.count("allotment_exhausted") === 0) {
            runtime.limitations.add("allotment_exhausted");
          }
          response = undefined;
        }
        if (response === undefined) {
          for (const pair of toJudge) {
            (claimHandles.get(pair.claimHandle) as ClaimWork).refusedByAllotment = true;
          }
        } else {
          await ports.runs.recordRun(sessionId, STAGE, {
            model: response.model,
            promptVersion: CLAIM_JUDGMENTS_DESCRIPTOR.promptVersion,
          });
          const asked = new Map(
            toJudge.map((pair) => [`${pair.claimHandle}|${pair.evidenceHandle}`, pair]),
          );
          for (const item of response.value.judgments) {
            const pair = asked.get(`${item.claim}|${item.evidence}`);
            const work = claimHandles.get(item.claim);
            if (pair === undefined || work === undefined) {
              // A pair the request did not ask for is discarded (Requirement 9.8).
              runtime.discard();
              continue;
            }
            work.judgments.set(pair.groupIndex, item.judgment);
          }
          if (response.value.insufficientEvidence) runtime.limitations.add("insufficient_evidence");
        }
      } else if (yieldRequested) {
        return { status: "continue", checkpoint };
      } else {
        for (const pair of toJudge) {
          (claimHandles.get(pair.claimHandle) as ClaimWork).refusedByAllotment = true;
        }
      }
    }
    if (yieldRequested) return { status: "continue", checkpoint };

    // 5. Derive each status, collect contradictions, accessibility, and duplicates.
    const claimStatuses: AuditBatch["claimStatuses"][number][] = [];
    const contradictions: AuditBatch["contradictions"][number][] = [];
    const contradictedEvidence = new Set<string>();
    let incompleteCount = 0;
    for (const work of works) {
      let complete = work.unjudged === 0 && !work.refusedByAllotment;
      const supports: ClaimSupport[] = [];
      work.groups.forEach((group, index) => {
        const state = sourceStates.get(group.source.sourceId) as SourceState;
        const check = work.checks[index];
        if (check === "unverifiable") complete = false;
        const judgment =
          work.judgments.get(index) ??
          (check === "verified" ? undefined : ("does_not_support" as const));
        if (judgment === undefined) {
          complete = false;
          return;
        }
        const source: SourceEvidenceInput = {
          sourceId: group.source.sourceId,
          contentHash: state.hash,
          canonicalUrl: group.source.canonicalUrl,
          content: state.content,
          excerpts: [work.verifiedSpans[index] as string],
        };
        supports.push({
          source,
          accessibility: accessibilityOf(state),
          excerptOrigin: group.origin,
          excerptVerified: check === "verified",
          judgment,
        });
        if (
          judgment === "contradicts" &&
          check === "verified" &&
          !group.hasContradictsLink &&
          !contradictedEvidence.has(`${work.claim.claimId}|${group.evidenceId}`)
        ) {
          contradictedEvidence.add(`${work.claim.claimId}|${group.evidenceId}`);
          contradictions.push({
            claimId: work.claim.claimId,
            evidence: {
              sourceId: group.source.sourceId,
              excerpt: work.verifiedSpans[index] as string,
              excerptOrigin: group.origin,
              evidenceClass: "contextual",
            },
          });
        }
      });
      if (work.refusedByAllotment) incompleteCount += 1;
      const auditStatus: AuditStatus = deriveClaimStatus({
        claimType: work.claim.claimType,
        minIndependentSources: work.claim.minIndependentSources,
        verificationComplete: complete,
        supports,
      });
      claimStatuses.push({ claimId: work.claim.claimId, auditStatus });
    }
    if (incompleteCount > 0) runtime.limitations.add("audit_incomplete", incompleteCount);

    const accessibility: AuditBatch["accessibility"][number][] = [];
    const duplicates: AuditBatch["duplicates"][number][] = [];
    const originalIds = toBatchSources(works).some((state) => state.hash !== "")
      ? await loadOriginals()
      : new Map<string, string>();
    for (const state of toBatchSources(works)) {
      if (state.determined !== null && state.determined !== state.row.accessibility) {
        accessibility.push({ sourceId: state.row.sourceId, status: state.determined });
      }
      const originalId = state.hash === "" ? undefined : originalIds.get(state.hash);
      if (originalId !== undefined && originalId !== state.row.sourceId) {
        duplicates.push({ sourceId: state.row.sourceId, duplicateOfSourceId: originalId });
      }
    }

    // 6. Persist the batch and its checkpoint in one unit (Requirement 20.14).
    const last = batch[batch.length - 1] as ClaimAuditRow;
    checkpoint = advanceCheckpoint(checkpoint, attempt, {
      used: runtime.used(),
      cursor: { lastClaimKey: last.dedupeKey, phase: "claims" },
    });
    await context.services.concurrencyLimiter.run(() =>
      ports.evidence.applyAuditBatch(
        sessionId,
        { accessibility, duplicates, contradictions, claimStatuses },
        checkpoint,
      ),
    );
  }

  // Every Claim has a status. Persist the move to the opportunities phase atomically.
  checkpoint = advanceCheckpoint(checkpoint, attempt, {
    used: runtime.used(),
    cursor: { lastClaimKey: checkpoint.cursor.lastClaimKey, phase: "opportunities" },
  });
  await ports.evidence.applyAuditBatch(
    sessionId,
    { accessibility: [], duplicates: [], contradictions: [], claimStatuses: [] },
    checkpoint,
  );
  return { status: "done", checkpoint };

  function toBatchSources(works: readonly ClaimWork[]): SourceState[] {
    const seen = new Map<string, SourceState>();
    for (const work of works) {
      for (const group of work.groups) {
        const state = sourceStates.get(group.source.sourceId);
        if (state !== undefined && state.inPool) seen.set(group.source.sourceId, state);
      }
    }
    return [...seen.values()];
  }
}

/** Untrusted stored content or an undetermined check is `unchecked`; an earlier block stays. */
function accessibilityOf(state: SourceState): SourceAccessibility {
  if (state.determined !== null) return state.determined;
  return state.row.accessibility === "inaccessible" ? "inaccessible" : "unchecked";
}

function toAnalysisDescriptor(): AnalysisDescriptor {
  return {
    agentType: CLAIM_JUDGMENTS_DESCRIPTOR.agentType,
    promptVersion: CLAIM_JUDGMENTS_DESCRIPTOR.promptVersion,
    outputSchemaVersion: String(CLAIM_JUDGMENTS_DESCRIPTOR.outputSchemaVersion),
  };
}
