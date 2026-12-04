import localFont from "next/font/local";

/** DM Sans (SIL OFL 1.1), committed under ./fonts. Loaded locally: no network request at build or run time (Decision D12). */
export const dmSans = localFont({
  src: "./fonts/DMSans-Variable.woff2",
  weight: "300 900",
  display: "swap",
  variable: "--font-dm-sans",
});
