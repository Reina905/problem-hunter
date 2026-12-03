const encoder = new TextEncoder();

/**
 * Constant-time comparison of a presented Internal_Secret with the configured one.
 * The loop always covers the longer of the two byte arrays and folds the length
 * difference into the result, so timing reveals neither where a mismatch occurs nor
 * the secret's length. A missing, empty, or wrong value all return false, which lets
 * callers answer them identically (Requirement 21.3). An empty configured secret never matches.
 */
export function isInternalSecretValid(
  provided: string | null | undefined,
  expected: string,
): boolean {
  const presented = encoder.encode(provided ?? "");
  const configured = encoder.encode(expected);
  const length = Math.max(presented.length, configured.length);
  let difference = presented.length ^ configured.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (presented[index] ?? 0) ^ (configured[index] ?? 0);
  }
  return difference === 0 && configured.length > 0;
}
