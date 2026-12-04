import type { Metadata } from "next";
import { LibraryPage } from "../../features/library/LibraryPage";

export const metadata: Metadata = {
  title: "Your research library | Problem Hunter",
  description: "Your saved and past research sessions.",
};

export default function LibraryRoute() {
  return <LibraryPage />;
}
