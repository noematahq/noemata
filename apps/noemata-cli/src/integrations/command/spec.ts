import path from 'node:path';
import { expandHome } from '@noemata/integration-sdk';
import { dirExists } from '../../util/dir_exists.ts';

/** What the user asked `noemata integration add|remove` to act on. */
export type IntegrationSpec =
  /** The id of an integration the project can already see: shipped, or provided by an installed package. */
  | { integration: { id: string } }
  /** A local checkout, installed as a link. */
  | { path: { dir: string } }
  /** An npm package, with the version suffix the user gave, if any. */
  | { package: { name: string; spec: string } };

/** The package name in an npm spec such as `@acme/x@1.2.0` or `x@latest`. */
export function packageNameOf(spec: string): string {
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
  return at === -1 ? spec : spec.slice(0, at);
}

/**
 * Classify `spec`. A path is anything that starts with `.`, `/`, or `~`, or
 * that names an existing directory relative to `cwd`; an id is checked
 * against `knownIds`; everything else is an npm spec.
 */
export async function parseIntegrationSpec(
  spec: string,
  options: { cwd: string; knownIds: readonly string[] },
): Promise<IntegrationSpec> {
  if (options.knownIds.includes(spec)) {
    return { integration: { id: spec } };
  }
  const looksLikePath = /^(\.|\/|~)/.test(spec);
  const candidate = path.resolve(options.cwd, expandHome(spec));
  if (looksLikePath || ((await dirExists(candidate)) && !spec.startsWith('@'))) {
    return { path: { dir: candidate } };
  }
  return { package: { name: packageNameOf(spec), spec } };
}
