"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useRouteFocus } from "../../hooks/use-route-focus";
import { Logo } from "../brand/Logo";
import { ThemeToggle } from "../theme/ThemeToggle";
import { NavMenu } from "./NavMenu";

const NAV_LINKS = [
  { href: "/discover", label: "Discover" },
  { href: "/library", label: "Library" },
] as const;

/** Height of the band at the top of the viewport that counts as "under the bar". */
const BAND_PX = 64;

function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** True while a `[data-surface="dark"]` section is under the bar (Requirement 6.3). */
function useOverDark(pathname: string): boolean {
  const [overDark, setOverDark] = useState(false);
  useEffect(() => {
    setOverDark(false);
    if (typeof IntersectionObserver === "undefined") return;
    const sections = document.querySelectorAll<HTMLElement>('[data-surface="dark"]');
    if (sections.length === 0) return;
    const intersecting = new Set<Element>();
    const bottomMargin = Math.max(0, window.innerHeight - BAND_PX);
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) intersecting.add(entry.target);
          else intersecting.delete(entry.target);
        }
        setOverDark(intersecting.size > 0);
      },
      { rootMargin: `0px 0px -${bottomMargin}px 0px` },
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, [pathname]);
  return overDark;
}

/**
 * Floating navigation bar. `authEntry` is the slot that the authentication
 * entry (task 15.5) fills; it renders nothing until then.
 */
export function NavBar({ authEntry = null }: { authEntry?: ReactNode }) {
  const pathname = usePathname();
  const overDark = useOverDark(pathname);
  useRouteFocus();

  return (
    <header className="nav-header">
      <nav aria-label="Primary" className="nav-bar" data-over-dark={overDark ? "true" : undefined}>
        <Link
          href="/"
          className="nav-wordmark"
          aria-current={pathname === "/" ? "page" : undefined}
        >
          <Logo />
        </Link>
        <NavMenu>
          <ul className="nav-links">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="nav-link"
                  aria-current={isCurrent(pathname, link.href) ? "page" : undefined}
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="nav-actions">
            <ThemeToggle />
            {authEntry}
          </div>
        </NavMenu>
      </nav>
    </header>
  );
}
