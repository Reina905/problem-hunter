/** A downloaded file whose filename has already been validated (Requirement 32.7). */
export interface Download {
  readonly blob: Blob;
  readonly filename: string;
}

export type DownloadKind = "markdown" | "zip";

export const DOWNLOAD_CONTENT_TYPES: Readonly<Record<DownloadKind, string>> = {
  markdown: "text/markdown",
  zip: "application/zip",
};

export const DOWNLOAD_FALLBACK_FILENAMES: Readonly<Record<DownloadKind, string>> = {
  markdown: "opportunity.md",
  zip: "kiro-spec.zip",
};

const SAFE_FILENAME_PATTERN = /^[a-z0-9-]{1,48}\.(md|zip)$/;
const FILENAME_EXTENSION: Readonly<Record<DownloadKind, string>> = {
  markdown: ".md",
  zip: ".zip",
};

/**
 * Returns the candidate only when it is a safe lower-case name with the
 * extension of the expected kind. Anything else (path parts, dots, unicode,
 * a wrong extension, null) gives the fixed fallback.
 */
export function safeDownloadFilename(candidate: string | null, kind: DownloadKind): string {
  if (
    candidate !== null &&
    SAFE_FILENAME_PATTERN.test(candidate) &&
    candidate.endsWith(FILENAME_EXTENSION[kind])
  ) {
    return candidate;
  }
  return DOWNLOAD_FALLBACK_FILENAMES[kind];
}

/** Reads the `filename` parameter of a Content-Disposition value, or null. */
export function filenameFromContentDisposition(header: string | null): string | null {
  if (header === null) {
    return null;
  }
  const match = /filename\s*=\s*(?:"([^"]*)"|([^;\s]*))/i.exec(header);
  if (match === null) {
    return null;
  }
  return match[1] ?? match[2] ?? null;
}

/** True when the media type of a Content-Type header equals the expected one. */
export function hasContentType(header: string | null, kind: DownloadKind): boolean {
  if (header === null) {
    return false;
  }
  const mediaType = (header.split(";")[0] ?? "").trim().toLowerCase();
  return mediaType === DOWNLOAD_CONTENT_TYPES[kind];
}

/**
 * Hands a file to the browser through a temporary object URL and revokes the
 * URL after the click (Requirement 10.8). Call it only from a click handler.
 */
export function saveDownload(download: Download): void {
  const kind: DownloadKind = download.filename.endsWith(".zip") ? "zip" : "markdown";
  const filename = safeDownloadFilename(download.filename, kind);
  const url = URL.createObjectURL(download.blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
