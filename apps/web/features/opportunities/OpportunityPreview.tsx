export const PREVIEW_LABEL = "Illustrative concept, a hypothesis, not evidence";
export const PREVIEW_FEATURE_LIMIT = 6;

export interface OpportunityPreviewProps {
  readonly name: string;
  readonly mainFeatures: readonly string[];
}

/**
 * A CSS mockup built only from the name and up to six main features. It has no
 * image and no external content; decorative parts are `aria-hidden` (Requirement 18.6).
 */
export function OpportunityPreview({ name, mainFeatures }: OpportunityPreviewProps) {
  const features = mainFeatures.slice(0, PREVIEW_FEATURE_LIMIT);
  return (
    <figure className="opportunity-preview">
      <figcaption>{PREVIEW_LABEL}</figcaption>
      <div
        className="preview-window"
        style={{ border: "1px solid currentColor", borderRadius: "0.5rem" }}
      >
        <div
          className="preview-titlebar"
          style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}
        >
          <span aria-hidden="true" className="preview-dots">
            ● ● ●
          </span>
          <span className="preview-title">{name}</span>
        </div>
        <div className="preview-body" style={{ display: "flex", gap: "1rem" }}>
          <ul className="preview-sidebar" aria-label="Main features in the concept">
            {features.map((feature, index) => (
              <li key={index}>{feature}</li>
            ))}
          </ul>
          <div aria-hidden="true" className="preview-blocks" data-testid="preview-blocks">
            <div
              className="preview-block"
              style={{ height: "2rem", background: "currentColor", opacity: 0.12 }}
            />
            <div
              className="preview-block"
              style={{ height: "4rem", background: "currentColor", opacity: 0.08 }}
            />
            <div
              className="preview-block"
              style={{ height: "2rem", background: "currentColor", opacity: 0.12 }}
            />
          </div>
        </div>
      </div>
    </figure>
  );
}
