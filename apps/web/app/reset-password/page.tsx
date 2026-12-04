import type { Metadata } from "next";
import { ResetPasswordPage } from "../../features/auth/ResetPasswordPage";

export const metadata: Metadata = {
  title: "Reset your password | Problem Hunter",
  robots: { index: false },
};

export default function ResetPasswordRoute() {
  return <ResetPasswordPage />;
}
