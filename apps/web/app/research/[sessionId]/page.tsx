import type { Metadata } from "next";
import { ResearchSessionView } from "../../../features/research-session/ResearchSessionView";

export const metadata: Metadata = {
  title: "Research | Problem Hunter",
  description: "Follow a research session and explore its results.",
};

export default async function ResearchRoute({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;
  return <ResearchSessionView sessionId={sessionId} />;
}
