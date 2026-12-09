import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FileEdit, InMemoryContributeStore } from '@noemata/integration-sdk';

export interface PendingEdit {
  integrationId: string;
  integrationName: string;
  /** The npm package the integration came from; trust is recorded per package. */
  packageName: string;
  /**
   * Whether the integration may write outside the repository: always for one
   * Noemata ships, and for a package only when its entry under
   * `integrations.packages` has `trusted: true`.
   */
  trusted: boolean;
  edit: FileEdit;
}

interface ResolvedEdit {
  pending: PendingEdit;
  desired: string;
}

/**
 * Compute the final content for each pending edit (using the contribute store
 * so later edits see earlier accepted changes), drop no-ops, and return the
 * set of changes that still need to hit disk.
 */
async function resolvePending(
  pending: PendingEdit[],
  store: InMemoryContributeStore,
): Promise<ResolvedEdit[]> {
  const resolved: ResolvedEdit[] = [];
  for (const p of pending) {
    const current = await store.readFile(p.edit.path);
    const desired = await p.edit.compute(current);
    if (desired === null || desired === current) {
      continue;
    }
    resolved.push({ pending: p, desired });
  }
  return resolved;
}

/** The edits in {@link pending} that would change a file. Writes nothing. */
export async function findChangingEdits(
  pending: PendingEdit[],
  store: InMemoryContributeStore,
): Promise<PendingEdit[]> {
  return (await resolvePending(pending, store)).map((resolved) => resolved.pending);
}

/**
 * Write the pending file edits from all contributions, and return the ones that
 * actually changed a file.
 *
 * Nothing is prompted here. Consent to write outside the project is a single
 * decision — `integrations.external_edits`, asked once by the wizard —
 * which the caller has already applied by dropping the edits it forbids. A
 * per-file prompt could only ever be honoured by the one interactive caller,
 * while `integration reinstall`, `integration watch` and `--yes` would
 * re-apply the declined edit unattended.
 */
export async function applyFileEdits(
  pending: PendingEdit[],
  store: InMemoryContributeStore,
): Promise<{ written: PendingEdit[] }> {
  const written: PendingEdit[] = [];

  for (const { pending: p, desired } of await resolvePending(pending, store)) {
    await fsp.mkdir(path.dirname(p.edit.path), { recursive: true });
    await fsp.writeFile(p.edit.path, desired, 'utf-8');
    store.update(p.edit.path, desired);
    written.push(p);
  }

  return { written };
}
