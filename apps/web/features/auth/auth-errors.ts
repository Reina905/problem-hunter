/**
 * Fixed authentication messages and the mapping of Supabase Auth failures to
 * five categories. No message contains server text or an entered value
 * (Requirements 22.4, 22.5).
 */

export const AUTH_ERROR_CATEGORIES = [
  "invalid_credentials",
  "account_exists",
  "weak_password",
  "network",
  "other",
] as const;
export type AuthErrorCategory = (typeof AUTH_ERROR_CATEGORIES)[number];

export const AUTH_ERROR_MESSAGES: Readonly<Record<AuthErrorCategory, string>> = {
  invalid_credentials: "The email or password is not correct.",
  account_exists: "An account with this email already exists. Try signing in instead.",
  weak_password: "That password is too weak. Choose a longer or less common password.",
  network: "We could not reach the sign-in service. Check your connection and try again.",
  other: "Something went wrong. Try again later.",
};

export const AUTH_FIELD_MESSAGES = {
  email: "Enter a valid email address.",
  password: "Use a password of at least 8 characters.",
  passwordRules: "Your password does not meet all the requirements below.",
} as const;

/** Rules shown while creating an account or choosing a new password. */
export const PASSWORD_RULES = [
  { id: "length", label: "At least 8 characters", test: (value: string) => value.length >= 8 },
  { id: "letter", label: "At least one letter", test: (value: string) => /\p{L}/u.test(value) },
  { id: "number", label: "At least one number", test: (value: string) => /\d/.test(value) },
  {
    id: "maxLength",
    label: "No more than 72 characters",
    test: (value: string) => value.length > 0 && value.length <= 72,
  },
] as const;

export function passwordMeetsRules(value: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(value));
}

export const RESET_SENT_MESSAGE =
  "If an account exists for that email, we sent a link to reset your password. Check your inbox.";
export const PASSWORD_UPDATED_MESSAGE = "Your password was changed. You are signed in.";

export const CONFIRMATION_REQUIRED_MESSAGE =
  "Check your email and confirm your address. If you open the confirmation link on another device or browser, sign in again in this browser to finish saving.";

export const PASSWORD_MIN_LENGTH = 8;
const EMAIL_MAX_LENGTH = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AuthFieldMessages {
  readonly email?: string;
  readonly password?: string;
}

export function isValidEmail(email: string): boolean {
  return email.length <= EMAIL_MAX_LENGTH && EMAIL_SHAPE.test(email);
}

/**
 * Checks the email shape and the password. Sign-in needs only the minimum length;
 * creating an account needs every PASSWORD_RULES entry. Messages never echo the values.
 */
export function validateAuthInput(
  email: string,
  password: string,
  mode: "signin" | "signup" = "signin",
): AuthFieldMessages {
  const messages: { email?: string; password?: string } = {};
  if (!isValidEmail(email)) {
    messages.email = AUTH_FIELD_MESSAGES.email;
  }
  if (mode === "signup") {
    if (!passwordMeetsRules(password)) messages.password = AUTH_FIELD_MESSAGES.passwordRules;
  } else if (password.length < PASSWORD_MIN_LENGTH) {
    messages.password = AUTH_FIELD_MESSAGES.password;
  }
  return messages;
}

function readProperty(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/** Classifies by error code, name, and status only, never by message text. */
export function classifyAuthError(error: unknown): AuthErrorCategory {
  const code = readProperty(error, "code");
  const name = readProperty(error, "name");
  const status = readProperty(error, "status");
  if (code === "invalid_credentials") return "invalid_credentials";
  if (code === "user_already_exists" || code === "email_exists") return "account_exists";
  if (code === "weak_password" || name === "AuthWeakPasswordError") return "weak_password";
  if (name === "AuthRetryableFetchError" || error instanceof TypeError || status === 0) {
    return "network";
  }
  return "other";
}
