import type { Metadata } from "next";
import { PainPointExplorer } from "../../../../features/pain-points/PainPointExplorer";

export const metadata: Metadata = {
  title: "Pain points | Problem Hunter",
  description: "The problems discovered in a research session and their validation status.",
};

export default async function PainPointsRoute({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;
  return <PainPointExplorer sessionId={sessionId} />;
}
