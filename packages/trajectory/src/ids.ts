import { createHash, randomBytes } from "node:crypto";

const B32 = "0123456789abcdefghjkmnpqrstvwxyz";

/** Time-sortable id (ULID-like, lowercase Crockford base32). */
export function sortableId(prefix: string, now = Date.now()): string {
  let t = "";
  let n = now;
  for (let i = 0; i < 10; i++) {
    t = B32[n % 32] + t;
    n = Math.floor(n / 32);
  }
  const rnd = randomBytes(16);
  let r = "";
  for (const b of rnd) r += B32[b % 32];
  return `${prefix}_${t}${r}`;
}

/** Deterministic session id: same host session always maps to the same id. */
export function sessionIdFor(host: string, hostSessionId: string): string {
  return "ses_" + createHash("sha256").update(`${host}\u0000${hostSessionId}`).digest("hex").slice(0, 20);
}

export function fingerprint(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16);
}
