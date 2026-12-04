"use client";

import type { ApiClient, Identity } from "../../lib/api-client";
import { EXPORT_DONE_MESSAGES } from "./export-messages";
import { ExportButton } from "./ExportButton";

export interface DownloadOpportunityFileProps {
  readonly api: ApiClient;
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly identity: Identity;
  readonly label?: string;
  readonly now?: () => number;
}

export function DownloadOpportunityFile({
  api,
  sessionId,
  opportunityId,
  identity,
  label = "Download the opportunity file",
  now,
}: DownloadOpportunityFileProps) {
  return (
    <ExportButton
      label={label}
      pendingLabel="Preparing the file…"
      doneMessage={EXPORT_DONE_MESSAGES.opportunityFile}
      request={() => api.downloadOpportunityFile(sessionId, opportunityId, identity)}
      now={now}
    />
  );
}
