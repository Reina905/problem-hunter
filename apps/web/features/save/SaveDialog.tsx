"use client";

import type { ApiClient, Identity } from "../../lib/api-client";
import { Dialog } from "../../components/dialog/Dialog";
import { DownloadOpportunityFile } from "../export/DownloadOpportunityFile";

export interface SaveDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Stores the Pending_Save and opens the Auth_Modal. */
  readonly onCreateAccount: () => void;
  readonly api: ApiClient;
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly identity: Identity;
  readonly now?: () => number;
}

/** The two choices of Requirement 23.11. */
export function SaveDialog({
  open,
  onClose,
  onCreateAccount,
  api,
  sessionId,
  opportunityId,
  identity,
  now,
}: SaveDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} title="Save this research">
      <button type="button" onClick={onCreateAccount}>
        Create an account to keep this research
      </button>
      <DownloadOpportunityFile
        api={api}
        sessionId={sessionId}
        opportunityId={opportunityId}
        identity={identity}
        label="Download the opportunity file without an account"
        now={now}
      />
    </Dialog>
  );
}
