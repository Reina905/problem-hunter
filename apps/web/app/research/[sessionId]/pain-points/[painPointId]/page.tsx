import type { Metadata } from "next";
import { PainPointDetailView } from "../../../../../features/pain-points/PainPointDetailView";

export const metadata: Metadata = {
  title: "Pain point | Problem Hunter",
  description: "A pain point with its claims, evidence, competitors, gaps, and opportunities.",
};

export default async function PainPointRoute({
  params,
}: {
  params: Promise<{ sessionId: string; painPointId: string }>;
}) {
  const { sessionId, painPointId } = await params;
  return <PainPointDetailView sessionId={sessionId} painPointId={painPointId} />;
}
