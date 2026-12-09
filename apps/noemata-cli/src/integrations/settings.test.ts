import { describe, expect, it } from 'vitest';
import { loadIntegrations } from './load_integrations.ts';
import type { LoadedIntegration } from './loaded_integration.ts';
import {
  EMPTY_SETTINGS_SCHEMA,
  parseIntegrationSettings,
  parseRevisionSettings,
  revisionSettingsProblems,
} from './settings.ts';
import { IntegrationSettingsError } from './settings_errors.ts';

async function loaded(id: string): Promise<LoadedIntegration> {
  const integration = (await loadIntegrations()).find((entry) => entry.id === id);
  if (!integration) {
    throw new Error(`no vendored integration "${id}"`);
  }
  return integration;
}

describe('parseIntegrationSettings', () => {
  it('returns {} for an integration the project does not list', async () => {
    const hostmetrics = await loaded('hostmetrics');
    expect(parseIntegrationSettings(hostmetrics, undefined)).toEqual({});
    expect(parseIntegrationSettings(hostmetrics, { claude_code: {} })).toEqual({});
  });

  it('returns the entry when it satisfies the schema', async () => {
    const installed = { hostmetrics: { metrics: { process_details: true, hugepages: false } } };
    expect(parseIntegrationSettings(await loaded('hostmetrics'), installed)).toEqual(
      installed.hostmetrics,
    );
  });

  it('names the failing path and the integration for a wrong type', async () => {
    const hostmetrics = await loaded('hostmetrics');
    const installed = { hostmetrics: { metrics: { process_details: 'yes' } } };
    expect(() => parseIntegrationSettings(hostmetrics, installed)).toThrow(
      IntegrationSettingsError,
    );
    expect(() => parseIntegrationSettings(hostmetrics, installed)).toThrow(
      'integrations.installed.hostmetrics: /metrics/process_details',
    );
  });

  it('requires receiver.enabled and a duration interval for hostmetrics', async () => {
    const hostmetrics = await loaded('hostmetrics');
    const valid = { receiver: { enabled: true, collection_interval: '5m' } };
    expect(parseIntegrationSettings(hostmetrics, { hostmetrics: valid })).toEqual(valid);
    for (const receiver of [
      { collection_interval: '5m' },
      { enabled: true, collection_interval: '1w' },
      { enabled: true, collection_interval: '0s' },
    ]) {
      expect(() => parseIntegrationSettings(hostmetrics, { hostmetrics: { receiver } })).toThrow(
        'integrations.installed.hostmetrics: /receiver',
      );
    }
  });

  it('rejects a key the schema does not declare', async () => {
    const claudeCode = await loaded('claude_code');
    expect(() => parseIntegrationSettings(claudeCode, { claude_code: { redact: true } })).toThrow(
      IntegrationSettingsError,
    );
  });

  it('accepts only {} for an integration without a schema', () => {
    const integration = { id: 'plain', settingsSchema: null };
    expect(parseIntegrationSettings(integration, { plain: {} })).toEqual({});
    expect(() => parseIntegrationSettings(integration, { plain: { anything: 1 } })).toThrow(
      IntegrationSettingsError,
    );
  });

  it('accepts {} for every shipped integration', async () => {
    for (const integration of await loadIntegrations()) {
      expect(parseIntegrationSettings(integration, { [integration.id]: {} })).toEqual({});
    }
  });

  it('ships a schema with the empty-object shape when none is declared', () => {
    expect(EMPTY_SETTINGS_SCHEMA).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: false,
    });
  });
});

describe('parseRevisionSettings', () => {
  it('returns the set revision settings of an integration that lists any', async () => {
    const [clickhouse, hostmetrics] = await Promise.all([
      loaded('clickhouse'),
      loaded('hostmetrics'),
    ]);
    expect({
      set: parseRevisionSettings(clickhouse, {
        clickhouse: { compatibility: '26.6', prometheus: false },
      }),
      unset: parseRevisionSettings(clickhouse, { clickhouse: { prometheus: false } }),
      absent: parseRevisionSettings(clickhouse, undefined),
      unlisted: parseRevisionSettings(hostmetrics, { hostmetrics: { metrics: 'invalid' } }),
    }).toEqual({ set: { compatibility: '26.6' }, unset: {}, absent: {}, unlisted: {} });
  });

  it('validates the whole entry of an integration that lists revision settings', async () => {
    const clickhouse = await loaded('clickhouse');
    expect(() =>
      parseRevisionSettings(clickhouse, { clickhouse: { compatibility: '26' } }),
    ).toThrow('integrations.installed.clickhouse: /compatibility');
    expect(() =>
      parseRevisionSettings(clickhouse, {
        clickhouse: { compatibility: '26.6', prometheus: { endpoint: 'not a url' } },
      }),
    ).toThrow('integrations.installed.clickhouse: /prometheus');
  });
});

describe('revisionSettingsProblems', () => {
  it('lists the keys the settings schema does not declare', () => {
    const schema = {
      type: 'object' as const,
      properties: { version: { type: 'string' as const } },
    };
    expect({
      declared: revisionSettingsProblems(['version'], schema),
      undeclared: revisionSettingsProblems(['version', 'mode'], schema),
      withoutSchema: revisionSettingsProblems(['version'], null),
    }).toEqual({
      declared: [],
      undeclared: ['"revision_settings" lists "mode", which the settings schema does not declare'],
      withoutSchema: [
        '"revision_settings" lists "version", which the settings schema does not declare',
      ],
    });
  });
});
