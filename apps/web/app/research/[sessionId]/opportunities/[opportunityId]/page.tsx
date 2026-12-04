import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OpportunityPage } from "../../../../../features/opportunities/OpportunityPage";
import { isUuid } from "../../../../../lib/ids";

export const metadata: Metadata = {
  title: "Opportunity | Problem Hunter",
  description: "An opportunity with its scores, persona, audit, and sources.",
};

export default async function OpportunityRoute({
  params,
}: {
  params: Promise<{ sessionId: string; opportunityId: string }>;
}) {
  const { sessionId, opportunityId } = await params;
  if (!isUuid(sessionId) || !isUuid(opportunityId)) notFound();
  return <OpportunityPage sessionId={sessionId} opportunityId={opportunityId} />;
}
