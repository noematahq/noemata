import { describe, expect, it } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import {
  describeConfigChanges,
  describeLocalAgentsChange,
  diffConfig,
} from './summarize_changes.ts';

/** The lines the confirm step would show for a change between two configs. */
function summarizeConfigChanges(prev: ProjectConfig | undefined, next: ProjectConfig): string[] {
  return describeConfigChanges(diffConfig(prev, next), prev, next);
}

const BASELINE: ProjectConfig = {
  db: { clickhouse: { binary: { version: '26.4', http_port: 8123 } } },
  collect: {
    collector: { binary: { version: '0.151.0', http_port: 4318, grpc_port: 4317 } },
  },
  integrations: { installed: { claude_code: {} } },
  app: { local: { port: 3000 } },
};

describe('summarizeConfigChanges', () => {
  it('returns no changes when configs are structurally identical', () => {
    expect(summarizeConfigChanges(BASELINE, BASELINE)).toEqual([]);
  });

  it('describes a fresh setup as additions from "not configured"', () => {
    const changes = summarizeConfigChanges(undefined, BASELINE);
    expect(changes).toContainEqual(expect.stringMatching(/^ClickHouse: not configured →/));
    expect(changes).toContainEqual(expect.stringMatching(/^Collector: not configured →/));
    expect(changes).toContainEqual('Integrations + claude_code');
    expect(changes).toContainEqual(expect.stringMatching(/^App: not configured →/));
  });

  it('describes a ClickHouse version bump', () => {
    const next: ProjectConfig = {
      ...BASELINE,
      db: {
        clickhouse: { binary: { version: '26.5', http_port: 8123 } },
      },
    };
    const changes = summarizeConfigChanges(BASELINE, next);
    expect(changes).toEqual([expect.stringContaining('binary 26.4')]);
    expect(changes[0]).toContain('binary 26.5');
  });

  it('describes a local-to-external ClickHouse switch', () => {
    const next: ProjectConfig = {
      ...BASELINE,
      db: {
        clickhouse: { external: { hosts: 'http://ch.example:8123' } },
      },
    };
    const changes = summarizeConfigChanges(BASELINE, next);
    expect(changes[0]).toMatch(/^ClickHouse: binary 26.4 .* → external http:\/\/ch.example:8123/);
  });

  it('reports integration additions and removals separately', () => {
    const next: ProjectConfig = {
      ...BASELINE,
      integrations: {},
    };
    const changes = summarizeConfigChanges(BASELINE, next);
    expect(changes).toContain('Integrations − claude_code');
  });

  it('ignores unchanged sections', () => {
    const next: ProjectConfig = {
      ...BASELINE,
      app: { local: { port: 4000 } },
    };
    const changes = summarizeConfigChanges(BASELINE, next);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatch(/^App:/);
  });

  it('registers an agent decline as a change distinct from "never asked"', () => {
    // undefined (never asked) vs `false` (declined) must differ, or the confirm
    // step would treat an agents-only decline as "no change" and never write it.
    const next: ProjectConfig = { ...BASELINE, agents: false };
    expect(summarizeConfigChanges(BASELINE, next)).toEqual(['Agents: none → none (declined)']);
  });

  it('describes enabling then disabling the agent', () => {
    const enabled: ProjectConfig = { ...BASELINE, agents: { claude_code: {} } };
    expect(summarizeConfigChanges(BASELINE, enabled)).toEqual(['Agents: none → Claude Code']);
    expect(summarizeConfigChanges(enabled, { ...BASELINE, agents: false })).toEqual([
      'Agents: Claude Code → none (declined)',
    ]);
  });

  it('describes the agents written to noemata.local.json by their effect on this machine', () => {
    const shared = { claude_code: {} };
    expect({
      unchanged: describeLocalAgentsChange(
        { before: { codex: {} }, after: { codex: {} } },
        { before: { codex: {} }, after: { codex: {} } },
      ),
      firstAnswer: describeLocalAgentsChange(
        { before: undefined, after: { codex: {} } },
        { before: undefined, after: { codex: {} } },
      ),
      declined: describeLocalAgentsChange(
        { before: undefined, after: false },
        { before: shared, after: false },
      ),
      // The answer is recorded although the machine runs the same agents.
      sameAgents: describeLocalAgentsChange(
        { before: undefined, after: shared },
        { before: shared, after: shared },
      ),
    }).toEqual({
      unchanged: null,
      firstAnswer: 'Agents on this machine: none → Codex (written to noemata.local.json)',
      declined:
        'Agents on this machine: Claude Code → none (declined) (written to noemata.local.json)',
      sameAgents: 'Agents on this machine: Claude Code (written to noemata.local.json)',
    });
  });

  it('treats an unchanged decline as no change', () => {
    const declined: ProjectConfig = { ...BASELINE, agents: false };
    expect(summarizeConfigChanges(declined, declined)).toEqual([]);
  });

  /** An empty block and an explicit decline are different values on disk. */
  it('distinguishes an empty block from an explicit decline', () => {
    expect(
      summarizeConfigChanges({ ...BASELINE, agents: {} }, { ...BASELINE, agents: false }),
    ).toEqual(['Agents: none (no agent enabled) → none (declined)']);
  });

  /**
   * The confirm step skips the write when this returns nothing, so every field
   * has to be seen — including the ones no `describe*` summary mentions. These
   * cover the settings the wizard itself collects, which would otherwise be
   * asked for and silently thrown away.
   */
  describe('fields no summary line describes', () => {
    function changesTo(integrations: ProjectConfig['integrations']) {
      return summarizeConfigChanges(BASELINE, {
        ...BASELINE,
        integrations: { installed: { claude_code: {} }, ...integrations },
      });
    }

    it('reports a declined external-edits answer', () => {
      expect(changesTo({ external_edits: false })).toEqual([
        'integrations.external_edits: not set → false',
      ]);
    });

    it('reports a skills host pin', () => {
      expect(changesTo({ skills: ['claude'] })).toEqual([
        'integrations.skills: not set → ["claude"]',
      ]);
    });

    it('reports a per-integration setting', () => {
      const next: ProjectConfig = {
        ...BASELINE,
        integrations: { installed: { claude_code: { redact_content: true } } },
      };
      expect(summarizeConfigChanges(BASELINE, next)).toEqual([
        'integrations.installed.claude_code.redact_content: not set → true',
      ]);
    });

    it('reports a ClickHouse field the summary line leaves out', () => {
      const next: ProjectConfig = {
        ...BASELINE,
        db: {
          clickhouse: {
            binary: {
              version: '26.4',
              http_port: 8123,
              max_memory_gb: 8,
            },
          },
        },
      };
      // The ClickHouse one-liner renders identically either way, so the change
      // still has to surface — as the leaf that moved.
      expect(summarizeConfigChanges(BASELINE, next)).toEqual([
        'db.clickhouse.binary.max_memory_gb: not set → 8',
      ]);
    });

    /**
     * `{ x: enabled ? {} : undefined }` is an ordinary way to build a block, and
     * it serializes to `{}` exactly like one built by dropping the key.
     * Comparing the in-memory objects instead of what they serialize to would
     * call this "no change" and never write the block.
     */
    it('sees an empty block built from an undefined-valued key', () => {
      const next: ProjectConfig = { ...BASELINE, agents: { claude_code: undefined } };

      expect(JSON.parse(JSON.stringify(next)).agents).toEqual({});
      expect(summarizeConfigChanges(BASELINE, next)).toEqual([
        'Agents: none → none (no agent enabled)',
      ]);
    });

    it('treats two blocks that serialize the same as unchanged', () => {
      const dropped: ProjectConfig = { ...BASELINE, agents: {} };
      const undefinedValued: ProjectConfig = { ...BASELINE, agents: { claude_code: undefined } };

      expect(summarizeConfigChanges(dropped, undefinedValued)).toEqual([]);
      expect(summarizeConfigChanges(undefinedValued, dropped)).toEqual([]);
    });

    it('treats a present-but-undefined field as absent rather than a change', () => {
      const next: ProjectConfig = {
        ...BASELINE,
        integrations: { installed: { claude_code: {} }, remove_orphans: undefined },
      };
      expect(summarizeConfigChanges(BASELINE, next)).toEqual([]);
    });
  });
});
