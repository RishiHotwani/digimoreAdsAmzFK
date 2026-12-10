/**
 * JSON.parse that keeps large integers exact. Amazon Ads IDs are 15–16 digits; anything with 16+ digits can exceed
 * Number.MAX_SAFE_INTEGER and would be silently rounded. Such integers are turned into strings before parsing.
 * Only bare integer tokens in value position are affected; strings and decimals are untouched.
 */
export function parseJsonSafeIds<T = unknown>(text: string): T {
  const quoted = text.replace(/([:,[]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
  return JSON.parse(quoted) as T;
}

/** Normalises an ID that may arrive as number or string to a string (null when absent). */
export function idString(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  return String(v);
}
