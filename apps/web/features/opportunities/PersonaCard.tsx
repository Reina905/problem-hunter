import type { PersonaView } from "@problem-hunter/contracts";
import { KindMarker } from "../../components/labels/KindMarker";

export const PERSONA_LABEL = "AI-synthesized persona, not a real person";

function TextList({ title, items }: { readonly title: string; readonly items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <h4>{title}</h4>
      <ul>
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </>
  );
}

/** No photo, no personal name, and no quotation markup: only labeled plain text (Requirement 18.3). */
export function PersonaCard({ persona }: { readonly persona: PersonaView }) {
  return (
    <section className="persona-card" aria-label="Persona">
      <p className="persona-label">
        <KindMarker kind="interpretation" /> {PERSONA_LABEL}
      </p>
      <h3>{persona.descriptiveLabel}</h3>
      <p>{persona.summary}</p>
      <TextList title="Goals" items={persona.goals} />
      <TextList title="Frustrations" items={persona.frustrations} />
      <TextList title="Current workarounds" items={persona.currentWorkarounds} />
    </section>
  );
}
