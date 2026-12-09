import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  makeTestContributeContext,
  requireDefinition,
  type TestContributeContextHandle,
} from '@noemata/integration-sdk/testing';
import { readShippedIntegration } from '@noemata/integration-testing/shipped_manifest.ts';
import definition from './index.ts';

const vitestIntegration = requireDefinition(definition);

describe('vitestIntegration', () => {
  let handle: TestContributeContextHandle;

  beforeEach(() => {
    handle = makeTestContributeContext({ platform: 'darwin' });
  });
  afterEach(() => handle.cleanup());

  it('ships its frame pack and requires the OpenTelemetry pack', async () => {
    const { manifest } = await readShippedIntegration('vitest');
    expect({ frames: manifest.frames, requires: manifest.requires }).toEqual({
      frames: './vitest/frames',
      requires: ['opentelemetry'],
    });
  });

  it('adds no collector configuration and points to the reporter setup', async () => {
    const detection = await vitestIntegration.probe(handle.ctx);
    const contribution = await vitestIntegration.contribute(detection, handle.ctx);
    expect({ available: detection.available, collector: contribution.collector }).toEqual({
      available: true,
      collector: undefined,
    });
    expect(contribution.notes).toEqual([
      expect.stringContaining('@noemata/vitest-instrumentation'),
    ]);
  });
});
