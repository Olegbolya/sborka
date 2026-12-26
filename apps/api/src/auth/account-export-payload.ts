// Internal single-job experiment only. The account graph and JSON string
// are still materialized. This caps each UTF-8 allocation (including the
// separate staging copy and the reader), not total process memory.
export const EXPORT_PAYLOAD_BYTES = 2 * 1024 * 1024;

export function encodeExportJson(json: string): Uint8Array | null {
  // Each UTF-16 code unit needs at least one and at most three UTF-8 bytes.
  if (json.length > EXPORT_PAYLOAD_BYTES) return null;
  const bytes = new Uint8Array(Math.min(json.length * 3, EXPORT_PAYLOAD_BYTES));
  const { read, written } = new TextEncoder().encodeInto(json, bytes);
  return read === json.length ? bytes.subarray(0, written) : null;
}
