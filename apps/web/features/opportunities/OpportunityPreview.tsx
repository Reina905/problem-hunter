export const PREVIEW_LABEL = "Illustrative concept, a hypothesis, not evidence";
export const PREVIEW_FEATURE_LIMIT = 6;

export interface OpportunityPreviewProps {
  readonly name: string;
  readonly mainFeatures: readonly string[];
}

/** Placeholder rows of the mock list. Shapes only: the mockup never shows invented data. */
const MOCK_ROWS = ["wide", "medium", "wide", "short"] as const;
const MOCK_BARS = ["b1", "b2", "b3", "b4", "b5", "b6", "b7"] as const;

/**
 * A CSS mockup of the product, built only from the name and up to six main features. It has
 * no image, no external content, and no numbers or names that could pass as data: every other
 * part is a neutral shape, and decorative parts are `aria-hidden` (Requirement 18.6).
 */
export function OpportunityPreview({ name, mainFeatures }: OpportunityPreviewProps) {
  const features = mainFeatures.slice(0, PREVIEW_FEATURE_LIMIT);
  const active = features[0];
  return (
    <figure className="opportunity-preview">
      <figcaption>{PREVIEW_LABEL}</figcaption>
      <div className="preview-window">
        <div className="preview-titlebar">
          <span aria-hidden="true" className="preview-dots">
            <span />
            <span />
            <span />
          </span>
          <span aria-hidden="true" className="preview-address">
            Concept preview
          </span>
        </div>
        <div className="preview-app">
          <div className="preview-appbar">
            <span aria-hidden="true" className="preview-logo" />
            <span className="preview-title">{name}</span>
            <span aria-hidden="true" className="preview-appbar-spacer" />
            <span aria-hidden="true" className="preview-button" />
            <span aria-hidden="true" className="preview-avatar" />
          </div>
          <div className="preview-body">
            <ul className="preview-sidebar" aria-label="Main features in the concept">
              {features.map((feature, index) => (
                <li key={index} data-active={index === 0 ? "true" : undefined}>
                  {feature}
                </li>
              ))}
            </ul>
            <div className="preview-main">
              {active === undefined ? null : (
                <p aria-hidden="true" className="preview-heading">
                  {active}
                </p>
              )}
              <div aria-hidden="true" className="preview-blocks" data-testid="preview-blocks">
                <div className="preview-tiles">
                  <span className="preview-tile" />
                  <span className="preview-tile" />
                  <span className="preview-tile" />
                </div>
                <div className="preview-panels">
                  <div className="preview-list">
                    {MOCK_ROWS.map((width, index) => (
                      <span key={index} className="preview-row">
                        <span className="preview-row-dot" />
                        <span className="preview-row-line" data-width={width} />
                        <span className="preview-row-pill" />
                      </span>
                    ))}
                  </div>
                  <div className="preview-chart">
                    {MOCK_BARS.map((bar) => (
                      <span key={bar} className="preview-bar" data-bar={bar} />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}
