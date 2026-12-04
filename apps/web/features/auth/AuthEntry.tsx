"use client";

import { IconButton } from "../../components/icon-button/IconButton";
import { useAuth } from "./AuthProvider";

/**
 * Navigation entry. Signed in: "Sign out". Otherwise (signed out, still loading, or
 * authentication unavailable): "Log in" and a "Sign up" pill, so the entry is always visible.
 */
export function AuthEntry() {
  const { status, openAuthModal, signOut } = useAuth();
  if (status === "signed_in") {
    return (
      <IconButton
        icon="sign-out"
        label="Sign out"
        showLabelFrom="tablet-up"
        onClick={() => void signOut()}
      />
    );
  }
  return (
    <>
      <button type="button" className="nav-login" onClick={() => openAuthModal("signin")}>
        Log in
      </button>
      <button type="button" className="nav-cta" onClick={() => openAuthModal("signup")}>
        Sign up
      </button>
    </>
  );
}
