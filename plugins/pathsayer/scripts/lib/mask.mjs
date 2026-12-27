// The mask (2026-09-17) — the plugin masks the exact bytes of the credential it holds, before
// anything leaves the machine. The one law: the mask is the SAME LENGTH as the secret, written as
// 0x2a ('*'). The only write here is a fill of the matched range, so a length change is not
// expressible — the declared frontier is the file's byte size, chunks are aligned slices, and every
// cursor and turn address behind them is a byte offset (measured 2026-09-16: byte_hwm, slice
// length and all 41 record offsets identical before and after).
//
// Why exact bytes are enough (measured 2026-09-16): a printed credential lands in a transcript
// contiguous and byte-identical — base64url has nothing JSON escapes, nothing wraps or splits it.
// Why no page-boundary case: the courier masks the WHOLE buffer it read, and the tray masks its
// newline-bounded tail, so a secret is never split across two calls.
//
// `secrets` is one string or a list (every rung the ladder can see — hookauth's heldSecrets);
// empties and non-strings are skipped, so a machine with no credential masks nothing and pays
// nothing (the input is returned as is when no secret occurs in it).

const MASK_BYTE = 0x2a;

const list = (secrets) => (Array.isArray(secrets) ? secrets : [secrets]).filter((s) => typeof s === 'string' && s !== '');

/** Bytes (Buffer or Uint8Array) → the same bytes with every occurrence of every secret filled with
 *  '*'. The input is never mutated: a copy is made on the first match, the input itself is
 *  returned when there is none. */
export function maskExact(bytes, secrets) {
  const needles = list(secrets).map((s) => Buffer.from(s, 'utf8'));
  if (needles.length === 0 || !bytes || bytes.length === 0) return bytes;
  const view = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let out = null;
  for (const n of needles) {
    if (n.length === 0 || n.length > view.length) continue;
    let at = view.indexOf(n);
    while (at !== -1) {
      if (!out) out = Buffer.from(view); // first match: copy, never write into the caller's bytes
      out.fill(MASK_BYTE, at, at + n.length);
      at = view.indexOf(n, at + n.length);
    }
  }
  return out ?? bytes;
}

/** The string form for a serialized body (the adapter's fire, the proxy's message): every
 *  occurrence of every secret → the same number of '*'. */
export function maskExactString(text, secrets) {
  let out = text;
  for (const s of list(secrets)) if (out.includes(s)) out = out.split(s).join('*'.repeat(s.length));
  return out;
}

// ── a Homestead's tokens (2026-12-26) ───────────────────────────────────────────────────────
// There the credential is a signed token (three base64url parts) that is renewed every few minutes, so one this machine no
// longer holds can still be in a transcript. A held one stands for every token of its issuer; what is masked is then the
// same whichever is held, and so is the hash of the file's first 4 KB. A token Pathsayer made stands for itself alone.
// The tray masks by the same rule (crawler mask.rs).

const SIGNED = /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

/** What a signed token says of itself, unchecked; null when `token` is not one. */
export function claimsIn(token) {
  if (typeof token !== 'string' || token.split('.').length !== 3) return null;
  try { const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); return c && typeof c === 'object' ? c : null; } catch { return null; }
}

/** `text` with every held secret, and every token of a held one's issuer, written over with '*'. */
export function maskString(text, secrets) {
  const issuers = new Set(list(secrets).map((s) => claimsIn(s)?.iss).filter((i) => typeof i === 'string' && i !== ''));
  const out = maskExactString(text, secrets);
  return issuers.size === 0 ? out : out.replace(SIGNED, (t) => (issuers.has(claimsIn(t)?.iss) ? '*'.repeat(t.length) : t));
}

/** The same over bytes. A token is plain ASCII, so the bytes are read one to a character and no position moves. */
export function mask(bytes, secrets) {
  const out = maskExact(bytes, secrets);
  if (!out || out.length === 0 || !list(secrets).some((s) => claimsIn(s) !== null)) return out;
  const text = Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString('latin1');
  const masked = maskString(text, secrets);
  return masked === text ? out : Buffer.from(masked, 'latin1');
}
