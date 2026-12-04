import type { Metadata } from "next";
import { SpecificationPage } from "../../../../../../features/specification/SpecificationPage";

export const metadata: Metadata = {
  title: "Product specification | Problem Hunter",
  description: "The product specification of an opportunity, built from the stored research.",
};

export default async function SpecificationRoute({
  params,
}: {
  params: Promise<{ sessionId: string; opportunityId: string }>;
}) {
  const { sessionId, opportunityId } = await params;
  return <SpecificationPage sessionId={sessionId} opportunityId={opportunityId} />;
}
