import type { CredentialGenerator } from "../application/ports/credential-generator.ts";

const CREDENTIAL_BYTES = 32; // 256 bits of entropy (Req 7.3)

/** base64url without padding, using only web-standard `btoa`. */
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const cryptoCredentialGenerator: CredentialGenerator = {
  generate: () => toBase64Url(crypto.getRandomValues(new Uint8Array(CREDENTIAL_BYTES))),
};
