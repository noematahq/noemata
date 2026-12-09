import { describe, expect, it } from 'vitest';
import { COLLECTOR_INSTANCE_ATTRIBUTE, buildCollectorInstancePurge } from './worktree_db.ts';

describe('buildCollectorInstancePurge', () => {
  it('builds parameterized count + lightweight-delete for otel_logs', () => {
    const { countSQL, deleteSQL, params } = buildCollectorInstancePurge('default', 'worktree-a');
    expect(countSQL).toBe(
      'SELECT count() AS rows FROM default.otel_logs WHERE ResourceAttributes[{key:String}] = {instance:String} FORMAT JSONEachRow',
    );
    expect(deleteSQL).toBe(
      'DELETE FROM default.otel_logs WHERE ResourceAttributes[{key:String}] = {instance:String}',
    );
    expect(params).toEqual({ key: COLLECTOR_INSTANCE_ATTRIBUTE, instance: 'worktree-a' });
    // The instance value flows only via params — never interpolated into the SQL.
    expect(countSQL).not.toContain('worktree-a');
    expect(deleteSQL).not.toContain('worktree-a');
  });

  it('honors a non-default telemetry database', () => {
    expect(buildCollectorInstancePurge('otel', 'x').deleteSQL).toContain('FROM otel.otel_logs');
  });

  it('rejects an unsafe database identifier', () => {
    expect(() => buildCollectorInstancePurge('a; DROP DATABASE x', 'wt')).toThrow();
  });
});
