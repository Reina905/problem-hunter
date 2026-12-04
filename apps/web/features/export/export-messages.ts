import type { ClientError } from "../../lib/client-error.ts";

export const EXPORT_MESSAGES = {
  limit_exceeded: "You have reached the export limit.",
  not_complete: "This research is not finished yet, so it cannot be exported.",
  not_found: "We could not find this opportunity to export.",
  authentication: "Your access to this research has ended. Sign in and try again.",
  timeout: "The export took too long. Try again.",
  network: "We could not reach the service. Check your connection and try again.",
  server: "The export failed on our side. Try again later.",
} as const;

export const EXPORT_DONE_MESSAGES = {
  opportunityFile: "Opportunity file downloaded.",
  kiroArchive: "Kiro spec downloaded.",
} as const;

export const KIRO_NOTE = "A ZIP with requirements.md, design.md, and tasks.md for Kiro.";

/** Steps to open the downloaded spec. Kiro documents no link that opens a spec directly. */
export const KIRO_STEPS = [
  "Unzip the file inside your project folder. It creates .kiro/specs/ with the spec in it.",
  "Open that project folder in Kiro: File, then Open Folder. From a terminal in the folder you can also run the command below.",
  "Open the Specs panel in Kiro. The spec is listed there, and you can start with the first task.",
] as const;

export const KIRO_OPEN_COMMAND = "kiro .";

export interface ExportFailure {
  readonly message: string;
  /** Epoch milliseconds until which the action stays disabled, when known. */
  readonly disabledUntil: number | null;
}

/** Maps a Client_Error to its fixed message and, for a known delay, the reset time. */
export function exportFailure(
  error: ClientError,
  now: number,
  formatTime: (epochMs: number) => string = (epochMs) => new Date(epochMs).toLocaleTimeString(),
): ExportFailure {
  const base =
    error.kind in EXPORT_MESSAGES
      ? EXPORT_MESSAGES[error.kind as keyof typeof EXPORT_MESSAGES]
      : EXPORT_MESSAGES.server;
  if (error.kind === "limit_exceeded" && error.retryAfterSeconds !== undefined) {
    const disabledUntil = now + error.retryAfterSeconds * 1000;
    return { message: `${base} Try again after ${formatTime(disabledUntil)}.`, disabledUntil };
  }
  return { message: base, disabledUntil: null };
}
