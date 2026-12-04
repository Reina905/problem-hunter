"use client";

import { useState } from "react";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { IconButton } from "../../components/icon-button/IconButton";
import { useAuth } from "./AuthProvider";

export const SIGN_OUT_TITLE = "Sign out?";
export const SIGN_OUT_MESSAGE =
  "Your saved research stays in your library. Sign in again to see it. A research still running keeps going.";

/**
 * Navigation entry. Signed in: "Sign out", confirmed once in a dialog. Otherwise (signed out,
 * still loading, or authentication unavailable): "Log in" and a "Sign up" pill, so the entry is
 * always visible.
 */
export function AuthEntry() {
  const { status, openAuthModal, signOut } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  async function confirmSignOut(): Promise<void> {
    setBusy(true);
    try {
      await signOut();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (status === "signed_in") {
    return (
      <>
        <IconButton
          icon="sign-out"
          label="Sign out"
          showLabelFrom="tablet-up"
          onClick={() => setConfirming(true)}
        />
        <ConfirmDialog
          open={confirming}
          title={SIGN_OUT_TITLE}
          message={SIGN_OUT_MESSAGE}
          confirmLabel="Sign out"
          busyLabel="Signing out…"
          cancelLabel="Stay signed in"
          busy={busy}
          onConfirm={() => void confirmSignOut()}
          onCancel={() => setConfirming(false)}
        />
      </>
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
