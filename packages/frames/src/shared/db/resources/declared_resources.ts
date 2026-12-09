import { escapePointerSegment } from '@noemata/cwd/json';
import type {
  DeclaredResource,
  DeclaredResourceDefinition,
  ResourceDefinition,
  ResourceKind,
  RollupResource,
  RollupVariantResource,
} from '@noemata/db/resources/db_resource.ts';
import type { EvaluatedKindEntry } from '@noemata/frames-schema/db/resources/resource_entry_fields.ts';
import { parseRollupGrain } from './rollup_grain.ts';

/**
 * A resources-file entry, or an entry of a template the file uses, with its
 * resource expressions evaluated.
 */
export interface ResolvedResourceEntry {
  /** The key in the resources file. */
  key: string;
  /**
   * Pointer in the resources file that errors about the entry refer to: the
   * entry's kind object, or the `use` that installs a template.
   */
  pointer: string;
  /** Whether the resources file defines the entry's fields directly. */
  authored: boolean;
  /** Whether the deployment installs the resource. */
  enabled: boolean;
  /** A table alias of the host frame's view. */
  table: string;
  /** Whether publication can finish before installation completes. */
  async: boolean;
  resource: ResourceDefinition;
}

/**
 * The pointer to `fields` under `entry`, or the entry's own pointer when its
 * fields come from a template.
 */
export function entryPointer(
  entry: Pick<ResolvedResourceEntry, 'pointer' | 'authored'>,
  ...fields: ReadonlyArray<string | number>
): string {
  if (!entry.authored || fields.length === 0) {
    return entry.pointer;
  }
  return `${entry.pointer}/${fields.map((field) => escapePointerSegment(String(field))).join('/')}`;
}

/** Returns a resource definition and its shared entry fields. */
export function resourceEntryParts(entry: EvaluatedKindEntry): {
  table: string;
  async: boolean;
  resource: ResourceDefinition;
} {
  if ('column' in entry) {
    const { table, async = false, ...column } = entry.column;
    return { table, async, resource: { column } };
  }
  if ('projection' in entry) {
    const { table, async = false, ...projection } = entry.projection;
    return { table, async, resource: { projection } };
  }
  const { from, async = false, ...rollup } = entry.rollup;
  return { table: from, async, resource: { rollup } };
}

/** The inverse of {@link resourceEntryParts}: a resolved entry as a resources-file entry of its kind. */
export function evaluatedKindEntry(
  entry: Pick<ResolvedResourceEntry, 'table' | 'async' | 'resource'>,
): EvaluatedKindEntry {
  const { table, async, resource } = entry;
  const shared = async ? { async } : {};
  if ('column' in resource) {
    return { column: { ...resource.column, table, ...shared } };
  }
  if ('projection' in resource) {
    return { projection: { ...resource.projection, table, ...shared } };
  }
  return { rollup: { ...resource.rollup, from: table, ...shared } };
}

/** Returns the resource variant key of a definition or a resources-file entry. */
export function resourceKind(
  resource: { column: unknown } | { projection: unknown } | { rollup: unknown },
): ResourceKind {
  if ('column' in resource) {
    return 'column';
  }
  if ('projection' in resource) {
    return 'projection';
  }
  return 'rollup';
}

/** Qualifies an entry key with its resources file path. */
export function qualifiedResourceName(path: string, key: string): string {
  return `${path}#${key}`;
}

/** Returns the host-qualified view table reference for a table alias. */
export function resourceTableRef(frameId: string, table: string): string {
  return `${frameId}#${table}`;
}

/**
 * Creates declarations for the enabled resources in `entries`. Each rollup
 * variant becomes a separate declaration.
 */
export function declaredResources(
  path: string,
  entries: readonly ResolvedResourceEntry[],
  frameId: string,
): DeclaredResource[] {
  return entries
    .filter((entry) => entry.enabled)
    .flatMap((entry) => {
      const name = qualifiedResourceName(path, entry.key);
      const declared = (key: string, resource: DeclaredResourceDefinition): DeclaredResource => ({
        name: key,
        table: resourceTableRef(frameId, entry.table),
        async: entry.async,
        frameId,
        resource,
      });
      const { resource } = entry;
      if (!('rollup' in resource)) {
        return [declared(name, resource)];
      }
      return rollupVariants(resource.rollup).map(({ key, finer, rollup }) =>
        declared(variantName(name, key), {
          rollup: finer === undefined ? rollup : { ...rollup, finer: variantName(name, finer) },
        }),
      );
    });
}

/** The declared name of a rollup variant. */
export function variantName(name: string, variant: string): string {
  return `${name}/${variant}`;
}

/** Splits a qualified resource name into its entry and optional variant key. */
export function splitVariantName(name: string): { entry: string; variant: string | undefined } {
  const slash = name.indexOf('/', name.lastIndexOf('#'));
  return slash === -1
    ? { entry: name, variant: undefined }
    : { entry: name.slice(0, slash), variant: name.slice(slash + 1) };
}

/**
 * Returns the variants in grain order and identifies the coarsest finer
 * variant whose grain divides each variant's grain. Variants without a valid
 * finer grain read from the view table.
 */
export function rollupVariants(
  rollup: RollupResource,
): { key: string; finer: string | undefined; rollup: RollupVariantResource }[] {
  const { variants, ...shared } = rollup;
  const grainMs = (grain: string): number => {
    const parsed = parseRollupGrain(grain);
    return 'refused' in parsed ? Number.POSITIVE_INFINITY : parsed.grainMs;
  };
  const sorted = Object.entries(variants)
    .map(([key, variant]) => ({ key, variant, ms: grainMs(variant.grain) }))
    .sort((a, b) => a.ms - b.ms || (a.key < b.key ? -1 : 1));
  return sorted.map(({ key, variant, ms }, i) => {
    const finer = sorted
      .slice(0, i)
      .reverse()
      .find((candidate) => candidate.ms < ms && Number.isFinite(ms) && ms % candidate.ms === 0);
    return {
      key,
      finer: finer?.key,
      rollup: { ...shared, ...variant },
    };
  });
}
