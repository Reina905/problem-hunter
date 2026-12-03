import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { ClaimJudgmentsOutputSchema } from "../application/agents/evidence-auditor/schemas.ts";
import {
  CompetitorsOutputSchema,
  MarketGapsOutputSchema,
} from "../application/agents/market-hunter/schemas.ts";
import {
  OpportunityEvaluationOutputSchema,
  OpportunityGenerationOutputSchema,
} from "../application/agents/opportunity-architect/schemas.ts";
import {
  AudienceOutputSchema,
  DiscoveryOutputSchema,
  ValidationOutputSchema,
} from "../application/agents/pain-hunter/schemas.ts";
import {
  adversarialModelResponse,
  analysisFixtures,
  opportunityAuditJudgments,
  type AnalysisFixture,
} from "./agent-fixtures.ts";

// Each scripted response is checked against the Output_Schema the handler really uses.
const SCHEMAS: Record<keyof typeof analysisFixtures, z.ZodType> = {
  audience: AudienceOutputSchema,
  discovery: DiscoveryOutputSchema,
  validation: ValidationOutputSchema,
  marketResearch: CompetitorsOutputSchema,
  marketGap: MarketGapsOutputSchema,
  opportunityGeneration: OpportunityGenerationOutputSchema,
  opportunityEvaluation: OpportunityEvaluationOutputSchema,
  claimAudit: ClaimJudgmentsOutputSchema,
};

const kinds = Object.keys(SCHEMAS) as (keyof typeof analysisFixtures)[];

// Feature: evidence-and-opportunities, scripted agent fixtures stay in step with the Output_Schemas
// **Validates: Requirements 28.2**
describe("agent fixtures against the Output_Schemas", () => {
  it.each(kinds)("%s: the valid response parses", (kind) => {
    const result = SCHEMAS[kind].safeParse(analysisFixtures[kind].valid);
    expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
  });

  it.each(
    kinds.flatMap((kind) => {
      const fixture: AnalysisFixture = analysisFixtures[kind];
      return Object.keys(fixture.invalid).map((name) => [kind, name] as const);
    }),
  )("%s: invalid response %s matches its declared schema outcome", (kind, name) => {
    const fixture: AnalysisFixture = analysisFixtures[kind];
    const schemaValid = fixture.schemaValidInvalid.includes(name);
    const result = SCHEMAS[kind].safeParse(fixture.invalid[name]);
    expect(result.success).toBe(schemaValid);
  });

  it.each(kinds)("%s: every schema-valid invalid name exists", (kind) => {
    const fixture: AnalysisFixture = analysisFixtures[kind];
    for (const name of fixture.schemaValidInvalid) expect(fixture.invalid).toHaveProperty(name);
  });

  it("opportunity audit judgment scripts parse", () => {
    for (const script of Object.values(opportunityAuditJudgments)) {
      expect(ClaimJudgmentsOutputSchema.safeParse(script).success).toBe(true);
    }
  });

  it("the adversarial model response fails the schema through its URL", () => {
    expect(DiscoveryOutputSchema.safeParse(adversarialModelResponse).success).toBe(false);
  });
});
