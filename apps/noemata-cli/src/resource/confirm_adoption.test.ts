import { describe, expect, it, vi } from 'vitest';
import type { AdoptionApproval } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { TableAdoptionRequiredError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { AdoptionPolicy } from './confirm_adoption.ts';

/** Records each approval, and refuses until it names every table of `tables`. */
function attempts(tables: readonly string[]) {
  const seen: (string | string[])[] = [];
  const attempt = async (approval: AdoptionApproval) => {
    seen.push('all' in approval ? 'all' : [...approval.tables].sort());
    const missing = 'all' in approval ? [] : tables.filter((table) => !approval.tables.has(table));
    if (missing.length > 0) {
      throw new TableAdoptionRequiredError('noemata', missing.slice(0, 1));
    }
    return 'published';
  };
  return { seen, attempt };
}

describe('AdoptionPolicy', () => {
  it('asks about each refusal, keeps the confirmed tables, and runs again', async () => {
    const confirm = vi.fn(async (_refusal: TableAdoptionRequiredError) => true);
    const policy = new AdoptionPolicy(false, confirm);
    const { seen, attempt } = attempts(['default.otel_logs', 'default.otel_traces']);
    expect(await policy.run(attempt)).toBe('published');
    expect(await policy.run(attempt)).toBe('published');
    expect({ seen, asked: confirm.mock.calls.map(([refusal]) => refusal.tables) }).toEqual({
      seen: [
        [],
        ['default.otel_logs'],
        ['default.otel_logs', 'default.otel_traces'],
        ['default.otel_logs', 'default.otel_traces'],
      ],
      asked: [['default.otel_logs'], ['default.otel_traces']],
    });
  });

  it('approves every table with --adopt-tables, and rethrows without a prompt or after a decline', async () => {
    const { seen, attempt } = attempts(['default.otel_logs']);
    expect(await new AdoptionPolicy(true, null).run(attempt)).toBe('published');
    await expect(new AdoptionPolicy(false, null).run(attempt)).rejects.toSatisfy(
      TableAdoptionRequiredError.is,
    );
    await expect(new AdoptionPolicy(false, async () => false).run(attempt)).rejects.toSatisfy(
      TableAdoptionRequiredError.is,
    );
    expect(seen).toEqual(['all', [], []]);
  });
});
