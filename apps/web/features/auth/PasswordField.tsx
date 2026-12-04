"use client";

import { useState } from "react";
import { Icon } from "../../components/icons/Icon";
import { PASSWORD_RULES } from "./auth-errors";

export interface PasswordFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly autoComplete: "current-password" | "new-password";
  readonly errorId: string;
  readonly errorMessage: string | undefined;
  /** Show the live checklist of password rules (account creation and password reset). */
  readonly showRules: boolean;
}

/** Password input with a show/hide toggle and an optional live rules checklist. */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  errorId,
  errorMessage,
  showRules,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const rulesId = `${id}-rules`;
  const describedBy =
    [errorMessage !== undefined ? errorId : null, showRules ? rulesId : null]
      .filter((part): part is string => part !== null)
      .join(" ") || undefined;
  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>
      <div className="password-input">
        <input
          id={id}
          type={visible ? "text" : "password"}
          name="password"
          autoComplete={autoComplete}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={errorMessage !== undefined ? true : undefined}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          className="password-toggle"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
        >
          <Icon id={visible ? "eye-off" : "eye"} />
          <span aria-hidden="true">{visible ? "Hide" : "Show"}</span>
        </button>
      </div>
      {errorMessage !== undefined ? (
        <p id={errorId} className="field-error">
          {errorMessage}
        </p>
      ) : null}
      {showRules ? (
        <ul id={rulesId} className="password-rules" aria-label="Password requirements">
          {PASSWORD_RULES.map((rule) => {
            const met = rule.test(value);
            return (
              <li key={rule.id} data-met={met ? "true" : "false"}>
                <Icon id={met ? "check" : "ring"} />
                <span>{rule.label}</span>
                <span className="visually-hidden">{met ? " (met)" : " (not met)"}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
