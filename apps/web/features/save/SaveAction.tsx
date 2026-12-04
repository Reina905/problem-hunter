"use client";

import { useRef, useState } from "react";
import type { ApiClient, Identity } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { LiveRegion } from "../../components/live-region/LiveRegion";
import { useAuth } from "../auth/AuthProvider";
import { runSave, SAVE_MESSAGES } from "./save-flow";
import { SaveDialog } from "./SaveDialog";

export interface SaveActionProps {
  readonly api: ApiClient;
  readonly hints: HintStore;
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly identity: Identity;
  readonly now?: () => number;
}

export function SaveAction({
  api,
  hints,
  sessionId,
  opportunityId,
  identity,
  now,
}: SaveActionProps) {
  const { signedIn, openAuthModal } = useAuth();
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);

  async function save() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setMessage("");
    try {
      const outcome = await runSave(sessionId, { api, hints, hint: hints.get(sessionId) });
      if (outcome === "saved" || outcome === "already_saved") setSaved(true);
      setMessage(SAVE_MESSAGES[outcome]);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function onClick() {
    if (signedIn) void save();
    else setDialogOpen(true);
  }

  function onCreateAccount() {
    hints.setPendingSave(sessionId);
    setDialogOpen(false);
    openAuthModal("signup");
  }

  return (
    <div className="save-action">
      <button type="button" onClick={onClick} disabled={pending || saved}>
        {saved ? "Saved" : pending ? "Saving…" : "Save"}
      </button>
      <LiveRegion message={message} />
      <SaveDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onCreateAccount={onCreateAccount}
        api={api}
        sessionId={sessionId}
        opportunityId={opportunityId}
        identity={identity}
        now={now}
      />
    </div>
  );
}
