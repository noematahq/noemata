import { type SkillHost } from '@noemata/project-config/integrations/skill_host.ts';
import { which } from '@noemata/integration-sdk';

/** Maps an authored {@link SkillHost} selector to its registry host id. */
const SELECTOR_TO_HOST_ID: Record<SkillHost, string> = {
  claude: 'claude_code',
  agents: 'agents',
  cursor: 'cursor',
};

/**
 * A resolved location to fan content out to. `dirRelativeToRoot` is a
 * posix-separated path joined onto whatever root the caller picks
 * (typically the git root); the installer joins each `noemata-`-prefixed
 * skill dir flat under it.
 */
export interface SkillHostDestination {
  /** Stable identifier for the host in the registry. */
  id: string;
  /** Human-readable label for log lines (e.g. `.agents/skills/`). */
  label: string;
  /** Posix path relative to the install root (e.g. `.agents/skills`). */
  dirRelativeToRoot: string;
}

/**
 * Universal destination written every time `noemata` is enabled,
 * regardless of which agent hosts are present locally. Agent Skills-compatible
 * hosts read this interoperable alias, so a single write covers them all.
 */
const UNIVERSAL_DESTINATION: SkillHostDestination = {
  id: 'agents',
  label: '.agents/skills/',
  dirRelativeToRoot: '.agents/skills',
};

/**
 * Hosts that don't yet read `.agents/skills/` and need a dedicated
 * fan-out to their proprietary directory. Each entry lists the binary
 * names to probe — if any of them is on PATH, the host is "detected"
 * and Noemata writes its skills into the host's native dir.
 *
 * Adding a new host is a one-line change here: append a
 * `{ id, label, dirRelativeToRoot, binaries }` entry.
 */
const PROPRIETARY_HOSTS: Array<SkillHostDestination & { binaries: string[] }> = [
  {
    id: 'claude_code',
    label: '.claude/skills/',
    dirRelativeToRoot: '.claude/skills',
    binaries: ['claude'],
  },
  {
    id: 'cursor',
    label: '.cursor/skills/',
    dirRelativeToRoot: '.cursor/skills',
    // Cursor IDE binary and the Cursor Agent CLI share the `.cursor/`
    // dir; either being present is enough to install.
    binaries: ['cursor', 'cursor-agent'],
  },
];

/**
 * Resolve the set of skill host destinations to fan out to on this
 * machine. Always includes the universal `.agents/skills/` location;
 * additionally includes a proprietary host's directory when any of
 * its known binary names is detected on PATH.
 *
 * Detection is independent of the wizard's integration selection —
 * skills install when the host is *present*, not when the user opted
 * into that host's telemetry collection.
 */
export async function detectSkillHostDestinations(): Promise<SkillHostDestination[]> {
  const detected: SkillHostDestination[] = [UNIVERSAL_DESTINATION];

  const probes = await Promise.all(
    PROPRIETARY_HOSTS.map(async (host) => {
      const found = await Promise.all(host.binaries.map((binary) => which(binary)));
      return { host, present: found.some(Boolean) };
    }),
  );

  for (const { host, present } of probes) {
    if (present) {
      const { id, label, dirRelativeToRoot } = host;
      detected.push({ id, label, dirRelativeToRoot });
    }
  }

  return detected;
}

/**
 * Full list of destinations we *might* write to, regardless of whether
 * their host binary is currently present. Used when sweeping orphaned
 * skill installs after the user opts out — we clean up every location
 * we could have written to, not just the ones currently detected.
 */
export function allKnownSkillHostDestinations(): SkillHostDestination[] {
  return [
    UNIVERSAL_DESTINATION,
    ...PROPRIETARY_HOSTS.map(({ id, label, dirRelativeToRoot }) => ({
      id,
      label,
      dirRelativeToRoot,
    })),
  ];
}

/**
 * Resolve the destinations for an explicit host selection (e.g.
 * `integrations.skills: 'cursor'`). Unlike {@link detectSkillHostDestinations},
 * this forces exactly the named hosts regardless of whether their binary is on
 * PATH — pinning a host is a directive, not a probe.
 */
export function resolveSkillHostDestinations(selectors: SkillHost[]): SkillHostDestination[] {
  const wantedIds = new Set(selectors.map((selector) => SELECTOR_TO_HOST_ID[selector]));
  return allKnownSkillHostDestinations().filter((destination) => wantedIds.has(destination.id));
}
