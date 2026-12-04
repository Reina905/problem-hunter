import type { Metadata } from "next";
import { MarketExplorer } from "../../../../features/market/MarketExplorer";

export const metadata: Metadata = {
  title: "Market intelligence | Problem Hunter",
  description: "Competitors, pricing, market gaps, and economic context for a research session.",
};

export default async function MarketRoute({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  return <MarketExplorer sessionId={sessionId} />;
}
