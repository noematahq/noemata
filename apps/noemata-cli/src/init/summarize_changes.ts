import isEqual from 'lodash-es/isEqual.js';
import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { isJSONObject } from '@noemata/integration-sdk';
import type { ProjectAppConfig } from '@noemata/project-config/app/app_config.ts';
import type { ProjectCollectorConfig } from '@noemata/project-config/collect/collect_config.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import type { ProjectFSConfig } from '@noemata/project-config/fs/fs_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ProjectAgentsConfig } from '@noemata/project-config/agents/agents_config.ts';
import { DEFAULT_CLICKHOUSE_VERSION } from '../services/clickhouse/defaults.ts';
import { DEFAULT_COLLECTOR_VERSION } from '../services/collector/defaults.ts';

/** One leaf of the config that differs, with the dotted path that reaches it. */
interface ConfigChange {
  path: string;
  before: unknown;
  after: unknown;
}

/**
 * A part of the config with a human-readable one-liner. Purely presentational:
 * {@link render} returning nothing (because its summary can't tell the two
 * configs apart) costs nothing — the changed leaves it would have covered fall
 * through to the generic rendering instead.
 */
interface ConfigSection {
  /** Dotted path prefix of the leaves this section speaks for. */
  prefix: string;
  render: (prev: ProjectConfig | undefined, next: ProjectConfig) => string[];
}

const SECTIONS: ConfigSection[] = [
  {
    prefix: 'db',
    render: (prev, next) =>
      describeChange(
        'ClickHouse',
        prev?.db ? describeClickHouse(prev.db) : 'not configured',
        next.db ? describeClickHouse(next.db) : 'not configured',
      ),
  },
  {
    prefix: 'collect.collector',
    render: (prev, next) =>
      describeChange(
        'Collector',
        prev?.collect?.collector ? describeCollector(prev.collect.collector) : 'not configured',
        next.collect?.collector ? describeCollector(next.collect.collector) : 'not configured',
      ),
  },
  {
    prefix: 'integrations.installed',
    render: (prev, next) => {
      const before = Object.keys(prev?.integrations?.installed ?? {}).sort();
      const after = Object.keys(next.integrations?.installed ?? {}).sort();
      const added = after.filter((id) => !before.includes(id));
      const removed = before.filter((id) => !after.includes(id));
      return [
        ...(added.length > 0 ? [`Integrations + ${added.join(', ')}`] : []),
        ...(removed.length > 0 ? [`Integrations − ${removed.join(', ')}`] : []),
      ];
    },
  },
  {
    prefix: 'app',
    render: (prev, next) =>
      describeChange(
        'App',
        prev?.app ? describeApp(prev.app) : 'not configured',
        next.app ? describeApp(next.app) : 'not configured',
      ),
  },
  {
    prefix: 'fs',
    render: (prev, next) =>
      describeChange(
        'File system',
        prev?.fs ? describeFS(prev.fs) : 'not configured',
        next.fs ? describeFS(next.fs) : 'not configured',
      ),
  },
  {
    prefix: 'agents',
    render: (prev, next) =>
      describeChange('Agents', describeAgents(prev?.agents), describeAgents(next.agents)),
  },
];

/**
 * Every leaf that differs between two project configs. Empty exactly when the
 * two hold the same values.
 *
 * This is what decides whether the wizard writes at all — a difference it fails
 * to see is a setting the user chose and never got — so it is a structural walk
 * of the configs, independent of whether any summary knows how to phrase it.
 */
export function diffConfig(prev: ProjectConfig | undefined, next: ProjectConfig): ConfigChange[] {
  const changes: ConfigChange[] = [];
  collectChanges(prev ?? {}, next, [], changes);
  return changes;
}

/**
 * Render {@link diffConfig}'s result as the lines the confirm step shows.
 *
 * Presentation only: a section contributes its curated one-liner when that line
 * distinguishes the two configs, and every leaf no section spoke for is printed
 * verbatim, so a change can never be invisible here.
 */
export function describeConfigChanges(
  changes: ConfigChange[],
  prev: ProjectConfig | undefined,
  next: ProjectConfig,
): string[] {
  const lines: string[] = [];
  const described = new Set<ConfigChange>();

  for (const section of SECTIONS) {
    const owned = changes.filter(
      (change) => change.path === section.prefix || change.path.startsWith(`${section.prefix}.`),
    );
    if (owned.length === 0) {
      continue;
    }
    const rendered = section.render(prev, next);
    if (rendered.length === 0) {
      continue;
    }
    lines.push(...rendered);
    for (const change of owned) {
      described.add(change);
    }
  }

  // Whatever no section spoke for — a new config field, or one whose summary
  // renders identically either way (`native_port`, `max_memory_gb`, …).
  for (const change of changes) {
    if (!described.has(change)) {
      lines.push(`${change.path}: ${formatValue(change.before)} → ${formatValue(change.after)}`);
    }
  }

  return lines;
}

