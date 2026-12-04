import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AuthEntry } from "../features/auth/AuthEntry";
import { AuthProvider } from "../features/auth/AuthProvider";
import { AppProviders } from "../components/shell/AppProviders";
import { Footer } from "../components/shell/Footer";
import { NavBar } from "../components/shell/NavBar";
import { SkipLink } from "../components/shell/SkipLink";
import { ThemeBootstrap } from "../components/theme/ThemeBootstrap";
import { dmSans } from "./fonts";
import "./globals.css";
import "../components/shell/shell.css";

export const metadata: Metadata = {
  title: "Problem Hunter",
  description:
    "Research the audience. Discover the pain. Understand the market. Build the solution.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // suppressHydrationWarning covers only data-theme and style, which the bootstrap script sets (Requirement 3.12).
    <html lang="en" className={dmSans.variable} suppressHydrationWarning>
      <head>
        <ThemeBootstrap />
      </head>
      <body>
        <SkipLink />
        <AppProviders>
          <AuthProvider>
            <NavBar authEntry={<AuthEntry />} />
            <main id="main" tabIndex={-1}>
              {children}
            </main>
            <Footer />
          </AuthProvider>
        </AppProviders>
      </body>
    </html>
  );
}
