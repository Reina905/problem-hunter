import type { Metadata } from "next";
import { EvidenceExplorer } from "../../../../features/evidence/EvidenceExplorer";

export const metadata: Metadata = {
  title: "Evidence | Problem Hunter",
  description: "The evidence and original sources behind the research findings.",
};

interface EvidenceRouteProps {
  readonly params: Promise<{ sessionId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function EvidenceRoute({ params, searchParams }: EvidenceRouteProps) {
  const { sessionId } = await params;
  const query = await searchParams;
  return <EvidenceExplorer sessionId={sessionId} query={query} />;
}
