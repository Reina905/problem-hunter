import { THEME_BOOTSTRAP_SCRIPT } from "./theme-bootstrap-script";

/** Render inside `<head>` before any stylesheet link. The only allowed dangerouslySetInnerHTML. */
export function ThemeBootstrap() {
  return <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />;
}
