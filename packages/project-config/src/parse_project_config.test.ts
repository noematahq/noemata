import { expect, it } from 'vitest';
import { parseProjectConfig } from './parse_project_config.ts';
import { InvalidProjectConfigError } from './project_config_errors.ts';

it('parses partial authored configuration without inserting defaults', () => {
  expect(parseProjectConfig('{"$schema":"schema.json","fs":{"local":{}}}', 'editor')).toEqual({
    fs: { local: {} },
  });
});

it('reports JSON syntax errors with their source and cause', () => {
  expect(() => parseProjectConfig('{', 'editor')).toThrow(
    expect.objectContaining({
      name: 'InvalidProjectConfigError',
      file: 'editor',
      cause: expect.any(SyntaxError),
    }),
  );
});

it('reports schema errors with their source and field location', () => {
  expect(() => parseProjectConfig('{"deployment":{"name":42}}', 'request')).toThrow(
    expect.objectContaining({
      file: 'request',
      message: expect.stringContaining('/deployment/name'),
    }),
  );
  expect(() => parseProjectConfig('null', 'request')).toThrow(InvalidProjectConfigError);
});
