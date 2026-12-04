"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiResult } from "../../lib/api-client";
import type { Download } from "../../lib/download";
import { saveDownload } from "../../lib/download";
import { LiveRegion } from "../../components/live-region/LiveRegion";
import { exportFailure } from "./export-messages";

export interface ExportButtonProps {
  readonly label: string;
  readonly pendingLabel: string;
  readonly doneMessage: string;
  readonly request: () => Promise<ApiResult<Download>>;
  readonly now?: () => number;
  readonly note?: string;
}

/** Shared by both export actions: one request per click, no automatic retry. */
export function ExportButton({
  label,
  pendingLabel,
  doneMessage,
  request,
  now = Date.now,
  note,
}: ExportButtonProps) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [disabledUntil, setDisabledUntil] = useState<number | null>(null);
  const [, tick] = useState(0);
  const inFlight = useRef(false);

  useEffect(() => {
    if (disabledUntil === null) return;
    const remaining = disabledUntil - now();
    if (remaining <= 0) {
      setDisabledUntil(null);
      return;
    }
    const timer = setTimeout(() => tick((n) => n + 1), remaining);
    return () => clearTimeout(timer);
  }, [disabledUntil, now]);

  const limited = disabledUntil !== null && now() < disabledUntil;

  async function onClick() {
    if (inFlight.current || limited) return;
    inFlight.current = true;
    setPending(true);
    setMessage("");
    try {
      const result = await request();
      if (result.ok) {
        saveDownload(result.value);
        setMessage(doneMessage);
      } else {
        const failure = exportFailure(result.error, now());
        setMessage(failure.message);
        setDisabledUntil(failure.disabledUntil);
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <div className="export-action">
      <button type="button" onClick={() => void onClick()} disabled={pending || limited}>
        {pending ? pendingLabel : label}
      </button>
      {note !== undefined ? <p>{note}</p> : null}
      <LiveRegion message={message} />
    </div>
  );
}
