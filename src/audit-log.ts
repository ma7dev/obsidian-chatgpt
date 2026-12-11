export type LogValue = string | number | boolean | null | undefined;

const SAFE_NAME = /^[A-Za-z0-9_./-]{1,64}$/;

/** Client-supplied names are logged only when they look like protocol identifiers. */
export function safeName(value: unknown) {
  return typeof value === "string" && SAFE_NAME.test(value) ? value : "invalid";
}

/** Short prefix of an already-hashed identity: enough to correlate, too short to reverse. */
export function identityPrefix(hash: string | undefined) {
  return hash ? hash.slice(0, 12) : null;
}

/**
 * One JSON line per event on stderr. Never pass note content, note paths or error
 * messages: filenames and errors can contain private text.
 */
export function logEvent(event: string, fields: Record<string, LogValue>) {
  if (process.env.AUDIT_LOG === "off") return;
  process.stderr.write(
    JSON.stringify({ ts: new Date().toISOString(), event, ...fields }) + "\n",
  );
}
