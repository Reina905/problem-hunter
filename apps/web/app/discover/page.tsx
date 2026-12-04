import type { Metadata } from "next";
import { PageHeading } from "../../components/shell/PageHeading";
import { DiscoverForm } from "../../features/discover/DiscoverForm";

export const metadata: Metadata = {
  title: "Discover a problem | Problem Hunter",
  description: "Describe the audience you want to research. No registration is needed.",
};

export default function DiscoverPage() {
  return (
    <div className="page-shell discover-page">
      <section className="page-hero" data-surface="dark">
        <span className="page-eyebrow">No account needed</span>
        <PageHeading>Discover a problem</PageHeading>
        <p>Tell us who to research. We choose the sources and the scope.</p>
      </section>
      <div className="page-card">
        <DiscoverForm />
      </div>
    </div>
  );
}