/**
 * Walk two config values in parallel and record the leaves that differ.
 *
 * Compares what would be *written*, not the objects as they sit in memory: a
 * key holding `undefined` is absent once serialized, so it neither counts as a
 * field nor as a difference. `isEqual` on the enclosing object disagrees, which
 * is why the walk descends rather than trusting it.
 *
 * Objects are recursed into — including against an absent side, so a section
 * that appears wholesale still reports the fields it brought and a summary can
 * claim them by path. With no fields left on either side, the object's
 * *presence* is the change: a block that exists but holds nothing still says
 * something the absent block doesn't, so it has to reach the confirm step.
 */
function collectChanges(prev: unknown, next: unknown, path: string[], out: ConfigChange[]): void {
  if (isEqual(prev, next)) {
    return;
  }

  const before = fieldsOf(prev);
  const after = fieldsOf(next);
  if (before && after) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (key) => before[key] !== undefined || after[key] !== undefined,
    );
    if (keys.length > 0) {
      for (const key of keys) {
        collectChanges(before[key], after[key], [...path, key], out);
      }
      return;
    }
    // Two objects that serialize to `{}` are the same recorded decision, however
    // they were built — only appearing or disappearing counts.
    if ((prev === undefined) === (next === undefined)) {
      return;
    }
  }

  out.push({ path: path.join('.'), before: prev, after: next });
}

/**
 * The fields to walk into: an absent side contributes none, and anything that
 * isn't an object has no fields to attribute a change to, so it is compared
 * whole.
 */
function fieldsOf(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) {
    return {};
  }
  return isJSONObject(value) ? value : undefined;
}

function describeChange(label: string, before: string, after: string): string[] {
  return before === after ? [] : [`${label}: ${before} → ${after}`];
}

function formatValue(value: unknown): string {
  if (value === undefined) {
    return 'not set';
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function describeFS(fs: ProjectFSConfig): string {
  const variant = fromExternalVariant(fs);
  switch (variant.type) {
    case 'remote':
      return variant.value.disk === true
        ? 'remote (draft in this directory)'
        : 'remote (draft in the database)';
    case 'local':
      return 'local (server reads disk directly)';
  }
}

/**
 * Returns a summary line when `noemata.local.json` changes, or `null` when its
 * `agents` value stays the same. `agents` contains the effective settings for
 * this machine before and after the change.
 */
export function describeLocalAgentsChange(
  local: { before: ProjectAgentsConfig | undefined; after: ProjectAgentsConfig | undefined },
  agents: { before: ProjectAgentsConfig | undefined; after: ProjectAgentsConfig | undefined },
): string | null {
  if (isEqual(local.before, local.after)) {
    return null;
  }
  const before = describeAgents(agents.before);
  const after = describeAgents(agents.after);
  return `Agents on this machine: ${before === after ? after : `${before} → ${after}`} (written to noemata.local.json)`;
}

function describeAgents(agents: ProjectAgentsConfig | undefined): string {
  if (agents === undefined) {
    return 'none';
  }
  // `false` is the recorded decline — distinct from "never asked" (absent) so
  // switching to it registers as a change worth writing.
  if (agents === false) {
    return 'none (declined)';
  }
  return (
    AGENT_PROVIDERS.filter(({ id }) => agents[id])
      .map(({ label }) => label)
      .join(', ') || 'none (no agent enabled)'
  );
}

function describeClickHouse(db: ProjectClickHouseConfig): string {
  const variant = fromExternalVariant(db.clickhouse);
  switch (variant.type) {
    case 'binary': {
      const v = variant.value;
      return `binary ${v.version ?? DEFAULT_CLICKHOUSE_VERSION} @ 127.0.0.1:${v.http_port ?? 8123}`;
    }
    case 'external': {
      const v = variant.value;
      return `external ${v.hosts ?? '?'}`;
    }
  }
}

function describeCollector(c: ProjectCollectorConfig): string {
  const variant = fromExternalVariant(c);
  switch (variant.type) {
    case 'binary': {
      const v = variant.value;
      return `binary ${v.version ?? DEFAULT_COLLECTOR_VERSION} @ otlp http://127.0.0.1:${v.http_port ?? 4318}`;
    }
    case 'external': {
      const v = variant.value;
      return `external ${v.hosts ?? '?'}`;
    }
  }
}

function describeApp(app: ProjectAppConfig): string {
  if ('local' in app) {
    const tls = app.local.tls ?? 'none';
    const scheme = tls === 'none' ? 'http' : 'https';
    // `auto` resolves to 3210, offset per worktree, when the server starts.
    const port = app.local.port === 'auto' ? '' : `:${app.local.port}`;
    return `local @ ${scheme}://localhost${port} (tls: ${tls})`;
  }
  return `external ${app.external.hosts}`;
}
