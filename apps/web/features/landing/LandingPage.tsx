import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { AssemblyLine } from "../../components/assembly-line/AssemblyLine";
import { PageHeading } from "../../components/shell/PageHeading";
import {
  AGENTS,
  HAVE_YOU_EVER,
  HONESTY_KINDS,
  PRINCIPLE,
  SLOGAN,
  SOURCE_MODULES,
} from "./landing-content";
import { Reveal } from "./Reveal";
import "./landing.css";

const STEP_LABELS = ["One", "Two", "Three", "Four"] as const;

function CallToAction({ children }: { children: ReactNode }): ReactNode {
  return (
    <Link href="/discover" className="landing-cta">
      {children}
    </Link>
  );
}

function Hero(): ReactNode {
  const words = PRINCIPLE.split(" ");
  return (
    <section className="landing-hero-band" data-surface="dark" aria-labelledby="landing-hero-title">
      <div className="landing-section landing-hero">
        <p id="landing-hero-title" className="landing-eyebrow">
          Problem Hunter
        </p>
        <PageHeading className="landing-hero-heading">
          {words.map((word, index) => (
            <span
              key={word}
              className="hero-word"
              style={{ "--word-index": index } as CSSProperties}
            >
              {word}
              {index < words.length - 1 ? "\u00a0" : ""}
            </span>
          ))}
        </PageHeading>
        <p className="landing-slogan">
          Stop guessing what to build. Problem Hunter researches real people, finds the problems
          they keep describing, and shows you the evidence before you write a line of code.
        </p>
        <p className="landing-subslogan">{SLOGAN}</p>
        <div className="landing-actions">
          <CallToAction>Discover a problem</CallToAction>
          <Link href="#landing-have-you-ever" className="landing-secondary">
            See how it works
          </Link>
        </div>
      </div>
    </section>
  );
}

function HaveYouEverSection(): ReactNode {
  return (
    <section className="landing-section" aria-labelledby="landing-have-you-ever">
      <Reveal className="landing-stack">
        <h2 id="landing-have-you-ever" className="landing-title">
          Have you <span className="landing-accent">ever…</span>
        </h2>
        <ul className="landing-questions">
          {HAVE_YOU_EVER.map((question) => (
            <li key={question} className="landing-question">
              {question}
            </li>
          ))}
        </ul>
        <p className="landing-answer">
          Well, <strong>Problem Hunter is here to help.</strong> Tell it who you want to serve, and
          four AI agents research real conversations, reviews, and public data to show you the
          problems people actually have, who already solves them, and where the opening is. Every
          finding links back to where it came from.
        </p>
      </Reveal>
    </section>
  );
}

function AgentsSection(): ReactNode {
  return (
    <section className="landing-section" aria-labelledby="landing-agents">
      <Reveal className="landing-stack">
        <h2 id="landing-agents" className="landing-title">
          Four AI agents, <span className="landing-accent">real sources</span>
        </h2>
        <p className="landing-lead">
          The agents work in sequence and hand their findings to the next one. They combine sources
          that rarely meet: what people complain about, what developers ask for, what reviewers say
          about existing products, and public economic data. Only publicly accessible content is
          used, none of them may invent a testimonial, a statistic, or a source, and every source is
          shown next to the finding it supports.
        </p>
        <ol className="landing-agents">
          {AGENTS.map((agent, index) => (
            <li
              key={agent.name}
              className="landing-agent"
              style={{ "--agent-gradient": `var(--gradient-card-${index + 1})` } as CSSProperties}
            >
              <span className="landing-agent-step" aria-hidden="true">
                {STEP_LABELS[index]}
              </span>
              <p className="landing-agent-role">{agent.role}</p>
              <h3>{agent.name}</h3>
              <p className="landing-agent-text">{agent.text}</p>
              <div className="landing-agent-reads">
                <p>Reads</p>
                <ul aria-label={`Sources ${agent.name} reads`}>
                  {agent.reads.map((source) => (
                    <li key={source}>{source}</li>
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ol>
      </Reveal>
    </section>
  );
}

function StitchedBand(): ReactNode {
  return (
    <section className="landing-band" data-surface="dark" aria-labelledby="landing-stitched">
      <div className="landing-section">
        <h2 id="landing-stitched" className="landing-title">
          Stitched into <span className="landing-accent-light">one result</span>
        </h2>
        <p className="landing-lead">
          Complaints, reviews, developer demand, and public economic data rarely meet. Problem
          Hunter joins them with one seam, so each opportunity shows the sources, evidence, and
          claims it was assembled from.
        </p>
        <AssemblyLine modules={SOURCE_MODULES} variant="hero" decorative />
        <div className="landing-actions">
          <CallToAction>Start with your audience</CallToAction>
        </div>
      </div>
    </section>
  );
}

function HonestySection(): ReactNode {
  return (
    <section className="landing-section" aria-labelledby="landing-honesty">
      <Reveal className="landing-stack">
        <h2 id="landing-honesty" className="landing-title">
          What Problem Hunter <span className="landing-accent">does not promise</span>
        </h2>
        <p className="landing-lead">
          Problem Hunter does not guarantee business success. It is not a substitute for talking to
          customers or for financial and legal review. Automated checks do not prove that a claim is
          true, so you can always inspect the evidence. Results are separated into four kinds of
          content:
        </p>
        <ul className="landing-grid">
          {HONESTY_KINDS.map((kind) => (
            <li key={kind.label} className="landing-card landing-kind">
              <h3>{kind.label}</h3>
              <p>{kind.text}</p>
            </li>
          ))}
        </ul>
      </Reveal>
    </section>
  );
}

/** Landing_Page content. Server components only; the reveal islands add effects but never hide content without JavaScript. */
export function LandingPage(): ReactNode {
  return (
    <div className="landing">
      <Hero />
      <HaveYouEverSection />
      <AgentsSection />
      <StitchedBand />
      <HonestySection />
    </div>
  );
}
