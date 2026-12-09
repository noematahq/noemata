import type { ResourceUse } from '@noemata/db/resources/resource_use.ts';
import { captureJSON, capturesStatements } from '@noemata/telemetry';
import type { CompileResources } from './compile_resources.ts';

/** The longest value, in characters, of the `noemata.db.resources` attribute; a longer value is omitted. */
export const RESOURCE_USES_MAX_LENGTH = 16_384;

/**
 * The `noemata.db.resources` value of a compile's resource uses, or `null`
 * when the compile recorded no resource, under the statement capture mode
 * `none`, and when the JSON exceeds {@link RESOURCE_USES_MAX_LENGTH}.
 * Call it before the engine plans the compile, which releases `resources`.
 */
export function resourceUsesAttribute(resources: CompileResources): string | null {
  if (!resources.recorded || !capturesStatements()) {
    return null;
  }
  return encodeResourceUses(resources.uses);
}

/**
 * The JSON of `uses`, or `null` for an empty list, under the statement
 * capture mode `none`, and when the JSON exceeds
 * {@link RESOURCE_USES_MAX_LENGTH}.
 */
export function encodeResourceUses(uses: readonly ResourceUse[]): string | null {
  return captureJSON(uses, RESOURCE_USES_MAX_LENGTH) ?? null;
}

/**
 * The resource uses of a `noemata.db.resources` value, or `undefined` for a
 * value that is not the JSON of a list.
 */
export function decodeResourceUses(value: unknown): ResourceUse[] | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    // The engine writes the attribute from `ResourceUse[]`.
    return Array.isArray(parsed) ? (parsed as ResourceUse[]) : undefined;
  } catch {
    return undefined;
  }
}
