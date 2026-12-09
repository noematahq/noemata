import { describe, expect, it } from 'vitest';
import { InvalidProjectLocalConfigError } from '../project_config_errors.ts';
import { parseProjectLocalConfig } from './parse_project_local_config.ts';

const SOURCE = '/project/noemata.local.json';

function parseError(content: string): unknown {
  try {
    parseProjectLocalConfig(content, SOURCE);
  } catch (error) {
    return error;
  }
  return null;
}

describe('parseProjectLocalConfig', () => {
  it('accepts agents and an empty document, and strips $schema', () => {
    expect({
      empty: parseProjectLocalConfig('{}', SOURCE),
      enabled: parseProjectLocalConfig(
        '{"$schema":"./.data/schemas/project.local.json","agents":{"claude_code":{"cwd":".."}}}',
        SOURCE,
      ),
      declined: parseProjectLocalConfig('{"agents":false}', SOURCE),
    }).toEqual({
      empty: {},
      enabled: { agents: { claude_code: { cwd: '..' } } },
      declined: { agents: false },
    });
  });

  it('rejects every project setting other than agents', () => {
    const error = parseError('{"db":{"clickhouse":{"binary":{}}}}');
    expect(InvalidProjectLocalConfigError.is(error)).toBe(true);
    expect(error).toMatchObject({ file: SOURCE });
  });

  it('reports invalid agent settings at their path and invalid JSON with its cause', () => {
    expect(parseError('{"agents":{"claude_code":{"max_concurrent_turns":0}}}')).toMatchObject({
      message: expect.stringContaining('/agents'),
    });
    expect(parseError('{')).toMatchObject({
      message: `${SOURCE}: Invalid JSON.`,
      cause: expect.any(SyntaxError),
    });
  });
});
