import type { CredentialHasher } from "../application/ports/credential-hasher.ts";

export const subtleCredentialHasher: CredentialHasher = {
  hash: async (credential) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  },
};
