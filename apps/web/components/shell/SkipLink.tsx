/** First focusable element on every page (Requirement 6.1). Targets `main#main`. */
export function SkipLink() {
  return (
    <a className="skip-link" href="#main">
      Skip to main content
    </a>
  );
}
