"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const FOOTER_LINKS = [
  { href: "/", label: "Home" },
  { href: "/discover", label: "Discover" },
  { href: "/library", label: "Library" },
] as const;

function isCurrent(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** Footer navigation list; marks the current page with `aria-current`. */
export function FooterLinks() {
  const pathname = usePathname();
  return (
    <ul className="site-footer-links">
      {FOOTER_LINKS.map((link) => (
        <li key={link.href}>
          <Link
            href={link.href}
            className="site-footer-link"
            aria-current={isCurrent(pathname, link.href) ? "page" : undefined}
          >
            {link.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}
