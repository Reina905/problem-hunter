"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/shell/PageHeading";
import {
  AUTH_ERROR_MESSAGES,
  AUTH_FIELD_MESSAGES,
  PASSWORD_UPDATED_MESSAGE,
  passwordMeetsRules,
} from "./auth-errors";
import { useAuth } from "./AuthProvider";
import { PasswordField } from "./PasswordField";
import "./auth.css";

/**
 * Landing target of the password reset email. Supabase turns the link into a recovery
 * session; the visitor then chooses a new password that meets the rules.
 */
export function ResetPasswordPage() {
  const ids = useId();
  const { status, updatePassword, openAuthModal } = useAuth();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setFormMessage(null);
    if (!passwordMeetsRules(password)) {
      setError(AUTH_FIELD_MESSAGES.passwordRules);
      return;
    }
    setError(undefined);
    setSubmitting(true);
    const result = await updatePassword(password);
    setSubmitting(false);
    setPassword("");
    if (result.ok) setDone(true);
    else setFormMessage(AUTH_ERROR_MESSAGES[result.category]);
  }

  let body;
  if (status === "loading") {
    body = <p className="auth-hint">Checking your reset link…</p>;
  } else if (done) {
    body = (
      <div className="auth-stack">
        <p role="status" className="auth-notice">
          {PASSWORD_UPDATED_MESSAGE}
        </p>
        <Link href="/discover" className="reset-cta">
          Discover a problem
        </Link>
      </div>
    );
  } else if (status !== "signed_in") {
    body = (
      <div className="auth-stack">
        <p role="alert" className="form-error">
          This reset link is invalid or has expired. Request a new one.
        </p>
        <button type="button" className="reset-cta" onClick={() => openAuthModal("reset")}>
          Send a new reset link
        </button>
      </div>
    );
  } else {
    body = (
      <form className="auth-stack" onSubmit={onSubmit} noValidate>
        <PasswordField
          id={`${ids}-password`}
          label="New password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          errorId={`${ids}-password-error`}
          errorMessage={error}
          showRules
        />
        {formMessage !== null ? (
          <p role="alert" className="form-error">
            {formMessage}
          </p>
        ) : null}
        <button type="submit" className="reset-cta" disabled={submitting}>
          {submitting ? "Saving…" : "Save new password"}
        </button>
      </form>
    );
  }

  return (
    <div className="page-shell">
      <section className="page-hero" data-surface="dark">
        <span className="page-eyebrow">Account</span>
        <PageHeading>Choose a new password</PageHeading>
        <p>Pick a password you have not used here before.</p>
      </section>
      <div className="page-card reset-card">{body}</div>
    </div>
  );
}
