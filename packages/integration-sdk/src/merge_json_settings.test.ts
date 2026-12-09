import { describe, it, expect } from 'vitest';
import { mergeJSONSettings } from './merge_json_settings.ts';

/** Add a marker key so a successful merge is observable. */
const addMarker = (base: Record<string, unknown>) => ({ ...base, marker: true });

describe('mergeJSONSettings', () => {
  it('merges into a valid settings file, preserving other keys', () => {
    const current = JSON.stringify({ permissions: { allow: ['Bash(ls *)'] } }, null, 2);
    const result = JSON.parse(mergeJSONSettings(current, addMarker)!);
    expect(result).toEqual({ permissions: { allow: ['Bash(ls *)'] }, marker: true });
  });

  it('creates the file from an empty base when absent', () => {
    expect(JSON.parse(mergeJSONSettings(null, addMarker)!)).toEqual({ marker: true });
  });

  it('treats a blank file as an empty base', () => {
    expect(JSON.parse(mergeJSONSettings('   \n', addMarker)!)).toEqual({ marker: true });
  });

  it('returns null when the update reports no change', () => {
    expect(mergeJSONSettings(JSON.stringify({ a: 1 }), () => null)).toBeNull();
  });

  it('pretty-prints a fresh file with a trailing newline', () => {
    const out = mergeJSONSettings(null, addMarker)!;
    expect(out.endsWith('\n')).toBe(true);
    expect(out).toContain('\n  "marker": true');
  });

  describe('surgical edits preserve untouched formatting', () => {
    it("leaves an untouched key's compact array formatting byte-for-byte intact", () => {
      const current = `{
  "env": {
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4318"
  },
  "enabledMcpjsonServers": ["playwright"]
}
`;
      const out = mergeJSONSettings(current, (base) => ({
        ...base,
        env: { ...(base.env as object), OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4999' },
      }))!;
      // The inline array we never touched stays inline; only the endpoint changes.
      expect(out).toContain('"enabledMcpjsonServers": ["playwright"]');
      expect(out).toContain('"OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4999"');
    });

    it('removes a key while leaving non-adjacent keys formatted exactly as they were', () => {
      const current = `{
  "keep": ["a", "b"],
  "middle": 0,
  "drop": 1
}
`;
      // The non-adjacent `keep` key must retain its inline array formatting.
      const out = mergeJSONSettings(current, ({ drop: _drop, ...rest }) => rest)!;
      expect(out).toContain('"keep": ["a", "b"]');
      expect(out).not.toContain('drop');
    });

    it('returns the file unchanged when the update makes no real change', () => {
      const current = `{
  "env": { "A": "1" },
  "enabledMcpjsonServers": ["playwright"]
}
`;
      // An unchanged object produces no edits and returns the original text.
      expect(mergeJSONSettings(current, (base) => ({ ...base }))).toBe(current);
    });
  });

  describe('never clobbers a file that is not strict JSON', () => {
    it.each([
      ['line comments', '{\n  // enable telemetry\n  "env": {}\n}'],
      ['block comments', '{ /* hi */ "env": {} }'],
      ['a trailing comma', '{ "env": {}, }'],
      ['plain garbage', 'not json at all'],
      ['a JSON array (not an object)', '[1, 2, 3]'],
      ['a JSON scalar (not an object)', '42'],
    ])('leaves %s untouched (returns null)', (_label, current) => {
      // The update must never run for an unparseable file.
      expect(
        mergeJSONSettings(current, () => {
          throw new Error('update should not run for a non-JSON file');
        }),
      ).toBeNull();
    });
  });
});
