import { PRODUCT_LINKS, PRODUCT_SLOGAN } from "../../lib/product-links";
import { Logo } from "../brand/Logo";
import { Icon } from "../icons/Icon";
import { FooterLinks } from "./FooterLinks";
import "./footer.css";

/** Site footer: brand, navigation, repository link, and the Requirement 6.7 statement. */
export function Footer() {
  return (
    <footer className="site-footer">
      <div className="site-footer-brand">
        <p className="site-footer-name">
          <Logo size={32} />
        </p>
        <p className="site-footer-slogan">{PRODUCT_SLOGAN}</p>
      </div>
      <div className="site-footer-nav">
        <nav aria-label="Footer">
          <FooterLinks />
        </nav>
        <a
          className="site-footer-link site-footer-repo"
          href={PRODUCT_LINKS.repository}
          target="_blank"
          rel="noopener noreferrer"
        >
          Source code on GitHub
          <Icon id="external-link" size={16} />
        </a>
      </div>
      <p className="site-footer-statement">
        Problem Hunter provides structured market intelligence. It does not guarantee business
        success. AI-generated content is labeled as such.
      </p>
    </footer>
  );
}
