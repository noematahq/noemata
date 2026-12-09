import noop from 'lodash-es/noop.js';
import { describe, expect, test } from 'vitest';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import {
  createTestEngine,
  renderAndSettle,
} from '@noemata/frames/shared/blocks/nodes/testing/create_test_engine.ts';
import type { SnapshotNode } from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import {
  resourceBlock,
  resourceContextDocuments,
} from '../resource_detail/resource_detail_fixtures.ts';
import { DECLARED_RESOURCES } from './resource_list_fixtures.ts';

/** Collects matching snapshot nodes in snapshot order. */
function nodes(node: unknown, type: string, out: SnapshotNode[] = []): SnapshotNode[] {
  if (Array.isArray(node)) {
    for (const child of node) {
      nodes(child, type, out);
    }
    return out;
  }
  if (node === null || typeof node !== 'object') {
    return out;
  }
  const snapshot = node as Partial<SnapshotNode>;
  if (snapshot.type === type) {
    out.push(snapshot as SnapshotNode);
  }
  for (const value of Object.values(node)) {
    nodes(value, type, out);
  }
  return out;
}

/** Named string props of matching nodes in snapshot order. */
function collect(node: unknown, type: string, keys: string[]): string[] {
  return nodes(node, type).flatMap((match) => {
    const props = (match.props ?? {}) as Record<string, unknown>;
    return keys.flatMap((key) => (typeof props[key] === 'string' ? [props[key]] : []));
  });
}

describe('@noemata/resources list template', () => {
  test('lists every declared resource with its status, publication, installed size, reads, and answered executions', async () => {
    const runtime = createMockFrameRuntime({ contextDocuments: resourceContextDocuments() });
    const engine = await createTestEngine(undefined, undefined, noop, runtime);
    try {
      const snapshot = await renderAndSettle(
        engine,
        resourceBlock('list', DECLARED_RESOURCES) as never,
      );
      expect(snapshot.errorCount).toBe(0);
      expect(collect(snapshot.root, '@element/stat', ['label'])).toEqual([
        '2 installed',
        '30% of all server time',
        '1 resources · 25% of all server time',
      ]);
      expect(nodes(snapshot.root, '@element/switch').map((node) => node.props)).toEqual([
        expect.objectContaining({
          selected: 'all',
          cases: [
            { value: 'all', label: 'All (6)' },
            { value: 'enabled', label: 'Enabled (4)' },
            { value: 'disabled', label: 'Disabled (2)' },
            { value: 'unused', label: 'Unused (1)' },
          ],
        }),
      ]);
      expect(collect(snapshot.root, '@element/badge', ['title'])).toMatchInlineSnapshot(`
        [
          "enabled",
          "published",
          "enabled",
          "published",
          "enabled",
          "published",
          "disabled",
          "added",
          "disabled",
          "modified",
          "enabled",
          "published",
        ]
      `);
      expect(collect(snapshot.root, '@element/text', ['text'])).toMatchInlineSnapshot(`
        [
          "Stored by enabled",
          "Server time answered by enabled",
          "Server time disabled ones would answer",
          "Declared resources",
          "Resource",
          "Kind",
          "Status",
          "Publication",
          "Stored",
          "Reads",
          "Read server time",
          "Last read",
          "Answered runs",
          "Answered server time",
          "alert_level",
          "stored column",
          "1.2 GB",
          "120",
          "7.2s",
          "about 3 hours ago",
          "120",
          "6s",
          "statements/1h",
          "rollup",
          "not installed",
          "0",
          "",
          "",
          "0",
          "",
          "by_trace",
          "projection",
          "",
          "",
          "",
          "",
          "",
          "",
          "severity/5m",
          "rollup",
          "not installed",
          "0",
          "",
          "",
          "100",
          "5s",
          "http_route",
          "stored column",
          "not installed",
          "0",
          "",
          "",
          "0",
          "",
          "requests/5m",
          "rollup",
          "640 MB",
          "0",
          "",
          "",
          "0",
          "",
          "alert_level",
          "statements/1h",
          "by_trace",
          "severity/5m",
          "http_route",
          "requests/5m",
        ]
      `);
    } finally {
      engine.dispose();
    }
  });
});
