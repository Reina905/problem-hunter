import type { Metadata } from "next";
import { OpportunityExplorer } from "../../../../features/opportunities/OpportunityExplorer";

export const metadata: Metadata = {
  title: "Opportunities | Problem Hunter",
  description:
    "The business opportunities found by this research, with their audit status and sources.",
};

export default async function OpportunitiesRoute({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;
  return <OpportunityExplorer sessionId={sessionId} />;
}
