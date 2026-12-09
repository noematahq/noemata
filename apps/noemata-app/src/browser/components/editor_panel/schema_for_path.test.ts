import { describe, expect, it } from 'vitest';
import { schemaForPath } from './schema_for_path.ts';

describe('schemaForPath', () => {
  it('maps an overrides file to the override schema of its kind', () => {
    for (const [overrides, base] of [
      ['x.frame.overrides.json', 'x.frame.json'],
      ['x.page.overrides.json', 'x.page.json'],
      ['x.templates.overrides.json', 'x.templates.json'],
      ['x.workflows.overrides.json', 'x.workflows.json'],
    ] as const) {
      const overrideSchema = schemaForPath(overrides);
      expect(overrideSchema).toBeDefined();
      expect(schemaForPath(base)).not.toBe(overrideSchema);
    }
  });

  it('maps a resources override to its own schema', () => {
    const overrideSchema = schemaForPath('x.resources.overrides.json');
    expect(overrideSchema).toBeDefined();
    expect(schemaForPath('x.resources.json')).not.toBe(overrideSchema);
  });

  it('maps secret declarations to an editor schema', () => {
    expect(schemaForPath('team.secret.json')).toBeDefined();
  });

  it('returns undefined for an unrecognized file', () => {
    expect(schemaForPath('notes.local.json')).toBeUndefined();
    // A `.local` overlay is not read, so it has no schema.
    expect(schemaForPath('x.frame.local.json')).toBeUndefined();
    expect(schemaForPath('data.json')).toBeUndefined();
  });
});
