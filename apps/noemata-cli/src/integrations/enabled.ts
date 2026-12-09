import type { IntegrationLoadProblem, LoadedIntegration } from './loaded_integration.ts';

/**
 * The integrations a project enables, in contribute order: every required
 * integration, every id under `installed`, and transitively everything they
 * `require`. Each integration comes after the ones it requires, so a later
 * `contribute()` sees the earlier probes and file edits.
 *
 * An id that matches no loaded integration, and an integration whose
 * requirements cannot be met (a missing id, or a cycle), are reported as
 * problems and left out rather than thrown, so one of them never blocks the
 * rest.
 */
export function resolveEnabledIntegrations(
  integrations: readonly LoadedIntegration[],
  installedIds: readonly string[],
): { enabled: LoadedIntegration[]; problems: IntegrationLoadProblem[] } {
  const byId = new Map(integrations.map((integration) => [integration.id, integration]));
  const problems: IntegrationLoadProblem[] = installedIds
    .filter((id) => !byId.has(id))
    .map((id) => ({ id, reason: 'no integration with that id is available' }));
  const roots = [
    ...integrations.filter((integration) => integration.manifest.required),
    ...installedIds.flatMap((id) => {
      const integration = byId.get(id);
      return integration ? [integration] : [];
    }),
  ];

  const enabled: LoadedIntegration[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  /** Enable `integration` after its requirements; the reason when that is impossible. */
  const visit = (integration: LoadedIntegration): string | null => {
    if (done.has(integration.id)) {
      return null;
    }
    if (visiting.has(integration.id)) {
      return `requires "${integration.id}" through a cycle`;
    }
    visiting.add(integration.id);
    for (const requiredId of integration.manifest.requires) {
      const required = byId.get(requiredId);
      const reason = required
        ? visit(required)
        : `requires "${requiredId}", which is not an installed integration`;
      if (reason !== null) {
        visiting.delete(integration.id);
        return reason;
      }
    }
    visiting.delete(integration.id);
    done.add(integration.id);
    enabled.push(integration);
    return null;
  };
  for (const root of roots) {
    const reason = visit(root);
    if (reason !== null && !problems.some((problem) => problem.id === root.id)) {
      problems.push({ id: root.id, reason });
    }
  }
  return { enabled, problems };
}

/** The integrations the wizard may offer: neither required nor hidden. */
export function selectableIntegrations(
  integrations: readonly LoadedIntegration[],
): LoadedIntegration[] {
  return integrations.filter(
    (integration) => !integration.manifest.required && !integration.manifest.hidden,
  );
}
