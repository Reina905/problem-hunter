"use client";
import { useId, useState, type FormEvent } from "react";
import { Dialog } from "../../components/dialog/Dialog";
import {
  AUTH_ERROR_MESSAGES,
  AUTH_FIELD_MESSAGES,
  CONFIRMATION_REQUIRED_MESSAGE,
  RESET_SENT_MESSAGE,
  isValidEmail,
  validateAuthInput,
  type AuthFieldMessages,
} from "./auth-errors";
import type { AuthMode, AuthResult } from "./AuthProvider";
import { PasswordField } from "./PasswordField";
import "./auth.css";

export interface AuthModalProps {
  readonly open: boolean;
  readonly initialMode: AuthMode;
  readonly onClose: () => void;
  readonly signUp: (email: string, password: string) => Promise<AuthResult>;
  readonly signIn: (email: string, password: string) => Promise<AuthResult>;
  readonly requestPasswordReset?: (email: string) => Promise<AuthResult>;
}

const TITLES: Readonly<Record<AuthMode, string>> = {
  signup: "Create account",
  signin: "Sign in",
  reset: "Reset your password",
};

/** Create-account, sign-in, and forgot-password dialog (Requirements 22.1, 22.3 to 22.7). */
export function AuthModal({
  open,
  initialMode,
  onClose,
  signUp,
  signIn,
  requestPasswordReset,
}: AuthModalProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  if (!open) return null;
  return (
    <Dialog open onClose={onClose} title={TITLES[mode]} className="auth-modal">
      {mode === "reset" ? (
        <ResetForm requestPasswordReset={requestPasswordReset} onBack={() => setMode("signin")} />
      ) : (
        <AuthForm
          key={mode}
          mode={mode}
          onSwitchMode={() => setMode(mode === "signup" ? "signin" : "signup")}
          onForgot={() => setMode("reset")}
          onDone={onClose}
          signUp={signUp}
          signIn={signIn}
        />
      )}
    </Dialog>
  );
}

interface AuthFormProps {
  readonly mode: "signup" | "signin";
  readonly onSwitchMode: () => void;
  readonly onForgot: () => void;
  readonly onDone: () => void;
  readonly signUp: AuthModalProps["signUp"];
  readonly signIn: AuthModalProps["signIn"];
}

function AuthForm({ mode, onSwitchMode, onForgot, onDone, signUp, signIn }: AuthFormProps) {
  const ids = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldMessages, setFieldMessages] = useState<AuthFieldMessages>({});
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const messages = validateAuthInput(email, password, mode);
    setFieldMessages(messages);
    setFormMessage(null);
    if (messages.email !== undefined || messages.password !== undefined) return;
    setSubmitting(true);
    const result = await (mode === "signup" ? signUp(email, password) : signIn(email, password));
    setSubmitting(false);
    setPassword("");
    if (!result.ok) {
      setFormMessage(AUTH_ERROR_MESSAGES[result.category]);
    } else if (result.outcome === "confirmation_required") {
      setConfirmation(true);
    } else {
      onDone();
    }
  }

  if (confirmation) {
    return (
      <p role="status" className="auth-notice">
        {CONFIRMATION_REQUIRED_MESSAGE}
      </p>
    );
  }
  const emailErrorId = `${ids}-email-error`;
  const passwordErrorId = `${ids}-password-error`;
  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="auth-field">
        <label htmlFor={`${ids}-email`}>Email</label>
        <input
          id={`${ids}-email`}
          type="email"
          name="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={fieldMessages.email !== undefined ? true : undefined}
          aria-describedby={fieldMessages.email !== undefined ? emailErrorId : undefined}
        />
        {fieldMessages.email !== undefined ? (
          <p id={emailErrorId} className="field-error">
            {fieldMessages.email}
          </p>
        ) : null}
      </div>
      <PasswordField
        id={`${ids}-password`}
        label="Password"
        value={password}
        onChange={setPassword}
        autoComplete={mode === "signup" ? "new-password" : "current-password"}
        errorId={passwordErrorId}
        errorMessage={fieldMessages.password}
        showRules={mode === "signup"}
      />
      {mode === "signin" ? (
        <button type="button" className="auth-link auth-forgot" onClick={onForgot}>
          Forgot your password?
        </button>
      ) : null}
      {formMessage !== null ? (
        <p role="alert" className="form-error">
          {formMessage}
        </p>
      ) : null}
      <button type="submit" disabled={submitting}>
        {mode === "signup" ? "Create account" : "Sign in"}
      </button>
      <button type="button" className="auth-link" onClick={onSwitchMode}>
        {mode === "signup" ? "I already have an account" : "Create an account instead"}
      </button>
    </form>
  );
}

function ResetForm({
  requestPasswordReset,
  onBack,
}: {
  readonly requestPasswordReset: AuthModalProps["requestPasswordReset"];
  readonly onBack: () => void;
}) {
  const ids = useId();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setFormMessage(null);
    if (!isValidEmail(email)) {
      setError(AUTH_FIELD_MESSAGES.email);
      return;
    }
    setError(null);
    setSubmitting(true);
    const result = requestPasswordReset
      ? await requestPasswordReset(email)
      : ({ ok: false, category: "other" } as const);
    setSubmitting(false);
    if (result.ok) setSent(true);
    else setFormMessage(AUTH_ERROR_MESSAGES[result.category]);
  }

  if (sent) {
    return (
      <div className="auth-stack">
        <p role="status" className="auth-notice">
          {RESET_SENT_MESSAGE}
        </p>
        <button type="button" className="auth-link" onClick={onBack}>
          Back to sign in
        </button>
      </div>
    );
  }
  const errorId = `${ids}-email-error`;
  return (
    <form onSubmit={onSubmit} noValidate>
      <p className="auth-hint">
        Enter the email of your account and we will send you a link to choose a new password.
      </p>
      <div className="auth-field">
        <label htmlFor={`${ids}-email`}>Email</label>
        <input
          id={`${ids}-email`}
          type="email"
          name="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={error !== null ? true : undefined}
          aria-describedby={error !== null ? errorId : undefined}
        />
        {error !== null ? (
          <p id={errorId} className="field-error">
            {error}
          </p>
        ) : null}
      </div>
      {formMessage !== null ? (
        <p role="alert" className="form-error">
          {formMessage}
        </p>
      ) : null}
      <button type="submit" disabled={submitting}>
        {submitting ? "Sending…" : "Send reset link"}
      </button>
      <button type="button" className="auth-link" onClick={onBack}>
        Back to sign in
      </button>
    </form>
  );
}
