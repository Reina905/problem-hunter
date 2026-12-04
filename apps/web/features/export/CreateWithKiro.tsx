"use client";

import type { ApiClient, Identity } from "../../lib/api-client";
import { EXPORT_DONE_MESSAGES, KIRO_NOTE } from "./export-messages";
import { ExportButton } from "./ExportButton";

export interface CreateWithKiroProps {
  readonly api: ApiClient;
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly identity: Identity;
  readonly now?: () => number;
}

export function CreateWithKiro({
  api,
  sessionId,
  opportunityId,
  identity,
  now,
}: CreateWithKiroProps) {
  return (
    <ExportButton
      label="Create with Kiro"
      pendingLabel="Preparing the Kiro spec…"
      doneMessage={EXPORT_DONE_MESSAGES.kiroArchive}
      request={() => api.downloadKiroArchive(sessionId, opportunityId, identity)}
      now={now}
      note={KIRO_NOTE}
    />
  );
}
