import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { stringify } from '@noemata/std/stringify.ts';

const encoder = new TextEncoder();

/**
 * Deterministic record id: SHA-256 hex over the stable JSON encoding of
 * `value`. A replay can duplicate delivery, so a replayed emission carries the
 * same id and a consumer deduplicates on `noemata.event.id` alone.
 * `@noble/hashes` rather than `node:crypto` because schemas import this
 * module, which puts it on the browser bundle path (same rationale as
 * `file_hash.ts` in `@noemata/cwd`).
 */
export function recordEventId(value: unknown): string {
  return recordEventIdOfText(stringify(value));
}

/** The {@link recordEventId} of a value whose stable JSON encoding is `text`. */
export function recordEventIdOfText(text: string): string {
  return bytesToHex(sha256(encoder.encode(text)));
}
