/**
 * Per-IP failure limiter (in memory). A cheap speed bump that runs before any DB or scrypt work, so one noisy
 * client can't hammer the login or API-key check. It is NOT the account protection: that is the durable,
 * database-backed lockout in account.ts, which holds no matter how many IPs an attacker rotates through.
 */
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES_PER_IP = 10;
const MAX_TRACKED_IPS = 50_000;

const failures = new Map<string, { count: number; first: number }>();

function evictExpired(now: number) {
  for (const [ip, f] of failures) if (now - f.first > WINDOW_MS) failures.delete(ip);
}

export function ipBlocked(ip: string, now = Date.now()): boolean {
  const f = failures.get(ip);
  if (!f) return false;
  if (now - f.first > WINDOW_MS) { failures.delete(ip); return false; }
  return f.count >= MAX_FAILURES_PER_IP;
}

export function recordIpFailure(ip: string, now = Date.now()): void {
  const f = failures.get(ip);
  if (f && now - f.first <= WINDOW_MS) { f.count++; return; }
  if (failures.size >= MAX_TRACKED_IPS) {
    evictExpired(now);
    // Still full: drop the oldest entries (Map keeps insertion order). Never clear wholesale, which an attacker
    // could trigger on purpose to wipe their own record.
    for (const ip of failures.keys()) { if (failures.size < MAX_TRACKED_IPS) break; failures.delete(ip); }
  }
  failures.set(ip, { count: 1, first: now });
}

export function clearIpFailures(ip: string): void { failures.delete(ip); }

/** Test-only: forget every IP. */
export function resetIpLimiter(): void { failures.clear(); }
