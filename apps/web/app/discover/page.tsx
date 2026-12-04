import type { Metadata } from "next";
import { PageHeading } from "../../components/shell/PageHeading";
import { DiscoverForm } from "../../features/discover/DiscoverForm";
import { AGENTS } from "../../features/landing/landing-content";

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
      <section className="discover-next" aria-labelledby="discover-next-title">
        <h2 id="discover-next-title">What happens next</h2>
        <ol>
          {AGENTS.map((agent, index) => (
            <li key={agent.name}>
              <span className="discover-next-step">Step {index + 1}</span>
              <h3>{agent.name}</h3>
              <p>{agent.role}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
