"use client";

import { useState } from "react";
import { KIRO_OPEN_COMMAND, KIRO_STEPS } from "./export-messages";

/** How to open the "Create with Kiro" download in Kiro, with a copy button for the command. */
export function KiroSteps() {
  const [copied, setCopied] = useState(false);
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(KIRO_OPEN_COMMAND);
      setCopied(true);
    } catch {
      // Clipboard access can be refused; the command stays visible to copy by hand.
      setCopied(false);
    }
  }
  return (
    <section className="kiro-steps" aria-labelledby="kiro-steps-heading">
      <h3 id="kiro-steps-heading">How to open it in Kiro</h3>
      <ol>
        {KIRO_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="kiro-steps-command">
        <code>{KIRO_OPEN_COMMAND}</code>
        <button type="button" className="kiro-steps-copy" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </p>
    </section>
  );
}
