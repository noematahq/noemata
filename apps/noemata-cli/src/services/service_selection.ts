import type { ServiceKind } from './service_kind.ts';
import { InvalidServiceSelectionError } from './service_selection_errors.ts';

/** User-facing service names accepted by `--only` / `--except`, mapped to their internal {@link ServiceKind}. */
const SERVICE_ALIASES = {
  db: 'clickhouse',
  collector: 'collector',
  server: 'noemata',
} as const satisfies Record<string, ServiceKind>;

type ServiceAlias = keyof typeof SERVICE_ALIASES;

export const SERVICE_ALIAS_NAMES = Object.keys(SERVICE_ALIASES) as ServiceAlias[];

/**
 * Which services a scoped `noemata compose up` run targets: an `--only` allowlist
 * (`include`) or an `--except` denylist (`exclude`). Resolved against the
 * managed set by {@link applyServiceSelection}.
 */
export type ServiceSelection =
  { include: ReadonlySet<ServiceKind> } | { exclude: ReadonlySet<ServiceKind> };

/**
 * Parse a comma-separated list of {@link SERVICE_ALIASES} names (the value of
 * `--only` / `--except`) into the set of {@link ServiceKind}s it refers to.
 * Throws {@link InvalidServiceSelectionError} for an empty value or any unknown
 * token.
 */
export function parseServiceNames(value: string): Set<ServiceKind> {
  const tokens = value
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (tokens.length === 0) {
    throw new InvalidServiceSelectionError([value], SERVICE_ALIAS_NAMES);
  }

  const kinds = new Set<ServiceKind>();
  const invalid: string[] = [];
  for (const token of tokens) {
    if (token in SERVICE_ALIASES) {
      kinds.add(SERVICE_ALIASES[token as ServiceAlias]);
    } else {
      invalid.push(token);
    }
  }
  if (invalid.length > 0) {
    throw new InvalidServiceSelectionError(invalid, SERVICE_ALIAS_NAMES);
  }
  return kinds;
}

/** Narrow a managed-services list by a {@link ServiceSelection}. */
export function applyServiceSelection(
  managed: ServiceKind[],
  selection: ServiceSelection | undefined,
): ServiceKind[] {
  if (selection === undefined) {
    return managed;
  }
  if ('include' in selection) {
    return managed.filter((service) => selection.include.has(service));
  }
  return managed.filter((service) => !selection.exclude.has(service));
}
